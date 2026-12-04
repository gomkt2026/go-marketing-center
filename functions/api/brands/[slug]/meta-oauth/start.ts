import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth } from '../../../../_shared/auth';
import { getBrandBySlug } from '../../../../_shared/queries';
import { error } from '../../../../_shared/response';
import { getSql } from '../../../../_shared/db';
import {
  metaOAuthConfigured, metaRedirectUri, signMetaOAuthState, buildMetaAuthorizeUrl,
} from '../../../../_shared/meta-oauth';

// 瀏覽器直接導向這裡，簽好 state 後 302 到 Facebook 授權視窗。
// ?connection= 表示重新整理同一次登入的粉專權杖。
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const back = new URL(`/${slug}/social`, context.request.url);
  if (!metaOAuthConfigured(context.env)) {
    back.searchParams.set('meta_oauth', 'error');
    back.searchParams.set('message', '尚未設定 META_APP_ID / META_APP_SECRET');
    return Response.redirect(back.toString(), 302);
  }

  const connectionId = new URL(context.request.url).searchParams.get('connection');
  if (connectionId) {
    const sql = getSql(context.env);
    const rows = await sql`SELECT id FROM meta_connections WHERE id = ${connectionId}::uuid LIMIT 1`;
    if (!rows.length) {
      back.searchParams.set('meta_oauth', 'error');
      back.searchParams.set('message', '找不到要重新連線的登入');
      return Response.redirect(back.toString(), 302);
    }
  }

  const state = await signMetaOAuthState(context.env, {
    kind: 'admin',
    brandId: brand.id,
    slug: brand.slug,
    userId: auth.id,
    inviteToken: null,
    connectionId,
  });
  return Response.redirect(buildMetaAuthorizeUrl(context.env, metaRedirectUri(context.env, context.request.url), state, !!connectionId), 302);
};
