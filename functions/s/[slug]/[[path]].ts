import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { renderSitePath, resolveByBrandSlug, sitemapXml } from '../../_shared/website-studio';

/** GO 代管的公開官網：/s/:brand/...（綁自訂網域前的正式網址）。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const slug = String(context.params.slug ?? '').toLowerCase();
  const parts = context.params.path;
  const path = `/${(Array.isArray(parts) ? parts : parts ? [parts] : []).join('/')}`;
  const resolved = await resolveByBrandSlug(context.env, slug);
  if (!resolved || resolved.site.status !== 'published') {
    return new Response('網站尚未發布', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  const origin = new URL(context.request.url).origin;
  if (path === '/sitemap.xml') {
    return new Response(await sitemapXml(context.env, resolved, `${origin}/s/${slug}`), {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  }
  if (path === '/robots.txt') {
    return new Response(`User-agent: *\nAllow: /\nSitemap: ${origin}/s/${slug}/sitemap.xml\n`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const out = await renderSitePath(context.env, resolved, path, { basePath: `/s/${slug}` });
  if (out.status >= 300 && out.status < 400) return Response.redirect(`${origin}${out.html}`, out.status);
  return new Response(out.html, {
    status: out.status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=120' },
  });
};
