import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { json, error, failLoad } from '../../_shared/response';
import { listInbox, updateInboxItem } from '../../_shared/agent-hub';
import { visibleBrandIds } from '../../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    const status = new URL(context.request.url).searchParams.get('status') === 'all' ? 'all' : 'pending';
    return json({ items: await listInbox(context.env, await visibleBrandIds(context.env, auth), status) });
  } catch (e) {
    return failLoad('agents-inbox', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能處理訊息', 403);
  const body = await context.request.json().catch(() => ({})) as { id?: string; action?: string; reply?: string };
  const action = body.action;
  if (!body.id || !/^[0-9a-f-]{36}$/i.test(body.id)) return error('缺少訊息 id', 400);
  if (action !== 'approve' && action !== 'takeover' && action !== 'resolve' && action !== 'save_knowledge') {
    return error('未知的動作', 400);
  }
  try {
    const result = await updateInboxItem(
      context.env, await visibleBrandIds(context.env, auth), body.id, action, auth.id,
      typeof body.reply === 'string' ? body.reply : undefined,
    );
    if (!result.ok) return error(result.message, 400);
    return json(result);
  } catch (e) {
    console.error('[agents-inbox]', e);
    return error('處理失敗', 500);
  }
};
