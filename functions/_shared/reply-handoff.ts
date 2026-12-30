import type { Env } from './env';
import { getSql } from './db';
import { notifyPatrolHandoff, notifyPatrolReplySend } from './bot-notify';
import { getReplyHandoffSince, threadsUsernameForBrand } from './reply-limits';
import { reReviewReplyText, revisionTripleMismatch, type ReplyRowVersions } from './reply-revision';
import { evaluateReplyHandoffGuards, postAgeExpired } from './reply-send-guards';

const LINK = /https?:\/\/|www\./i;
const PROMO = /優惠|折扣|促銷|限時|下單|購買|私訊我|加賴|line\s*id/i;

export function replyTextProblem(text: string): string | null {
  if (LINK.test(text)) return '海巡回覆不能放連結';
  if (PROMO.test(text)) return '海巡回覆不能做促銷';
  return null;
}

async function brandMeta(env: Env, brandId: string) {
  const rows = await getSql(env)`
    SELECT name, slug, coalesce(reply_daily_limit, 5) AS reply_daily_limit
    FROM brands WHERE id = ${brandId}::uuid
  `;
  return rows[0] as { name: string; slug: string; reply_daily_limit: number };
}

function waitDetail(reason: string) {
  return reason;
}

/** 核准、立即發送、重試都走這裡：只通知海巡專員，不由 Go 直接回覆。 */
export async function handoffApprovedReply(
  env: Env,
  params: { brandId: string; targetId: string; userId?: string | null; replyText?: string; confirmRetry?: boolean },
): Promise<{ ok: boolean; error?: string; detail: string; status: string }> {
  const sql = getSql(env);
  const text = params.replyText?.trim() || null;
  if (text) {
    const problem = replyTextProblem(text);
    if (problem) return { ok: false, error: problem, detail: problem, status: 'pending' };
  }
  const rows = await sql`
    SELECT id, status, reply_text, target_permalink, target_username, target_text, revision,
           approved_at, approved_revision, patrol_notified_revision,
           claimed_at, created_at, target_timestamp
    FROM threads_reply_targets
    WHERE id = ${params.targetId}::uuid AND brand_id = ${params.brandId}::uuid
    LIMIT 1
  `;
  let row = rows[0] as ReplyRowVersions & {
    approved_at: string | null; claimed_at: string | null; created_at: string; target_timestamp: string | null;
  } | undefined;
  if (!row) return { ok: false, error: '找不到這則回覆', detail: '找不到這則回覆', status: 'pending' };
  if (row.status === 'replied') return { ok: false, error: '這則已經發送過了', detail: '這則已經發送過了', status: 'replied' };
  if (row.status === 'expired') return { ok: false, error: '這則已過期', detail: '這則已過期，請重新核准', status: 'expired' };
  if (row.status === 'pending_confirm' && !params.confirmRetry) {
    return { ok: false, error: '待確認是否已發送', detail: '待確認是否已發送；若確認未發送請按重試', status: row.status };
  }
  if (params.confirmRetry && (row.status === 'pending_confirm' || row.status === 'failed')) {
    await sql`
      UPDATE threads_reply_targets
      SET status = 'approved', claimed_at = NULL, claimed_by_key_id = NULL,
          handoff_detail = '已確認重試，準備再次通知海巡', updated_at = now()
      WHERE id = ${row.id}::uuid AND brand_id = ${params.brandId}::uuid
    `;
    row = { ...row, status: 'approved', claimed_at: null };
  }
  if (row.status === 'sending' && row.claimed_at && !params.confirmRetry) {
    return { ok: true, detail: '已核准，發送中', status: 'sending' };
  }
  if (row.status === 'sending' && row.patrol_notified_revision != null
    && Number(row.patrol_notified_revision) === Number(row.revision)
    && !params.confirmRetry) {
    return { ok: true, detail: '已核准，發送中。海巡可領取', status: 'sending' };
  }

  const replyText = text || row.reply_text || '';
  const problem = replyTextProblem(replyText);
  if (problem) return { ok: false, error: problem, detail: problem, status: row.status };

  const textChanged = Boolean(text && text !== (row.reply_text ?? '').trim());
  if (textChanged) {
    const allowApproveEdit = row.status === 'pending' && params.userId;
    if (!allowApproveEdit) {
      const r = await reReviewReplyText(env, params.brandId, params.targetId, replyText);
      if (!r.ok) return { ok: false, error: r.error, detail: r.error ?? '無法更新', status: row.status };
      return { ok: true, detail: '回覆內容已更新，已重新送審', status: 'pending' };
    }
  }

  if (!['pending', 'approved', 'failed', 'sending'].includes(row.status)) {
    return { ok: false, error: '這則目前不能發送', detail: '這則目前不能發送', status: row.status };
  }

  const since = await getReplyHandoffSince(env);
  if (since && row.approved_at && Date.parse(row.approved_at) < since.getTime() && params.userId === undefined) {
    return { ok: false, error: '舊稿不自動通知', detail: '這是上線前的核准，請在 Go 再按一次才會通知海巡', status: 'approved' };
  }

  if (postAgeExpired(row.target_timestamp, row.created_at)) {
    await sql`
      UPDATE threads_reply_targets SET status = 'expired', handoff_detail = '原文已超過 7 天', updated_at = now()
      WHERE id = ${row.id}::uuid
    `;
    return { ok: false, error: '原文已過期', detail: '原文已超過 7 天，無法發送', status: 'expired' };
  }

  const guard = await evaluateReplyHandoffGuards(env, params.brandId, {
    id: row.id,
    target_username: row.target_username,
    target_timestamp: row.target_timestamp,
    created_at: row.created_at,
  });
  if (guard) {
    if (guard.includes('09:00') || guard.includes('30 分鐘') || guard.includes('上限')) {
      const d = waitDetail(`已核准，等待發送。${guard}`);
      await sql`
        UPDATE threads_reply_targets
        SET status = 'approved', reply_text = ${replyText},
            reviewed_by_user_id = coalesce(${params.userId ?? null}::uuid, reviewed_by_user_id),
            approved_at = coalesce(approved_at, now()),
            approved_revision = coalesce(approved_revision, revision),
            handoff_detail = ${d}, updated_at = now()
        WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed', 'sending')
      `;
      return { ok: true, detail: d, status: 'approved' };
    }
    if (guard.includes('暫停') || guard.includes('停止海巡') || guard.includes('海巡已關閉')) {
      const d = guard;
      await sql`UPDATE threads_reply_targets SET status = 'approved', handoff_detail = ${d}, updated_at = now() WHERE id = ${row.id}::uuid`;
      return { ok: true, detail: d, status: 'approved' };
    }
    return { ok: false, error: guard, detail: guard, status: row.status };
  }

  const saved = await sql`
    UPDATE threads_reply_targets
    SET status = 'approved', reply_text = ${replyText}, error_message = NULL,
        revision = CASE WHEN ${textChanged} AND status = 'pending' THEN revision + 1 ELSE revision END,
        reviewed_by_user_id = coalesce(${params.userId ?? null}::uuid, reviewed_by_user_id),
        approved_at = coalesce(approved_at, now()),
        approved_revision = CASE WHEN ${textChanged} AND status = 'pending' THEN revision + 1 ELSE revision END,
        updated_at = now()
    WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed', 'sending')
    RETURNING revision, approved_at, approved_revision
  `;
  if (!saved.length) return { ok: false, error: '這則剛剛被更新了', detail: '這則剛剛被更新了', status: row.status };
  const savedRow = saved[0] as { revision?: number; approved_at: string | null; approved_revision: number | null };
  const revision = Number(savedRow.revision ?? row.revision ?? 1);
  const approvedAt = savedRow.approved_at;
  const approvedRevision = Number(savedRow.approved_revision ?? revision);

  const patrolBot = await brandPatrolBotConfigured(env, params.brandId);
  if (!patrolBot) {
    await notifyPatrolHandoff(env, params.brandId, {
      id: row.id, replyText, permalink: row.target_permalink, reason: '尚未設定海巡專員通知',
    }).catch(() => undefined);
    const d = '已核准，但尚未設定海巡專員通知，已通知審核秘書';
    await sql`UPDATE threads_reply_targets SET handoff_detail = ${d} WHERE id = ${row.id}::uuid`;
    return { ok: true, detail: d, status: 'approved' };
  }

  const clearClaim = Boolean(params.confirmRetry);
  const primed = await sql`
    UPDATE threads_reply_targets
    SET status = 'sending',
        approved_revision = ${approvedRevision},
        patrol_notified_revision = ${revision},
        claimed_at = CASE WHEN ${clearClaim} THEN NULL ELSE claimed_at END,
        claimed_by_key_id = CASE WHEN ${clearClaim} THEN NULL ELSE claimed_by_key_id END,
        handoff_detail = '正在通知海巡專員',
        updated_at = now()
    WHERE id = ${row.id}::uuid AND brand_id = ${params.brandId}::uuid
      AND revision = ${revision} AND approved_revision = ${approvedRevision}
      AND (${clearClaim} OR claimed_at IS NULL)
    RETURNING id
  `;
  if (!primed.length) {
    return { ok: false, error: '版本已變更或仍被領取中', detail: '內容版本已變更，或海巡已領取。若要重試請先確認未發送', status: row.status };
  }

  const notified = await notifyPatrolReplySend(env, params.brandId, {
    id: row.id, replyText, permalink: row.target_permalink, revision, approvedAt,
    forceNew: Boolean(params.confirmRetry),
  });
  if (!notified) {
    await sql`
      UPDATE threads_reply_targets
      SET status = 'approved', patrol_notified_revision = NULL, handoff_detail = '海巡專員通知傳送失敗，可稍後重試'
      WHERE id = ${row.id}::uuid AND claimed_at IS NULL
    `;
    await notifyPatrolHandoff(env, params.brandId, {
      id: row.id, replyText, permalink: row.target_permalink, reason: '海巡專員通知傳送失敗',
    }).catch(() => undefined);
    return { ok: true, detail: '已核准，但海巡專員沒有接到通知，已通知審核秘書', status: 'approved' };
  }

  await sql`
    UPDATE threads_reply_targets
    SET handoff_detail = '已通知海巡專員',
        updated_at = now()
    WHERE id = ${row.id}::uuid
  `;
  return { ok: true, detail: '已核准，發送中。已通知海巡專員', status: 'sending' };
}

