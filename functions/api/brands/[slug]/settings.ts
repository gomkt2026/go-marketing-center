import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug, invalidateBrandSlugCache } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { getBrandSettings, updateBrandSettings } from '../../../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  try {
    return json(await getBrandSettings(context.env, brand));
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
  const body = await context.request.json().catch(() => ({})) as {
    automationMode?: string;
    organizationId?: string | null;
    reviewAgent?: string;
    mediaAgent?: string;
    museReviewIntervalMin?: number;
    grokbotWebhookUrl?: string;
    grokbotWebhookAuth?: string;
    executorAgent?: string;
    reviewBotId?: string | null;
    reviewBotName?: string;
    reviewBotWebhookUrl?: string;
    reviewBotWebhookAuth?: string;
    patrolBotId?: string | null;
    patrolBotName?: string;
    patrolBotWebhookUrl?: string;
    patrolBotWebhookAuth?: string;
    videoProduceBotId?: string | null;
    videoProduceBotName?: string;
    videoProduceBotWebhookUrl?: string;
    videoProduceBotWebhookAuth?: string;
  };
  const result = await updateBrandSettings(context.env, auth, brand, body);
  if (!result.ok) return error(result.error, 400);
  invalidateBrandSlugCache(brand.slug, context.env);
  return json(await getBrandSettings(context.env, brand));
};
