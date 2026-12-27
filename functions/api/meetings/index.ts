import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth, isSuperAdmin, canAccessBrand, forbidden } from '../../_shared/auth';
import { getSql } from '../../_shared/db';
import { rowsToCamel } from '../../_shared/case';
import { json, error } from '../../_shared/response';
import { logActivity } from '../../_shared/activity';
import { canSeeMeeting, orgCount, personaEnabled } from '../../_shared/meeting-access';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SPEAKERS = 6;

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const sql = getSql(context.env);
  const rows = await sql`
    SELECT m.*,
           coalesce(array_agg(DISTINCT mp.agent_id::text) FILTER (WHERE mp.agent_id IS NOT NULL), '{}') AS participant_agent_ids,
           coalesce(array_agg(DISTINCT mp.user_id::text) FILTER (WHERE mp.user_id IS NOT NULL), '{}') AS participant_user_ids,
           coalesce(array_agg(DISTINCT a.brand_id::text) FILTER (WHERE a.brand_id IS NOT NULL), '{}') AS brand_ids
    FROM meetings m
    LEFT JOIN meeting_participants mp ON mp.meeting_id = m.id
    LEFT JOIN ai_agents a ON a.id = mp.agent_id
    GROUP BY m.id
    ORDER BY m.created_at DESC
    LIMIT 200
  `;
  const visible = (rows as Record<string, unknown>[])
    .filter((r) => canSeeMeeting(auth, r.brand_id as string | null, (r.brand_ids as string[]) ?? []));
  return json({ meetings: rowsToCamel(visible) });
};

/** 開一場會議。參加的人物要逐一指定；跨組織只有總管理員能開，而且要明確同意。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const body = await context.request.json().catch(() => ({})) as {
    title?: string;
    topic?: string;
    agentIds?: unknown;
    allowCrossOrg?: boolean;
    kickoff?: boolean;
    mode?: 'standard' | 'live_editors';
  };
  const topic = body.topic?.trim() ?? '';
  const title = (body.title?.trim() || topic).slice(0, 80);
  if (!title) return error('請寫下要討論什麼', 400);
  const agentIds = [...new Set(Array.isArray(body.agentIds) ? body.agentIds.map(String) : [])].filter((id) => UUID_RE.test(id));
  if (agentIds.length < 2) return error('請至少選兩位 AI 人物', 400);
  if (agentIds.length > MAX_SPEAKERS) return error(`一場最多 ${MAX_SPEAKERS} 位 AI 人物`, 400);
  const mode = body.mode === 'standard' ? 'standard' : 'live_editors';

  const sql = getSql(context.env);
  const agentRows = await sql`
    SELECT a.id, a.persona, b.id AS brand_id, b.slug, b.organization_id
    FROM ai_agents a
    JOIN agent_roles r ON r.id = a.role_id
    JOIN brands b ON b.id = a.brand_id
    WHERE a.id = ANY(${agentIds}::uuid[]) AND a.is_active = true AND b.is_active = true AND r.code = 'brand_ai'
  `;
  const agents = (agentRows as { id: string; persona: Record<string, unknown> | null; brand_id: string; slug: string; organization_id: string | null }[]);
  if (agents.some((a) => !canAccessBrand(auth, a.brand_id))) return forbidden();
  if (agents.length !== agentIds.length || agents.some((a) => !personaEnabled(a.persona))) {
    return error('有人物不存在或已停用，請重新選擇', 400);
  }
  const crossOrg = orgCount(agents.map((a) => ({ orgId: a.organization_id, brandId: a.brand_id }))) > 1;
  if (crossOrg && !isSuperAdmin(auth)) return forbidden('只能邀請自己組織的 AI 人物');
  if (crossOrg && body.allowCrossOrg !== true) return error('這場會包含其他組織的品牌，請先勾選同意', 400);

  // 會議必須掛一個品牌（資料表限制），用第一位選的人物
  const host = agents.find((a) => a.id === agentIds[0]) ?? agents[0];
  const meetingRows = await sql`
    INSERT INTO meetings (brand_id, title, topic, status, initiated_by_type, initiated_by_user_id, mode, metadata)
    VALUES (${host.brand_id}::uuid, ${title}, ${topic || null}, 'in_progress', 'user', ${auth.id}::uuid, ${mode},
            ${JSON.stringify({ crossOrg, brandSlugs: [...new Set(agents.map((a) => a.slug))] })}::jsonb)
    RETURNING *
  `;
  const meetingId = (meetingRows[0] as { id: string }).id;
  await sql`
    INSERT INTO meeting_participants (meeting_id, participant_type, user_id)
    VALUES (${meetingId}::uuid, 'user', ${auth.id}::uuid)
  `;
  await sql`
    INSERT INTO meeting_participants (meeting_id, participant_type, agent_id)
    SELECT ${meetingId}::uuid, 'ai_agent', x FROM unnest(${agentIds}::uuid[]) AS x
  `;

  await logActivity(context.env, {
    brandId: host.brand_id,
    actorType: 'user',
    actorUserId: auth.id,
    action: 'meeting.created',
    entityType: 'meeting',
    entityId: meetingId,
    afterState: { title, crossOrg, brands: agents.map((a) => a.slug) },
  });

  // 一般會議先讓每位各自表態一輪；輪流聊由前端逐則推進
  let aiError: string | null = null;
  if (mode === 'standard' && body.kickoff !== false && context.env.OPENAI_API_KEY) {
    try {
      const { runAgentRound } = await import('../../_shared/meeting-ai');
      await runAgentRound(context.env, meetingId);
    } catch (e) {
      aiError = e instanceof Error ? e.message : 'AI 開場失敗';
    }
  }

  return json({ meeting: rowsToCamel(meetingRows as Record<string, unknown>[])[0], aiError }, 201);
};
