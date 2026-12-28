import type { Env } from './env';
import { getSql } from './db';

export interface CutoverHoldRow {
  id: string;
  organizationId: string;
  brandId: string;
  brandSlug: string;
  brandName: string;
  entitySource: 'pending_confirmations' | 'agent_tasks';
  entityId: string;
  title: string;
  video: boolean;
  fromName: string | null;
  toName: string | null;
  heldAt: string;
}

let schemaReady = false;

export async function ensureCutoverHoldSchema(env: Env): Promise<boolean> {
  if (schemaReady) return true;
  const rows = await getSql(env)`
    SELECT to_regclass('cutover_work_holds') IS NOT NULL AS ok
  `;
  schemaReady = Boolean((rows[0] as { ok: boolean } | undefined)?.ok);
  return schemaReady;
}

export interface ExternalCutoverPreviewRow {
  entitySource: string;
  entityId: string;
  brandSlug: string;
  brandName: string;
  title: string;
  video: boolean;
  stage: string;
  fromAssigneeId: string | null;
  fromAssigneeName: string | null;
  targetBotId: string | null;
  targetBotName: string | null;
  willHold: boolean;
  keepClaim: boolean;
}

/** 與 complete_external_org_cutover 內 md5(string_agg(...)) 一致 */
export async function externalCutoverDigest(env: Env, organizationId: string): Promise<{ digest: string; preview: ExternalCutoverPreviewRow[] }> {
  if (!(await ensureCutoverHoldSchema(env))) {
    return { digest: '', preview: [] };
  }
  const sql = getSql(env);
  const digestRows = await sql`
    WITH cfg AS (
      SELECT produce_bot_id, coalesce(video_bot_id, produce_bot_id) AS video_bot_id
      FROM organization_ai_settings WHERE organization_id = ${organizationId}::uuid
    ),
    work AS (
      SELECT w.entity_source, w.entity_id, w.brand_slug, w.brand_name, w.title, w.video, w.stage, w.assignee_id, w.assignee_name,
        CASE WHEN w.video THEN cfg.video_bot_id ELSE cfg.produce_bot_id END AS target_bot_id,
        CASE WHEN w.video THEN vb.name ELSE pb.name END AS target_bot_name
      FROM cfg
      LEFT JOIN produce_bots pb ON pb.id = cfg.produce_bot_id
      LEFT JOIN video_produce_bots vb ON vb.id = coalesce(cfg.video_bot_id, cfg.produce_bot_id),
      (
        SELECT 'pending_confirmations'::TEXT AS entity_source, p.id AS entity_id, b.slug AS brand_slug, b.name AS brand_name,
          coalesce(p.title, left(p.body, 60), '未命名') AS title,
          coalesce(p.payload->'plan'->>'format' = 'video', false) OR p.video_kind IS NOT NULL AS video,
          CASE WHEN p.payload->'plan'->>'stage' = 'working' THEN 'working'
            WHEN p.payload->'plan'->>'stage' = 'failed' THEN 'failed' ELSE 'waiting' END AS stage,
          p.assignee_id, p.assignee_name
        FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
        WHERE b.organization_id = ${organizationId}::uuid AND p.kind = 'post' AND p.status = 'revise'
          AND ((p.payload ? 'plan' AND p.payload->'plan'->>'mode' = 'external'
            AND p.payload->'plan'->>'stage' IN ('assigned', 'working', 'failed'))
            OR (NOT p.payload ? 'plan' AND p.decided_at IS NOT NULL AND coalesce(p.production_mode, 'external') = 'external'))
        UNION ALL
        SELECT 'agent_tasks', t.id, b.slug, b.name, coalesce(t.title, left(t.instruction, 60), '未命名'), t.kind = 'video',
          CASE WHEN t.status IN ('claimed', 'in_progress') THEN 'working' WHEN t.status = 'failed' THEN 'failed' ELSE 'waiting' END,
          t.assignee_id, t.assignee_name
        FROM agent_tasks t JOIN brands b ON b.id = t.brand_id
        WHERE b.organization_id = ${organizationId}::uuid AND t.kind NOT IN ('review', 'reply')
          AND t.status IN ('queued', 'claimed', 'in_progress', 'failed')
          AND coalesce(t.production_mode, 'external') = 'external'
      ) w
    ),
    snap AS (
      SELECT md5(coalesce(string_agg(
        entity_source || ':' || entity_id::TEXT || ':' || stage || ':' || coalesce(assignee_id::TEXT, '') || ':' || target_bot_id::TEXT,
        '|' ORDER BY entity_source, entity_id
      ), '')) AS digest FROM work
    )
    SELECT work.*, snap.digest FROM work, snap ORDER BY entity_source, entity_id
  `;
  const list = digestRows as Array<Record<string, unknown>>;
  const emptyDigest = await sql`SELECT md5('') AS d`;
  const digestStr = list.length ? String(list[0].digest) : String((emptyDigest[0] as { d: string }).d);
  const preview = list.map((r) => {
    const stage = String(r.stage);
    const fromId = (r.assignee_id as string | null) ?? null;
    const targetId = (r.target_bot_id as string | null) ?? null;
    const keepClaim = stage === 'working' && Boolean(fromId && targetId && fromId === targetId);
    return {
      entitySource: String(r.entity_source),
      entityId: String(r.entity_id),
      brandSlug: String(r.brand_slug),
      brandName: String(r.brand_name),
      title: String(r.title ?? ''),
      video: Boolean(r.video),
      stage,
      fromAssigneeId: fromId,
      fromAssigneeName: (r.assignee_name as string | null) ?? null,
      targetBotId: targetId,
      targetBotName: (r.target_bot_name as string | null) ?? null,
      willHold: !keepClaim,
      keepClaim,
    };
  });
  return { digest: digestStr, preview };
}

