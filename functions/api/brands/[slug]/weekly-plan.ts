import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { generateWeeklyPlan } from '../../../_shared/weekly-plan';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能產計畫', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  try {
    return json(await generateWeeklyPlan(context.env, brand));
  } catch (e) {
    console.error('[weekly-plan]', e);
    return error('週計畫產生失敗，請再試一次', 500);
  }
};
