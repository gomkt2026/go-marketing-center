import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess, requireReviewRole } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { getBrandBySlug } from '../../../_shared/queries';
import { logActivity } from '../../../_shared/activity';
import { listPublishEntries } from '../../../_shared/publish-log';
import { listPlanEntries } from '../../../_shared/plan-items';
import { describeProduction, listOrgBots, resolveBrandAi } from '../../../_shared/org-ai-settings';
import { canManageOrg } from '../../../_shared/org-access';
import { lastWeeklyRun, weekStartOf } from '../../../_shared/weekly-plan';
import { json, error, failLoad } from '../../../_shared/response';
import { cacheDelete, cacheKeys } from '../../../_shared/cache';

function parseHashtags(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) {
    return raw.map((h) => String(h).replace(/^#/, '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(/[\s,]+/).map((h) => h.replace(/^#/, '').trim()).filter(Boolean);
  }
  return [];
}

/** 用 Buffer 的品牌馬上送；失敗時排程程式下一輪會再送。用 Go 的品牌不會有動作。 */
async function kickBuffer(env: Env, brandId: string): Promise<void> {
  try {
    const { routeGoJobsToBuffer } = await import('../../../_shared/publish-channel');
    const { refillBufferQueue } = await import('../../../_shared/buffer-publish');
    await routeGoJobsToBuffer(env, brandId);
    await refillBufferQueue(env, brandId);
  } catch (e) {
    console.error('[buffer] 重試轉送失敗', e);
  }
}

const DEFAULT_RANGE_BEFORE_MS = 3 * 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_AFTER_MS = 4 * 24 * 60 * 60 * 1000;

// 行程表:Go 排程單、Buffer 佇列,加上還沒核准的建議、製作中和待審。已取消的不列(到發布紀錄看)
// 預設區間為「今天前 3 天 ~ 後 4 天」,前端可帶 ?from=&to=(ISO)自訂週期
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  try {
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;

  const url = new URL(context.request.url);
  const now = Date.now();
  const from = url.searchParams.get('from') ?? new Date(now - DEFAULT_RANGE_BEFORE_MS).toISOString();
  const to = url.searchParams.get('to') ?? new Date(now + DEFAULT_RANGE_AFTER_MS).toISOString();

  const ai = await resolveBrandAi(context.env, brand.id);
  const canReassign = ai?.org ? await canManageOrg(context.env, auth, ai.org.organizationId) : false;
  const [{ items }, plan, weeklyRun, bots] = await Promise.all([
    listPublishEntries(context.env, { brandIds: [brand.id], from, to, order: 'asc', limit: 500 }),
    listPlanEntries(context.env, brand.id, from, to),
    lastWeeklyRun(context.env, brand.id, weekStartOf(Date.parse(from))),
    canReassign && ai?.org?.status === 'active' ? listOrgBots(context.env, ai.org.organizationId) : [],
  ]);
  const limits = await getSql(context.env)`
    SELECT coalesce(weekly_plan_count, 14) AS weekly_plan_count, coalesce(daily_post_cap, 2) AS daily_post_cap, coalesce(reply_daily_limit, 5) AS reply_daily_limit
    FROM brands WHERE id = ${brand.id}::uuid
  `.catch(() => [{ weekly_plan_count: 14, daily_post_cap: 2, reply_daily_limit: 5 }]);
  const limit = limits[0] as { weekly_plan_count: number; daily_post_cap: number; reply_daily_limit: number };
  return json({
    items, plan: plan.items, unscheduled: plan.unscheduled, weeklyRun, from, to,
    production: describeProduction(ai),
    /** 組織管理者才有：可以改派給誰 */
    reassignTo: bots.filter((bot) => bot.kind === 'produce' || bot.kind === 'video').map((bot) => ({ id: bot.id, name: bot.name, kind: bot.kind })),
    weeklyPlanCount: Number(limit.weekly_plan_count), dailyPostCap: Number(limit.daily_post_cap), replyDailyLimit: Number(limit.reply_daily_limit),
  });
  } catch (e) {
    return failLoad('schedule', e);
  }
};

