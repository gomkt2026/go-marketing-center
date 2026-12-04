import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { findInviteByToken, inviteBlockReason, listMetaPages } from '../../../_shared/meta-connect';
import { metaOAuthConfigured } from '../../../_shared/meta-oauth';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const invite = await findInviteByToken(context.env, token);
  if (!invite) return error('這個連結無效', 404);

  const reason = inviteBlockReason(invite);
  const connectionId = new URL(context.request.url).searchParams.get('connection');
  let pages = null;
  if (!reason && connectionId) {
    const sql = getSql(context.env);
    const owned = await sql`
      SELECT id FROM meta_connections
      WHERE id = ${connectionId}::uuid AND invite_id = ${invite.id}::uuid
      LIMIT 1
    `;
    if (!owned.length) return error('這次授權不屬於這個連結', 403);
    pages = await listMetaPages(context.env, { connectionId });
  }

  return json({
    brandName: invite.name,
    brandSlug: invite.slug,
    expiresAt: invite.expires_at,
    used: !!invite.used_at,
    expired: new Date(invite.expires_at).getTime() < Date.now(),
    blockReason: reason,
    oauthAvailable: metaOAuthConfigured(context.env),
    pages,
  });
};
