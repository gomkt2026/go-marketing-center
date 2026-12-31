import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { error } from '../../../_shared/response';
import { renderSitePath, resolveByBrandSlug } from '../../../_shared/website-studio';

/** 草稿預覽：登入後才看得到，讀目前編輯中的內容。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const slug = context.params.slug as string;
  const resolved = await resolveByBrandSlug(context.env, slug);
  if (!resolved) return error('這個品牌還沒有 Studio 官網', 404);
  const access = requireBrandAccess(auth, resolved.brand.id);
  if (access !== true) return access;
  const path = new URL(context.request.url).searchParams.get('path') || '/';
  const base = `/api/brands/${slug}/website-preview?path=`;
  const out = await renderSitePath(context.env, resolved, path, { basePath: '', preview: true });
  const html = out.html.replace(/href="(\/[^"]*)"/g, (_m, p: string) => `href="${base}${encodeURIComponent(p)}"`);
  return new Response(html, {
    status: out.status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });
};