// 重新排入發布:把失敗的排程重設回 scheduled + 排定時間為現在,讓下一個 tick 的 publishDueJobs 重試
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const roleCheck = requireReviewRole(auth);
  if (roleCheck !== true) return roleCheck;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;

  const body = await context.request.json().catch(() => ({})) as {
    action?: string;
    jobId?: string;
    contentId?: string;
    scheduledAt?: string;
    title?: string;
    body?: string;
    hashtags?: string[] | string;
  };
  if (!body.jobId && !body.contentId) return error('jobId 或 contentId 必填', 400);

  const sql = getSql(context.env);
  const when = body.scheduledAt ? new Date(body.scheduledAt) : null;
  if (when && Number.isNaN(when.getTime())) return error('發文時間格式不對', 400);
  if (when && when.getTime() < Date.now()) return error('這個時間已經過了，請改晚一點', 400);

  if (body.action === 'update' || body.action === 'reschedule') {
    if (!body.jobId) return error('jobId is required', 400);
    if (body.action === 'reschedule' && !when) return error('請選發文時間', 400);
    const rows = await sql`
      SELECT pj.id, pj.status, pj.content_id, pj.content_version_id, c.title
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      WHERE pj.id = ${body.jobId}::uuid AND c.brand_id = ${brand.id}::uuid
        AND pj.status IN ('queued', 'scheduled', 'failed')
      LIMIT 1
    `;
    if (!rows.length) {
      const { changeBufferItem } = await import('../../../_shared/publish-channel');
      try {
        const found = await changeBufferItem(context.env, brand.id, body.jobId, {
          title: body.title, body: body.body, hashtags: parseHashtags(body.hashtags), scheduledAt: when?.toISOString(),
        });
        if (!found) return error('找不到這篇排程，請重新整理', 404);
      } catch (e) {
        return error(e instanceof Error ? e.message : '儲存失敗', 409);
      }
      await cacheDelete(context.env, cacheKeys.workspace(slug));
      return json({ ok: true, status: 'updated' });
    }
    const job = rows[0] as {
      id: string; status: string; content_id: string; content_version_id: string; title: string | null;
    };
    if (typeof body.title === 'string') {
      const title = body.title.trim();
      if (!title) return error('標題不能空白', 400);
      await sql`
        UPDATE contents SET title = ${title}, updated_at = now()
        WHERE id = ${job.content_id}::uuid
      `;
    }
    const hashtags = parseHashtags(body.hashtags);
    if (typeof body.body === 'string' || hashtags) {
      if (!job.content_version_id) return error('這篇還沒有文案版本', 400);
      const nextBody = typeof body.body === 'string' ? body.body : null;
      if (nextBody !== null && !nextBody.trim()) return error('文案不能空白', 400);
      if (nextBody !== null && hashtags) {
        await sql`
          UPDATE content_versions
          SET body = ${nextBody}, hashtags = ${JSON.stringify(hashtags)}::jsonb
          WHERE id = ${job.content_version_id}::uuid
        `;
      } else if (nextBody !== null) {
        await sql`
          UPDATE content_versions SET body = ${nextBody}
          WHERE id = ${job.content_version_id}::uuid
        `;
      } else if (hashtags) {
        await sql`
          UPDATE content_versions SET hashtags = ${JSON.stringify(hashtags)}::jsonb
          WHERE id = ${job.content_version_id}::uuid
        `;
      }
    }
    if (when) {
      const saved = await sql`
        UPDATE publishing_jobs
        SET status = 'scheduled', scheduled_at = ${when.toISOString()}::timestamptz, updated_at = now()
        WHERE id = ${job.id}::uuid AND status IN ('queued', 'scheduled', 'failed')
        RETURNING id
      `;
      if (!saved.length) return error('這篇已經開始發送，來不及改了', 409);
    }
    await sql`
      INSERT INTO publishing_logs (publishing_job_id, event, detail)
      VALUES (${job.id}::uuid, 'retried', ${when ? `行程表修改，改排到 ${when.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}` : '行程表手動改文案'})
    `;
    await logActivity(context.env, {
      brandId: brand.id, actorType: 'user', actorUserId: auth.id,
      action: 'content.reviewed', entityType: 'content', entityId: job.content_id,
      afterState: { source: 'schedule', edited: true, jobId: job.id },
    });
    if (when) context.waitUntil(kickBuffer(context.env, brand.id));
    await cacheDelete(context.env, cacheKeys.workspace(slug));
    return json({ ok: true, status: 'updated' });
  }

  if (body.action === 'dismiss') {
    if (!body.jobId) return error('jobId is required', 400);
    const rows = await sql`
      SELECT pj.id FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      WHERE pj.id = ${body.jobId}::uuid AND c.brand_id = ${brand.id}::uuid AND pj.status = 'failed'
      LIMIT 1
    `;
    if (!rows.length) {
      const { dismissBufferFailure } = await import('../../../_shared/publish-channel');
      if (!(await dismissBufferFailure(context.env, brand.id, body.jobId))) return error('找不到可從總覽拿掉的失敗排程', 404);
      await cacheDelete(context.env, cacheKeys.workspace(slug));
      return json({ ok: true, status: 'cancelled' });
    }
    await sql`
      UPDATE publishing_jobs SET status = 'cancelled', updated_at = now()
      WHERE id = ${body.jobId}::uuid
    `;
    await sql`
      INSERT INTO publishing_logs (publishing_job_id, event, detail)
      VALUES (${body.jobId}::uuid, 'cancelled', '從總覽拿掉舊失敗紀錄，不重發')
    `;
    await cacheDelete(context.env, cacheKeys.workspace(slug));
    return json({ ok: true, status: 'cancelled' });
  }

  if (body.action === 'unschedule') {
    const rows = body.jobId
      ? await sql`
          SELECT pj.id, pj.content_id FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          WHERE pj.id = ${body.jobId}::uuid AND c.brand_id = ${brand.id}::uuid
            AND pj.status IN ('queued', 'scheduled', 'failed')
          LIMIT 1
        `
      : await sql`
          SELECT pj.id, pj.content_id FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          WHERE pj.content_id = ${body.contentId}::uuid AND c.brand_id = ${brand.id}::uuid
            AND pj.status IN ('queued', 'scheduled', 'failed')
          ORDER BY pj.scheduled_at DESC NULLS LAST
          LIMIT 1
        `;
    if (!rows.length) {
      if (!body.jobId) return error('找不到可取消的排程', 404);
      const { unscheduleBufferItem } = await import('../../../_shared/publish-channel');
      try {
        const status = await unscheduleBufferItem(context.env, brand.id, body.jobId);
        if (!status) return error('找不到可取消的排程', 404);
        await cacheDelete(context.env, cacheKeys.workspace(slug));
        return json({ ok: true, status });
      } catch (e) {
        return error(e instanceof Error ? e.message : '取消失敗', 409);
      }
    }
    const job = rows[0] as { id: string; content_id: string };
    await sql`
      UPDATE publishing_jobs
      SET status = 'cancelled', updated_at = now()
      WHERE content_id = ${job.content_id}::uuid AND status IN ('queued', 'scheduled', 'failed')
    `;
    await sql`
      UPDATE contents SET status = 'pending_review', updated_at = now()
      WHERE id = ${job.content_id}::uuid
    `;
    await sql`
      INSERT INTO publishing_logs (publishing_job_id, event, detail)
      VALUES (${job.id}::uuid, 'cancelled', '行程表拉回待審')
    `;
    await logActivity(context.env, {
      brandId: brand.id, actorType: 'user', actorUserId: auth.id,
      action: 'content.reviewed', entityType: 'content', entityId: job.content_id,
      afterState: { source: 'schedule', unscheduled: true, jobId: job.id },
    });
    await cacheDelete(context.env, cacheKeys.workspace(slug));
    return json({ ok: true, status: 'pending_review' });
  }

  if (!body.jobId) return error('jobId is required', 400);

  const rows = await sql`
    SELECT pj.id FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE pj.id = ${body.jobId}::uuid AND c.brand_id = ${brand.id}::uuid AND pj.status = 'failed'
    LIMIT 1
  `;
  if (!rows.length) {
    const { retryBufferFailure } = await import('../../../_shared/publish-channel');
    const retried = await retryBufferFailure(context.env, brand.id, body.jobId);
    if (!retried) return error('找不到可重新排入的失敗排程', 404);
    context.waitUntil(kickBuffer(context.env, brand.id));
    await cacheDelete(context.env, cacheKeys.workspace(slug));
    return json({ ok: true });
  }

  await sql`
    UPDATE publishing_jobs SET status = 'scheduled', scheduled_at = now(), updated_at = now()
    WHERE id = ${body.jobId}::uuid
  `;
  await sql`
    INSERT INTO publishing_logs (publishing_job_id, event, detail)
    VALUES (${body.jobId}::uuid, 'retried', '手動重新排入發布')
  `;
  // 重試一律走品牌目前的發文方式
  context.waitUntil(kickBuffer(context.env, brand.id));
  await cacheDelete(context.env, cacheKeys.workspace(slug));

  return json({ ok: true });
};
