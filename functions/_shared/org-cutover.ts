import type { Env } from './env';
import { getSql } from './db';
import { ensurePendingSchema } from './pending-flow';
import { assignProduction, getOrgAi, orgBotDestination, resolveBrandAi, UPLOAD_VIDEO_HINT, type OrgAi, type ProductionMode } from './org-ai-settings';

// ============================================================================
// 組織切換 AI：預覽 → 開始切換（暫停派工）→ 確認 → 完成（停用舊連線、恢復派工）。
// 完成前可以取消並恢復原狀。已領取的工作一律留在原本負責的 AI，不會因切換重做。
// ============================================================================

export interface OpenWork {
  kind: 'plan' | 'draft' | 'task';
  id: string; brandId: string; brandSlug: string; brandName: string; title: string;
  video: boolean;
  /** waiting 還沒人領；working 已領取；returned 退回修改中 */
  stage: 'waiting' | 'working' | 'returned';
  claimedAt: string | null;
  assigneeId: string | null; assigneeName: string | null;
  /** 通知已經送到原本的 AI */
  notified: boolean;
}

interface SnapshotBrand {
  brandId: string; reviewBotId: string | null; patrolBotId: string | null; videoBotId: string | null;
  connectors: Array<{ agent: string; enabled: boolean; hasWebhook: boolean; canPatrol: boolean; produceBotId: string | null }>;
}

async function snapshotOf(env: Env, organizationId: string): Promise<Map<string, SnapshotBrand>> {
  const rows = await getSql(env)`SELECT migration_snapshot FROM organization_ai_settings WHERE organization_id = ${organizationId}::uuid`;
  const list = (rows[0] as { migration_snapshot: { brands?: SnapshotBrand[] } | null } | undefined)?.migration_snapshot?.brands ?? [];
  return new Map(list.map((brand) => [brand.brandId, brand]));
}

/** 轉換前派出的工作沒有記負責人，照當時的品牌設定推回去。推不出來就回 null，請管理者指定。 */
function originalBot(brand: SnapshotBrand | undefined, agent: string | null, video: boolean): string | null {
  if (!brand) return null;
  const main = brand.connectors.find((c) => c.agent === 'grokbot' && c.produceBotId) ?? brand.connectors.find((c) => c.produceBotId);
  if (video && brand.videoBotId) return brand.videoBotId;
  return brand.connectors.find((c) => c.agent === agent)?.produceBotId ?? main?.produceBotId ?? null;
}

async function botNames(env: Env, organizationId: string): Promise<Map<string, string>> {
  const rows = await getSql(env)`
    SELECT id, name FROM produce_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT id, name FROM video_produce_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT id, name FROM review_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT id, name FROM patrol_bots WHERE organization_id = ${organizationId}::uuid
  `;
  return new Map((rows as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]));
}

/** 外部 AI 手上還沒完成的工作。待審和已核准的不算，照原流程走。 */
export async function openExternalWork(env: Env, organizationId: string): Promise<OpenWork[]> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const [rows, snapshot, names] = await Promise.all([
    sql`
      SELECT CASE WHEN p.payload ? 'plan' THEN 'plan' ELSE 'draft' END AS kind, p.id, p.brand_id, b.slug, b.name, coalesce(p.title, left(p.body, 40)) AS title,
        coalesce(p.payload->'plan'->>'format' = 'video', false) OR p.video_kind IS NOT NULL AS video,
        CASE WHEN p.payload->'plan'->>'stage' = 'working' THEN 'working' WHEN p.payload ? 'plan' THEN 'waiting' ELSE 'returned' END AS stage,
        p.payload->'plan'->>'claimedAt' AS claimed_at, coalesce(p.payload->'plan'->>'claimedBy', p.submitted_by_agent) AS agent,
        p.assignee_id, p.assignee_name, p.scheduled_at AS sort_at
      FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
      WHERE b.organization_id = ${organizationId}::uuid AND b.is_active AND p.kind = 'post' AND p.status = 'revise'
        AND CASE WHEN p.payload ? 'plan'
          THEN p.payload->'plan'->>'stage' IN ('assigned', 'working') AND p.payload->'plan'->>'mode' = 'external'
          ELSE p.decided_at IS NOT NULL AND coalesce(p.production_mode, CASE WHEN p.submitted_by_agent = 'go' OR p.submitted_by_agent LIKE 'user:%' THEN 'own' ELSE 'external' END) = 'external' END
      UNION ALL
      SELECT 'task', t.id, t.brand_id, b.slug, b.name, coalesce(t.title, left(t.instruction, 40)), t.kind = 'video',
        CASE WHEN t.status = 'queued' THEN 'waiting' ELSE 'working' END, t.claimed_at::text, t.agent, t.assignee_id, t.assignee_name, t.created_at
      FROM agent_tasks t JOIN brands b ON b.id = t.brand_id
      WHERE b.organization_id = ${organizationId}::uuid AND b.is_active AND t.kind NOT IN ('review', 'reply')
        AND t.status IN ('queued', 'claimed', 'in_progress') AND coalesce(t.production_mode, 'external') = 'external'
        AND t.created_at > now() - interval '60 days'
      ORDER BY 13 NULLS LAST LIMIT 300
    `,
    snapshotOf(env, organizationId), botNames(env, organizationId),
  ]);
  const list = rows as Array<Record<string, unknown>>;
  const ids = list.map((row) => String(row.id));
  const sent = ids.length ? await sql`
    SELECT DISTINCT entity_id FROM bot_notices WHERE entity_id = ANY(${ids}::uuid[]) AND status = 'sent' AND kind IN ('produce', 'video_produce', 'task')
  ` : [];
  const notified = new Set((sent as Array<{ entity_id: string }>).map((row) => row.entity_id));
  return list.map((row) => {
    const video = Boolean(row.video);
    const assigneeId = (row.assignee_id as string | null) ?? originalBot(snapshot.get(String(row.brand_id)), row.agent as string | null, video);
    return {
      kind: row.kind as OpenWork['kind'], id: String(row.id), brandId: String(row.brand_id), brandSlug: String(row.slug), brandName: String(row.name),
      title: String(row.title ?? ''), video, stage: row.stage as OpenWork['stage'], claimedAt: (row.claimed_at as string | null) ?? null,
      assigneeId: assigneeId && names.has(assigneeId) ? assigneeId : null,
      assigneeName: assigneeId ? names.get(assigneeId) ?? (row.assignee_name as string | null) : null,
      notified: notified.has(String(row.id)),
    };
  });
}

