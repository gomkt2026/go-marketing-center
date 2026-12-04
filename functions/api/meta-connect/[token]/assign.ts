import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { logActivity } from '../../../_shared/activity';
import { findInviteByToken, inviteBlockReason, assignMetaPage } from '../../../_shared/meta-connect';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const invite = await findInviteByToken(context.env, token);
  if (!invite) return error('這個連結無效', 404);
  const reason = inviteBlockReason(invite);
  if (reason) return error(reason, 410);

  const body = await context.request.json().catch(() => ({})) as { pageId?: string; connectionId?: string };
  if (!body.pageId || !body.connectionId) return error('請選擇一張粉專', 400);

  const sql = getSql(context.env);
  const owned = await sql`
    SELECT id FROM meta_connections
    WHERE id = ${body.connectionId}::uuid AND invite_id = ${invite.id}::uuid
    LIMIT 1
  `;
  if (!owned.length) return error('這次授權不屬於這個連結', 403);

  try {
    const assigned = await assignMetaPage(context.env, invite.brand_id, body.pageId);
    await sql`UPDATE meta_connect_invites SET used_at = now() WHERE id = ${invite.id}::uuid AND used_at IS NULL`;
    await logActivity(context.env, {
      brandId: invite.brand_id,
      actorType: 'user',
      action: 'social_account.connected',
      entityType: 'meta_page',
      entityId: body.pageId,
      afterState: { via: 'meta-invite', pageName: assigned.pageName, igUsername: assigned.igUsername },
    });
    return json({ ok: true, ...assigned });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = message.includes('已連到') ? 409 : 400;
    return error(message, status);
  }
};
