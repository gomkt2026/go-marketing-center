import type { Env } from './env';
import { getSql } from './db';

async function ensureSchema(env: Env): Promise<void> {
  const { ensureBotNoticeSchema } = await import('./bot-notify');
  await ensureBotNoticeSchema(env);
}

const ACK_EVENTS = new Set([
  'plan_work', 'video_plan_work', 'video_revise', 'content_revise', 'agent_task',
  'review_draft', 'video_review', 'reply_review', 'patrol_scan', 'reply_send',
  'social_inbox', 'podcast_listen',
]);

const ACK_MINUTES = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function noticeNeedsAck(channel: string | null | undefined, event: unknown): boolean {
  return channel !== 'line' && ACK_EVENTS.has(String(event ?? ''));
}

export async function ackNotice(
  env: Env,
  noticeId: string,
  scope: { organizationId: string; brandIds: string[] },
): Promise<{ ok: boolean; error?: string; already?: boolean }> {
  if (!UUID_RE.test(noticeId)) return { ok: false, error: 'noticeId 格式不對，請用通知裡的 noticeId' };
  await ensureSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT n.id, n.brand_id, n.status, n.channel, n.acked_at, n.work_status, n.payload, b.organization_id
    FROM bot_notices n JOIN brands b ON b.id = n.brand_id
    WHERE n.id = ${noticeId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as {
    id: string; brand_id: string; status: string; channel: string; acked_at: string | null;
    work_status: string | null; payload: Record<string, unknown>; organization_id: string | null;
  } | undefined;
  if (!row) return { ok: false, error: '找不到這則通知' };
  if (row.organization_id !== scope.organizationId || !scope.brandIds.includes(row.brand_id)) {
    return { ok: false, error: '這則通知不屬於這個組織' };
  }
  if (row.channel === 'line') return { ok: true, already: true };
  if (row.status === 'cancelled') return { ok: false, error: '這則通知已取消' };
  if (row.status !== 'sent' && row.status !== 'pending') return { ok: false, error: '這則通知還沒成功送出' };
  if (row.acked_at || row.work_status === 'done') return { ok: true, already: true };
  await sql`
    UPDATE bot_notices
    SET acked_at = now(), work_status = CASE WHEN work_status = 'done' THEN work_status ELSE 'acknowledged' END,
        last_error = CASE WHEN work_status = 'unanswered' THEN NULL ELSE last_error END,
        updated_at = now()
    WHERE id = ${row.id}::uuid
  `;
  return { ok: true };
}

export async function ackNoticesForEntity(env: Env, brandId: string, entityId: string): Promise<void> {
  if (!UUID_RE.test(entityId)) return;
  await ensureSchema(env);
  await getSql(env)`
    UPDATE bot_notices
    SET acked_at = coalesce(acked_at, now()),
        work_status = CASE WHEN work_status IN ('done', 'failed') THEN work_status ELSE 'acknowledged' END,
        updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND entity_id = ${entityId}::uuid
      AND channel <> 'line' AND status = 'sent' AND acked_at IS NULL
  `.catch(() => undefined);
}

export async function finishNoticesForEntity(
  env: Env, brandId: string, entityId: string, ok: boolean,
): Promise<void> {
  if (!UUID_RE.test(entityId)) return;
  await ensureSchema(env);
  await getSql(env)`
    UPDATE bot_notices
    SET acked_at = coalesce(acked_at, now()),
        work_status = ${ok ? 'done' : 'failed'},
        completed_at = now(),
        updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND entity_id = ${entityId}::uuid
      AND channel <> 'line' AND status = 'sent'
      AND coalesce(work_status, '') NOT IN ('done')
  `.catch(() => undefined);
}

export async function markNoticeAckDeadline(env: Env, noticeId: string, channel: string, event: unknown): Promise<void> {
  if (!noticeNeedsAck(channel, event)) {
    await getSql(env)`
      UPDATE bot_notices SET work_status = coalesce(work_status, 'done'), acked_at = coalesce(acked_at, now()), updated_at = now()
      WHERE id = ${noticeId}::uuid AND channel = 'line'
    `.catch(() => undefined);
    return;
  }
  await getSql(env)`
    UPDATE bot_notices
    SET ack_deadline_at = now() + make_interval(mins => ${ACK_MINUTES}::int),
        work_status = CASE WHEN acked_at IS NULL THEN coalesce(work_status, 'waiting') ELSE work_status END,
        updated_at = now()
    WHERE id = ${noticeId}::uuid
  `.catch(() => undefined);
}

async function redeliverAck(env: Env, noticeId: string): Promise<void> {
  const { redeliverSentNotice } = await import('./bot-notify');
  await redeliverSentNotice(env, noticeId);
}

async function notifyHumanUnanswered(env: Env, notice: {
  id: string; brand_id: string; kind: string; payload: Record<string, unknown>; recipient_name: string | null;
}): Promise<void> {
  const { queueReviewNotice } = await import('./bot-notify');
  const event = String(notice.payload.event ?? notice.kind);
  const brandName = String(notice.payload.brandName ?? notice.payload.brand ?? '品牌');
  await queueReviewNotice(env, {
    brandId: notice.brand_id,
    entityId: notice.id,
    versionKey: `unanswered:${notice.id}`,
    payload: {
      event: 'notice_unanswered',
      headline: `${brandName}｜通知未回應`,
      noticeId: notice.id,
      originalEvent: event,
      instruction: `${brandName} 的「${event}」通知已送出，但 AI 超過時間沒有回報接手。請到通知紀錄查看，必要時重送或改由人處理。`,
    },
  }).catch(() => undefined);
}

/** 已送出但還沒回條：第一次重送，第二次通知人。沿用 15 分鐘排程。 */
export async function processNoticeAcks(env: Env): Promise<number> {
  await ensureSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, brand_id, kind, payload, recipient_name, ack_retry_count, ack_deadline_at
    FROM bot_notices
    WHERE status = 'sent' AND channel <> 'line' AND acked_at IS NULL
      AND ack_deadline_at IS NOT NULL AND ack_deadline_at <= now()
      AND coalesce(work_status, 'waiting') IN ('waiting', 'unanswered')
    ORDER BY ack_deadline_at
    LIMIT 20
  `.catch(() => []);
  let n = 0;
  for (const raw of rows as Array<{
    id: string; brand_id: string; kind: string; payload: Record<string, unknown>;
    recipient_name: string | null; ack_retry_count: number;
  }>) {
    if (!noticeNeedsAck('bot', raw.payload?.event)) {
      await sql`UPDATE bot_notices SET work_status = 'done', acked_at = coalesce(acked_at, now()), updated_at = now() WHERE id = ${raw.id}::uuid`;
      continue;
    }
    if (Number(raw.ack_retry_count) < 1) {
      await sql`
        UPDATE bot_notices
        SET work_status = 'unanswered', ack_retry_count = 1,
            last_error = 'AI 還沒回報接手，已重送一次',
            ack_deadline_at = now() + make_interval(mins => ${ACK_MINUTES}::int),
            payload = payload || '{"retry":true}'::jsonb,
            updated_at = now()
        WHERE id = ${raw.id}::uuid AND acked_at IS NULL
      `;
      await redeliverAck(env, raw.id);
    } else {
      await sql`
        UPDATE bot_notices
        SET work_status = 'unanswered',
            last_error = 'AI 仍未回報接手，已通知負責人',
            ack_deadline_at = NULL,
            updated_at = now()
        WHERE id = ${raw.id}::uuid AND acked_at IS NULL
      `;
      await notifyHumanUnanswered(env, raw);
    }
    n += 1;
  }
  return n;
}

export async function touchNoticeFromTool(
  env: Env, brandId: string | null, name: string, args: Record<string, unknown>,
): Promise<void> {
  if (!brandId) return;
  const id = String(
    args.schedule_item_id ?? args.task_id ?? args.post_id ?? args.video_id ?? args.reply_id ?? args.target_id ?? args.content_id ?? '',
  );
  const ackTools = new Set([
    'claim_schedule_item', 'claim_task', 'list_pending_posts', 'list_pending_videos', 'list_pending_replies',
    'list_approved_threads_replies', 'publish_threads_reply', 'get_threads_reply_brief', 'submit_threads_reply_candidates',
  ]);
  const doneTools = new Set([
    'submit_pending_post', 'report_progress', 'approve_and_schedule_post', 'reject_or_revise_post',
    'approve_video_output', 'return_video_output', 'approve_threads_reply', 'skip_threads_reply',
    'report_threads_reply',
  ]);
  if (ackTools.has(name) && id) await ackNoticesForEntity(env, brandId, id);
  if (name === 'list_pending_posts' || name === 'list_pending_videos' || name === 'list_pending_replies' || name === 'list_approved_threads_replies') {
    await getSql(env)`
      UPDATE bot_notices SET acked_at = coalesce(acked_at, now()),
        work_status = CASE WHEN work_status IN ('done', 'failed') THEN work_status ELSE 'acknowledged' END,
        updated_at = now()
      WHERE brand_id = ${brandId}::uuid AND channel <> 'line' AND status = 'sent' AND acked_at IS NULL
        AND created_at > now() - interval '2 days'
        AND (
          (${name} = 'list_pending_posts' AND payload->>'event' = 'review_draft')
          OR (${name} = 'list_pending_videos' AND payload->>'event' = 'video_review')
          OR (${name} = 'list_pending_replies' AND payload->>'event' = 'reply_review')
          OR (${name} = 'list_approved_threads_replies' AND payload->>'event' IN ('reply_send', 'patrol_scan'))
        )
    `.catch(() => undefined);
  }
  if (name === 'submit_threads_reply_candidates') {
    await getSql(env)`
      UPDATE bot_notices SET acked_at = coalesce(acked_at, now()), work_status = 'done', completed_at = now(), updated_at = now()
      WHERE brand_id = ${brandId}::uuid AND payload->>'event' = 'patrol_scan' AND status = 'sent' AND channel <> 'line'
        AND created_at > now() - interval '1 day'
    `.catch(() => undefined);
  }
  if (doneTools.has(name) && id) await finishNoticesForEntity(env, brandId, id, name !== 'reject_or_revise_post' && name !== 'return_video_output');
}
