import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_shared/env';
import { companyLine, listCardPeople, type CardPerson } from '../_shared/card-people';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shell(origin: string, person: CardPerson): string {
  const title = `${person.name}｜匠管電子名片`;
  const description = [person.name, companyLine(person), person.lede].filter(Boolean).join('。');
  const page = `${origin}/card/${person.slug}`;
  const safeTitle = escapeHtml(title);
  const safeDescription = escapeHtml(description);
  return `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${safeTitle}</title>
<meta name="description" content="${safeDescription}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="匠管 Inforcraft">
<meta property="og:title" content="${safeTitle}">
<meta property="og:description" content="${safeDescription}">
<meta property="og:url" content="${page}">
<meta property="og:image" content="${origin}/showcase/og.jpg">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${page}">
<meta name="theme-color" content="#17213A">
<link rel="icon" href="/showcase/i/logo-taskgo.webp">
<style>html,body{margin:0;height:100%;background:#93A9C9}iframe{border:0;width:100%;height:100%;display:block}</style>
</head>
<body>
<iframe id="card" title="${escapeHtml(person.name)}的匠管電子名片"></iframe>
<script>
  const frame = document.getElementById("card");
  const paint = () => { frame.src = "/card/?p=${person.slug}" + (location.hash || ""); };
  paint();
  window.addEventListener("hashchange", paint);
</script>
</body>
</html>`;
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const slug = String(context.params.slug || '').toLowerCase();
  if (slug === 'staff') {
    const assetUrl = new URL('/card/roster.html', context.request.url);
    const assets = (context.env as Env & { ASSETS?: { fetch: typeof fetch } }).ASSETS;
    const file = assets
      ? await assets.fetch(new Request(assetUrl))
      : await fetch(assetUrl, { redirect: 'manual' });
    const type = file.headers.get('content-type') || '';
    if (!file.ok || !type.includes('text/html')) {
      return new Response('名冊暫時打不開', {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    return new Response(file.body, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  if (slug === 'people.json' || slug === 'index.html' || slug === 'roster.html') {
    return context.next();
  }
  const { people } = await listCardPeople(context.request, context.env);
  const person = people.find((item) => item.slug === slug);
  if (!person) {
    return new Response('找不到這張名片', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  const origin = new URL(context.request.url).origin;
  return new Response(shell(origin, person), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
};