export interface CutoverWorkSnap {
  entity_source: string;
  entity_id: string;
  stage: string;
  assignee_id: string | null;
  target_bot_id: string | null;
}

export async function isEntityHeld(env: Env, entitySource: string, entityId: string): Promise<boolean> {
  if (!(await ensureCutoverHoldSchema(env))) return false;
  const rows = await getSql(env)`
    SELECT 1 FROM cutover_work_holds
    WHERE entity_source = ${entitySource} AND entity_id = ${entityId}::uuid AND status = 'held' LIMIT 1
  `;
  return rows.length > 0;
}

export async function heldEntityFilter(env: Env, entityIds: string[]): Promise<Set<string>> {
  if (!entityIds.length || !(await ensureCutoverHoldSchema(env))) return new Set();
  const rows = await getSql(env)`
    SELECT entity_id::TEXT AS id FROM cutover_work_holds
    WHERE entity_id = ANY(${entityIds}::uuid[]) AND status = 'held'
  `;
  return new Set((rows as Array<{ id: string }>).map((r) => r.id));
}

export async function isBotRetired(env: Env, organizationId: string, botId: string): Promise<boolean> {
  if (!(await ensureCutoverHoldSchema(env))) return false;
  const rows = await getSql(env)`
    SELECT 1 FROM organization_retired_produce_bots
    WHERE organization_id = ${organizationId}::uuid AND bot_id = ${botId}::uuid LIMIT 1
  `;
  return rows.length > 0;
}

export async function upsertWorkHold(
  env: Env, organizationId: string, brandId: string, entitySource: 'pending_confirmations' | 'agent_tasks',
  entityId: string, userId: string | null, toBotId: string,
): Promise<void> {
  if (!(await ensureCutoverHoldSchema(env))) return;
  const sql = getSql(env);
  const names = await sql`
    SELECT pb.id, pb.name, 'produce' AS kind FROM produce_bots pb WHERE pb.id = ${toBotId}::uuid AND pb.organization_id = ${organizationId}::uuid
    UNION ALL
    SELECT vb.id, vb.name, 'video' FROM video_produce_bots vb WHERE vb.id = ${toBotId}::uuid AND vb.organization_id = ${organizationId}::uuid
  `;
  const bot = names[0] as { id: string; name: string } | undefined;
  if (!bot) return;
  await sql`
    INSERT INTO cutover_work_holds (organization_id, brand_id, entity_source, entity_id, batch_id, to_assignee_id, to_assignee_name, prior_status, held_by, status)
    SELECT ${organizationId}::uuid, ${brandId}::uuid, ${entitySource}, ${entityId}::uuid, gen_random_uuid(),
      ${bot.id}::uuid, ${bot.name}, 'reassigned', ${userId}::uuid, 'held'
    WHERE NOT EXISTS (
      SELECT 1 FROM cutover_work_holds h WHERE h.entity_source = ${entitySource} AND h.entity_id = ${entityId}::uuid AND h.status = 'held'
    )
  `;
}

