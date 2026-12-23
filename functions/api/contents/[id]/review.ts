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
  };

  if (!body.action) return error('action is required', 400);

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
    if (brandRes.rows[0]?.slug === 'homigo' && ['approve', 'modify'].includes(body.action ?? '')) {
      await client.query('ROLLBACK');
      return error('Homigo 舊稿已停用，請改走總覽待確認', 400);
    }

    let versionId = body.contentVersionId ?? null;
    if (!versionId) {
      const vRes = await client.query(
        'SELECT id FROM content_versions WHERE content_id = $1 ORDER BY version_number DESC LIMIT 1',
        [contentId],
      );
      versionId = vRes.rows[0]?.id ?? null;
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
        body.comment ?? (body.action === 'unschedule' ? '拉回工作台待審' : ''),
      ],
    );

    const nextStatus = STATUS_MAP[body.action] ?? content.status;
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

    await client.query('COMMIT');

    const activityAction = body.action === 'approve' ? 'content.approved'
      : body.action === 'reject' ? 'content.rejected' : 'content.reviewed';

    await logActivity(context.env, {
      brandId: content.brand_id,
      actorType: 'user',
      actorUserId: auth.id,
      action: activityAction,
      entityType: 'content',
      entityId: contentId,
      afterState: { status: nextStatus, reviewId: reviewRes.rows[0].id },
    });

    return json({ ok: true, status: nextStatus, review: reviewRes.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    return error(e instanceof Error ? e.message : 'Review failed', 500);
  } finally {
    client.release();
    await pool.end();
  }
};