export interface BrandChange {
  id: string; slug: string; name: string; aiPaused: boolean; patrolEnabled: boolean;
  before: { produce: string | null; video: string | null; review: string | null; patrol: string | null };
}

/** 每個品牌轉換前由誰負責。轉換後全部用組織設定。 */
export async function brandsBefore(env: Env, organizationId: string): Promise<BrandChange[]> {
  const [rows, snapshot, names] = await Promise.all([
    getSql(env)`SELECT id, slug, name, ai_paused, patrol_enabled FROM brands WHERE organization_id = ${organizationId}::uuid AND is_active ORDER BY name`,
    snapshotOf(env, organizationId), botNames(env, organizationId),
  ]);
  const name = (id: string | null | undefined) => (id ? names.get(id) ?? null : null);
  return (rows as Array<{ id: string; slug: string; name: string; ai_paused: boolean; patrol_enabled: boolean }>).map((row) => {
    const old = snapshot.get(row.id);
    const produce = name(originalBot(old, null, false));
    return {
      id: row.id, slug: row.slug, name: row.name, aiPaused: row.ai_paused, patrolEnabled: row.patrol_enabled,
      before: {
        produce, video: name(old?.videoBotId) ?? produce, review: name(old?.reviewBotId),
        patrol: name(old?.patrolBotId) ?? (old?.connectors.some((c) => c.enabled && c.canPatrol) ? '原本的品牌執行端' : null),
      },
    };
  });
}

export interface Check { id: string; label: string; done: boolean; hint: string }