async function brandPatrolBotConfigured(env: Env, brandId: string): Promise<boolean> {
  const { brandPatrolBot } = await import('./bot-notify');
  return Boolean(await brandPatrolBot(env, brandId));
}

export async function claimReplyForPatrol(
  env: Env,
  brandId: string,
  targetId: string,
  keyId?: string | null,
  notifyRevision?: number | null,
): Promise<{ ok: boolean; error?: string }> {
  const sql = getSql(env);
  if (notifyRevision == null || !Number.isInteger(notifyRevision) || notifyRevision < 1) {
    return { ok: false, error: '請帶海巡通知上的 revision（內容版本）' };
  }
  const cur = await sql`
    SELECT id, status, claimed_at, revision, approved_revision, patrol_notified_revision,
           reply_text, target_username, target_text, target_permalink, target_timestamp, created_at
    FROM threads_reply_targets
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid LIMIT 1
  `;
  const row = cur[0] as ReplyRowVersions & { target_timestamp: string | null; created_at: string } | undefined;
  if (!row) return { ok: false, error: '找不到這則回覆' };
  if (row.status === 'replied') return { ok: false, error: '這則已經發送過了' };
  if (row.claimed_at) return { ok: false, error: '這則已經被領取過了' };
  if (row.status !== 'sending') return { ok: false, error: '這則還沒進入發送中，請等 Go 通知海巡專員' };
  const mismatch = revisionTripleMismatch(row, notifyRevision);
  if (mismatch) return { ok: false, error: mismatch };
  const guard = await evaluateReplyHandoffGuards(env, brandId, {
    id: row.id,
    target_username: row.target_username,
    target_timestamp: row.target_timestamp,
    created_at: row.created_at,
  });
  if (guard) return { ok: false, error: guard };

  const claimed = await sql`
    UPDATE threads_reply_targets
    SET claimed_at = now(), claimed_by_key_id = ${keyId ?? null}::uuid, updated_at = now()
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid
      AND status = 'sending' AND claimed_at IS NULL
      AND revision = ${notifyRevision}
      AND approved_revision = ${notifyRevision}
      AND patrol_notified_revision = ${notifyRevision}
    RETURNING id
  `;
  return claimed.length ? { ok: true } : { ok: false, error: '這則剛剛被其他人領取或版本已變更' };
}

