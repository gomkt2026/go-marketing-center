import type { Env } from './env';
import { getSql } from './db';
import { handoffApprovedReply } from './reply-handoff';
import { getReplyHandoffSince } from './reply-limits';
import { notifyReplyExpired } from './bot-notify';

const PATROL_INSTR = /Threads 熱門回覆|Threads 海巡/;

/** 長時間未完成的掃描任務，避免擋住新海巡。 */
export async function recoverStuckPatrolTasks(env: Env): Promise<number> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE agent_tasks t
    SET status = 'failed', completed_at = now(), updated_at = now(),
        step = coalesce(t.step, '') || ' [海巡掃描逾時釋放]'
    WHERE t.kind = 'reply' AND t.status IN ('queued', 'claimed', 'in_progress')
      AND (t.instruction LIKE '%Threads 熱門回覆%' OR t.instruction LIKE '%海巡%')
      AND t.updated_at < now() - make_interval(mins => GREATEST(5, LEAST(coalesce((SELECT c.claim_timeout_min FROM brand_agent_connectors c WHERE c.id = t.connector_id), 60), 720)))
    RETURNING t.id
  `;
  return rows.length;
}

/** 已領取但久未回報 → 待確認。 */
export async function expireStuckReplyHandoffs(env: Env): Promise<number> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'pending_confirm',
        handoff_detail = '待確認是否已發送，海巡專員逾時未回報',
        updated_at = now()
    WHERE status = 'sending' AND claimed_at IS NOT NULL
      AND claimed_at < now() - interval '2 hours'
    RETURNING id, brand_id
  ` as Array<{ id: string; brand_id: string }>;
  if (rows.length) {
    const { notifyPublishResult } = await import('./bot-notify');
    for (const row of rows) {
      await notifyPublishResult(env, row.brand_id, {
        id: row.id, ok: false, kind: 'reply', error: '待確認是否已發送',
      }).catch(() => undefined);
    }
  }
  return rows.length;
}

/** 僅上線切點之後核准、48 小時內的自動通知海巡。 */
export async function dispatchDueApprovedReplies(env: Env): Promise<number> {
  const since = await getReplyHandoffSince(env);
  if (!since) return 0;
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, brand_id FROM threads_reply_targets
    WHERE brand_id IN (SELECT id FROM brands WHERE patrol_enabled AND is_active) AND status = 'approved' AND reply_text IS NOT NULL
      AND approved_at IS NOT NULL AND approved_at >= ${since.toISOString()}::timestamptz
      AND approved_at > now() - interval '48 hours'
    ORDER BY approved_at ASC
    LIMIT 15
  ` as Array<{ id: string; brand_id: string }>;
  let n = 0;
  for (const row of rows) {
    const res = await handoffApprovedReply(env, { brandId: row.brand_id, targetId: row.id });
    if (res.status === 'sending') n += 1;
  }
  return n;
}

export async function expireOldApprovedReplies(env: Env): Promise<number> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'expired',
        handoff_detail = '核准後超過 48 小時仍未發送，已過期',
        updated_at = now()
    WHERE status = 'approved' AND approved_at IS NOT NULL
      -- 海巡關閉期間先保留
      AND brand_id IN (SELECT id FROM brands WHERE patrol_enabled)
      AND approved_at < now() - interval '48 hours'
    RETURNING id, brand_id, target_username, target_text, reply_text, target_permalink
  ` as Array<Record<string, string | null>>;
  for (const row of rows) {
    await notifyReplyExpired(env, String(row.brand_id), {
      id: String(row.id),
      replyText: row.reply_text,
      permalink: row.target_permalink,
    }).catch(() => undefined);
  }
  return rows.length;
}

export function isPatrolScanInstruction(instruction: string): boolean {
  return PATROL_INSTR.test(instruction);
}