/** 啟用某個製作方式之前要完成的事。全部打勾才能完成切換。 */
export async function switchChecks(env: Env, org: OrgAi, target: ProductionMode, work: OpenWork[]): Promise<Check[]> {
  const sql = getSql(env);
  const [settings, keys, checks, names] = await Promise.all([
    sql`SELECT s.review_test, EXISTS (SELECT 1 FROM user_line_bindings l WHERE l.user_id = s.review_user_id) AS bound FROM organization_ai_settings s WHERE s.organization_id = ${org.organizationId}::uuid`,
    sql`SELECT created_at FROM mcp_api_keys WHERE organization_id = ${org.organizationId}::uuid AND key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NULL LIMIT 1`,
    sql`SELECT * FROM organization_ai_bot_checks WHERE organization_id = ${org.organizationId}::uuid`,
    botNames(env, org.organizationId),
  ]);
  const { review_test: test, bound } = (settings[0] ?? {}) as { review_test: { userId?: string; ok?: boolean } | null; bound?: boolean };
  const state = new Map((checks as Array<Record<string, unknown>>).map((row) => [String(row.bot_id), row]));
  const out: Check[] = [];
  // 外部 AI 版只檢查組織目前選定的製作／審核 AI，不把舊工作負責人列入清單
  const makers = new Set<string>();
  if (target === 'external') {
    if (org.bots.produce?.id) makers.add(org.bots.produce.id);
    if (org.bots.video?.id && org.bots.video.id !== org.bots.produce?.id) makers.add(org.bots.video.id);
  }
  for (const row of work) if (target === 'go' && row.assigneeId) makers.add(row.assigneeId);

  if (target === 'external') {
    out.push({ id: 'produce_bot', label: '選好產稿 AI', done: Boolean(org.bots.produce?.hasUrl && org.bots.produce.hasAuth), hint: '填名稱、通知網址和驗證資料' });
  }
  if (target === 'external' || makers.size) {
    out.push({ id: 'key', label: '建立組織的共用製作連線', done: keys.length > 0, hint: '產生金鑰，加到你的 AI 工具' });
  }
  for (const id of makers) {
    const row = state.get(id);
    // 重新產生金鑰之後，要用新的金鑰再呼叫一次才算
    const since = Date.parse(String((keys[0] as { created_at: string } | undefined)?.created_at ?? ''));
    const fresh = (at: unknown) => Boolean(at) && Date.parse(String(at)) >= since;
    const connected = fresh(row?.ping_at) && fresh(row?.list_at);
    out.push({
      id: `connect:${id}`, label: `「${names.get(id) ?? '原本的 AI'}」改用組織連線`, done: connected,
      hint: fresh(row?.ping_at) && !fresh(row?.list_at) ? '已呼叫 ping_go，還差 list_brands' : '按「傳送測試通知」，請它用組織連線呼叫 ping_go 和 list_brands',
    });
    out.push({
      id: `notice:${id}`, label: `「${names.get(id) ?? '原本的 AI'}」收得到通知`, done: row?.webhook_ok === true,
      hint: row?.webhook_error ? `上次測試失敗：${String(row.webhook_error)}` : '按「傳送測試通知」',
    });
  }
  if (target === 'go') {
    out.push({ id: 'reviewer', label: 'LINE 審核者已綁定', done: Boolean(org.reviewUserId && org.reviewLineEnabled && bound), hint: '選一位審核者並完成 LINE 綁定' });
    out.push({ id: 'reviewer_test', label: 'LINE 測試通知成功', done: Boolean(test?.ok && test.userId === org.reviewUserId), hint: '按「傳送測試通知」，在 LINE 收到就完成' });
  } else {
    out.push({ id: 'review_bot', label: '選好審核 bot', done: Boolean(org.bots.review?.hasUrl && org.bots.review.hasAuth), hint: '填名稱、通知網址和驗證資料' });
    out.push({
      id: 'review_bot_test', label: '審核 bot 收得到通知', done: Boolean(org.bots.review && state.get(org.bots.review.id)?.webhook_ok === true), hint: '按「傳送測試通知」',
    });
  }
  const lost = work.filter((row) => !row.assigneeId && row.stage !== 'waiting');
  if (lost.length) out.push({ id: 'unknown', label: `${lost.length} 件製作中的工作要指定由誰完成`, done: false, hint: '在下方工作清單改派' });
  return out;
}

type Result = { ok: true; note?: string } | { ok: false; error: string };

/** 開始切換：先暫停派新工作，並記下每件工作原本由誰負責。只影響還沒轉換的組織。 */
export async function startSwitch(env: Env, organizationId: string, target: ProductionMode, userId: string): Promise<Result> {
  const org = await getOrgAi(env, organizationId);
  if (!org) return { ok: false, error: '找不到組織' };
  if (org.status !== 'legacy') return { ok: false, error: org.status === 'switching' ? '已經在切換中' : '這個組織已經完成轉換' };
  const work = await openExternalWork(env, organizationId);
  const sql = getSql(env);
  const { listOrgKeys } = await import('./mcp-auth');
  const keys = await listOrgKeys(env, organizationId);
  if (target === 'external' && !keys.some((key) => key.role === 'produce' && !key.superseded)) return { ok: false, error: '請先建立組織的共用製作連線' };
  if (target === 'external' && !org.bots.produce) return { ok: false, error: '請先選好產稿 AI' };
  if (target === 'go') {
    const checks = await switchChecks(env, org, 'go', []);
    const missing = checks.find((check) => !check.done);
    if (missing) return { ok: false, error: `還沒完成：${missing.label}` };
  }
  const stamped = work.filter((row) => row.assigneeId).map((row) => ({ id: row.id, kind: row.kind, assigneeId: row.assigneeId, name: row.assigneeName }));
  // 同一個語句：狀態改成切換中，工作蓋上負責的 AI，並記住原樣，取消時才能還原
  const rows = await sql`
    WITH s AS (
      UPDATE organization_ai_settings SET migration_status = 'switching', target_mode = ${target}, updated_at = now(), updated_by = ${userId}::uuid,
        switch_state = jsonb_build_object('startedAt', now(), 'startedBy', ${userId}::text, 'stamped', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', p.id, 'mode', p.production_mode, 'assigneeId', p.assignee_id, 'assigneeName', p.assignee_name,
            'claimedBy', p.payload->'plan'->>'claimedBy'))
          FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
          WHERE b.organization_id = ${organizationId}::uuid AND p.id = ANY(${stamped.filter((r) => r.kind !== 'task').map((r) => r.id)}::uuid[])
        ), '[]'::jsonb), 'tasks', ${JSON.stringify(stamped.filter((r) => r.kind === 'task').map((r) => r.id))}::jsonb)
      WHERE organization_id = ${organizationId}::uuid AND migration_status = 'legacy'
      RETURNING organization_id
    ), w AS (
      SELECT (r->>'id')::uuid AS id, (r->>'assigneeId')::uuid AS assignee_id, r->>'name' AS name FROM jsonb_array_elements(${JSON.stringify(stamped)}::jsonb) r
      WHERE EXISTS (SELECT 1 FROM s)
    ), a AS (
      UPDATE pending_confirmations p SET assignee_id = w.assignee_id, assignee_name = w.name, production_mode = coalesce(p.production_mode, 'external')
      FROM w WHERE p.id = w.id RETURNING p.id
    ), t AS (
      UPDATE agent_tasks t SET assignee_id = w.assignee_id, assignee_name = w.name, production_mode = 'external' FROM w WHERE t.id = w.id RETURNING t.id
    )
    SELECT organization_id FROM s
  `;
  return rows.length ? { ok: true } : { ok: false, error: '狀態剛剛被改過，請重新整理' };
}

