import type { Env } from './env';
import { getSql } from './db';
import { getBrandReplyDailyLimit, taipeiDay } from './reply-limits';

const HOUR_MS = 3600_000;
const POST_MAX_AGE_MS = 7 * 24 * HOUR_MS;

export function taipeiHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', hourCycle: 'h23' }).format(new Date(now)));
}

export function postAgeExpired(targetTimestamp: string | null | undefined, createdAt: string): boolean {
  const base = targetTimestamp ? Date.parse(targetTimestamp) : Date.parse(createdAt);
  return !Number.isFinite(base) || Date.now() - base > POST_MAX_AGE_MS;
}

/** 每日上限：已回覆 + 發送中／待確認（已交接未回報）都算。 */
export async function replyDailyQuotaBlocked(
  env: Env,
  brandId: string,
  excludeTargetId?: string,
): Promise<string | null> {
  const limit = await getBrandReplyDailyLimit(env, brandId);
  if (limit === 0) return '這個品牌已停止海巡回覆';
  const day = taipeiDay();
  const from = `${day}T00:00:00+08:00`;
  const to = new Date(Date.parse(from) + 24 * HOUR_MS).toISOString();
  const sql = getSql(env);
  const rows = await sql`
    SELECT count(*)::int AS n FROM threads_reply_targets
    WHERE brand_id = ${brandId}::uuid
      AND (${excludeTargetId ?? null}::uuid IS NULL OR id <> ${excludeTargetId ?? null}::uuid)
      AND (
        (status = 'replied' AND replied_at >= ${from}::timestamptz AND replied_at < ${to}::timestamptz)
        OR (status IN ('sending', 'pending_confirm') AND coalesce(claimed_at, approved_at, updated_at) >= ${from}::timestamptz
            AND coalesce(claimed_at, approved_at, updated_at) < ${to}::timestamptz)
      )
  `;
  const used = Number((rows[0] as { n?: number } | undefined)?.n ?? 0);
  if (used >= limit) return `今天已達 ${limit} 則上限（含發送中）`;
  return null;
}

/** 30 分鐘間隔：含已回覆與已領取／已通知未回報。 */
export async function replyIntervalBlocked(
  env: Env,
  brandId: string,
  excludeTargetId?: string,
): Promise<string | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT 1 FROM threads_reply_targets
    WHERE brand_id = ${brandId}::uuid
      AND (${excludeTargetId ?? null}::uuid IS NULL OR id <> ${excludeTargetId ?? null}::uuid)
      AND (
        (status = 'replied' AND replied_at > now() - interval '30 minutes')
        OR (status IN ('sending', 'pending_confirm')
            AND coalesce(claimed_at, updated_at) > now() - interval '30 minutes'
            AND patrol_notified_revision IS NOT NULL)
      )
    LIMIT 1
  `;
  return rows.length ? '同一品牌兩則回覆至少隔 30 分鐘（含發送中）' : null;
}

/** 海巡設定頁：今日已用、上限、下一則可發時間。 */
export async function patrolSendWindow(env: Env, brandId: string): Promise<{
  usedToday: number; dailyLimit: number; nextAt: string | null; hint: string;
}> {
  const limit = await getBrandReplyDailyLimit(env, brandId);
  const day = taipeiDay();
  const from = `${day}T00:00:00+08:00`;
  const to = new Date(Date.parse(from) + 24 * HOUR_MS).toISOString();
  const sql = getSql(env);
  const usedRows = await sql`
    SELECT count(*)::int AS n FROM threads_reply_targets
    WHERE brand_id = ${brandId}::uuid
      AND (
        (status = 'replied' AND replied_at >= ${from}::timestamptz AND replied_at < ${to}::timestamptz)
        OR (status IN ('sending', 'pending_confirm') AND coalesce(claimed_at, approved_at, updated_at) >= ${from}::timestamptz
            AND coalesce(claimed_at, approved_at, updated_at) < ${to}::timestamptz)
      )
  `;
  const usedToday = Number((usedRows[0] as { n?: number } | undefined)?.n ?? 0);
  const lastRows = await sql`
    SELECT max(ts) AS last_at FROM (
      SELECT replied_at AS ts FROM threads_reply_targets
      WHERE brand_id = ${brandId}::uuid AND status = 'replied' AND replied_at > now() - interval '30 minutes'
      UNION ALL
      SELECT coalesce(claimed_at, updated_at) FROM threads_reply_targets
      WHERE brand_id = ${brandId}::uuid AND status IN ('sending', 'pending_confirm')
        AND coalesce(claimed_at, updated_at) > now() - interval '30 minutes'
        AND patrol_notified_revision IS NOT NULL
    ) t
  `;
  const lastAt = (lastRows[0] as { last_at?: string | null } | undefined)?.last_at ?? null;
  const hour = taipeiHour();
  let next = Date.now();
  if (hour < 9) next = Date.parse(`${day}T09:00:00+08:00`);
  else if (hour >= 22) next = Date.parse(`${day}T09:00:00+08:00`) + 24 * HOUR_MS;
  if (lastAt) next = Math.max(next, Date.parse(lastAt) + 30 * 60_000);
  if (limit === 0) return { usedToday, dailyLimit: 0, nextAt: null, hint: '這個品牌已停止海巡回覆' };
  if (usedToday >= limit) {
    const tomorrow = new Date(Date.parse(`${day}T09:00:00+08:00`) + 24 * HOUR_MS).toISOString();
    return { usedToday, dailyLimit: limit, nextAt: tomorrow, hint: `今天已達 ${limit} 則上限` };
  }
  const nextAt = new Date(next).toISOString();
  const wait = next > Date.now() + 30_000;
  return {
    usedToday, dailyLimit: limit, nextAt,
    hint: wait ? '下一則還要等發送時段或 30 分鐘間隔' : '現在可以發下一則',
  };
}

export async function evaluateReplyHandoffGuards(
  env: Env,
  brandId: string,
  row: {
    id: string;
    target_username: string | null;
    target_timestamp: string | null;
    created_at: string;
  },
): Promise<string | null> {
  const paused = await getSql(env)`
    SELECT 1 FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform = 'threads' AND paused LIMIT 1
  `;
  if (paused.length) return 'Threads 帳號已暫停';
  const { brandPatrolEnabled, PATROL_OFF } = await import('./threads-muse-replies');
  // 已核准的先保留，重新開啟後仍會核對版本才發
  if (!(await brandPatrolEnabled(env, brandId))) return `${PATROL_OFF}，回覆先保留，不會發送`;

  const hour = taipeiHour();
  if (hour < 9 || hour >= 22) return '海巡回覆只在台北時間 09:00–22:00 進行';

  if (postAgeExpired(row.target_timestamp, row.created_at)) return '原文已超過 7 天';

  const daily = await replyDailyQuotaBlocked(env, brandId, row.id);
  if (daily) return daily;

  const interval = await replyIntervalBlocked(env, brandId, row.id);
  if (interval) return interval;

  if (row.target_username) {
    const sameAuthor = await getSql(env)`
      SELECT id FROM threads_reply_targets
      WHERE brand_id = ${brandId}::uuid AND status = 'replied'
        AND lower(target_username) = lower(${row.target_username})
        AND replied_at > now() - interval '24 hours' AND id <> ${row.id}::uuid
      LIMIT 1
    `;
    if (sameAuthor.length) return '24 小時內已經回覆過這個人';
  }
  return null;
}
