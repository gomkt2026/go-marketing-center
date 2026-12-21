import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { json, error, failLoad } from '../../_shared/response';
import { createTasks, listTasks, setConnectorPaused, getConnector, updateTaskStatus } from '../../_shared/agent-hub';
import { visibleBrandIds } from '../../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    return json({ tasks: await listTasks(context.env, await visibleBrandIds(context.env, auth)) });
  } catch (e) {
    return failLoad('agents-tasks', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能派任務', 403);
  const allowed = await visibleBrandIds(context.env, auth);
  const body = await context.request.json().catch(() => ({})) as {
    action?: 'create' | 'cancel' | 'done' | 'retry' | 'pause_connector' | 'resume_connector';
    brandIds?: string[];
    agent?: string;
    kind?: string;
    title?: string;
    instruction?: string;
    taskId?: string;
    connectorId?: string;
  };
  try {
    if (body.action === 'create') {
      const brandIds = (body.brandIds ?? []).filter((id) => allowed.includes(id));
      if (!brandIds.length) return error('請選至少一個品牌', 400);
      if (body.agent !== 'muse' && body.agent !== 'grokbot') return error('請選 Muse 或 Grokbot', 400);
      const instruction = (body.instruction ?? '').trim();
      if (instruction.length < 2) return error('請寫要 Agent 做什麼', 400);
      const kind = ['instruction', 'post', 'draft', 'reply'].includes(body.kind ?? '') ? body.kind as 'instruction' : 'instruction';
      const result = await createTasks(context.env, {
        brandIds, agent: body.agent, kind, title: body.title, instruction: instruction.slice(0, 4000), createdBy: auth.id,
      });
      return json(result, 201);
    }
    if (body.action === 'pause_connector' || body.action === 'resume_connector') {
      const connector = body.connectorId ? await getConnector(context.env, body.connectorId) : null;
      if (!connector || !allowed.includes(connector.brandId)) return error('找不到這個 Agent', 404);
      await setConnectorPaused(context.env, connector.id, body.action === 'pause_connector');
      return json({ ok: true });
    }
    if (!body.taskId || !/^[0-9a-f-]{36}$/i.test(body.taskId)) return error('缺少任務 id', 400);
    const status = body.action === 'cancel' ? 'cancelled' : body.action === 'done' ? 'done' : body.action === 'retry' ? 'queued' : null;
    if (!status) return error('未知的動作', 400);
    const ok = await updateTaskStatus(context.env, allowed, body.taskId, status);
    if (!ok) return error('找不到這個任務', 404);
    return json({ ok: true });
  } catch (e) {
    console.error('[agents-tasks]', body.action, e);
    return error('任務處理失敗', 500);
  }
};
