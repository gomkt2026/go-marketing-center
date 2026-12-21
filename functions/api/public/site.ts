import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { renderSitePath, resolveByHost, sitemapXml } from '../../_shared/website-studio';

/**
 * 自訂網域 Worker（workers/website-public）呼叫這支取得頁面。
 * Worker 只轉送 host 與 path，資料庫與 Renderer 都在這裡。
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url);
  const host = (url.searchParams.get('host') ?? '').toLowerCase().trim();
  const path = url.searchParams.get('path') || '/';
  if (!host) return new Response('missing host', { status: 400 });
  const resolved = await resolveByHost(context.env, host);
  if (!resolved || resolved.site.status !== 'published') {
    return new Response('網站尚未發布', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  if (path === '/sitemap.xml') {
    return new Response(await sitemapXml(context.env, resolved, `https://${host}`), {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  }
  if (path === '/robots.txt') {
    return new Response(`User-agent: *\nAllow: /\nSitemap: https://${host}/sitemap.xml\n`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const out = await renderSitePath(context.env, resolved, path, { basePath: '' });
  if (out.status >= 300 && out.status < 400) {
    return new Response(null, { status: out.status, headers: { Location: `https://${host}${out.html}` } });
  }
  return new Response(out.html, {
    status: out.status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=120' },
  });
};
