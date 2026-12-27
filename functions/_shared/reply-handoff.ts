import type { Env } from './env';
import { getSql } from './db';
import { notifyGrokbotWebhook } from './review-flow';
import { getMuseReplyConnector } from './threads-muse-replies';
import { getReplyQuotaState } from './threads-replies';

const LINK = /https?:\/\/|www\./i;
const PROMO = /優惠|折扣|促銷|限時|下單|購買|私訊我|加賴|line\s*id/i;

function taipeiHour(now = Date.now()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', hourCycle: 'h23' }).format(new Date(now)));
}

export function replyTextProblem(text: string): string | null {
  if (LINK.test(text)) return '海巡回覆不能放連結';
  if (PROMO.test(text)) return '海巡回覆不能做促銷';
  return null;
}

async function brandLimits(env: Env, brandId: string) {
  const rows = await getSql(env)`
    SELECT name, slug, coalesce(reply_daily_limit, 5) AS reply_daily_limit
    FROM brands WHERE id = ${brandId}::uuid
  `.catch(async () => getSql(env)`SELECT name, slug, 5 AS reply_daily_limit FROM brands WHERE id = ${brandId}::uuid`);
  return rows[0] as { name: string; slug: string; reply_daily_limit: number };
}

/** 核准、立即發送、重試都走這裡：只通知海巡專員，不由 Go 直接回覆。 */
export async function handoffApprovedReply(
  env: Env,
  params: { brandId: string; targetId: string; userId?: string | null; replyText?: string },
): Promise<{ ok: boolean; error?: string; detail: string; status: string }> {
  const sql = getSql(env);
  const text = params.replyText?.trim() || null;
  if (text) {
    const problem = replyTextProblem(text);
    if (problem) return { ok: false, error: problem, detail: problem, status: 'pending' };
  }
  const rows = await sql`
    SELECT id, status, reply_text, target_permalink, target_username, target_text
    FROM threads_reply_targets
    WHERE id = ${params.targetId}::uuid AND brand_id = ${params.brandId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as {
    id: string; status: string; reply_text: string | null; target_permalink: string | null;
    target_username: string | null; target_text: string | null;
  } | undefined;
  if (!row) return { ok: false, error: '找不到這則回覆', detail: '找不到這則回覆', status: 'pending' };
  if (row.status === 'replied') return { ok: false, error: '這則已經發送過了', detail: '這則已經發送過了', status: 'replied' };
  if (row.status === 'sending') return { ok: true, detail: '已核准，發送中', status: 'sending' };
  if (!['pending', 'approved', 'failed'].includes(row.status)) {
    return { ok: false, error: '這則目前不能發送', detail: '這則目前不能發送', status: row.status };
  }

  const replyText = text || row.reply_text || '';
  const problem = replyTextProblem(replyText);
  if (problem) return { ok: false, error: problem, detail: problem, status: row.status };

  const hour = taipeiHour();
  if (hour < 9 || hour >= 22) {
    await sql`
      UPDATE threads_reply_targets
      SET status = 'approved', reply_text = ${replyText}, reviewed_by_user_id = ${params.userId ?? null}::uuid, updated_at = now()
      WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed')
    `;
    return { ok: true, detail: '已核准，等待發送。海巡回覆只在台北時間 09:00–22:00 進行', status: 'approved' };
  }

  const brand = await brandLimits(env, params.brandId);
  const quota = await getReplyQuotaState(env, params.brandId);
  if (brand.reply_daily_limit > 0 && quota.replied24h >= brand.reply_daily_limit) {
    await sql`
      UPDATE threads_reply_targets
      SET status = 'approved', reply_text = ${replyText}, reviewed_by_user_id = ${params.userId ?? null}::uuid, updated_at = now()
      WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed')
    `;
    return { ok: true, detail: `已核准，但今天已達 ${brand.reply_daily_limit} 則上限，內容先保留`, status: 'approved' };
  }
  const recent = await sql`
    SELECT replied_at FROM threads_reply_targets
    WHERE brand_id = ${params.brandId}::uuid AND status = 'replied' AND replied_at > now() - interval '30 minutes'
    LIMIT 1
  `;
  if (recent.length) {
    await sql`
      UPDATE threads_reply_targets
      SET status = 'approved', reply_text = ${replyText}, reviewed_by_user_id = ${params.userId ?? null}::uuid, updated_at = now()
      WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed')
    `;
    return { ok: true, detail: '已核准，等待發送。同一品牌兩則回覆至少隔 30 分鐘', status: 'approved' };
  }
  if (row.target_username) {
    const sameAuthor = await sql`
      SELECT id FROM threads_reply_targets
      WHERE brand_id = ${params.brandId}::uuid AND status = 'replied'
        AND lower(target_username) = lower(${row.target_username})
        AND replied_at > now() - interval '24 hours' AND id <> ${row.id}::uuid
      LIMIT 1
    `;
    if (sameAuthor.length) {
      return { ok: false, error: '24 小時內已經回覆過這個人', detail: '24 小時內已經回覆過這個人', status: row.status };
    }
  }

  const saved = await sql`
    UPDATE threads_reply_targets
    SET status = 'approved', reply_text = ${replyText}, error_message = NULL,
        reviewed_by_user_id = ${params.userId ?? null}::uuid, updated_at = now()
    WHERE id = ${row.id}::uuid AND status IN ('pending', 'approved', 'failed')
    RETURNING id
  `;
  if (!saved.length) return { ok: false, error: '這則剛剛被更新了', detail: '這則剛剛被更新了', status: row.status };

  const patrol = await getMuseReplyConnector(env, params.brandId);
  if (!patrol?.mcpKeyId) {
    const { notifyPatrolHandoff } = await import('./bot-notify');
    await notifyPatrolHandoff(env, params.brandId, {
      id: row.id, replyText, permalink: row.target_permalink, reason: '這個品牌還沒有海巡專員接手',
    }).catch(() => undefined);
    return { ok: true, detail: '已核准，但這個品牌還沒有海巡專員接手，已通知你。請到連接我的 AI 開啟海巡', status: 'approved' };
  }

  const notified = await notifyGrokbotWebhook(env, params.brandId, {
    event: 'reply_send',
    headline: `${brand.name}｜留言審核`,
    brand: brand.slug,
    brandName: brand.name,
    replyId: row.id,
    permalink: row.target_permalink,
    replyText,
    instruction: `${brand.name}｜留言審核。請用這個品牌的 Threads 帳號回覆這則原文，不要改內容。完成後呼叫 report_threads_reply，帶上 reply_id、回覆連結和時間；失敗就寫原因。同一則只發一次。`,
  });
  if (!notified) {
    const { notifyPatrolHandoff } = await import('./bot-notify');
    await notifyPatrolHandoff(env, params.brandId, {
      id: row.id, replyText, permalink: row.target_permalink, reason: '海巡專員沒有接到通知',
    }).catch(() => undefined);
    return { ok: true, detail: '已核准，但海巡專員沒有接到通知，已通知你', status: 'approved' };
  }
  await sql`
    UPDATE threads_reply_targets SET status = 'sending', updated_at = now()
    WHERE id = ${row.id}::uuid AND status = 'approved'
  `;
  return { ok: true, detail: '已核准，發送中。已通知海巡專員', status: 'sending' };
}

export async function claimReplyForPatrol(env: Env, brandId: string, targetId: string): Promise<boolean> {
  const sql = getSql(env);
  const current = await sql`
    SELECT status FROM threads_reply_targets
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid
    LIMIT 1
  `;
  const status = (current[0] as { status?: string } | undefined)?.status;
  if (status === 'sending') return true;
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'sending', updated_at = now()
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid AND status = 'approved'
    RETURNING id
  `;
  return rows.length > 0;
}

export async function reportPatrolReply(
  env: Env,
  brandId: string,
  params: { targetId: string; ok: boolean; permalink?: string | null; error?: string | null },
): Promise<{ ok: boolean; error?: string }> {
  const sql = getSql(env);
  if (params.ok) {
    const rows = await sql`
      UPDATE threads_reply_targets
      SET status = 'replied', reply_permalink = ${params.permalink ?? null}, replied_at = now(), error_message = NULL, updated_at = now()
      WHERE id = ${params.targetId}::uuid AND brand_id = ${brandId}::uuid AND status IN ('approved', 'sending')
      RETURNING id
    `;
    return rows.length ? { ok: true } : { ok: false, error: '這則不是待發送，或已經記錄過了' };
  }
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'failed', error_message = ${(params.error ?? '發送失敗').slice(0, 500)}, updated_at = now()
    WHERE id = ${params.targetId}::uuid AND brand_id = ${brandId}::uuid AND status IN ('approved', 'sending')
    RETURNING id
  `;
  return rows.length ? { ok: true } : { ok: false, error: '這則不是待發送，或已經記錄過了' };
}
