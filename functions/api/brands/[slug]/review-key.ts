import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { error } from '../../../_shared/response';
import { SETTINGS_MOVED } from '../../../_shared/org-ai-settings';

/** 組織金鑰改到「組織 AI 設定」管理，限組織管理者。 */
export const onRequest: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  return error(SETTINGS_MOVED, 409);
};
