import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { getSql } from '../../../_shared/db';
import { toPublicMediaUrl } from '../../../_shared/media';
import { loadMobileReviewByToken } from '../../../_shared/mobile-review';

const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };

function page(title: string, body: string, status = 200): Response {
  return new Response(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex"/><title>${esc(title)}</title><style>body{font-family:system-ui,-apple-system,"PingFang TC","Noto Sans TC",sans-serif;margin:0 auto;padding:16px;max-width:640px;line-height:1.7;color:#2b2b2b;background:#fafaf8}h1{font-size:20px;margin:0 0 4px}.meta{color:#6c6c6c;font-size:14px;margin:0 0 16px}video,img{display:block;width:100%;height:auto;margin:0 0 12px;border-radius:8px;background:#eee}video{max-height:75vh;background:#000}.text{white-space:pre-wrap;word-break:break-word;font-size:16px}</style></head><body>${body}</body></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; img-src * data:; media-src *; style-src 'unsafe-inline'" },
  });
}

const gone = (message: string) => page('無法查看', `<h1>無法查看</h1><p>${esc(message)}</p>`, 410);

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const token = context.params.token as string;
  const row = await loadMobileReviewByToken(context.env, token);
  if (!row) return gone('此審核連結已過期或已撤銷');
  const sql = getSql(context.env);
  if (row.entity_type === 'pending') {
    const pending = await sql`
      SELECT p.title, p.body, p.hashtags, p.revision, p.media, p.status, p.platforms, p.scheduled_at, b.name AS brand_name
      FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
      WHERE p.id = ${row.entity_id}::uuid AND p.brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const item = pending[0] as {
      title: string | null; body: string; hashtags: unknown; revision: number; media: unknown; status: string;
      platforms: unknown; scheduled_at: string | null; brand_name: string;
    } | undefined;
    if (!item || item.status !== 'pending' || item.revision !== row.revision) return gone('內容已審核或版本已變更，請看最新的通知');
    const media = Array.isArray(item.media) ? item.media as Array<{ url: string; kind?: string }> : [];
    let videoShown = false;
    const files = media.map((m, i) => {
      if (m.kind === 'video') {
        // 第一支影片走代理，支援拖曳播放
        const src = videoShown ? toPublicMediaUrl(context.env, m.url) : `/api/public/mobile-review/${token}/video`;
        videoShown = true;
        return src ? `<video src="${esc(src)}" controls playsinline preload="metadata"></video>` : '';
      }
      const src = toPublicMediaUrl(context.env, m.url);
      return src ? `<img src="${esc(src)}" alt="第 ${i + 1} 張圖"/>` : '';
    }).join('');
    const tags = Array.isArray(item.hashtags) ? (item.hashtags as string[]).map((t) => (String(t).startsWith('#') ? t : `#${t}`)).join(' ') : '';
    const platforms = Array.isArray(item.platforms) ? (item.platforms as string[]).map((p) => PLATFORM[p] ?? p).join('、') : '';
    const at = item.scheduled_at ? `${new Date(Date.parse(item.scheduled_at) + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ')}（台北時間）` : '沒指定時間';
    return page(item.title ?? '待審內容', `<h1>${esc(item.title ?? '待審內容')}</h1><p class="meta">${esc(item.brand_name)}｜${esc(platforms || '全部平台')}｜${esc(at)}｜版本 ${Number(item.revision)}</p>${files}<div class="text">${esc([item.body, tags].filter(Boolean).join('\n\n'))}</div>`);
  }
  if (row.entity_type === 'video_output') {
    const jobs = await sql`
      SELECT title, status, edit_pack->>'revision' AS revision, edit_pack->>'caption' AS caption FROM video_jobs
      WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid LIMIT 1
    `;
    const job = jobs[0] as { title: string | null; status: string; revision: string | null; caption: string | null } | undefined;
    if (!job || job.status !== 'preview_review' || Number(job.revision ?? 0) !== row.revision) return gone('影片已換版或審核已結束');
    return page('影片審核', `<h1>${esc(job.title ?? '影片審核')}</h1><p class="meta">版本 ${row.revision}</p><video src="/api/public/mobile-review/${esc(token)}/video" controls playsinline></video><div class="text">${esc(job.caption ?? '')}</div>`);
  }
  return page('不支援', '<p>不支援的審核類型</p>', 404);
};