/** 取消切換：恢復成原本的狀態。完成後就不能再用這個。 */
export async function cancelSwitch(env: Env, organizationId: string, userId: string): Promise<Result> {
  const sql = getSql(env);
  const rows = await sql`
    WITH old AS (
      SELECT organization_id, switch_state FROM organization_ai_settings
      WHERE organization_id = ${organizationId}::uuid AND migration_status = 'switching' FOR UPDATE
    ), s AS (
      UPDATE organization_ai_settings x SET migration_status = 'legacy', switch_state = NULL, updated_at = now(), updated_by = ${userId}::uuid
      FROM old WHERE x.organization_id = old.organization_id RETURNING x.organization_id
    ), w AS (
      SELECT (r->>'id')::uuid AS id, r->>'mode' AS mode, (r->>'assigneeId')::uuid AS assignee_id, r->>'assigneeName' AS name, r->>'claimedBy' AS claimed_by
      FROM old, jsonb_array_elements(coalesce(old.switch_state->'stamped', '[]'::jsonb)) r
    ), a AS (
      UPDATE pending_confirmations p SET production_mode = w.mode, assignee_id = w.assignee_id, assignee_name = w.name,
        payload = CASE WHEN p.payload->'plan'->>'stage' = 'working' AND w.claimed_by IS NOT NULL
          THEN jsonb_set(p.payload, '{plan,claimedBy}', to_jsonb(w.claimed_by)) ELSE p.payload END
      FROM w WHERE p.id = w.id AND p.status IN ('revise', 'pending') RETURNING p.id
    ), t AS (
      UPDATE agent_tasks t SET assignee_id = NULL, assignee_name = NULL, production_mode = NULL
      FROM old WHERE t.id::text IN (SELECT jsonb_array_elements_text(coalesce(old.switch_state->'tasks', '[]'::jsonb)))
        AND t.status IN ('queued', 'claimed', 'in_progress') RETURNING t.id
    )
    SELECT organization_id FROM s
  `;
  if (!rows.length) return { ok: false, error: '現在不是切換中，不能取消' };
  // 切換期間採用、還沒決定由誰做的，退回建議，請使用者照原本方式再採用一次
  await sql`
    UPDATE pending_confirmations p SET payload = jsonb_set(p.payload, '{plan,stage}', '"suggested"'), updated_at = now()
    FROM brands b WHERE b.id = p.brand_id AND b.organization_id = ${organizationId}::uuid AND p.status = 'revise'
      AND p.payload->'plan'->>'stage' = 'assigned' AND p.payload->'plan'->>'mode' IS NULL
  `;
  await sql`UPDATE bot_notices SET next_retry_at = now() WHERE organization_id = ${organizationId}::uuid AND status = 'pending' AND kind IN ('produce', 'video_produce', 'task')`;
  return { ok: true };
}

/**
 * 完成切換：停用這個組織全部的舊品牌製作金鑰，啟用組織設定，再恢復派工。
 * 已轉換的組織換製作方式也走這裡，只是沒有舊金鑰要停。
 */
