import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { serveObject } from '../../../_shared/media-serve';
import { outputByToken } from '../../../_shared/video-outputs';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title: string, body: string, status = 200) => new Response(
  `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;font:17px/1.7 system-ui,"PingFang TC",sans-serif;background:#f4f6f9;color:#172033}main{max-width:460px;margin:0 auto;padding:24px 20px}h1{font-size:22px;line-height:1.4}video{width:100%;max-height:70vh;background:#000;border-radius:12px}a{display:block;margin-top:12px;padding:14px;border-radius:10px;background:#1d4ed8;color:#fff;text-align:center;text-decoration:none;font-weight:700}a.b{background:#fff;color:#1d4ed8;border:1px solid #c8d2e4}</style><main>${body}</main></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
);

/** 給工班的下載頁。連結關掉就失效。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const found = await outputByToken(context.env, String(context.params.token ?? ''));
  if (!found) return page('連結已失效', '<h1>這個連結已經失效</h1><p>請跟給你連結的人再要一次。</p>', 404);
  const params = new URL(context.request.url).searchParams;
  const kind = params.get('file');
  if (kind === 'video' || (kind === 'cover' && found.coverKey)) {
    const key = kind === 'video' ? found.videoKey : found.coverKey!;
    const name = encodeURIComponent(`${found.title}${kind === 'cover' ? '_封面' : ''}.${key.split('.').pop()}`);
    const file = await serveObject(context.request as unknown as Request, context.env, key, {
      'Cache-Control': 'private, max-age=300',
      ...(params.get('save') ? { 'Content-Disposition': `attachment; filename*=UTF-8''${name}` } : {}),
    });
    if (file) return file;
  }
  return page(found.title, `<h1>${esc(found.title)}</h1>
<video src="?file=video" controls playsinline preload="metadata"${found.coverKey ? ' poster="?file=cover"' : ''}></video>
<a href="?file=video&amp;save=1">下載影片</a>${found.coverKey ? '<a class="b" href="?file=cover&amp;save=1">下載封面</a>' : ''}
<p>在 LINE 裡按了沒反應的話，請用右上角選單改用瀏覽器開啟。</p>`);
};
