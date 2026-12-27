import type { Env } from './env';
import { getSql } from './db';

const HOUR = 3600_000;

export function taipeiDay(isoOrMs: string | number = Date.now()): string {
  const t = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  return new Date(t + 8 * HOUR).toISOString().slice(0, 10);
}

export async function getBrandReplyDailyLimit(env: Env, brandId: string): Promise<number> {
  const rows = await getSql(env)`
    SELECT coalesce(reply_daily_limit, 5) AS lim FROM brands WHERE id = ${brandId}::uuid
  `;
  return Math.max(0, Number((rows[0] as { lim?: number } | undefined)?.lim ?? 5));
}

/** 台北曆日內已回覆則數。limit 為 0 表示停止回覆。 */
export async function getReplyQuotaToday(env: Env, brandId: string): Promise<{ repliedToday: number; limit: number }> {
  const limit = await getBrandReplyDailyLimit(env, brandId);
  const day = taipeiDay();
  const from = `${day}T00:00:00+08:00`;
  const to = new Date(Date.parse(from) + 24 * HOUR).toISOString();
  const rows = await getSql(env)`
    SELECT count(*)::int AS n FROM threads_reply_targets
    WHERE brand_id = ${brandId}::uuid AND status = 'replied'
      AND replied_at >= ${from}::timestamptz AND replied_at < ${to}::timestamptz
  `;
  return { repliedToday: Number((rows[0] as { n?: number } | undefined)?.n ?? 0), limit };
}

export async function getReplyHandoffSince(env: Env): Promise<Date | null> {
  const rows = await getSql(env)`
    SELECT value FROM system_settings WHERE key = 'reply_handoff_since' LIMIT 1
  `.catch(() => []);
  const raw = (rows[0] as { value?: string } | undefined)?.value;
  if (!raw) return null;
  const d = Date.parse(raw);
  return Number.isFinite(d) ? new Date(d) : null;
}

export async function threadsUsernameForBrand(env: Env, brandId: string): Promise<string | null> {
  const rows = await getSql(env)`
    SELECT account_name FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform = 'threads' AND is_primary
    LIMIT 1
  `.catch(() => getSql(env)`
    SELECT account_name FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform = 'threads'
    LIMIT 1
  `);
  return ((rows[0] as { account_name?: string } | undefined)?.account_name ?? null) || null;
}