export async function completeSwitch(
  env: Env, organizationId: string, target: ProductionMode, userId: string, unfinished: 'keep' | 'reassign',
  cutoverDigest?: string | null,
): Promise<Result> {
  const org = await getOrgAi(env, organizationId);
  if (!org) return { ok: false, error: '找不到組織' };
  if (org.status === 'legacy') return { ok: false, error: '請先按「開始切換」，暫停派出新工作' };
  if (org.status === 'switching' && org.targetMode !== target) return { ok: false, error: '製作方式和開始切換時選的不同，請先取消切換' };
  if (org.status === 'active' && org.mode === target) return { ok: false, error: '目前已經是這種方式' };
  const work = await openExternalWork(env, organizationId);
  const moveAll = target === 'go' && unfinished === 'reassign';
  const checkWork = target === 'external' ? [] : (moveAll ? [] : work);
  const missing = (await switchChecks(env, org, target, checkWork)).filter((check) => !check.done);
  if (missing.length) return { ok: false, error: `還沒完成：${missing.map((check) => check.label).join('、')}` };
  const sql = getSql(env);

  if (target === 'external') {
    const { ensureCutoverHoldSchema } = await import('./cutover-holds');
    if (!(await ensureCutoverHoldSchema(env))) {
      return { ok: false, error: '資料庫尚未更新，請先執行 migration 103_cutover_hold_work.sql' };
    }
    if (!cutoverDigest) return { ok: false, error: '請重新整理頁面，確認工作清單後再完成切換' };
    try {
      const rows = await sql`
        SELECT complete_external_org_cutover(
          ${organizationId}::uuid, ${userId}::uuid, ${cutoverDigest}, ${org.status}, ${org.mode}
        ) AS result
      `;
      const result = (rows[0] as { result: { transferred: number; held: number; keysRevoked: number } }).result;
      const keys = Number(result.keysRevoked ?? 0);
      return {
        ok: true,
        note: [
          `切換完成。已轉移 ${result.transferred ?? 0} 件工作，共 ${result.held ?? 0} 件暫停製作。`,
          keys ? `已停用 ${keys} 把舊的品牌金鑰` : '',
        ].filter(Boolean).join(''),
      };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/工作清單剛剛有變動|正在送出|狀態剛剛|需要更新資料庫|產稿 AI/i.test(msg)) {
        return { ok: false, error: msg.replace(/^.*ERROR:\s*/i, '').split('\n')[0] };
      }
      console.error('[cutover] complete_external', e);
      return { ok: false, error: '完成切換失敗，組織仍是切換中，請稍後再試' };
    }
  }
  const rows = await sql`
    WITH s AS (
      UPDATE organization_ai_settings SET migration_status = 'active', production_mode = ${target}, target_mode = NULL, switched_at = now(),
        review_channel = CASE WHEN ${target}::text = 'go' THEN 'line' ELSE 'review_bot' END,
        switch_state = coalesce(switch_state, '{}'::jsonb) || jsonb_build_object('completedAt', now(), 'completedBy', ${userId}::text, 'from', ${org.status === 'active' ? org.mode : 'legacy'}::text),
        updated_at = now(), updated_by = ${userId}::uuid
      WHERE organization_id = ${organizationId}::uuid AND migration_status = ${org.status} AND production_mode = ${org.mode}
      RETURNING organization_id
    ), k AS (
      UPDATE mcp_api_keys SET revoked_at = now()
      WHERE revoked_at IS NULL AND brand_id IN (SELECT id FROM brands WHERE organization_id IN (SELECT organization_id FROM s))
      RETURNING id
    ), u AS (
      UPDATE mcp_upload_tokens SET expires_at = now() WHERE used_at IS NULL AND key_id IN (SELECT id FROM k) RETURNING key_id
    )
    SELECT (SELECT count(*)::int FROM k) AS keys FROM s
  `;
  if (!rows.length) return { ok: false, error: '狀態剛剛被改過，請重新整理' };
  const moved: string[] = [];
  if (moveAll) {
    for (const row of work) {
      const result = await reassignWork(env, organizationId, { kind: row.kind, id: row.id, to: 'go' });
      if (!result.ok) moved.push(`${row.brandName}「${row.title.slice(0, 20)}」：${result.error}`);
    }
  }
  // 品牌執行端的審核和海巡任務不再使用，稿件都在 Go 待審
  await sql`
    UPDATE agent_tasks t SET status = 'cancelled', completed_at = now(), updated_at = now() FROM brands b
    WHERE b.id = t.brand_id AND b.organization_id = ${organizationId}::uuid AND t.kind IN ('review', 'reply') AND t.status IN ('queued', 'claimed', 'in_progress')
  `;
  const { sent } = await dispatchWaitingWork(env, organizationId);
  const keys = Number((rows[0] as { keys: number }).keys);
  return {
    ok: true,
    note: [
      keys ? `已停用 ${keys} 把舊的品牌金鑰，請到你的 AI 工具移除舊的品牌連線` : '',
      sent ? `已派出 ${sent} 件等候中的工作` : '',
      moved.length ? `有 ${moved.length} 件沒有改派：${moved.slice(0, 3).join('；')}` : '',
    ].filter(Boolean).join('。'),
  };
}

