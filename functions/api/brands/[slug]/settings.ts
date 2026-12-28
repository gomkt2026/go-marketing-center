import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug, invalidateBrandSlugCache } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { getBrandSettings, updateBrandSettings } from '../../../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  try {
    const settings = await getBrandSettings(context.env, brand);
  // 其他組織的名單只給集團管理者
  return json({ ...settings, organizations: auth.role === 'super_admin' ? settings.organizations : [] });
  } catch (e) {
    console.error('[brand-settings] load', e);
    return error('品牌設定載入失敗', 500);
  }
};

export const onRequestPatch: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以改品牌設定', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const body = await context.request.json().catch(() => ({})) as Record<string, unknown> & { automationMode?: string; organizationId?: string | null };
  const result = await updateBrandSettings(context.env, auth, brand, body);
  if (!result.ok) return error(result.error, result.moved ? 409 : 400);
  invalidateBrandSlugCache(brand.slug, context.env);
  return json({ ...await getBrandSettings(context.env, brand), note: result.note ?? null });
};
