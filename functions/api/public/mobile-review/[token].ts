import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { getSql } from '../../../_shared/db';
import { loadMobileReviewByToken } from '../../../_shared/mobile-review';
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const row = await loadMobileReviewByToken(context.env, token);
  if (!row) {
    return new Response('此審核連結已過期或已撤銷', { status: 410, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  const sql = getSql(context.env);
  if (row.entity_type === 'pending') {
    const pending = await sql`
      SELECT title, body, revision, media, video_kind, status FROM pending_confirmations
      WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const item = pending[0] as { title: string | null; body: string; revision: number; media: unknown; video_kind: string | null; status: string } | undefined;
    if (!item || item.status !== 'pending' || item.revision !== row.revision) {
      return new Response('內容已審核或版本已變更', { status: 410 });
    }
    const media = Array.isArray(item.media) ? item.media as Array<{ url: string; kind?: string }> : [];
    const video = media.find((m) => m.kind === 'video');
    const videoUrl = video ? `/api/public/mobile-review/${token}/video` : null;
    const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${item.title ?? '待審內容'}</title><style>body{font-family:system-ui,sans-serif;margin:16px;line-height:1.6}video{width:100%;max-height:70vh;background:#000}</style></head><body><h1>${item.title ?? '待審內容'}</h1><p>版本 ${item.revision}</p>${videoUrl ? `<video src="${videoUrl}" controls playsinline></video>` : `<pre>${item.body.slice(0, 4000)}</pre>`}</body></html>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  if (row.entity_type === 'video_output') {
    const jobs = await sql`
      SELECT status, edit_pack->>'revision' AS revision FROM video_jobs
      WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const job = jobs[0] as { status: string; revision: string | null } | undefined;
    if (!job || job.status !== 'preview_review' || Number(job.revision ?? 0) !== row.revision) {
      return new Response('影片已換版或審核已結束', { status: 410 });
    }
    const videoUrl = `/api/public/mobile-review/${token}/video`;
    const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>影片審核</title><style>body{font-family:system-ui,sans-serif;margin:16px}video{width:100%;max-height:75vh;background:#000}</style></head><body><h1>影片審核</h1><p>版本 ${row.revision}</p><video src="${videoUrl}" controls playsinline></video></body></html>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  return new Response('不支援的審核類型', { status: 404 });
};