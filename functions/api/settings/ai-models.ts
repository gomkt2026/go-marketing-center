import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireSuperAdmin } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { loadAiSettings, saveAiSetting, testAiModel } from '../../_shared/ai';
import { AI_MODEL_CATALOG, AI_PURPOSES, IMAGE_MODEL_CATALOG, DEFAULT_PURPOSE_MODEL, type AiPurpose } from '../../_shared/ai/models';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  return json({
    catalog: AI_MODEL_CATALOG,
    imageCatalog: IMAGE_MODEL_CATALOG,
    defaults: DEFAULT_PURPOSE_MODEL,
    settings: await loadAiSettings(context.env),
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  const body = await context.request.json().catch(() => ({})) as {
    purpose?: string;
    model?: string;
    test?: boolean;
    reset?: boolean;
  };
  if (body.test && body.model) return json(await testAiModel(context.env, body.model));
  if (!body.purpose || !AI_PURPOSES.includes(body.purpose as AiPurpose)) return error('用途不正確', 400);
  const purpose = body.purpose as AiPurpose;
  const model = body.reset ? DEFAULT_PURPOSE_MODEL[purpose].model : body.model;
  if (!model) return error('缺少模型', 400);
  try {
    return json(await saveAiSetting(context.env, purpose, model, auth.id));
  } catch (e) {
    return error(e instanceof Error ? e.message : '儲存失敗', 400);
  }
};
