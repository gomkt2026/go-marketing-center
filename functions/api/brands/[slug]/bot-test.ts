import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { error } from '../../../_shared/response';
import { SETTINGS_MOVED } from '../../../_shared/org-ai-settings';

/** 通知對象由組織設定，測試也改到組織 AI 設定頁。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  return error(SETTINGS_MOVED, 409);
};
