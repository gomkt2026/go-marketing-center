import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { listConnectors } from '../../../_shared/agent-hub';
import { SETTINGS_MOVED } from '../../../_shared/org-ai-settings';

/** 舊的品牌執行端只留著查轉換紀錄。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  try {
    return json({ connectors: await listConnectors(context.env, [brand.id]), readOnly: true });
  } catch (e) {
    console.error('[connectors] list', e);
    return error('Agent 設定載入失敗', 500);
  }
};

/** 不再建立品牌連線，也不再產生品牌製作金鑰。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  return error(SETTINGS_MOVED, 409);
};