/** 管理者開始製作：解除暫停並建立製作通知 */
export async function releaseCutoverHolds(
  env: Env, organizationId: string, userId: string, holdIds: string[],
): Promise<{ ok: true; started: number; skipped: string[] } | { ok: false; error: string }> {
  if (!(await ensureCutoverHoldSchema(env))) return { ok: false, error: '資料庫尚未更新' };
  if (!holdIds.length) return { ok: false, error: '請選擇要開始的工作' };
  const org = await (await import('./org-ai-settings')).getOrgAi(env, organizationId);
  if (!org || org.paused) return { ok: false, error: '組織暫停製作，無法開始' };
  if (org.status === 'switching') return { ok: false, error: '組織仍在切換中' };
  const sql = getSql(env);
  const rows = await sql`
    SELECT h.id, h.entity_source, h.entity_id, h.brand_id, h.to_assignee_id,
      coalesce(p.scheduled_at, p.created_at) AS due_at, p.payload->'plan'->>'format' AS format
    FROM cutover_work_holds h
    LEFT JOIN pending_confirmations p ON h.entity_source = 'pending_confirmations' AND p.id = h.entity_id
    WHERE h.organization_id = ${organizationId}::uuid AND h.status = 'held' AND h.id = ANY(${holdIds}::uuid[])
  `;
  if (!rows.length) return { ok: false, error: '找不到所選的暫停工作' };
  const { deliver, notifyAgentTask } = await import('./bot-notify');
  const { notifyAssigned } = await import('./plan-items');
  const skipped: string[] = [];
  let started = 0;
  for (const row of rows as Array<Record<string, unknown>>) {
    const due = row.due_at ? new Date(String(row.due_at)) : null;
    if (due && due.getTime() < Date.now()) {
      skipped.push('預計發布時間已過，請先修改時間');
      continue;
    }
    const holdId = String(row.id);
    const entityId = String(row.entity_id);
    const updated = await sql`
      UPDATE cutover_work_holds SET status = 'released', released_at = now(), released_by = ${userId}::uuid, updated_at = now()
      WHERE id = ${holdId}::uuid AND status = 'held' RETURNING id
    `;
    if (!updated.length) continue;
    const versionKey = `cutover-release:${holdId}`;
    if (row.entity_source === 'pending_confirmations') {
      await notifyAssigned(env, String(row.brand_id), [entityId], versionKey);
      const notice = await sql`SELECT id FROM bot_notices WHERE entity_id = ${entityId}::uuid AND version_key = ${versionKey} ORDER BY created_at DESC LIMIT 1`;
      const nid = (notice[0] as { id: string } | undefined)?.id;
      if (nid) await deliver(env, nid);
    } else {
      const t = await sql`SELECT title, instruction, kind FROM agent_tasks WHERE id = ${entityId}::uuid`;
      const task = t[0] as { title: string; instruction: string; kind: string } | undefined;
      if (task) {
        await notifyAgentTask(env, String(row.brand_id), { taskId: entityId, title: task.title, instruction: task.instruction, kind: task.kind === 'video' ? 'video' : 'instruction', versionKey });
        const notice = await sql`SELECT id FROM bot_notices WHERE entity_id = ${entityId}::uuid AND version_key = ${versionKey} ORDER BY created_at DESC LIMIT 1`;
        const nid = (notice[0] as { id: string } | undefined)?.id;
        if (nid) await deliver(env, nid);
      }
    }
    started += 1;
  }
  return { ok: true, started, skipped };
}

export async function listHeldWork(env: Env, organizationId: string): Promise<CutoverHoldRow[]> {
  if (!(await ensureCutoverHoldSchema(env))) return [];
  const rows = await getSql(env)`
    SELECT h.id, h.organization_id, h.brand_id, b.slug AS brand_slug, b.name AS brand_name,
      h.entity_source, h.entity_id::TEXT AS entity_id,
      coalesce(p.title, left(p.body, 50), t.title, left(t.instruction, 50), '未命名') AS title,
      coalesce(p.payload->'plan'->>'format' = 'video', false) OR p.video_kind IS NOT NULL OR t.kind = 'video' AS video,
      h.from_assignee_name, h.to_assignee_name, h.held_at::TEXT AS held_at
    FROM cutover_work_holds h
    JOIN brands b ON b.id = h.brand_id
    LEFT JOIN pending_confirmations p ON h.entity_source = 'pending_confirmations' AND p.id = h.entity_id
    LEFT JOIN agent_tasks t ON h.entity_source = 'agent_tasks' AND t.id = h.entity_id
    WHERE h.organization_id = ${organizationId}::uuid AND h.status = 'held'
    ORDER BY h.held_at, b.name
  `;
  return (rows as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    organizationId: String(r.organization_id),
    brandId: String(r.brand_id),
    brandSlug: String(r.brand_slug),
    brandName: String(r.brand_name),
    entitySource: r.entity_source as CutoverHoldRow['entitySource'],
    entityId: String(r.entity_id),
    title: String(r.title ?? ''),
    video: Boolean(r.video),
    fromName: (r.from_assignee_name as string | null) ?? null,
    toName: (r.to_assignee_name as string | null) ?? null,
    heldAt: String(r.held_at),
  }));
}