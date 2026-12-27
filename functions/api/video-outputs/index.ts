import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { canAccessBrandSlug, forbidden } from '../../_shared/auth';
import { getBrandBySlug } from '../../_shared/queries';
import { json, error } from '../../_shared/response';
import { canUpload, createOutput, listOutputs, outputCaller, type OutputInput } from '../../_shared/video-outputs';

/** GET ?brand=slug：這個品牌剪好的成品 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  const slug = new URL(context.request.url).searchParams.get('brand') ?? '';
  if (!canAccessBrandSlug(caller.user, slug)) return forbidden();
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('找不到這個品牌', 404);
  return json({ outputs: await listOutputs(context.env, brand.id) });
};

/** POST：先建一筆，回傳 id 後再把影片和封面 PUT 上來 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  const body = await context.request.json().catch(() => ({})) as OutputInput & { brand?: string };
  const slug = typeof body.brand === 'string' ? body.brand : '';
  if (!canAccessBrandSlug(caller.user, slug)) return forbidden('這把金鑰或帳號不能上傳到這個品牌');
  if (!canUpload(caller.user)) return forbidden('這個帳號只能看，不能上傳');
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('找不到這個品牌', 404);
  try {
    const id = await createOutput(context.env, { brandId: brand.id, user: caller.user, viaKey: caller.viaKey, body });
    return json({ id, videoPath: `/api/video-outputs/${id}/video`, coverPath: `/api/video-outputs/${id}/cover` }, 201);
  } catch (e) {
    return error(e instanceof Error ? e.message : '建立失敗', 400);
  }
};
