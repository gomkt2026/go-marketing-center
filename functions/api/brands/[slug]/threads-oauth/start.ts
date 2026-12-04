import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth } from '../../../../_shared/auth';
import { getSql } from '../../../../_shared/db';
import { getBrandBySlug } from '../../../../_shared/queries';
import { error } from '../../../../_shared/response';
import { threadsOAuthConfigured, threadsRedirectUri, signOAuthState, buildAuthorizeUrl } from '../../../../_shared/threads-oauth';

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch
  ));
}

function switchAccountPage(opts: { brandName: string; expected: string; authorizeUrl: string; backUrl: string }): Response {
  const expected = esc(opts.expected);
  const brandName = esc(opts.brandName);
  const authorizeUrl = esc(opts.authorizeUrl);
  const backUrl = esc(opts.backUrl);
  const html = `<!doctype html>
<html lang="zh-Hant">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>改登 @${expected}</title>
<body style="margin:0;background:#f3f6f1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1c2416;">
<main style="max-width:520px;margin:40px auto;background:#fff;border-radius:16px;padding:28px 24px;">
  <p style="margin:0 0 8px;font-size:13px;color:#66705f;">${brandName} 的 Threads</p>
  <h1 style="margin:0 0 12px;font-size:22px;">請改登 @${expected}</h1>
  <p style="margin:0 0 16px;line-height:1.6;">這個瀏覽器現在登著別的 Threads。直接授權會接到那個帳號，${brandName} 要接的是 @${expected}。</p>
  <ol style="margin:0 0 20px;padding-left:20px;line-height:1.7;">
    <li>按「登出 Threads」。若畫面還看得到帳號，在左側選單按登出。</li>
    <li>用 <strong>@${expected}</strong> 登入。</li>
    <li>回到這個分頁，按「用 @${expected} 授權」。</li>
  </ol>
  <p style="display:flex;gap:10px;flex-wrap:wrap;margin:0 0 12px;">
    <a href="https://www.threads.com/logout/" target="_blank" rel="noreferrer" style="background:#1c2416;color:#fff;text-decoration:none;border-radius:999px;padding:10px 16px;">登出 Threads</a>
    <a href="${authorizeUrl}" style="background:#3d7a45;color:#fff;text-decoration:none;border-radius:999px;padding:10px 16px;">用 @${expected} 授權</a>
  </p>
  <p style="margin:0;"><a href="${backUrl}" style="color:#3d7a45;">回到發文帳號</a></p>
</main>
</body>
</html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

// 瀏覽器直接導向這裡(不是 fetch),簽好 state 後 302 到 Threads 授權視窗
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  if (!threadsOAuthConfigured(context.env)) {
    return Response.redirect(
      new URL(`/${slug}/social?threads_oauth=error&message=${encodeURIComponent('尚未設定 THREADS_APP_ID / THREADS_APP_SECRET')}`, context.request.url).toString(),
      302,
    );
  }

  const reauth = new URL(context.request.url).searchParams.get('reauth') === '1';
  const state = await signOAuthState(context.env, {
    brandId: brand.id, slug: brand.slug, userId: auth.id, reauth,
  });
  const redirectUri = threadsRedirectUri(context.env, context.request.url);
  const authorizeUrl = buildAuthorizeUrl(context.env, redirectUri, state, reauth);
  if (reauth) {
    const sql = getSql(context.env);
    const primary = await sql`
      SELECT account_name FROM brand_social_accounts
      WHERE brand_id = ${brand.id}::uuid AND platform = 'threads' AND is_primary
        AND account_name IS NOT NULL
      LIMIT 1
    ` as { account_name: string }[];
    const expected = primary[0]?.account_name?.replace(/^@/, '') ?? '';
    if (expected) {
      return switchAccountPage({
        brandName: brand.name,
        expected,
        authorizeUrl,
        backUrl: `/${brand.slug}/social`,
      });
    }
  }
  return Response.redirect(authorizeUrl, 302);
};
