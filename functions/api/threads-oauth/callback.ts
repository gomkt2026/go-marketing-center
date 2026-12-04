import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { getAuthUser } from '../../_shared/auth';
import { getSql } from '../../_shared/db';
import { encryptToken } from '../../_shared/crypto';
import { logActivity } from '../../_shared/activity';
import { THREADS_API, THREADS_SCOPE_FEATURES, refreshThreadsAccountScopes } from '../../_shared/threads';
import { threadsFetch } from '../../_shared/threads-api-log';
import { verifyOAuthState, threadsRedirectUri, exchangeThreadsCode, threadsOAuthConfigured } from '../../_shared/threads-oauth';

function back(requestUrl: string, slug: string | null, params: Record<string, string>): Response {
  const path = slug ? `/${slug}/social` : '/';
  const url = new URL(path, requestUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return Response.redirect(url.toString(), 302);
}

function explainFailure(raw: string): string {
  if (/session has been invalidated|changed their password|changed the session|error_subcode.:\s*460|code.:\s*190/i.test(raw)) {
    return 'Threads 沿用了已經失效的登入。請再按一次「再登入一次」，並在跳出的視窗重新輸入密碼。';
  }
  return raw.slice(0, 200);
}

async function readOAuthParams(request: Request): Promise<URLSearchParams> {
  const params = new URL(request.url).searchParams;
  if (request.method !== 'POST') return params;
  const text = await request.clone().text().catch(() => '');
  if (!text) return params;
  const form = new URLSearchParams(text);
  for (const [key, value] of form.entries()) {
    if (!params.get(key)) params.set(key, value);
  }
  return params;
}

async function rememberFailure(env: Env, state: { brandId?: string; userId?: string } | null, reason: string) {
  if (!state?.brandId) return;
  try {
    await logActivity(env, {
      brandId: state.brandId,
      actorType: 'user',
      actorUserId: state.userId ?? null,
      action: 'social_account.reconnect_failed',
      entityType: 'brand_social_account',
      afterState: { platform: 'threads', reason: reason.slice(0, 300) },
    });
  } catch (err) {
    console.error('[threads-oauth] 失敗紀錄寫不進去', err instanceof Error ? err.message : err);
  }
}

// Threads 授權視窗導回這裡:驗 state → 換長效 token → 新增或更新帳號列 → 偵測授權範圍 → 回社群帳號頁
const onRequest: PagesFunction<Env> = async (context) => {
  const params = await readOAuthParams(context.request);
  const rawState = params.get('state') ?? '';
  const state = rawState ? await verifyOAuthState(context.env, rawState) : null;
  const slug = state?.slug ?? null;

  if (!state) return back(context.request.url, null, { threads_oauth: 'error', message: '授權逾時或 state 驗證失敗,請重新按「連線 Threads 帳號」' });

  const denied = params.get('error_description') || params.get('error');
  if (denied) {
    const message = explainFailure(`授權被取消:${denied}`);
    await rememberFailure(context.env, state, message);
    return back(context.request.url, slug, { threads_oauth: 'error', message });
  }

  // state 已簽名且 15 分鐘內有效。從 Threads 跳回來時，瀏覽器不一定會帶 SameSite=Lax 的登入 cookie。
  // 只有「帶了 cookie、而且是另一個人」才拒絕。
  const user = await getAuthUser(context.request, context.env);
  if (user && user.id !== state.userId) {
    const message = '登入身分與發起授權的人不同,請重新登入後再連線';
    await rememberFailure(context.env, state, message);
    return back(context.request.url, slug, { threads_oauth: 'error', message });
  }
  if (!threadsOAuthConfigured(context.env)) {
    return back(context.request.url, slug, { threads_oauth: 'error', message: '尚未設定 THREADS_APP_ID / THREADS_APP_SECRET' });
  }

  const code = (params.get('code') ?? '').replace(/#_$/, '').trim();
  if (!code) {
    const message = '授權回傳缺少 code';
    await rememberFailure(context.env, state, message);
    return back(context.request.url, slug, { threads_oauth: 'error', message });
  }

  try {
    const redirectUri = threadsRedirectUri(context.env, context.request.url);
    const token = await exchangeThreadsCode(context.env, code, redirectUri);

    const meRes = await threadsFetch(
      { env: context.env, accountId: null, brandId: state.brandId, action: 'lookup' },
      `${THREADS_API}/me?fields=id,username&access_token=${encodeURIComponent(token.accessToken)}`,
    );
    const meText = await meRes.text();
    if (!meRes.ok) throw new Error(`讀 Threads 帳號失敗:${meText.slice(0, 180)}`);
    // Threads 使用者 id 超過 JS 安全整數，先從原文抓，避免 JSON 數字被進位後對不到舊帳號。
    const idMatch = meText.match(/"id"\s*:\s*"?(\d+)"?/);
    let username: string | null = null;
    try {
      const parsed = JSON.parse(meText) as { username?: string };
      username = parsed.username?.replace(/^@/, '') || null;
    } catch { /* 下面用 id 判斷 */ }
    const threadsUserId = idMatch?.[1] ?? (token.userId && /^\d+$/.test(token.userId) ? token.userId : null);
    if (!threadsUserId) throw new Error('換到 token 但讀不到 Threads 帳號資料');

    const sql = getSql(context.env);
    const taken = await sql`
      SELECT b.name AS brand_name
      FROM brand_social_accounts a
      JOIN brands b ON b.id = a.brand_id
      WHERE a.platform = 'threads'
        AND a.brand_id <> ${state.brandId}::uuid
        AND (
          a.external_id = ${threadsUserId}
          OR (
            ${username}::text IS NOT NULL
            AND lower(regexp_replace(coalesce(a.account_name, ''), '^@', '')) = lower(${username})
          )
        )
      LIMIT 1
    ` as { brand_name: string }[];
    const primary = await sql`
      SELECT account_name FROM brand_social_accounts
      WHERE brand_id = ${state.brandId}::uuid AND platform = 'threads' AND is_primary
        AND account_name IS NOT NULL
      LIMIT 1
    ` as { account_name: string }[];
    const expected = primary[0]?.account_name?.replace(/^@/, '') ?? '';
    if (taken.length) {
      const wanted = expected ? `這個品牌要接的是 @${expected}。` : '';
      throw new Error(`這次登入的是 @${username ?? threadsUserId}，它已經是${taken[0].brand_name}的發文帳號。${wanted}請先登出 Threads，改登 @${expected || '這個品牌的帳號'} 再試一次。`);
    }
    if (state.reauth && expected && username && expected.toLowerCase() !== username.toLowerCase()) {
      throw new Error(`這次登入的是 @${username}，這個品牌要接的是 @${expected}。請先登出 Threads，改登 @${expected} 再試一次。`);
    }
    const enc = await encryptToken(context.env, token.accessToken);
    const existing = await sql`
      SELECT id FROM brand_social_accounts
      WHERE brand_id = ${state.brandId}::uuid AND platform = 'threads'
        AND (
          external_id = ${threadsUserId}
          OR (
            ${username}::text IS NOT NULL
            AND lower(regexp_replace(coalesce(account_name, ''), '^@', '')) = lower(${username})
          )
        )
      ORDER BY (external_id = ${threadsUserId}) DESC, is_primary DESC
      LIMIT 1
    ` as { id: string }[];

    let accountId: string;
    let created = false;
    if (existing.length) {
      accountId = existing[0].id;
      await sql`
        UPDATE brand_social_accounts SET
          external_id = ${threadsUserId},
          access_token_enc = ${enc}, token_expires_at = ${token.expiresAt},
          account_name = COALESCE(${username}, account_name),
          status = 'connected', connected_at = now(), connected_via = 'oauth', last_refreshed_at = now(),
          notes = ${'已透過 Threads 授權視窗重新連線'}
        WHERE id = ${accountId}::uuid
      `;
    } else {
      // 舊資料可能有一列還沒記 external_id 的主帳號,優先補上它,不要多開一列
      const legacy = await sql`
        SELECT id FROM brand_social_accounts
        WHERE brand_id = ${state.brandId}::uuid AND platform = 'threads' AND external_id IS NULL
        ORDER BY is_primary DESC LIMIT 1
      ` as { id: string }[];
      const hasPrimary = await sql`
        SELECT 1 FROM brand_social_accounts WHERE brand_id = ${state.brandId}::uuid AND platform = 'threads' AND is_primary LIMIT 1
      `;
      if (legacy.length) {
        accountId = legacy[0].id;
        await sql`
          UPDATE brand_social_accounts SET
            external_id = ${threadsUserId}, account_name = ${username},
            access_token_enc = ${enc}, token_expires_at = ${token.expiresAt},
            status = 'connected', connected_at = now(), connected_via = 'oauth', last_refreshed_at = now(),
            notes = ${'已透過 Threads 授權視窗連線'}
          WHERE id = ${accountId}::uuid
        `;
      } else {
        const rows = await sql`
          INSERT INTO brand_social_accounts (
            brand_id, platform, account_name, external_id, access_token_enc, token_expires_at,
            status, notes, connected_at, connected_via, last_refreshed_at, is_primary
          ) VALUES (
            ${state.brandId}::uuid, 'threads', ${username}, ${threadsUserId}, ${enc}, ${token.expiresAt},
            'connected', ${'已透過 Threads 授權視窗連線'}, now(), 'oauth', now(), ${!hasPrimary.length}
          )
          RETURNING id
        ` as { id: string }[];
        accountId = rows[0].id;
        created = true;
      }
    }

    const inspection = await refreshThreadsAccountScopes(context.env, accountId, state.brandId, token.accessToken);
    const missing = inspection
      ? THREADS_SCOPE_FEATURES.filter((s) => !inspection.scopes.includes(s.scope)).map((s) => s.scope)
      : [];

    await logActivity(context.env, {
      brandId: state.brandId,
      actorType: 'user',
      actorUserId: user?.id ?? state.userId,
      action: created ? 'social_account.connected' : 'social_account.reconnected',
      entityType: 'brand_social_account',
      entityId: accountId,
      afterState: { platform: 'threads', via: 'oauth', username, scopes: inspection?.scopes ?? null },
    });

    return back(context.request.url, slug, {
      threads_oauth: 'ok',
      account: username ?? threadsUserId,
      ...(missing.length ? { missing: missing.join(',') } : {}),
    });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    const message = explainFailure(raw);
    console.error('[threads-oauth] callback 失敗', message);
    await rememberFailure(context.env, state, message);
    return back(context.request.url, slug, { threads_oauth: 'error', message });
  }
};

export const onRequestGet = onRequest;
export const onRequestPost = onRequest;
