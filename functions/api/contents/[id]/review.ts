import { Pool, neonConfig } from '@neondatabase/serverless';
import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { logActivity } from '../../../_shared/activity';
import { json, error } from '../../../_shared/response';
import { getConnectionString } from '../../../_shared/db';

neonConfig.fetchConnectionCache = true;

const STATUS_MAP: Record<string, string> = {
  approve: 'approved',
  reject: 'rejected',
  modify: 'needs_revision',
  regenerate: 'needs_revision',
  return: 'needs_revision',
  postpone: 'draft',
  unschedule: 'pending_review',
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const { requireReviewRole } = await import('../../../_shared/auth');
  const roleCheck = requireReviewRole(auth);
  if (roleCheck !== true) return roleCheck;

  const contentId = context.params.id as string;
  const body = await context.request.json() as {
    action?: string;
    comment?: string;
    contentVersionId?: string;
    /** 核准時一起排程；沒帶就只核准，不排程 */
    scheduledAt?: string;
  };

  if (!body.action) return error('action is required', 400);

  const scheduledAt = body.action === 'approve' && body.scheduledAt ? new Date(body.scheduledAt) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) return error('預計時間格式不對', 400);

  const pool = new Pool({ connectionString: getConnectionString(context.env) });
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const contentRes = await client.query(
      'SELECT * FROM contents WHERE id = $1 FOR UPDATE',
      [contentId],
    );
    if (!contentRes.rows.length) {
      await client.query('ROLLBACK');
      return error('Content not found', 404);
    }
    const content = contentRes.rows[0];
    const { canAccessBrand } = await import('../../../_shared/auth');
    if (!canAccessBrand(auth, content.brand_id)) {
      await client.query('ROLLBACK');
      return error('Forbidden', 403);
    }
    const brandRes = await client.query('SELECT slug FROM brands WHERE id = $1', [content.brand_id]);
    const { HOMIGO_LIVE_SOURCES } = await import('../../../_shared/pending-flow');
    if (
      brandRes.rows[0]?.slug === 'homigo' && ['approve', 'modify'].includes(body.action ?? '')
      && ['facebook', 'instagram', 'threads'].includes(content.target_platform)
      && !HOMIGO_LIVE_SOURCES.includes(content.generation_prompt_meta?.source)
    ) {
      await client.query('ROLLBACK');
      return error('Homigo 舊稿已停用，請到待審處理新送來的稿', 400);
    }

    if (scheduledAt) {
      const { getPlatformReadiness, isSocialPlatform } = await import('../../../_shared/publish-channel');
      const problem = !isSocialPlatform(content.target_platform) ? '這篇不是社群貼文，不能排程'
        : ['scheduled', 'published'].includes(content.status) ? '這篇已經排程或發布過了'
          : (await getPlatformReadiness(context.env, content.brand_id)).platforms[content.target_platform as 'facebook'].reason;
      if (problem) {
        await client.query('ROLLBACK');
        return error(problem, 409);
      }
    }
    if (['unschedule', 'reject', 'return', 'modify', 'postpone', 'regenerate'].includes(body.action)) {
      const { cancelBufferForContent } = await import('../../../_shared/buffer-publish');
      const cancelled = await cancelBufferForContent(context.env, content.brand_id, contentId);
      if (!cancelled.ok) {
        await client.query('ROLLBACK');
        return error(cancelled.error ?? '取消排程失敗', 409);
      }
    }

    let versionId = body.contentVersionId ?? null;
    if (!versionId) {
      const vRes = await client.query(
        'SELECT id FROM content_versions WHERE content_id = $1 ORDER BY version_number DESC LIMIT 1',
        [contentId],
      );
      versionId = vRes.rows[0]?.id ?? null;
    }

    if (scheduledAt && content.target_platform === 'instagram') {
      const media = await client.query(
        "SELECT 1 FROM content_assets WHERE content_version_id = $1 AND asset_type::text IN ('image', 'video') LIMIT 1",
        [versionId],
      );
      if (!media.rows.length) {
        await client.query('ROLLBACK');
        return error('Instagram 貼文需要圖片或影片，請先請 AI 重寫補圖', 409);
      }
    }

    const reviewAction = body.action === 'unschedule' ? 'return' : body.action;
    const reviewRes = await client.query(
      `INSERT INTO content_reviews (content_id, content_version_id, reviewer_id, action, comment)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [
        contentId,
        versionId,
        auth.id,
        reviewAction,
        body.comment ?? (body.action === 'unschedule' ? '拉回待審' : ''),
      ],
    );

    const nextStatus = scheduledAt ? 'scheduled' : STATUS_MAP[body.action] ?? content.status;
    await client.query(
      'UPDATE contents SET status = $1, updated_at = now() WHERE id = $2',
      [nextStatus, contentId],
    );

    if (!['scheduled', 'published', 'approved'].includes(nextStatus)) {
      await client.query(
        `UPDATE publishing_jobs SET status = 'cancelled', updated_at = now()
         WHERE content_id = $1 AND status IN ('queued', 'scheduled', 'failed')`,
        [contentId],
      );
    }

    let when: string | null = null;
    if (scheduledAt) {
      when = new Date(Math.max(scheduledAt.getTime(), Date.now() + 5 * 60_000)).toISOString();
      await client.query(
        `INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
         VALUES ($1, $2, $3, 'scheduled', $4)`,
        [contentId, versionId, content.target_platform, when],
      );
    }

    await client.query('COMMIT');

    if (when) {
      // 用 Buffer 的品牌馬上轉進 Buffer；這裡失敗時，排程程式下一輪會再轉一次。
      context.waitUntil((async () => {
        const { routeGoJobsToBuffer } = await import('../../../_shared/publish-channel');
        const { refillBufferQueue } = await import('../../../_shared/buffer-publish');
        if (await routeGoJobsToBuffer(context.env, content.brand_id)) await refillBufferQueue(context.env, content.brand_id);
      })().catch((e) => console.error('[buffer] 核准後轉送失敗', e)));
    }
    const { cacheDelete, cacheKeys } = await import('../../../_shared/cache');
    await cacheDelete(context.env, cacheKeys.workspace(brandRes.rows[0]?.slug ?? ''));

    const activityAction = body.action === 'approve' ? 'content.approved'
      : body.action === 'reject' ? 'content.rejected' : 'content.reviewed';

    await logActivity(context.env, {
      brandId: content.brand_id,
      actorType: 'user',
      actorUserId: auth.id,
      action: activityAction,
      entityType: 'content',
      entityId: contentId,
      afterState: { status: nextStatus, reviewId: reviewRes.rows[0].id, scheduledAt: when },
    });

    const waiting = Boolean(when && Date.parse(when) > Date.now() + 3 * 60_000);
    return json({
      ok: true, status: nextStatus, scheduledAt: when, review: reviewRes.rows[0],
      sendState: body.action !== 'approve' ? undefined : waiting ? 'waiting' : when ? 'sending' : 'approved',
      sendLabel: body.action !== 'approve' ? undefined : waiting ? '已核准，等待排程' : when ? '已核准，發送中' : '已核准',
    });
  } catch (e) {
    await client.query('ROLLBACK');
    return error(e instanceof Error ? e.message : 'Review failed', 500);
  } finally {
    client.release();
    await pool.end();
  }
};
