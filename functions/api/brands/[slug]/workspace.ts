import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error, failLoad } from '../../../_shared/response';
import { cacheGet, cacheSet, cacheKeys } from '../../../_shared/cache';
import { toPressCoverage } from '../../../_shared/press';
import { listBrandPostingSlots } from '../../../_shared/posting-slots';
import { slotAtToday } from '../../../_shared/threads-slots';
import { ensurePendingSchema } from '../../../_shared/pending-flow';
import { ensureBufferSchema } from '../../../_shared/buffer-schema';
import { FINISHED_KIND } from '../../../_shared/video-outputs';
import { ensureBotNoticeSchema } from '../../../_shared/bot-notify';

const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', x: 'X',
};

function asRows<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === 'string') {
    try { return JSON.parse(value) as T[]; } catch { return []; }
  }
  return [];
}

function asObj<T>(value: unknown, fallback: T): T {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as T;
  if (typeof value === 'string') {
    try { return { ...fallback, ...(JSON.parse(value) as T) }; } catch { return fallback; }
  }
  return fallback;
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  try {
    const cached = await cacheGet<Record<string, unknown>>(context.env, cacheKeys.workspace(slug));
    if (cached) {
      if (slug === 'homigo') {
        const { loadHomigoMcpStatus } = await import('../../../_shared/homigo-product-mcp');
        return json({ ...cached, homigoStatus: await loadHomigoMcpStatus(context.env) });
      }
      return json(cached);
    }

  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const sql = getSql(context.env);
  const brandId = brand.id;

  // 一次 roundtrip 打包儀表板，避免 13 條 Neon HTTP 串成數十秒
  await Promise.all([ensureBufferSchema(context.env), ensurePendingSchema(context.env), ensureBotNoticeSchema(context.env)]);
  const [bundleRows, slots, coverages, flowRows] = await Promise.all([
    sql`
      SELECT
        (SELECT COUNT(*)::int FROM campaigns c JOIN campaign_brands cb ON cb.campaign_id = c.id
          WHERE cb.brand_id = ${brandId}::uuid AND c.status = 'active') AS active_campaigns,
        (SELECT COUNT(*)::int FROM market_signals WHERE brand_id = ${brandId}::uuid) AS market_signals,
        (SELECT COUNT(*)::int FROM learning_records WHERE brand_id = ${brandId}::uuid) AS learning_records,
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT timezone('Asia/Taipei', coalesce(pj.published_at, pj.scheduled_at))::date AS day,
                 count(*) FILTER (WHERE pj.status = 'published')::int AS published,
                 count(*) FILTER (WHERE pj.status = 'failed')::int AS failed
          FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          WHERE c.brand_id = ${brandId}::uuid
            AND (
              pj.published_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
              OR pj.scheduled_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
            )
          GROUP BY 1
          ORDER BY 1
        ) x) AS month_jobs,
        (SELECT json_build_object(
           'published', count(*) FILTER (WHERE pj.status = 'published'),
           'scheduled', count(*) FILTER (WHERE pj.status = 'scheduled'),
           'failed', count(*) FILTER (WHERE pj.status = 'failed')
         )
         FROM publishing_jobs pj
         JOIN contents c ON c.id = pj.content_id
         WHERE c.brand_id = ${brandId}::uuid
           AND (
             (pj.published_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
              AND pj.published_at < date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '1 day')
             OR
             (pj.scheduled_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
              AND pj.scheduled_at < date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '1 day')
           )
        ) AS today_jobs,
        -- 待審有三個來源：Go 的稿、送審的稿、剪好的影片成品
        (SELECT json_build_object('total', count(*)::int, 'items', coalesce(json_agg(x ORDER BY x.at DESC) FILTER (WHERE x.rn <= 8), '[]'::json)) FROM (
          SELECT *, row_number() OVER (ORDER BY at DESC) AS rn FROM (
            SELECT id, title, 'content' AS source, to_json(ARRAY[coalesce(target_platform::text, 'website')]) AS platforms, updated_at AS at
            FROM contents
            WHERE brand_id = ${brandId}::uuid AND status IN ('pending_review', 'needs_revision')
            UNION ALL
            SELECT id, coalesce(nullif(title, ''), split_part(body, E'\n', 1)), 'submitted',
                   CASE WHEN kind = 'seo_article' THEN '["website"]'::json
                        WHEN coalesce(platform, 'all') <> 'all' THEN to_json(ARRAY[platform])
                        WHEN jsonb_array_length(platforms) > 0 THEN platforms::json
                        ELSE '["facebook","instagram","threads"]'::json END,
                   created_at
            FROM pending_confirmations
            WHERE brand_id = ${brandId}::uuid AND status = 'pending' AND expires_at > now()
            UNION ALL
            SELECT id, title, 'video', '[]'::json, created_at
            FROM video_jobs
            WHERE brand_id = ${brandId}::uuid AND status = 'preview_review' AND edit_pack->>'kind' = ${FINISHED_KIND}
          ) u
        ) x) AS pending_all,
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT pj.platform,
                 coalesce(sum(pr.impressions), 0)::int AS impressions,
                 coalesce(sum(pr.comments), 0)::int AS comments,
                 coalesce(sum(CASE WHEN (pr.raw_metrics->>'likes') ~ '^[0-9]+$' THEN (pr.raw_metrics->>'likes')::int ELSE 0 END), 0)::int AS likes
          FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          LEFT JOIN performance_reports pr ON pr.publishing_job_id = pj.id
          WHERE c.brand_id = ${brandId}::uuid
            AND pj.status = 'published'
            AND pj.published_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
          GROUP BY pj.platform
        ) x) AS perf_rows,
        (SELECT json_build_object(
            'impressions', coalesce(sum(pr.impressions), 0)::int,
            'clicks', coalesce(sum(pr.clicks), 0)::int,
            'comments', coalesce(sum(pr.comments), 0)::int,
            'shares', coalesce(sum(pr.shares), 0)::int,
            'saves', coalesce(sum(pr.saves), 0)::int,
            'likes', coalesce(sum(CASE WHEN (pr.raw_metrics->>'likes') ~ '^[0-9]+$' THEN (pr.raw_metrics->>'likes')::int ELSE 0 END), 0)::int
          )
          FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          LEFT JOIN performance_reports pr ON pr.publishing_job_id = pj.id
          WHERE c.brand_id = ${brandId}::uuid
            AND pj.status = 'published'
            AND pj.published_at >= now() - interval '28 days'
        ) AS last28,
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT c.target_platform AS platform, c.generation_prompt_meta->>'slotAt' AS slot_at, c.status
          FROM contents c
          WHERE c.brand_id = ${brandId}::uuid
            AND c.updated_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' - interval '36 hours'
            AND (c.generation_prompt_meta->>'slotAt') IS NOT NULL
        ) x) AS today_contents,
        (SELECT COALESCE(json_agg(x), '[]'::json) FROM (
          SELECT id, brand_id, happened_on, title, description
          FROM brand_histories
          WHERE brand_id = ${brandId}::uuid
          ORDER BY happened_on DESC
          LIMIT 20
        ) x) AS histories,
        (SELECT count(*)::int FROM pending_confirmations
          WHERE brand_id = ${brandId}::uuid AND status = 'revise'
            AND payload->'plan'->>'stage' = 'suggested'
            AND (expires_at IS NULL OR expires_at > now())) AS suggested_count,
        (SELECT json_build_object(
            'count', count(*)::int,
            'oldestAt', min(coalesce((payload->'plan'->>'claimedAt')::timestamptz, updated_at))
          ) FROM pending_confirmations
          WHERE brand_id = ${brandId}::uuid AND status = 'revise'
            AND payload->'plan'->>'stage' IN ('assigned', 'working')
            AND (expires_at IS NULL OR expires_at > now())) AS producing,
        (SELECT count(*)::int FROM threads_reply_targets
          WHERE brand_id = ${brandId}::uuid AND status IN ('approved', 'sending')) AS patrol_queued,
        (SELECT count(*)::int FROM threads_reply_targets
          WHERE brand_id = ${brandId}::uuid AND status = 'replied'
            AND replied_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
            AND replied_at < date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '1 day') AS patrol_today,
        (SELECT count(*)::int FROM bot_notices
          WHERE brand_id = ${brandId}::uuid AND work_status = 'unanswered' AND acked_at IS NULL) AS unanswered_notices
    `,
    listBrandPostingSlots(context.env, brandId),
    sql`SELECT * FROM press_coverages WHERE brand_id = ${brandId}::uuid AND status IN ('published', 'syndicated') ORDER BY published_on DESC NULLS LAST LIMIT 3`.catch(() => []),
    // 即將發布與最近 7 天失敗，Go 直發和 Buffer 一起算
    sql`
      WITH flow AS (
        SELECT pj.id, c.title, pj.platform::text AS platform, 'go' AS channel, pj.scheduled_at, pj.updated_at,
               CASE WHEN pj.status = 'failed' THEN 'failed' ELSE 'upcoming' END AS kind,
               CASE WHEN pj.status = 'failed' THEN (
                 SELECT detail FROM publishing_logs WHERE publishing_job_id = pj.id ORDER BY created_at DESC LIMIT 1
               ) END AS detail
        FROM publishing_jobs pj
        JOIN contents c ON c.id = pj.content_id
        WHERE c.brand_id = ${brandId}::uuid
          AND ((pj.status IN ('queued', 'scheduled', 'publishing') AND pj.scheduled_at IS NOT NULL)
            OR (pj.status = 'failed' AND pj.updated_at > now() - interval '7 days'))
        UNION ALL
        SELECT q.id, coalesce(c.title, p.title, split_part(q.body, E'\n', 1)), q.platform, 'buffer', q.scheduled_at, q.updated_at,
               CASE WHEN q.status = 'failed' THEN 'failed' ELSE 'upcoming' END, q.last_error
        FROM buffer_publish_queue q
        LEFT JOIN contents c ON c.id = q.content_id
        LEFT JOIN pending_confirmations p ON p.id = q.pending_id
        WHERE q.brand_id = ${brandId}::uuid
          AND (q.status = 'queued'
            OR (q.status = 'pushed_to_buffer' AND q.scheduled_at > now() - interval '1 hour')
            OR (q.status = 'failed' AND q.updated_at > now() - interval '7 days'))
      ), ranked AS (
        SELECT *, count(*) OVER (PARTITION BY kind)::int AS total,
               row_number() OVER (
                 PARTITION BY kind
                 ORDER BY CASE WHEN kind = 'upcoming' THEN scheduled_at END, updated_at DESC
               ) AS rn
        FROM flow
      )
      SELECT * FROM ranked WHERE rn <= 5 ORDER BY kind, rn
    `,
  ]);

  const bundle = (bundleRows[0] ?? {}) as Record<string, unknown>;
  const monthJobs = asRows<{ day: string; published: number; failed: number }>(bundle.month_jobs);
  const todayRow = asObj<{ published: number; scheduled: number; failed: number }>(bundle.today_jobs, {
    published: 0, scheduled: 0, failed: 0,
  });
  const pendingAll = asObj<{ total: number; items: Array<{ id: string; title: string | null; source: string; platforms: string[]; at: string }> }>(
    bundle.pending_all, { total: 0, items: [] },
  );
  const flow = flowRows as Array<{
    id: string; title: string | null; platform: string; channel: 'go' | 'buffer'; scheduled_at: string | null;
    kind: 'upcoming' | 'failed'; detail: string | null; total: number;
  }>;
  const flowItems = (kind: 'upcoming' | 'failed') => flow.filter((row) => row.kind === kind).map((row) => ({
    id: row.id, title: row.title, platform: row.platform, channel: row.channel,
    scheduledAt: row.scheduled_at, lastLogDetail: row.detail,
  }));
  const flowTotal = (kind: 'upcoming' | 'failed') => flow.find((row) => row.kind === kind)?.total ?? 0;
  const perfRows = asRows<{ platform: string; impressions: number; comments: number; likes: number }>(bundle.perf_rows);
  const last28 = asObj<Record<string, number>>(bundle.last28, {
    impressions: 0, clicks: 0, comments: 0, shares: 0, saves: 0, likes: 0,
  });
  const todayContents = asRows<{ platform: string; slot_at: string | null; status: string }>(bundle.today_contents);
  const histories = asRows<Record<string, unknown>>(bundle.histories);
  const pendingCount = Number(pendingAll.total ?? 0);

  const enabledSlots = slots.filter((s) => s.enabled);
  const filledKeys = new Set(
    todayContents
      .filter((r) => r.slot_at && r.status !== 'rejected' && r.status !== 'archived')
      .map((r) => {
        const hour = (new Date(r.slot_at as string).getUTCHours() + 8) % 24;
        return `${r.platform}|${hour}`;
      }),
  );
  const expected = enabledSlots.length;
  const filled = enabledSlots.filter((s) => filledKeys.has(`${s.platform}|${s.hourTw}`)).length;

  const monthMap = new Map<string, { published: number; failed: number }>();
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const today = new Date();
  for (let d = new Date(monthStart); d <= today; d.setDate(d.getDate() + 1)) {
    const key = d.toISOString().slice(0, 10);
    monthMap.set(key, { published: 0, failed: 0 });
  }
  for (const row of monthJobs) {
    const key = String(row.day).slice(0, 10);
    monthMap.set(key, { published: Number(row.published), failed: Number(row.failed) });
  }
  const monthDaily = [...monthMap.entries()].map(([date, v]) => ({
    label: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
    date,
    published: v.published,
    failed: v.failed,
  }));
  const publishedMonth = monthDaily.reduce((n, r) => n + r.published, 0);
  const failedMonth = monthDaily.reduce((n, r) => n + r.failed, 0);

  const payload = {
    stats: {
      activeCampaigns: Number(bundle.active_campaigns ?? 0),
      pendingContents: pendingCount,
      upcoming: flowTotal('upcoming'),
      failedRecent: flowTotal('failed'),
      marketSignals: Number(bundle.market_signals ?? 0),
      learningRecords: Number(bundle.learning_records ?? 0),
      publishedMonth,
      failedMonth,
      successRate: (publishedMonth + failedMonth) > 0 ? publishedMonth / (publishedMonth + failedMonth) : 0,
      scheduledToday: Number(todayRow.scheduled),
      publishedToday: Number(todayRow.published),
      failedToday: Number(todayRow.failed),
    },
    monthDaily,
    platformEngagement: perfRows.map((r) => ({
      platform: PLATFORM_LABEL[r.platform] ?? r.platform,
      impressions: Number(r.impressions),
      comments: Number(r.comments),
      likes: Number(r.likes),
    })),
    monthOutcome: { published: publishedMonth, failed: failedMonth },
    todayPipeline: {
      published: Number(todayRow.published),
      scheduled: Number(todayRow.scheduled),
      pending: pendingCount,
      failed: Number(todayRow.failed),
    },
    last28: {
      impressions: Number(last28.impressions ?? 0),
      clicks: Number(last28.clicks ?? 0),
      comments: Number(last28.comments ?? 0),
      shares: Number(last28.shares ?? 0),
      saves: Number(last28.saves ?? 0),
      likes: Number(last28.likes ?? 0),
    },
    slotCoverage: {
      expected,
      filled,
      percent: expected > 0 ? filled / expected : 0,
      nextSlot: enabledSlots
        .map((s) => ({ ...s, at: slotAtToday(s.hourTw) }))
        .filter((s) => s.at.getTime() > Date.now())
        .sort((a, b) => a.at.getTime() - b.at.getTime())[0] ?? null,
    },
    actionSummary: {
      suggested: Number(bundle.suggested_count ?? 0),
      producing: Number(asObj<{ count?: number }>(bundle.producing, { count: 0 }).count ?? 0),
      producingOldestAt: asObj<{ oldestAt?: string | null }>(bundle.producing, {}).oldestAt ?? null,
      pending: pendingCount,
      patrolQueued: Number(bundle.patrol_queued ?? 0),
      patrolToday: Number(bundle.patrol_today ?? 0),
      unansweredNotices: Number(bundle.unanswered_notices ?? 0),
    },
    pendingItems: pendingAll.items.map(({ id, title, source, platforms }) => ({ id, title, source, platforms })),
    upcomingItems: flowItems('upcoming'),
    failedItems: flowItems('failed'),
    histories: (histories as Record<string, unknown>[]).map((h) => ({
      id: h.id,
      brandId: h.brand_id,
      happenedOn: h.happened_on,
      title: h.title,
      description: h.description,
    })),
    pressCoverages: (coverages as Record<string, unknown>[]).map(toPressCoverage),
  };
    await cacheSet(context.env, cacheKeys.workspace(slug), payload, 15);
    if (slug === 'homigo') {
      const { loadHomigoMcpStatus } = await import('../../../_shared/homigo-product-mcp');
      return json({ ...payload, homigoStatus: await loadHomigoMcpStatus(context.env) });
    }
    return json(payload);
  } catch (e) {
    return failLoad('workspace', e);
  }
};
