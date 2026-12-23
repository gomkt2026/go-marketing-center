import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../../../../_shared/auth';
import { getBrandBySlug } from '../../../../../../_shared/queries';
import { json, error } from '../../../../../../_shared/response';
import { getSql } from '../../../../../../_shared/db';
import { ensureProductHelp } from '../../../../../../_shared/product-help-migrate';
import { ensureTicketReplySchema, markTicketLearned } from '../../../../../../_shared/product-help';
import { logActivity } from '../../../../../../_shared/activity';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const slug = context.params.slug as string;
  const id = context.params.id as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  await ensureProductHelp(context.env);
  await ensureTicketReplySchema(context.env);
  const sql = getSql(context.env);
  const rows = await sql`
    SELECT * FROM product_help_tickets
    WHERE id = ${id}::uuid AND brand_id = ${brand.id}::uuid
    LIMIT 1
  `;
  const ticket = rows[0] as {
    request_note?: string;
    staff_reply?: string | null;
    role?: string | null;
    learned_document_id?: string | null;
  } | undefined;
  if (!ticket) return error('工單不存在', 404);
  if (!ticket.staff_reply?.trim()) return error('請先回覆這則諮詢，再決定是否納入學習', 400);
  if (ticket.learned_document_id) return error('這則已經納入學習', 400);

  const title = `諮詢：${String(ticket.request_note ?? '').slice(0, 40)}`;
  const text = [
    `# ${title}`,
    '',
    '## 使用者怎麼問',
    String(ticket.request_note ?? '').trim(),
    '',
    '## 客服怎麼回',
    ticket.staff_reply.trim(),
  ].join('\n');
  const inserted = await sql`
    INSERT INTO cs_knowledge_documents (
      brand_id, title, extracted_text, extract_status, publish_status, uploaded_by
    ) VALUES (
      ${brand.id}::uuid, ${title}, ${text}, 'ready', 'draft', ${auth.id}::uuid
    )
    RETURNING id
  `;
  const documentId = (inserted[0] as { id: string }).id;
  if (ticket.role) {
    await sql`
      INSERT INTO cs_knowledge_document_roles (document_id, role)
      VALUES (${documentId}::uuid, ${ticket.role})
      ON CONFLICT DO NOTHING
    `.catch(() => undefined);
  }
  await markTicketLearned(context.env, brand.id, id, documentId);
  await logActivity(context.env, {
    brandId: brand.id,
    actorType: 'user',
    actorUserId: auth.id,
    action: 'help.ticket.learned',
    entityType: 'cs_knowledge_document',
    entityId: documentId,
    afterState: { ticketId: id },
  });
  return json({ ok: true, documentId, publishStatus: 'draft' });
};
