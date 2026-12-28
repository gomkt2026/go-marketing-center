import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { getSql } from '../../../../_shared/db';
import { getMediaBytes, mediaUrlToKey, toPublicMediaUrl } from '../../../../_shared/media';
import { loadMobileReviewByToken } from '../../../../_shared/mobile-review';
import { loadPhoton } from '../../../../_shared/photon-wasm';

const MAX = 1024;

/** LINE 只吃 JPEG/PNG：把其他格式或太大的圖縮成 JPEG 預覽。i=poster 是影片封面。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const row = await loadMobileReviewByToken(context.env, context.params.token as string);
  if (!row) return new Response('此審核連結已過期', { status: 410 });
  const wanted = new URL(context.request.url).searchParams.get('i') ?? '0';
  const jpeg = (bytes: Uint8Array) => new Response(bytes as unknown as BodyInit, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } });
  const { PhotonImage, SamplingFilter, resize } = await loadPhoton();
  const poster = () => {
    const w = 640; const h = 360;
    const pixels = new Uint8Array(w * h * 4);
    for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 0x24; pixels[i + 1] = 0x34; pixels[i + 2] = 0x30; pixels[i + 3] = 255; }
    const img = new PhotonImage(pixels, w, h);
    try { return jpeg(img.get_bytes_jpeg(80)); } finally { img.free(); }
  };
  if (wanted === 'poster' || row.entity_type !== 'pending') return poster();
  const rows = await getSql(context.env)`
    SELECT media FROM pending_confirmations WHERE id = ${row.entity_id}::uuid AND brand_id = ${row.brand_id}::uuid AND revision = ${row.revision}
  `;
  const media = (rows[0] as { media?: Array<{ url: string; kind?: string }> } | undefined)?.media;
  const file = Array.isArray(media) ? media[Number(wanted)] : undefined;
  if (!file?.url || file.kind === 'video') return poster();
  try {
    const key = mediaUrlToKey(file.url);
    let bytes = key ? await getMediaBytes(context.env, key) : null;
    if (!bytes) {
      const url = toPublicMediaUrl(context.env, file.url);
      const res = url ? await fetch(url) : null;
      bytes = res?.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    }
    if (!bytes) return poster();
    const img = PhotonImage.new_from_byteslice(bytes);
    try {
      const scale = Math.min(1, MAX / Math.max(img.get_width(), img.get_height()));
      if (scale === 1) return jpeg(img.get_bytes_jpeg(85));
      const small = resize(img, Math.max(1, Math.round(img.get_width() * scale)), Math.max(1, Math.round(img.get_height() * scale)), SamplingFilter.Triangle);
      try { return jpeg(small.get_bytes_jpeg(85)); } finally { small.free(); }
    } finally {
      img.free();
    }
  } catch (e) {
    console.error('[mobile-review] 圖片轉檔失敗', e);
    return poster();
  }
};
