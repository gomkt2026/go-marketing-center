import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { getSql } from '../../../../_shared/db';
import { loadMobileReviewByToken } from '../../../../_shared/mobile-review';
import { serveObject } from '../../../../_shared/media-serve';

async function proxyRemoteVideo(request: Request, url: string): Promise<Response> {
  const headers = new Headers();
  const range = request.headers.get('Range');
  if (range) headers.set('Range', range);
  const remote = await fetch(url, { headers });
  if (!remote.ok && remote.status !== 206) return new Response('找不到影片', { status: 404 });
  const out = new Headers();
  out.set('Content-Type', remote.headers.get('content-type') || 'video/mp4');
  out.set('Accept-Ranges', 'bytes');
  out.set('Cache-Control', 'private, max-age=60');
  const contentRange = remote.headers.get('content-range');
  const contentLength = remote.headers.get('content-length');
  if (contentRange) out.set('Content-Range', contentRange);
  if (contentLength) out.set('Content-Length', contentLength);
  return new Response(remote.body, { status: remote.status, headers: out });
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const row = await loadMobileReviewByToken(context.env, token);
  if (!row) return new Response('此審核連結已過期或已撤銷', { status: 410 });
  const sql = getSql(context.env);
  const request = context.request as unknown as Request;
  if (row.entity_type === 'video_output') {
    const jobs = await sql`
      SELECT status, edit_pack FROM video_jobs
      WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const job = jobs[0] as { status: string; edit_pack: { revision?: number; videoKey?: string | null } } | undefined;
    if (!job || job.status !== 'preview_review' || Number(job.edit_pack?.revision ?? 0) !== row.revision) {
      return new Response('影片已換版或審核已結束', { status: 410 });
    }
    const key = job.edit_pack?.videoKey;
    if (!key) return new Response('找不到影片', { status: 404 });
    if (/^https?:\/\//i.test(key)) return proxyRemoteVideo(request, key);
    const file = await serveObject(request, context.env, key.replace(/^\/api\/media\//, ''), { 'Cache-Control': 'private, max-age=60' });
    return file ?? new Response('找不到影片', { status: 404 });
  }
  if (row.entity_type === 'pending') {
    const pending = await sql`
      SELECT status, revision, media FROM pending_confirmations
      WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const item = pending[0] as { status: string; revision: number; media: unknown } | undefined;
    if (!item || item.status !== 'pending' || item.revision !== row.revision) {
      return new Response('內容已審核或版本已變更', { status: 410 });
    }
    const media = Array.isArray(item.media) ? item.media as Array<{ url: string; kind?: string }> : [];
    const video = media.find((m) => m.kind === 'video');
    if (!video?.url) return new Response('找不到影片', { status: 404 });
    if (/^https?:\/\//i.test(video.url)) return proxyRemoteVideo(request, video.url);
    const key = video.url.replace(/^\/api\/media\//, '').replace(/^\/+/, '');
    const file = await serveObject(request, context.env, key, { 'Cache-Control': 'private, max-age=60' });
    return file ?? new Response('找不到影片', { status: 404 });
  }
  return new Response('不支援的審核類型', { status: 404 });
};