import type { Env } from './env';
import { getSql } from './db';

const HOUR = 3600_000;

function taipeiDay(iso: string) {
  return new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 10);
}

/** 同一篇發多個平台算一篇。超過當天上限或兩篇不到 2 小時，回原因。 */
export async function postLimitIssue(env: Env, brandId: string, at: string, exceptPendingId?: string): Promise<string | null> {
  const sql = getSql(env);
  const limits = await sql`
    SELECT coalesce(daily_post_cap, 2) AS daily_post_cap FROM brands WHERE id = ${brandId}::uuid
  `.catch(() => null);
  if (!limits?.length) return '無法讀取品牌發文上限，已停止排程。請稍後再試或聯絡管理員';
  const cap = Math.max(1, Math.min(5, Number((limits[0] as { daily_post_cap?: number })?.daily_post_cap ?? 2)));
  const day = taipeiDay(at);
  const from = `${day}T00:00:00+08:00`;
  const to = new Date(Date.parse(from) + 24 * HOUR).toISOString();
  const approved = await sql`
    SELECT id::text AS id, scheduled_at FROM pending_confirmations
    WHERE brand_id = ${brandId}::uuid AND kind = 'post' AND status = 'approved'
      AND scheduled_at >= ${from}::timestamptz AND scheduled_at < ${to}::timestamptz
      AND (${exceptPendingId ?? null}::uuid IS NULL OR id <> ${exceptPendingId ?? null}::uuid)
  `.catch(() => null);
  if (!approved) return '無法讀取今日已核准篇數，已停止排程。請稍後再試';
  const queued = await sql`
    SELECT DISTINCT ON (coalesce(pending_id::text, id::text)) coalesce(pending_id::text, id::text) AS id, scheduled_at
    FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid AND status IN ('queued', 'pushed_to_buffer', 'published')
      AND scheduled_at >= ${from}::timestamptz AND scheduled_at < ${to}::timestamptz
      AND (${exceptPendingId ?? null}::uuid IS NULL OR pending_id IS DISTINCT FROM ${exceptPendingId ?? null}::uuid)
    ORDER BY coalesce(pending_id::text, id::text), scheduled_at
  `.catch(() => null);
  if (!queued) return '無法讀取 Buffer 佇列狀態，已停止排程。請稍後再試';
  const seen = new Set((approved as Array<{ id: string }>).map((row) => row.id));
  const times = [
    ...(approved as Array<{ scheduled_at: string }>),
    ...(queued as Array<{ id: string; scheduled_at: string }>).filter((row) => !seen.has(row.id)),
  ].map((row) => Date.parse(String(row.scheduled_at)));
  if (times.length >= cap) return `這天已經有 ${times.length} 篇，這個品牌每天最多 ${cap} 篇。內容先保留，請改時間或略過`;
  const when = Date.parse(at);
  if (times.some((time) => Math.abs(time - when) < 2 * HOUR)) return '同一品牌兩篇內容至少要隔 2 小時。內容先保留，請改時間或略過';
  return null;
}
