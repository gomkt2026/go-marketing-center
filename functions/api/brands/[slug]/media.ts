import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { getSql } from '../../../_shared/db';
import { json, error, failLoad } from '../../../_shared/response';
import { createTasks, listConnectors, listTasks, updateTaskStatus } from '../../../_shared/agent-hub';
import { visibleBrandIds } from '../../../_shared/brand-settings';

/** 圖卡與影片：派給外部 Agent 做，這裡看進度與成品。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  if (!(await visibleBrandIds(context.env, auth)).includes(brand.id)) return error('沒有這個品牌的權限', 403);
  try {
    const sql = getSql(context.env);
    const [tasks, connectors, posts] = await Promise.all([
      listTasks(context.env, [brand.id]),
      listConnectors(context.env, [brand.id]),
      sql`
        SELECT c.id, c.title, c.target_platform::text AS platform, c.status::text AS status,
          (SELECT min(pj.scheduled_at) FROM publishing_jobs pj WHERE pj.content_id = c.id AND pj.status = 'scheduled') AS scheduled_at
        FROM contents c
        WHERE c.brand_id = ${brand.id}::uuid
          AND c.status::text NOT IN ('published', 'cancelled', 'failed', 'archived', 'rejected')
        ORDER BY scheduled_at ASC NULLS LAST, c.updated_at DESC
        LIMIT 30
      `,
    ]);
    return json({
      tasks: tasks.filter((t) => t.kind === 'card' || t.kind === 'video'),
      agents: connectors.filter((c) => c.enabled).map((c) => ({
        agent: c.agent, paused: c.paused, connected: Boolean(c.keyPrefix), lastSeenAt: c.lastSeenAt,
      })),
      posts: (posts as Record<string, unknown>[]).map((p) => ({
        id: String(p.id),
        title: (p.title as string | null) ?? null,
        platform: String(p.platform),
        status: String(p.status),
        scheduledAt: (p.scheduled_at as string | null) ?? null,
      })),
    });
  } catch (e) {
    return failLoad('brand-media', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能派任務', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  if (!(await visibleBrandIds(context.env, auth)).includes(brand.id)) return error('沒有這個品牌的權限', 403);
  const body = await context.request.json().catch(() => ({})) as {
    action?: 'create' | 'done' | 'retry' | 'cancel';
    kind?: string;
    agent?: string;
    instruction?: string;
    contentId?: string | null;
    count?: number;
    taskId?: string;
  };
  try {
    if (body.action === 'create') {
      if (body.kind !== 'card' && body.kind !== 'video') return error('請選圖卡或影片', 400);
      if (body.agent !== 'muse' && body.agent !== 'grokbot') return error('請選 Grokbot 或 Muse', 400);
      const instruction = (body.instruction ?? '').trim();
      const contentId = body.contentId && /^[0-9a-f-]{36}$/i.test(body.contentId) ? body.contentId : null;
      if (!instruction && !contentId) return error('請選一篇貼文，或寫要做什麼', 400);
      const count = Math.min(Math.max(Math.round(Number(body.count) || 1), 1), 5);
      const label = body.kind === 'card' ? '圖卡' : '短影音';
      let created = 0;
      let skipped: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const result = await createTasks(context.env, {
          brandIds: [brand.id],
          agent: body.agent,
          kind: body.kind,
          title: `${label}${count > 1 ? ` ${i + 1}/${count}` : ''}`,
          instruction: (instruction || `幫這篇貼文做${label}`).slice(0, 4000),
          contentId,
          createdBy: auth.id,
        });
        created += result.created;
        skipped = result.skipped;
      }
      if (!created) return error(`這個品牌還沒接 ${body.agent === 'grokbot' ? 'Grokbot' : 'Muse'}，請到「連接我的 AI」接好`, 400);
      return json({ created, skipped }, 201);
    }
    if (!body.taskId || !/^[0-9a-f-]{36}$/i.test(body.taskId)) return error('缺少任務 id', 400);
    const status = body.action === 'cancel' ? 'cancelled' : body.action === 'done' ? 'done' : body.action === 'retry' ? 'queued' : null;
    if (!status) return error('未知的動作', 400);
    const ok = await updateTaskStatus(context.env, [brand.id], body.taskId, status);
    if (!ok) return error('找不到這個任務', 404);
    return json({ ok: true });
  } catch (e) {
    console.error('[brand-media]', body.action, e);
    return error('任務處理失敗', 500);
  }
};