/** 切換期間累積的工作，照新的組織設定只派一次。已通知過原本 AI 的不再派給別人。 */
export async function dispatchWaitingWork(env: Env, organizationId: string): Promise<{ sent: number }> {
  const sql = getSql(env);
  const { deliver, notifyAgentTask } = await import('./bot-notify');
  const { notifyAssigned } = await import('./plan-items');
  const rows = await sql`
    SELECT p.id, p.brand_id, p.assignee_id, p.payload->'plan'->>'mode' AS mode, p.payload->'plan'->>'format' AS format, 'plan' AS kind, p.title, NULL AS instruction,
      n.sent, n.failed, n.waiting
    FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
    CROSS JOIN LATERAL (
      SELECT coalesce(bool_or(status = 'sent'), false) AS sent, coalesce(bool_or(status = 'failed'), false) AS failed,
        (array_agg(id ORDER BY created_at DESC) FILTER (WHERE status = 'pending'))[1] AS waiting
      FROM bot_notices WHERE entity_id = p.id AND kind IN ('produce', 'video_produce')
    ) n
    WHERE b.organization_id = ${organizationId}::uuid AND b.is_active AND p.kind = 'post' AND p.status = 'revise'
      AND p.payload->'plan'->>'stage' = 'assigned' AND coalesce(p.payload->'plan'->>'mode', 'external') = 'external'
    UNION ALL
    SELECT t.id, t.brand_id, t.assignee_id, 'external', CASE WHEN t.kind = 'video' THEN 'video' END, 'task', t.title, t.instruction, n.sent, n.failed, n.waiting
    FROM agent_tasks t JOIN brands b ON b.id = t.brand_id
    CROSS JOIN LATERAL (
      SELECT coalesce(bool_or(status = 'sent'), false) AS sent, coalesce(bool_or(status = 'failed'), false) AS failed,
        (array_agg(id ORDER BY created_at DESC) FILTER (WHERE status = 'pending'))[1] AS waiting
      FROM bot_notices WHERE entity_id = t.id AND kind IN ('task', 'video_produce')
    ) n
    WHERE b.organization_id = ${organizationId}::uuid AND b.is_active AND t.status = 'queued' AND t.kind NOT IN ('review', 'reply')
      AND coalesce(t.production_mode, 'external') = 'external'
  ` as Array<{
    id: string; brand_id: string; assignee_id: string | null; mode: string | null; format: string | null; kind: 'plan' | 'task'; title: string | null; instruction: string | null;
    sent: boolean; failed: boolean; waiting: string | null;
  }>;
  const { heldEntityFilter, ensureCutoverHoldSchema } = await import('./cutover-holds');
  const held = await ensureCutoverHoldSchema(env) ? await heldEntityFilter(env, rows.map((r) => r.id)) : new Set<string>();
  let sent = 0;
  for (const row of rows) {
    if (held.has(row.id)) continue;
    // 原本的 AI 已經收到通知，留給它完成
    if (row.sent && row.assignee_id) continue;
    const ai = await resolveBrandAi(env, row.brand_id);
    if (!ai?.org) continue;
    const to = assignProduction(ai, row.format);
    if (!to.ok) {
      if (row.kind === 'plan') {
        await sql`UPDATE pending_confirmations SET payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify({ stage: 'failed', error: to.error })}::jsonb), updated_at = now() WHERE id = ${row.id}::uuid`;
      }
      continue;
    }
    if (row.kind === 'task') {
      if (to.mode === 'go') {
        await reassignWork(env, organizationId, { kind: 'task', id: row.id, to: 'go' });
        continue;
      }
      await sql`UPDATE agent_tasks SET production_mode = 'external', assignee_id = ${to.botId}::uuid, assignee_name = ${to.botName}, updated_at = now() WHERE id = ${row.id}::uuid AND status = 'queued'`;
    } else {
      const mode = to.mode;
      await sql`
        UPDATE pending_confirmations SET payload = jsonb_set(payload, '{plan,mode}', to_jsonb(${mode}::text)), production_mode = ${mode}, updated_at = now(),
          assignee_id = ${to.mode === 'external' ? to.botId : null}::uuid, assignee_name = ${to.mode === 'external' ? to.botName : null}
        WHERE id = ${row.id}::uuid AND status = 'revise' AND payload->'plan'->>'stage' = 'assigned'
      `;
      // Go 的製作佇列由排程處理，不通知外部
      if (to.mode === 'go') {
        await sql`UPDATE bot_notices SET status = 'cancelled', last_error = '已改由 Go 製作', updated_at = now() WHERE entity_id = ${row.id}::uuid AND kind IN ('produce', 'video_produce') AND status IN ('pending', 'failed')`;
        sent += 1;
        continue;
      }
    }
    if (row.waiting) await deliver(env, row.waiting);
    else if (row.failed) {
      // 切換前就失敗的不自動重送，留在通知紀錄由使用者決定
      await sql`UPDATE bot_notices SET attempts = 8, updated_at = now() WHERE entity_id = ${row.id}::uuid AND status = 'failed'`;
      continue;
    } else if (row.kind === 'plan') await notifyAssigned(env, row.brand_id, [row.id], `switch:${Date.now()}`);
    else await notifyAgentTask(env, row.brand_id, { taskId: row.id, title: row.title, instruction: row.instruction ?? '', kind: row.format === 'video' ? 'video' : 'instruction' });
    sent += 1;
  }
  return { sent };
}

