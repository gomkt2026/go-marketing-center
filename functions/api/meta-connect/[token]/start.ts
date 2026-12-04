import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import {
  metaOAuthConfigured, metaRedirectUri, signMetaOAuthState, buildMetaAuthorizeUrl,
} from '../../../_shared/meta-oauth';
import { findInviteByToken, inviteBlockReason } from '../../../_shared/meta-connect';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const invite = await findInviteByToken(context.env, token);
  const dest = new URL(`/connect/${token}`, context.request.url);
  if (!invite) {
    dest.searchParams.set('meta_oauth', 'error');
    dest.searchParams.set('message', '這個連結無效');
    return Response.redirect(dest.toString(), 302);
  }
  const reason = inviteBlockReason(invite);
  if (reason) {
    dest.searchParams.set('meta_oauth', 'error');
    dest.searchParams.set('message', reason);
    return Response.redirect(dest.toString(), 302);
  }
  if (!metaOAuthConfigured(context.env)) {
    dest.searchParams.set('meta_oauth', 'error');
    dest.searchParams.set('message', '尚未設定 META_APP_ID / META_APP_SECRET');
    return Response.redirect(dest.toString(), 302);
  }

  const state = await signMetaOAuthState(context.env, {
    kind: 'invite',
    brandId: invite.brand_id,
    slug: invite.slug,
    userId: null,
    inviteToken: token,
    connectionId: null,
  });
  return Response.redirect(
    buildMetaAuthorizeUrl(context.env, metaRedirectUri(context.env, context.request.url), state),
    302,
  );
};
