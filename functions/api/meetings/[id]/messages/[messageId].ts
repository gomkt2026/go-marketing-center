import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth, requireReviewRole } from '../../../../_shared/auth';
import { getSql } from '../../../../_shared/db';
import { json, error } from '../../../../_shared/response';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 修改逐字稿的一句話。能不能進這場會議由上層 _middleware 檢查。 */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  const meetingId = context.params.id as string;
  const messageId = context.params.messageId as string;
  if (!UUID_RE.test(messageId)) return error('找不到這句話', 404);
  const body = await context.request.json().catch(() => ({})) as { content?: string };
  const content = body.content?.trim();
  if (!content) return error('內容不能是空的', 400);
  if (content.length > 1000) return error('一句最多 1000 字', 400);
  const sql = getSql(context.env);
  const rows = await sql`
    UPDATE meeting_messages SET content = ${content}, metadata = metadata || '{"edited": true}'::jsonb
    WHERE id = ${messageId}::uuid AND meeting_id = ${meetingId}::uuid
    RETURNING id
  `;
  return rows.length ? json({ ok: true, content }) : error('找不到這句話', 404);
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  const meetingId = context.params.id as string;
  const messageId = context.params.messageId as string;
  if (!UUID_RE.test(messageId)) return error('找不到這句話', 404);
  const sql = getSql(context.env);
  await sql`UPDATE meeting_messages SET reply_to_id = NULL WHERE reply_to_id = ${messageId}::uuid AND meeting_id = ${meetingId}::uuid`;
  const rows = await sql`
    DELETE FROM meeting_messages WHERE id = ${messageId}::uuid AND meeting_id = ${meetingId}::uuid RETURNING id
  `;
  return rows.length ? json({ ok: true }) : error('找不到這句話', 404);
};
