import type { Env } from './env';
import { getSessionSecret } from './env';

// ============================================================================
// Facebook Login：一次授權，列出這個人管得到的粉專與綁定的 Instagram。
//   1. start 簽 state，導向 facebook.com/dialog/oauth
//   2. callback 用 code 換短效，再換成約 60 天的長效使用者權杖
//   3. GET /me/accounts 拿每張粉專的 Page Token（長效使用者權杖換到的 Page Token 不會自己到期）
// 文件: https://developers.facebook.com/docs/facebook-login/guides/access-tokens
// ============================================================================

const GRAPH = 'https://graph.facebook.com/v21.0';
const AUTHORIZE_URL = 'https://www.facebook.com/v21.0/dialog/oauth';
const STATE_TTL_MS = 15 * 60 * 1000;

export const META_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_manage_posts',
  'pages_read_engagement',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  'business_management',
] as const;

export function metaOAuthConfigured(env: Env): boolean {
  return !!(env.META_APP_ID && env.META_APP_SECRET);
}

export function metaRedirectUri(env: Env, requestUrl: string): string {
  if (env.META_OAUTH_REDIRECT) return env.META_OAUTH_REDIRECT;
  const base = (env.PUBLIC_BASE_URL ?? new URL(requestUrl).origin).replace(/\/+$/, '');
  return `${base}/api/meta-oauth/callback`;
}

export interface MetaOAuthState {
  kind: 'admin' | 'invite';
  brandId: string;
  slug: string;
  userId: string | null;
  inviteToken: string | null;
  connectionId: string | null;
  nonce: string;
  exp: number;
}

export interface MetaPageGrant {
  pageId: string;
  pageName: string | null;
  pageToken: string;
  igUserId: string | null;
  igUsername: string | null;
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(str: string): Uint8Array {
  const binary = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmac(env: Env, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(`${getSessionSecret(env)}:meta-oauth-state`),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data))));
}

export async function signMetaOAuthState(
  env: Env,
  state: Omit<MetaOAuthState, 'nonce' | 'exp'>,
): Promise<string> {
  const payload: MetaOAuthState = {
    ...state,
    nonce: b64url(crypto.getRandomValues(new Uint8Array(12))),
    exp: Date.now() + STATE_TTL_MS,
  };
  const data = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${data}.${await hmac(env, data)}`;
}

export async function verifyMetaOAuthState(env: Env, raw: string): Promise<MetaOAuthState | null> {
  const [data, sig] = raw.split('.');
  if (!data || !sig) return null;
  const expected = await hmac(env, data);
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(fromB64url(data))) as MetaOAuthState;
    if (!payload.brandId || !payload.slug || Date.now() > payload.exp) return null;
    if (payload.kind !== 'admin' && payload.kind !== 'invite') return null;
    return payload;
  } catch {
    return null;
  }
}

// Pages 部署不會把 wrangler.toml 的 [vars] 寫進正式環境。沒帶 config_id 時，
// 商家專用 Facebook 登入會顯示「正在更新這個應用程式的其他細節」。
const FALLBACK_LOGIN_CONFIG_ID = '1520427513482474';

export function buildMetaAuthorizeUrl(env: Env, redirectUri: string, state: string, _rerequest = false): string {
  const params = new URLSearchParams({
    client_id: env.META_APP_ID ?? '',
    redirect_uri: redirectUri,
    response_type: 'code',
    override_default_response_type: 'true',
    state,
  });
  params.set('config_id', env.META_LOGIN_CONFIG_ID?.trim() || FALLBACK_LOGIN_CONFIG_ID);
  return `${AUTHORIZE_URL}?${params.toString()}`;
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; error_message?: string };
    if (typeof parsed.error === 'object' && parsed.error?.message) return parsed.error.message;
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error_message) return parsed.error_message;
  } catch { /* 不是 JSON */ }
  return text.slice(0, 200) || res.statusText;
}

export async function exchangeMetaCode(env: Env, code: string, redirectUri: string): Promise<{
  accessToken: string;
  expiresAt: string | null;
}> {
  const shortParams = new URLSearchParams({
    client_id: env.META_APP_ID ?? '',
    client_secret: env.META_APP_SECRET ?? '',
    redirect_uri: redirectUri,
    code,
  });
  const shortRes = await fetch(`${GRAPH}/oauth/access_token?${shortParams.toString()}`);
  if (!shortRes.ok) throw new Error(`授權碼換 token 失敗:${await readError(shortRes)}`);
  const short = await shortRes.json() as { access_token: string };

  const longParams = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: env.META_APP_ID ?? '',
    client_secret: env.META_APP_SECRET ?? '',
    fb_exchange_token: short.access_token,
  });
  const longRes = await fetch(`${GRAPH}/oauth/access_token?${longParams.toString()}`);
  if (!longRes.ok) throw new Error(`換長效 token 失敗:${await readError(longRes)}`);
  const long = await longRes.json() as { access_token: string; expires_in?: number };
  return {
    accessToken: long.access_token,
    expiresAt: long.expires_in ? new Date(Date.now() + long.expires_in * 1000).toISOString() : null,
  };
}

export async function fetchMetaProfile(accessToken: string): Promise<{ id: string; name: string | null }> {
  const res = await fetch(`${GRAPH}/me?fields=id,name&access_token=${encodeURIComponent(accessToken)}`);
  if (!res.ok) throw new Error(`讀取 Facebook 帳號失敗:${await readError(res)}`);
  const me = await res.json() as { id?: string; name?: string };
  if (!me.id) throw new Error('換到 token 但讀不到 Facebook 使用者');
  return { id: me.id, name: me.name ?? null };
}

export async function fetchManagedPages(accessToken: string): Promise<MetaPageGrant[]> {
  const pages: MetaPageGrant[] = [];
  let url = `${GRAPH}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&limit=100&access_token=${encodeURIComponent(accessToken)}`;
  for (let i = 0; i < 5 && url; i++) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`讀取粉專清單失敗:${await readError(res)}`);
    const data = await res.json() as {
      data?: Array<{
        id?: string;
        name?: string;
        access_token?: string;
        instagram_business_account?: { id?: string; username?: string };
      }>;
      paging?: { next?: string };
    };
    for (const row of data.data ?? []) {
      if (!row.id || !row.access_token) continue;
      pages.push({
        pageId: row.id,
        pageName: row.name ?? null,
        pageToken: row.access_token,
        igUserId: row.instagram_business_account?.id ?? null,
        igUsername: row.instagram_business_account?.username ?? null,
      });
    }
    url = data.paging?.next ?? '';
  }
  return pages;
}