function normalizeThreadsUsername(value: string | null | undefined): string {
  return String(value ?? '').trim().replace(/^@/, '').toLowerCase();
}

export async function reportPatrolReply(
  env: Env,
  brandId: string,
  params: { targetId: string; ok: boolean; permalink?: string | null; error?: string | null; threadsUsername?: string | null },
): Promise<{ ok: boolean; error?: string; mismatch?: boolean }> {
  const sql = getSql(env);
  await sql`ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS reported_threads_username TEXT`.catch(() => undefined);
  await sql`ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS account_mismatch BOOLEAN NOT NULL DEFAULT false`.catch(() => undefined);
  if (params.ok) {
    const reported = normalizeThreadsUsername(params.threadsUsername);
    if (!reported) return { ok: false, error: '回報成功時請帶實際發送的 threads_username' };
    const expected = normalizeThreadsUsername(await threadsUsernameForBrand(env, brandId));
    const mismatch = Boolean(expected) && reported !== expected;
    const { notifyPublishResult } = await import('./bot-notify');
    if (mismatch) {
      const rows = await sql`
        UPDATE threads_reply_targets
        SET status = 'failed', reply_permalink = ${params.permalink ?? null},
            reported_threads_username = ${params.threadsUsername ?? null}, account_mismatch = true,
            error_message = ${`用錯 Threads 帳號：實際 @${reported}，品牌綁定 @${expected}。請立刻檢查是否需刪除誤發回覆。`},
            handoff_detail = '帳號不符，未計入正常完成', updated_at = now()
        WHERE id = ${params.targetId}::uuid AND brand_id = ${brandId}::uuid
          AND status IN ('approved', 'sending', 'pending_confirm')
        RETURNING id
      `;
      if (rows.length) {
        await notifyPublishResult(env, brandId, {
          id: params.targetId, ok: false, kind: 'reply',
          error: `用錯 Threads 帳號：實際 @${reported}，應為 @${expected}。請立刻檢查是否需刪除誤發回覆。`,
        }).catch(() => undefined);
      }
      return rows.length ? { ok: true, mismatch: true } : { ok: false, error: '這則不是待發送，或已經記錄過了' };
    }
    const rows = await sql`
      UPDATE threads_reply_targets
      SET status = 'replied', reply_permalink = ${params.permalink ?? null}, replied_at = now(), error_message = NULL,
          reported_threads_username = ${params.threadsUsername ?? null}, account_mismatch = false,
          handoff_detail = '已發送', updated_at = now()
      WHERE id = ${params.targetId}::uuid AND brand_id = ${brandId}::uuid
        AND status IN ('approved', 'sending', 'pending_confirm')
      RETURNING id
    `;
    if (rows.length) {
      await notifyPublishResult(env, brandId, {
        id: params.targetId, ok: true, kind: 'reply', permalink: params.permalink ?? null,
      }).catch(() => undefined);
    }
    return rows.length ? { ok: true } : { ok: false, error: '這則不是待發送，或已經記錄過了' };
  }
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'failed', error_message = ${(params.error ?? '發送失敗').slice(0, 500)},
        handoff_detail = ${(params.error ?? '發送失敗').slice(0, 200)}, updated_at = now()
    WHERE id = ${params.targetId}::uuid AND brand_id = ${brandId}::uuid AND status IN ('approved', 'sending', 'pending_confirm')
    RETURNING id
  `;
  if (rows.length) {
    const { notifyPublishResult } = await import('./bot-notify');
    await notifyPublishResult(env, brandId, {
      id: params.targetId, ok: false, kind: 'reply', error: params.error ?? null,
    }).catch(() => undefined);
  }
  return rows.length ? { ok: true } : { ok: false, error: '這則不是待發送，或已經記錄過了' };
}

export { threadsUsernameForBrand };