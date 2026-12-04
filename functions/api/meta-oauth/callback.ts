import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { getAuthUser } from '../../_shared/auth';
import { logActivity } from '../../_shared/activity';
import {
  verifyMetaOAuthState, metaRedirectUri, exchangeMetaCode, fetchMetaProfile, fetchManagedPages,
  metaOAuthConfigured, type MetaOAuthState,
} from '../../_shared/meta-oauth';
import { saveMetaLogin, findInviteByToken, inviteBlockReason } from '../../_shared/meta-connect';

function back(requestUrl: string, path: string, params: Record<string, string>): Response {
  const url = new URL(path, requestUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return Response.redirect(url.toString(), 302);
}

function destination(requestUrl: string, state: MetaOAuthState | null): string {
  if (state?.kind === 'invite' && state.inviteToken) return `/connect/${state.inviteToken}`;
  if (state?.slug) return `/${state.slug}/social`;
  return '/';
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const rawState = url.searchParams.get('state') ?? '';
  const state = rawState ? await verifyMetaOAuthState(context.env, rawState) : null;
  const dest = destination(context.request.url, state);

  if (!state) {
    return back(context.request.url, '/', { meta_oauth: 'error', message: '授權逾時或 state 驗證失敗，請重新連線' });
  }

  const denied = url.searchParams.get('error_description') || url.searchParams.get('error');
  if (denied) return back(context.request.url, dest, { meta_oauth: 'error', message: `授權被取消:${denied}` });

  if (state.kind === 'admin') {
    // state 已簽名。從臉書跳回來時瀏覽器不一定會帶 SameSite=Lax 的登入 cookie，不能因此判定失敗。
    const user = await getAuthUser(context.request, context.env);
    if (user && user.id !== state.userId) {
      return back(context.request.url, dest, { meta_oauth: 'error', message: '登入身分與發起授權的人不同，請重新登入後再連線' });
    }
  } else {
    if (!state.inviteToken) {
      return back(context.request.url, '/', { meta_oauth: 'error', message: '客戶連結缺少授權資料' });
    }
    const invite = await findInviteByToken(context.env, state.inviteToken);
    const reason = invite ? inviteBlockReason(invite) : '這個連結無效';
    if (!invite || reason || invite.brand_id !== state.brandId) {
      return back(context.request.url, dest, { meta_oauth: 'error', message: reason ?? '這個連結無效' });
    }
  }

  if (!metaOAuthConfigured(context.env)) {
    return back(context.request.url, dest, { meta_oauth: 'error', message: '尚未設定 META_APP_ID / META_APP_SECRET' });
  }

  const code = (url.searchParams.get('code') ?? '').replace(/#_$/, '');
  if (!code) return back(context.request.url, dest, { meta_oauth: 'error', message: '授權回傳缺少 code' });

  try {
    const redirectUri = metaRedirectUri(context.env, context.request.url);
    const token = await exchangeMetaCode(context.env, code, redirectUri);
    const profile = await fetchMetaProfile(token.accessToken);
    const pages = await fetchManagedPages(token.accessToken);
    const invite = state.kind === 'invite' && state.inviteToken
      ? await findInviteByToken(context.env, state.inviteToken)
      : null;
    const saved = await saveMetaLogin(context.env, {
      facebookUserId: profile.id,
      facebookUserName: profile.name,
      userToken: token.accessToken,
      userTokenExpiresAt: token.expiresAt,
      connectedByUserId: state.userId,
      inviteId: invite?.id ?? null,
      expectedConnectionId: state.connectionId,
      pages,
    });

    if (state.kind === 'admin' && state.userId) {
      await logActivity(context.env, {
        brandId: state.brandId,
        actorType: 'user',
        actorUserId: state.userId,
        action: 'social_account.reconnected',
        entityType: 'meta_connection',
        entityId: saved.connectionId,
        afterState: { via: 'meta-oauth', facebookUserId: profile.id, pages: pages.length },
      });
    }

    return back(context.request.url, dest, {
      meta_oauth: 'pick',
      connection: saved.connectionId,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[meta-oauth] callback 失敗', message);
    return back(context.request.url, dest, { meta_oauth: 'error', message: message.slice(0, 200) });
  }
};
