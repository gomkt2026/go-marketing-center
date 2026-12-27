import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { canAccessBrandSlug, forbidden } from '../../_shared/auth';
import { getBrandBySlug } from '../../_shared/queries';
import { toPublicMediaUrl } from '../../_shared/media';
import { json, error } from '../../_shared/response';
import { outputCaller, readShortsStyle, requireReviewer, saveShortsStyle } from '../../_shared/video-outputs';

/** 剪輯 Skill 讀這裡拿品牌的標誌、顏色、片尾。沒設定的欄位是空的，代表不放。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  const slug = new URL(context.request.url).searchParams.get('brand') ?? '';
  if (!canAccessBrandSlug(caller.user, slug)) return forbidden();
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('找不到這個品牌', 404);
  const style = await readShortsStyle(context.env, brand);
  const logo = brand.logoUrl ? new URL(toPublicMediaUrl(context.env, brand.logoUrl) ?? brand.logoUrl, context.request.url).href : null;
  return json({ brand: { slug: brand.slug, name: brand.name }, logoUrl: logo, style });
};

export const onRequestPut: PagesFunction<Env> = async (context) => {
  const auth = await requireReviewer(context.request as unknown as Request, context.env);
  if (auth instanceof Response) return auth;
  const slug = new URL(context.request.url).searchParams.get('brand') ?? '';
  if (!canAccessBrandSlug(auth, slug)) return forbidden();
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('找不到這個品牌', 404);
  const body = await context.request.json().catch(() => ({})) as Record<string, unknown>;
  try {
    return json({ style: await saveShortsStyle(context.env, brand, body) });
  } catch (e) {
    return error(e instanceof Error ? e.message : '沒有存成功', 500);
  }
};
