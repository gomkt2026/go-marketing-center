import type { Env } from './env';
import { getSql } from './db';
import { ensureBufferSchema } from './buffer-schema';
import { rowsToCamel } from './case';

export type PublishMethod = 'go' | 'buffer' | 'agent' | 'manual' | 'website';

export interface PublishLogQuery {
  brandIds: string[];
  /** 不給就不限時間 */
  from?: string | null;
  to?: string | null;
  search?: string | null;
  method?: string | null;
  platform?: string | null;
  status?: string | null;
  /** 行程表由早到晚，發布紀錄由新到舊 */
  order: 'asc' | 'desc';
  /** 沒指定狀態時要不要列出已取消的 */
  includeCancelled?: boolean;
  limit: number;
  offset?: number;
}

/**
 * 行程表和發布紀錄共用。Go 的排程單和 Buffer 佇列合成同一種格式；
 * 同一篇在同一平台只留一筆：已發布優先，其次發送中、已排程、失敗、已取消。
 * 官網文章會重複更新和下架，所以看最後一次動作。
 */
export async function listPublishEntries(env: Env, q: PublishLogQuery) {
  if (!q.brandIds.length) return { items: [], total: 0 };
  await ensureBufferSchema(env);
  const search = q.search?.trim() ? `%${q.search.trim().replace(/[\\%_]/g, '\\$&')}%` : null;
  const rows = await getSql(env)`
    WITH entries AS (
      SELECT pj.id, 'job' AS source, c.brand_id, c.id AS content_id, pj.platform::text AS platform,
             CASE pj.status::text WHEN 'queued' THEN 'scheduled' ELSE pj.status::text END AS status,
             pj.scheduled_at, pj.published_at, pj.created_at,
             c.title, v.body, v.hashtags,
             coalesce(c.generation_prompt_meta->>'pendingId', c.id::text) AS post_key,
             CASE
               WHEN pj.provider <> 'go_direct' THEN 'agent'
               WHEN pj.published_by IS NOT NULL AND EXISTS (
                 SELECT 1 FROM publishing_logs l
                 WHERE l.publishing_job_id = pj.id AND l.detail LIKE '手動發布%'
               ) THEN 'manual'
               WHEN pj.platform::text = 'website' THEN 'website'
               WHEN b.publish_channel = 'buffer' AND pj.status::text IN ('queued', 'scheduled')
                 AND pj.platform::text IN ('facebook', 'instagram', 'threads') THEN 'buffer'
               ELSE 'go'
             END AS method,
             pj.provider AS agent, pj.published_by,
             coalesce(pj.external_url, CASE WHEN pj.external_post_id LIKE 'http%' THEN pj.external_post_id END) AS url,
             pj.provider_error AS problem,
             pj.content_version_id, NULL::jsonb AS media
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      JOIN brands b ON b.id = c.brand_id
      LEFT JOIN content_versions v ON v.id = pj.content_version_id
      WHERE c.brand_id = ANY(${q.brandIds}::uuid[])
      UNION ALL
      SELECT bq.id, 'buffer', bq.brand_id, bq.content_id, bq.platform,
             CASE
               WHEN bq.status = 'pushed_to_buffer' AND bq.scheduled_at <= now() THEN 'publishing'
               WHEN bq.status IN ('queued', 'pushed_to_buffer') THEN 'scheduled'
               ELSE bq.status
             END,
             bq.scheduled_at, bq.published_at, bq.created_at,
             coalesce(c.title, p.title, split_part(bq.body, E'\n', 1)),
             coalesce(v.body, bq.body), CASE WHEN v.id IS NULL THEN '[]'::jsonb ELSE v.hashtags END,
             coalesce(c.generation_prompt_meta->>'pendingId', bq.content_id::text, bq.pending_id::text, bq.id::text),
             'buffer', NULL, NULL::uuid, NULL, bq.last_error, NULL::uuid, bq.media
      FROM buffer_publish_queue bq
      LEFT JOIN contents c ON c.id = bq.content_id
      LEFT JOIN pending_confirmations p ON p.id = bq.pending_id
      LEFT JOIN LATERAL (
        SELECT id, body, hashtags FROM content_versions
        WHERE content_id = bq.content_id ORDER BY version_number DESC LIMIT 1
      ) v ON true
      WHERE bq.brand_id = ANY(${q.brandIds}::uuid[])
    ), ranked AS (
      SELECT *, coalesce(published_at, scheduled_at, created_at) AS at,
             row_number() OVER (
               PARTITION BY post_key, platform
               ORDER BY CASE
                 WHEN platform = 'website' THEN 0
                 WHEN status = 'published' THEN 0
                 WHEN status IN ('publishing', 'pending_reconcile') THEN 1
                 WHEN status = 'scheduled' THEN 2
                 WHEN status = 'failed' THEN 3
                 ELSE 4
               END, coalesce(published_at, scheduled_at, created_at) DESC, created_at DESC
             ) AS rn
      FROM entries
    ), picked AS (
      SELECT *, count(*) OVER ()::int AS total FROM ranked
      WHERE rn = 1
        AND (${q.from ?? null}::timestamptz IS NULL OR at >= ${q.from ?? null}::timestamptz)
        AND (${q.to ?? null}::timestamptz IS NULL OR at < ${q.to ?? null}::timestamptz)
        AND (${q.method ?? null}::text IS NULL OR method = ${q.method ?? null}::text)
        AND (${q.platform ?? null}::text IS NULL OR platform = ${q.platform ?? null}::text)
        AND CASE WHEN ${q.status ?? null}::text IS NULL
              THEN status <> 'cancelled' OR ${q.includeCancelled ?? false}::boolean
              ELSE status = ${q.status ?? null}::text END
        AND (${search}::text IS NULL OR title ILIKE ${search}::text OR body ILIKE ${search}::text)
      ORDER BY CASE WHEN ${q.order}::text = 'asc' THEN at END ASC, at DESC, id
      LIMIT ${q.limit}::int OFFSET ${q.offset ?? 0}::int
    )
    SELECT x.id, x.source, x.content_id, x.platform, x.status, x.method, x.agent, x.at,
           x.scheduled_at, x.published_at, x.created_at, x.title, x.body, x.hashtags, x.total,
           b.slug AS brand_slug, b.name AS brand_name, u.display_name AS published_by_name,
           CASE WHEN x.platform = 'threads' THEN c.generation_prompt_meta->>'replyBody' END AS reply_body,
           c.generation_prompt_meta->>'source' AS gen_source,
           coalesce(x.url, substring(done.detail from 'https?://[^[:space:]]+')) AS url,
           CASE WHEN x.source = 'job' AND x.status = 'failed' THEN coalesce(bad.detail, x.problem) ELSE x.problem END AS problem,
           coalesce(a.file_url, x.media->0->>'url') AS media_url,
           coalesce(a.asset_type::text, x.media->0->>'kind', 'image') AS media_kind
    FROM picked x
    JOIN brands b ON b.id = x.brand_id
    LEFT JOIN contents c ON c.id = x.content_id
    LEFT JOIN users u ON u.id = x.published_by
    LEFT JOIN LATERAL (
      SELECT file_url, asset_type FROM content_assets
      WHERE content_version_id = x.content_version_id AND asset_type::text IN ('image', 'video') AND file_url IS NOT NULL
      ORDER BY (metadata->>'position')::int NULLS LAST, (asset_type::text = 'video') DESC, created_at LIMIT 1
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT detail FROM publishing_logs
      WHERE publishing_job_id = x.id AND event::text = 'published' ORDER BY created_at DESC LIMIT 1
    ) done ON x.source = 'job' AND x.status = 'published'
    LEFT JOIN LATERAL (
      SELECT detail FROM publishing_logs
      WHERE publishing_job_id = x.id AND event::text = 'failed' ORDER BY created_at DESC LIMIT 1
    ) bad ON x.source = 'job' AND x.status = 'failed'
    ORDER BY CASE WHEN ${q.order}::text = 'asc' THEN x.at END ASC, x.at DESC, x.id
  ` as Array<Record<string, unknown>>;
  return {
    total: Number(rows[0]?.total ?? 0),
    items: rowsToCamel(rows.map(({ total: _total, ...row }) => row)),
  };
}
