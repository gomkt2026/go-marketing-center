import type { Env } from './env';
import { getSql } from './db';

export type ReplyRowVersions = {
  id: string;
  status: string;
  reply_text: string | null;
  revision: number;
  approved_revision: number | null;
  patrol_notified_revision: number | null;
  claimed_at?: string | null;
  target_username: string | null;
  target_text: string | null;
  target_permalink: string | null;
};

/** 修改回覆文案 → 版本 +1、回到待審、清除核准與海巡交接欄位。 */
export async function reReviewReplyText(
  env: Env,
  brandId: string,
  targetId: string,
  newText: string,
): Promise<{ ok: boolean; revision?: number; error?: string }> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE threads_reply_targets
    SET reply_text = ${newText},
        revision = revision + 1,
        status = 'pending',
        approved_at = NULL,
        approved_revision = NULL,
        patrol_notified_revision = NULL,
        claimed_at = NULL,
        claimed_by_key_id = NULL,
        handoff_detail = '回覆內容已修改，已重新送審',
        updated_at = now()
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid
      AND status NOT IN ('replied', 'skipped')
    RETURNING revision, target_username, target_text, target_permalink
  `;
  const row = rows[0] as { revision: number; target_username: string | null; target_text: string | null; target_permalink: string | null } | undefined;
  if (!row) return { ok: false, error: '這則不能修改或找不到' };
  const { notifyReplyReview } = await import('./bot-notify');
  await notifyReplyReview(env, brandId, {
    id: targetId,
    username: row.target_username,
    text: row.target_text,
    replyText: newText,
    permalink: row.target_permalink,
    revision: row.revision,
  }).catch(() => undefined);
  return { ok: true, revision: row.revision };
}

export function revisionTripleMismatch(
  row: ReplyRowVersions,
  notifyRevision: number,
): string | null {
  const cur = Number(row.revision ?? 1);
  if (notifyRevision !== cur) return `通知版本 ${notifyRevision} 與目前內容版本 ${cur} 不一致`;
  const approved = row.approved_revision;
  if (approved == null) return '這則尚未完成使用者核准，請先在審核流程核准';
  if (approved !== cur) return `使用者核准版本 ${approved} 與目前內容版本 ${cur} 不一致`;
  const notified = row.patrol_notified_revision;
  if (notified == null) return '海巡通知尚未就送達，請稍後再領取';
  if (notified !== cur) return `海巡通知版本 ${notified} 與目前內容版本 ${cur} 不一致`;
  return null;
}