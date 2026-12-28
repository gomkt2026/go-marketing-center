import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error, failLoad } from '../../../_shared/response';
import { buildBrandLibraryKey } from '../../../_shared/media';
import { ensureBrandAssetLibrary } from '../../../_shared/brand-assets';

const MB = 1024 * 1024;
const TYPES: Record<string, { ext: string; kind: 'image' | 'video' }> = {
  'image/jpeg': { ext: 'jpg', kind: 'image' }, 'image/png': { ext: 'png', kind: 'image' }, 'image/webp': { ext: 'webp', kind: 'image' },
  'video/mp4': { ext: 'mp4', kind: 'video' }, 'video/quicktime': { ext: 'mov', kind: 'video' }, 'video/webm': { ext: 'webm', kind: 'video' },
};
const LIMIT = { image: 10 * MB, video: 95 * MB };

// 做貼文時可以選的素材：這個品牌素材庫裡啟用中的圖片和影片
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    const brand = await getBrandBySlug(context.env, context.params.slug as string);
    if (!brand) return error('Brand not found', 404);
    const access = requireBrandAccess(auth, brand.id);
    if (access !== true) return access;
    await ensureBrandAssetLibrary(context.env).catch(() => undefined);
    const rows = await getSql(context.env)`
      SELECT id, name, asset_type::text AS kind, file_url AS url FROM brand_assets
      WHERE brand_id = ${brand.id}::uuid AND asset_status = 'active' AND asset_type::text IN ('image', 'video')
        AND file_url IS NOT NULL AND file_url NOT LIKE 'data:%'
      ORDER BY created_at DESC LIMIT 200
    `;
    return json({ items: rows });
  } catch (e) {
    return failLoad('post-media', e);
  }
};

// 檔案直接當 body 傳，邊收邊存，大影片才不會塞爆記憶體。?name= 檔名
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env, request } = context;
  const auth = await requireAuth(request, env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能上傳', 403);
  if (!env.MEDIA) return error('素材庫儲存還沒接上', 500);
  const brand = await getBrandBySlug(env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;

  const mime = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const type = TYPES[mime];
  if (!type) return error('只收 jpg、png、webp 圖片，或 mp4、mov、webm 影片', 400);
  const size = Number(request.headers.get('content-length') ?? 0);
  if (!size || !request.body) return error('檔案是空的', 400);
  const tooBig = `${type.kind === 'image' ? '圖片' : '影片'}請壓在 ${LIMIT[type.kind] / MB}MB 以內`;
  if (size > LIMIT[type.kind]) return error(tooBig, 400);

  const key = buildBrandLibraryKey(brand.slug, type.ext);
  await env.MEDIA.put(key, request.body, { httpMetadata: { contentType: mime } });
  await ensureBrandAssetLibrary(env).catch(() => undefined);
  const name = (new URL(request.url).searchParams.get('name') ?? '').trim().slice(0, 120) || (type.kind === 'image' ? '圖片' : '影片');
  const rows = await getSql(env)`
    INSERT INTO brand_assets (brand_id, asset_type, name, file_url, asset_status, uploaded_by)
    VALUES (${brand.id}::uuid, ${type.kind}, ${name}, ${`/api/media/${key}`}, 'active', ${auth.id}::uuid)
    RETURNING id, name, asset_type::text AS kind, file_url AS url
  `;
  return json({ item: rows[0] }, 201);
};
