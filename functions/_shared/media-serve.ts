import type { Env } from './env';

/** 讀 R2 檔案，支援 Range。沒有 Range 時手機 Safari 播不了影片。 */
export async function serveObject(request: Request, env: Env, key: string, extra: Record<string, string>): Promise<Response | null> {
  if (!env.MEDIA) return null;
  const head = await env.MEDIA.head(key);
  if (!head) return null;
  const size = head.size;
  const headers = new Headers({
    'Content-Type': head.httpMetadata?.contentType ?? 'application/octet-stream',
    ETag: head.httpEtag,
    'Accept-Ranges': 'bytes',
    ...extra,
  });
  if (request.method === 'HEAD') {
    headers.set('Content-Length', String(size));
    return new Response(null, { headers });
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range')?.trim() ?? '');
  if (match && (match[1] || match[2])) {
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    const part = await env.MEDIA.get(key, { range: { offset: start, length: end - start + 1 } });
    if (!part) return null;
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(part.body as unknown as BodyInit, { status: 206, headers });
  }
  const object = await env.MEDIA.get(key);
  if (!object) return null;
  headers.set('Content-Length', String(size));
  return new Response(object.body as unknown as BodyInit, { headers });
}