/** 管理者明確改派一件工作。原本的領取和還沒送出的通知都作廢。 */
export async function reassignWork(
  env: Env, organizationId: string, params: { kind: OpenWork['kind']; id: string; to: string; userId?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sql = getSql(env);
  const found = params.kind === 'task'
    ? await sql`SELECT t.brand_id, t.title, t.instruction, t.kind, t.status FROM agent_tasks t JOIN brands b ON b.id = t.brand_id WHERE t.id = ${params.id}::uuid AND b.organization_id = ${organizationId}::uuid`
    : await sql`SELECT p.brand_id, p.title, p.body AS instruction, p.video_kind AS kind, p.status, p.revision, p.decision_comment FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id WHERE p.id = ${params.id}::uuid AND b.organization_id = ${organizationId}::uuid`;
  const row = found[0] as { brand_id: string; title: string | null; instruction: string; kind: string | null; status: string; revision?: number; decision_comment?: string | null } | undefined;
  if (!row) return { ok: false, error: '這個組織沒有這件工作' };
  const orgAi = await getOrgAi(env, organizationId);
  const holdSilent = orgAi?.status === 'switching' && orgAi.targetMode === 'external';
  if (params.kind === 'plan') {
    const { reassignPlanItem } = await import('./plan-items');
    const result = await reassignPlanItem(env, row.brand_id, params.id, params.to === 'go' ? { mode: 'go' } : { mode: 'external', botId: params.to }, false, holdSilent);
    if (result.ok && holdSilent && params.to !== 'go') {
      const { upsertWorkHold } = await import('./cutover-holds');
      await upsertWorkHold(env, organizationId, row.brand_id, 'pending_confirmations', params.id, params.userId ?? null, params.to);
    }
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  }
  const dropNotices = () => sql`
    UPDATE bot_notices SET status = CASE WHEN status = 'sent' THEN 'sent' ELSE 'cancelled' END, version_key = version_key || ':old:' || left(id::text, 8),
      last_error = CASE WHEN status = 'sent' THEN last_error ELSE '已改派' END, updated_at = now()
    WHERE entity_id = ${params.id}::uuid AND kind IN ('produce', 'video_produce', 'task') AND version_key NOT LIKE '%:old:%'
  `;
  const bot = params.to === 'go' ? null : await orgBotDestination(env, organizationId, ['produce', 'video'], params.to);
  if (params.to !== 'go' && !bot) return { ok: false, error: '這個 AI 不屬於這個組織' };
  if (params.kind === 'draft') {
    if (!bot) return { ok: false, error: '獨立草稿不能交給 Go 重做，請改派給另一個 AI，或在待審頁自己修改' };
    const saved = await sql`
      UPDATE pending_confirmations SET assignee_id = ${bot.botId}::uuid, assignee_name = ${bot.botName}, production_mode = 'external', updated_at = now()
      WHERE id = ${params.id}::uuid AND status = 'revise' RETURNING id
    `;
    if (!saved.length) return { ok: false, error: '這篇已經送審或取消' };
    await dropNotices();
    const { notifyContentRevise } = await import('./bot-notify');
    if (!holdSilent) {
      await notifyContentRevise(env, row.brand_id, {
        id: params.id, title: row.title, revision: Number(row.revision), reason: row.decision_comment ?? '沒有填寫意見', kind: row.kind ? 'video' : 'post', originalBody: row.instruction,
      }).catch((e) => console.error('[reassign] 通知失敗', e));
    } else {
      const { upsertWorkHold } = await import('./cutover-holds');
      await upsertWorkHold(env, organizationId, row.brand_id, 'pending_confirmations', params.id, params.userId ?? null, params.to);
    }
    return { ok: true };
  }
  if (!['queued', 'claimed', 'in_progress', 'failed'].includes(row.status)) return { ok: false, error: '這個任務已經結束' };
  if (!bot) {
    if (row.kind === 'video') return { ok: false, error: UPLOAD_VIDEO_HINT };
    const taken = await sql`
      UPDATE agent_tasks SET status = 'cancelled', step = '已改由 Go 製作', completed_at = now(), updated_at = now()
      WHERE id = ${params.id}::uuid AND status = ${row.status} RETURNING id
    `;
    if (!taken.length) return { ok: false, error: '這個任務剛剛被更新了，請重新整理' };
    await dropNotices();
    const { createGoTask } = await import('./agent-hub');
    const problem = await createGoTask(env, row.brand_id, { kind: 'instruction', title: row.title, instruction: row.instruction, createdBy: params.userId ?? null });
    return problem ? { ok: false, error: problem } : { ok: true };
  }
  const saved = await sql`
    UPDATE agent_tasks SET status = 'queued', production_mode = 'external', assignee_id = ${bot.botId}::uuid, assignee_name = ${bot.botName},
      claimed_at = NULL, claimed_by_key_id = NULL, connector_id = NULL, updated_at = now()
    WHERE id = ${params.id}::uuid AND status = ${row.status} RETURNING id
  `;
  if (!saved.length) return { ok: false, error: '這個任務剛剛被更新了，請重新整理' };
  await dropNotices();
  if (!holdSilent) {
    const { notifyAgentTask } = await import('./bot-notify');
    await notifyAgentTask(env, row.brand_id, { taskId: params.id, title: row.title, instruction: row.instruction, kind: row.kind ?? 'instruction' })
      .catch((e) => console.error('[reassign] 通知失敗', e));
  } else {
    const { upsertWorkHold } = await import('./cutover-holds');
    await upsertWorkHold(env, organizationId, row.brand_id, 'agent_tasks', params.id, params.userId ?? null, params.to);
  }
  return { ok: true };
}

/**
 * 品牌換組織（限最高管理者）。原組織的連線、額外通知和未送出的通知同時失效；
 * 製作先暫停，等新組織的管理者到「AI 與通知」確認後才恢復。
 */
export async function moveBrandOrganization(env: Env, brandId: string, organizationId: string | null): Promise<Result> {
  const sql = getSql(env);
  if (organizationId) {
    const org = await sql`SELECT 1 FROM organizations WHERE id::text = ${organizationId}`;
    if (!org.length) return { ok: false, error: '找不到這個組織' };
  }
  await ensurePendingSchema(env);
  const { ensureBotNoticeSchema } = await import('./bot-notify');
  await ensureBotNoticeSchema(env);
  const rows = await sql`
    WITH b AS (
      UPDATE brands SET organization_id = ${organizationId}::uuid, ai_paused = true,
        review_bot_id = NULL, patrol_bot_id = NULL, video_produce_bot_id = NULL, updated_at = now()
      WHERE id = ${brandId}::uuid AND organization_id IS DISTINCT FROM ${organizationId}::uuid RETURNING id
    ), n AS (
      UPDATE bot_notices SET status = 'cancelled', last_error = '品牌已換到另一個組織', updated_at = now()
      WHERE brand_id IN (SELECT id FROM b) AND status IN ('pending', 'failed') RETURNING id
    ), l AS (
      DELETE FROM brand_line_subscribers WHERE brand_id IN (SELECT id FROM b) RETURNING id
    ), k AS (
      UPDATE mcp_api_keys SET revoked_at = now() WHERE brand_id IN (SELECT id FROM b) AND revoked_at IS NULL RETURNING id
    ), p AS (
      -- 派給原組織 AI、還沒交稿的，退回建議，由新組織重新採用
      UPDATE pending_confirmations SET production_mode = NULL, assignee_id = NULL, assignee_name = NULL, updated_at = now(),
        payload = jsonb_set(payload, '{plan}', payload->'plan' || '{"stage":"suggested","mode":null,"claimedBy":null,"claimedAt":null,"error":null}'::jsonb)
      WHERE brand_id IN (SELECT id FROM b) AND status = 'revise' AND payload->'plan'->>'stage' IN ('assigned', 'working', 'failed')
        AND coalesce(payload->'plan'->>'mode', 'external') = 'external' RETURNING id
    ), t AS (
      UPDATE agent_tasks SET status = 'cancelled', step = '品牌已換組織', completed_at = now(), updated_at = now()
      WHERE brand_id IN (SELECT id FROM b) AND status IN ('queued', 'claimed', 'in_progress') RETURNING id
    )
    SELECT id FROM b
  `;
  return rows.length ? { ok: true, note: '已更換組織。製作先暫停，請新組織的管理者到「AI 與通知」確認後恢復' } : { ok: true, note: '組織沒有變更' };
}
