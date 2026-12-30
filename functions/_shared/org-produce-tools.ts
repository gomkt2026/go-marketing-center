import type { Env } from './env';
import type { McpPrincipal } from './mcp-auth';
import { getSql } from './db';
import { AGENT_MCP_TOOLS, buildMediaBrief, callPatrolOrgTool, logEvent, PATROL_ORG_TOOL_NAMES, type AgentToolOutcome } from './agent-hub';
import { callMcpTool, MCP_TOOLS } from './mcp-tools';
import { callPlanTool } from './plan-tools';
import { getPlanItem } from './plan-items';
import { noteBotCheck, orgBotDestination, productionStopped, resolveBrandAi, type BrandAi } from './org-ai-settings';

// ============================================================================
// 組織金鑰能用的工具。列出工具和實際呼叫都看同一份清單，沒列到的一律拒絕。
//   produce 製作：讀品牌、領工作、上傳素材、送審
//   review  審核：讀待審、依使用者決定核准或退回
//   patrol  海巡：讀設定、交草稿、領取並回報已核准的回覆
// ============================================================================

interface Tool { name: string; description: string; inputSchema: { type: string; properties?: Record<string, unknown>; required?: readonly string[] } }

const FROM_MCP = [
  'list_brands', 'get_brand_context', 'get_schedule', 'suggest_schedule_item', 'claim_schedule_item', 'release_schedule_item',
  'save_image_asset', 'create_video_upload', 'attach_post_media', 'attach_post_image',
  'submit_pending_post', 'list_pending_posts', 'replace_pending_post', 'list_pending_videos',
];
const FROM_AGENT = ['ping_go', 'list_tasks', 'claim_task', 'report_progress', 'report_asset', 'report_message'];
/** 這些動作要說清楚是哪個 AI，Go 才能核對工作是不是交給它 */
const NEEDS_ASSIGNEE = new Set([
  'claim_schedule_item', 'release_schedule_item', 'submit_pending_post', 'replace_pending_post', 'attach_post_media', 'attach_post_image',
  'claim_task', 'report_progress', 'report_asset', 'report_message',
]);
const NO_BRAND = new Set(['ping_go', 'list_brands', 'list_tasks', 'ack_notice']);

const ACK_TOOL: Tool = {
  name: 'ack_notice',
  description: '收到 Go 通知後立刻回報接手。帶通知裡的 noticeId。',
  inputSchema: {
    type: 'object',
    properties: {
      noticeId: { type: 'string', description: '通知裡的 noticeId' },
      notice_id: { type: 'string', description: '跟 noticeId 一樣，擇一填' },
      organization: { type: 'string', description: '組織代碼，用通知裡的 organization' },
      brand: { type: 'string', description: '品牌 slug，用通知裡的 brand' },
    },
    additionalProperties: false,
  },
};

const REVIEW_TOOLS = [
  'list_brands', 'get_brand_context', 'get_schedule', 'get_performance', 'get_portfolio',
  'list_pending_posts', 'approve_and_schedule_post', 'reject_or_revise_post', 'update_pending_post',
  'list_pending_replies', 'approve_threads_reply', 'send_threads_reply', 'skip_threads_reply',
  'list_pending_videos', 'approve_video_output', 'return_video_output',
];

const EXTRA = {
  brand: { type: 'string', description: '品牌 slug，用通知裡的 brand' },
  brand_slug: { type: 'string', description: '跟 brand 一樣，擇一填；兩個都填要一致' },
  organization: { type: 'string', description: '組織代碼，用通知裡的 organization。有填就會核對' },
};
const ASSIGNEE = { assignee_id: { type: 'string', description: '你的識別碼，用通知裡的 assigneeId' } };

function withFields(tool: Tool, fields: Record<string, unknown>, required: string[] = []): Tool {
  const own = (tool.inputSchema.required ?? []).filter((key) => key !== 'brand' && key !== 'brand_slug');
  return {
    name: tool.name, description: tool.description,
    inputSchema: { ...tool.inputSchema, properties: { ...(tool.inputSchema.properties ?? {}), ...fields }, required: [...new Set([...own, ...required])] },
  };
}
const find = (list: readonly unknown[], name: string) => (list as Tool[]).find((tool) => tool.name === name) as Tool;

const PRODUCE_TOOLS: Tool[] = [
  ACK_TOOL,
  ...FROM_AGENT.map((name) => find(AGENT_MCP_TOOLS, name)), ...FROM_MCP.map((name) => find(MCP_TOOLS, name)),
].map((tool) => tool.name === 'ack_notice' ? tool : withFields(tool, { ...EXTRA, ...ASSIGNEE }, NEEDS_ASSIGNEE.has(tool.name) ? ['assignee_id'] : []));
const PING = withFields(find(AGENT_MCP_TOOLS, 'ping_go'), EXTRA);
const REVIEW_LIST: Tool[] = [PING, ACK_TOOL, ...REVIEW_TOOLS.map((name) => withFields(find(MCP_TOOLS, name), EXTRA))];
const PATROL_LIST: Tool[] = [PING, ACK_TOOL, ...[...PATROL_ORG_TOOL_NAMES].filter((name) => name !== 'ack_notice').map((name) => withFields(find(AGENT_MCP_TOOLS, name), EXTRA))];

/** 還沒轉換的組織，審核金鑰先照原本能用的範圍，避免現有流程中斷。 */
async function orgRow(env: Env, organizationId: string) {
  const rows = await getSql(env)`
    SELECT o.id, o.slug, o.name, coalesce(s.migration_status, 'legacy') AS status
    FROM organizations o LEFT JOIN organization_ai_settings s ON s.organization_id = o.id WHERE o.id = ${organizationId}::uuid
  `;
  return rows[0] as { id: string; slug: string; name: string; status: string } | undefined;
}

export async function orgToolList(env: Env, principal: McpPrincipal): Promise<Tool[]> {
  if (principal.keyRole === 'produce') return PRODUCE_TOOLS;
  if (principal.keyRole === 'patrol') return PATROL_LIST;
  const org = principal.organizationId ? await orgRow(env, principal.organizationId) : undefined;
  return org?.status === 'legacy' ? [PING, ACK_TOOL, ...(MCP_TOOLS as unknown as Tool[])] : REVIEW_LIST;
}

const str = (value: unknown, max = 2000) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 組織金鑰的唯一入口。先核對工具、組織、品牌，再交給各工具。 */
export async function callOrgTool(
  env: Env, principal: McpPrincipal, name: string, raw: Record<string, unknown>, origin: string,
): Promise<AgentToolOutcome> {
  const no = (error: string, brandSlug: string | null = null, extra: Record<string, unknown> = {}): AgentToolOutcome => ({ ok: false, brandSlug, payload: { error, ...extra } });
  const org = principal.organizationId ? await orgRow(env, principal.organizationId) : undefined;
  if (!org || !principal.keyRole) return no('這把金鑰沒有對應的組織');
  if (!(await orgToolList(env, principal)).some((tool) => tool.name === name)) return no('這把金鑰不能使用這個工具');

  const wantedOrg = str(raw.organization, 80);
  if (wantedOrg && ![org.slug, org.id, org.name].includes(wantedOrg)) return no(`這條連線屬於「${org.name}」，不能處理其他組織的工作`);
  const slug = str(raw.brand, 40);
  const other = str(raw.brand_slug, 40);
  if (slug && other && slug !== other) return no('brand 和 brand_slug 不一致，請用通知裡的品牌');
  const brandSlug = slug || other;
  if (brandSlug && !principal.user.brandSlugs.includes(brandSlug)) return no(`「${org.name}」沒有這個啟用中的品牌：${brandSlug}`, null);
  const args: Record<string, unknown> = { ...raw, ...(brandSlug ? { brand: brandSlug, brand_slug: brandSlug } : {}) };
  delete args.organization;

  if (name === 'ping_go') {
    await getSql(env)`UPDATE mcp_api_keys SET ping_at = now() WHERE id = ${principal.keyId}::uuid`;
  }
  if (name === 'ack_notice') {
    const { ackNotice } = await import('./notice-ack');
    const noticeId = str(raw.noticeId, 40) || str(raw.notice_id, 40);
    const acked = await ackNotice(env, noticeId, { organizationId: org.id, brandIds: principal.user.brandIds });
    if (!acked.ok) return no(acked.error ?? '沒有回報成功');
    return { ok: true, brandSlug: brandSlug || null, payload: { summary: acked.already ? '這則通知先前已接手' : '已回報接手', noticeId } };
  }
  if (principal.keyRole !== 'produce') {
    if (name === 'ping_go') {
      return { ok: true, brandSlug: null, payload: { summary: `已連上 Go：${org.name}（${principal.keyRole === 'review' ? '審核' : '海巡'}）`, organization: { slug: org.slug, name: org.name } } };
    }
    if (principal.keyRole === 'patrol') {
      const outcome = await callPatrolOrgTool(env, principal, name, args);
      if (outcome.ok) {
        const brandId = brandSlug ? principal.user.brandIds[principal.user.brandSlugs.indexOf(brandSlug)] : null;
        const { touchNoticeFromTool } = await import('./notice-ack');
        await touchNoticeFromTool(env, brandId ?? null, name, args);
      }
      return outcome;
    }
    const reviewed = await callMcpTool(env, principal.user, principal.keyId, name, args, origin);
    if (reviewed.ok) {
      const brandId = brandSlug ? principal.user.brandIds[principal.user.brandSlugs.indexOf(brandSlug)] : null;
      const { touchNoticeFromTool } = await import('./notice-ack');
      await touchNoticeFromTool(env, brandId ?? null, name, args);
    }
    return reviewed;
  }

  // ---- 以下是共用製作連線 ----
  const assigneeId = str(raw.assignee_id, 40) || str(raw.assigneeId, 40);
  if (assigneeId && !UUID_RE.test(assigneeId)) return no('assignee_id 格式不對，請用通知裡的 assigneeId', brandSlug || null);
  const bot = assigneeId ? await orgBotDestination(env, org.id, ['produce', 'video'], assigneeId) : null;
  if (assigneeId && !bot) return no('這個組織沒有這個製作 AI，請用通知裡的 assigneeId', brandSlug || null);
  if (NEEDS_ASSIGNEE.has(name) && !bot) return no('請帶通知裡的 assigneeId（參數名 assignee_id）', brandSlug || null);
  const assignee = bot ? { id: assigneeId, name: bot.botName ?? '' } : null;

  if (name === 'ping_go') {
    if (assignee) await noteBotCheck(env, org.id, assignee.id, 'ping');
    return {
      ok: true, brandSlug: null,
      payload: {
        summary: `已連上 Go：${org.name} 的共用製作連線${assignee ? `，確認是「${assignee.name}」` : ''}`,
        organization: { slug: org.slug, name: org.name }, brandCount: principal.user.brandSlugs.length, assignee,
        status: org.status === 'active' ? '使用中' : org.status === 'switching' ? '切換中，只能完成已領取的工作' : '還沒開始切換，先只確認連線',
      },
    };
  }
  if (name === 'list_brands') {
    await getSql(env)`UPDATE mcp_api_keys SET list_at = now() WHERE id = ${principal.keyId}::uuid`;
    if (assignee) await noteBotCheck(env, org.id, assignee.id, 'list');
    const rows = await getSql(env)`
      SELECT slug, name, tagline, ai_paused FROM brands WHERE organization_id = ${org.id}::uuid AND is_active = true ORDER BY name
    ` as Array<{ slug: string; name: string; tagline: string | null; ai_paused: boolean }>;
    return {
      ok: true, brandSlug: null,
      payload: {
        summary: `「${org.name}」有 ${rows.length} 個品牌`, organization: { slug: org.slug, name: org.name },
        brands: rows.map((row) => ({ slug: row.slug, name: row.name, tagline: row.tagline, paused: row.ai_paused })),
      },
    };
  }

  if (!brandSlug && !NO_BRAND.has(name)) return no('請指定品牌，用通知裡的 brand');
  const brandId = brandSlug ? principal.user.brandIds[principal.user.brandSlugs.indexOf(brandSlug)] : null;
  if (name === 'list_tasks') return listOrgTasks(env, org, brandId, brandSlug || null, assignee);
  const ai = brandId ? await resolveBrandAi(env, brandId) : null;
  if (!brandId || !ai?.org || ai.org.organizationId !== org.id || !ai.isActive) return no('這個品牌已不在這個組織', brandSlug || null);
  const brand = { id: brandId, slug: brandSlug };

  const readOnly = ['get_brand_context', 'get_schedule', 'list_pending_posts', 'list_pending_videos'].includes(name);
  if (!readOnly && org.status === 'legacy') return no('這個組織還沒開始切換，這條連線先只能讀取。請等管理者按「開始切換」', brandSlug);
  /** 能不能開始新的工作。已經領到的可以做完。 */
  const stopped = (): string | null => productionStopped(ai) ?? (ai.org?.canDraft ? null : '組織已關閉外部 AI 交稿');

  switch (name) {
    case 'get_schedule':
      return { ...await callPlanTool(env, brand, `bot:${assignee?.id ?? 'org'}`, name, args, assignee?.id ?? null), brandSlug };
    case 'suggest_schedule_item': {
      const reason = stopped() ?? (ai.org.mode === 'external' ? null : '這個組織由 Go 製作，不收外部 AI 的建議');
      if (reason) return no(reason, brandSlug);
      return { ...await callPlanTool(env, brand, `bot:${assignee?.id ?? 'org'}`, name, args), brandSlug };
    }
    case 'claim_schedule_item':
    case 'release_schedule_item': {
      const item = await getPlanItem(env, brandId, str(args.schedule_item_id, 40));
      if (!item) return no('這個品牌的行程沒有這一篇', brandSlug);
      if (name === 'claim_schedule_item' && item.plan.stage === 'assigned') {
        const reason = stopped();
        if (reason) return no(reason, brandSlug);
      }
      const claimed = { ...await callPlanTool(env, brand, `bot:${assignee!.id}`, name, args, assignee!.id), brandSlug };
      if (claimed.ok) {
        const { touchNoticeFromTool } = await import('./notice-ack');
        await touchNoticeFromTool(env, brandId, name, args);
      }
      return claimed;
    }
    case 'submit_pending_post': {
      const submitted = { ...await submit(env, ai, brand, args, assignee!, stopped), brandSlug };
      if (submitted.ok) {
        const { touchNoticeFromTool } = await import('./notice-ack');
        await touchNoticeFromTool(env, brandId, name, args);
      }
      return submitted;
    }
    case 'replace_pending_post': {
      const postId = str(args.post_id, 40);
      const rows = UUID_RE.test(postId) ? await getSql(env)`
        SELECT assignee_id, assignee_name FROM pending_confirmations WHERE id = ${postId}::uuid AND brand_id = ${brandId}::uuid
      ` : [];
      const row = rows[0] as { assignee_id: string | null; assignee_name: string | null } | undefined;
      if (!row) return no('這個品牌沒有這篇待審稿', brandSlug);
      if (row.assignee_id !== assignee!.id) return no(row.assignee_id ? `這篇由「${row.assignee_name ?? '另一個 AI'}」負責，不能替換` : '這篇不是你交的，不能替換', brandSlug);
      const { replacePendingPost } = await import('./review-publish-tools');
      const result = await replacePendingPost(env, principal.user, {
        brandSlug, postId, revision: Number(args.revision), body: str(args.body, 6000), media: args.media,
        title: str(args.title, 120) || undefined, decidedBy: `bot:${assignee!.id}`,
      });
      if (!result.ok) return no(result.error ?? '沒有替換成功', brandSlug);
      return { ok: true, brandSlug, payload: { summary: '已替換，仍在待審', revision: result.item.revision, status: result.item.status } };
    }
    case 'attach_post_media':
    case 'attach_post_image': {
      // 只能補到自己負責、還沒核准的那一篇，不能動到已排程的貼文
      const contentId = str(args.content_id, 40);
      const mine = UUID_RE.test(contentId) ? await getSql(env)`
        SELECT 1 FROM agent_tasks t JOIN contents c ON c.id = t.content_id
        WHERE t.content_id = ${contentId}::uuid AND t.brand_id = ${brandId}::uuid AND c.brand_id = ${brandId}::uuid AND t.assignee_id = ${assignee!.id}::uuid
          AND t.status IN ('claimed', 'in_progress', 'needs_review') AND c.status IN ('draft', 'pending_review', 'needs_revision')
        LIMIT 1
      ` : [];
      if (!mine.length) return no('只能把素材補到你領取的任務那篇，而且還沒核准。請帶任務 brief 裡的 content_id', brandSlug);
      return callMcpTool(env, principal.user, principal.keyId, name, args, origin);
    }
    case 'claim_task': case 'report_progress': case 'report_asset': case 'report_message': {
      const tasked = { ...await orgTask(env, brand, principal.keyId, name, args, assignee!, stopped), brandSlug };
      if (tasked.ok) {
        const { touchNoticeFromTool } = await import('./notice-ack');
        await touchNoticeFromTool(env, brandId, name, args);
      }
      return tasked;
    }
    case 'list_pending_posts': {
      const { listPendingPosts } = await import('./review-publish-tools');
      const wanted = str(args.status, 20);
      const listed = await listPendingPosts(env, principal.user, brandSlug, wanted === 'revise' || wanted === 'rejected' || wanted === 'approved' ? wanted : 'pending');
      if (!('items' in listed)) return no(String(listed.error), brandSlug);
      return { ok: true, brandSlug, payload: { items: assignee ? listed.items.filter((item) => item.assignee_id === assignee.id) : listed.items } };
    }
    default: {
      const produced = await callMcpTool(env, principal.user, principal.keyId, name, args, origin);
      if (produced.ok) {
        const { touchNoticeFromTool } = await import('./notice-ack');
        await touchNoticeFromTool(env, brandId, name, args);
      }
      return produced;
    }
  }
}

type Assignee = { id: string; name: string };

async function submit(
  env: Env, ai: BrandAi, brand: { id: string; slug: string }, args: Record<string, unknown>, assignee: Assignee, stopped: () => string | null,
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const no = (error: string) => ({ ok: false, payload: { error } });
  const { submitPostForReview } = await import('./post-submit');
  const planId = str(args.schedule_item_id, 40);
  if (planId) {
    const item = await getPlanItem(env, brand.id, planId);
    if (!item) return no('這個品牌的行程沒有這一篇');
    const reason = item.status === 'revise' && item.plan.stage === 'assigned' ? stopped() : null;
    if (reason) return no(reason);
  } else {
    const key = str(args.client_key, 180);
    if (!key) return no('請給固定的 client_key，同一篇重送時才不會變成兩篇');
    const rows = await getSql(env)`
      SELECT id, status, revision, assignee_id, assignee_name, coalesce(production_mode, 'external') AS mode, payload ? 'plan' AS planned
      FROM pending_confirmations WHERE brand_id = ${brand.id}::uuid AND client_key = ${key}
    `;
    const old = rows[0] as { id: string; status: string; revision: number; assignee_id: string | null; assignee_name: string | null; mode: string; planned: boolean } | undefined;
    if (old) {
      if (old.planned) return no('這個編號是行程上的工作，請用 schedule_item_id 交稿');
      if (old.mode !== 'external') return no('這篇不是外部 AI 製作的，不能接手');
      if (old.assignee_id && old.assignee_id !== assignee.id) return no(`這篇由「${old.assignee_name ?? '另一個 AI'}」負責，請停止製作`);
      if (old.status === 'pending' || old.status === 'approved' || old.status === 'rejected') {
        return {
          ok: old.status !== 'rejected',
          payload: old.status === 'rejected' ? { error: '這個 client_key 的稿之前沒有被採用，沒有重送' } : {
            summary: old.status === 'pending' ? '這篇已經送過，正在待審，沒有新增或修改' : '這篇已經核准，沒有新增或修改',
            duplicate: true, pendingId: old.id, status: old.status, revision: Number(old.revision),
          },
        };
      }
    } else {
      const reason = stopped() ?? (ai.org?.mode === 'external' ? null : '這個組織由 Go 製作，不收外部 AI 的獨立草稿');
      if (reason) return no(reason);
    }
  }
  return submitPostForReview(env, { brand, args, agent: `bot:${assignee.id}`, assignee });
}

async function listOrgTasks(
  env: Env, org: { id: string; slug: string; name: string }, brandId: string | null, brandSlug: string | null, assignee: Assignee | null,
): Promise<AgentToolOutcome> {
  const rows = await getSql(env)`
    SELECT t.id, t.kind, t.title, left(t.instruction, 1200) AS instruction, t.status, t.step, t.content_id, t.created_at,
           t.assignee_id, t.assignee_name, b.slug AS brand, b.name AS brand_name, b.ai_paused, s.paused, s.migration_status, s.can_draft
    FROM agent_tasks t
    JOIN brands b ON b.id = t.brand_id AND b.is_active = true
    JOIN organization_ai_settings s ON s.organization_id = b.organization_id
    WHERE b.organization_id = ${org.id}::uuid AND (${brandId}::uuid IS NULL OR t.brand_id = ${brandId}::uuid)
      AND (${assignee?.id ?? null}::uuid IS NULL OR t.assignee_id = ${assignee?.id ?? null}::uuid)
      AND t.production_mode = 'external' AND t.status IN ('queued', 'claimed', 'in_progress')
    ORDER BY t.created_at LIMIT 20
  ` as Array<Record<string, unknown>>;
  const tasks = rows.map(({ ai_paused, paused, migration_status, can_draft, assignee_id, assignee_name, ...row }) => ({
    ...row, organization: org.slug, assigneeId: assignee_id, assigneeName: assignee_name,
    canClaim: row.status === 'queued' && Boolean(assignee) && assignee_id === assignee?.id && !ai_paused && !paused && Boolean(can_draft) && migration_status === 'active',
  }));
  return {
    ok: true, brandSlug,
    payload: {
      summary: tasks.length ? `有 ${tasks.length} 個任務${assignee ? '' : '。帶 assignee_id 才會標出你能領的'}` : '目前沒有任務',
      organization: { slug: org.slug, name: org.name }, tasks,
    },
  };
}

async function orgTask(
  env: Env, brand: { id: string; slug: string }, keyId: string, name: string, args: Record<string, unknown>, assignee: Assignee, stopped: () => string | null,
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const sql = getSql(env);
  const no = (error: string) => ({ ok: false, payload: { error } });
  const taskId = str(args.task_id, 40);
  const rows = UUID_RE.test(taskId) ? await sql`
    SELECT id, kind, status, content_id, title, instruction, assignee_id, assignee_name, production_mode
    FROM agent_tasks WHERE id = ${taskId}::uuid AND brand_id = ${brand.id}::uuid
  ` : [];
  const task = rows[0] as {
    id: string; kind: string; status: string; content_id: string | null; title: string | null; instruction: string;
    assignee_id: string | null; assignee_name: string | null; production_mode: string | null;
  } | undefined;
  if (!task) return no(taskId ? '這個品牌沒有這個任務' : '請帶 task_id');
  if (task.assignee_id !== assignee.id || task.production_mode !== 'external') return no(task.assignee_id ? `這個任務由「${task.assignee_name ?? '另一個 AI'}」負責，請停止` : '這個任務沒有交給外部 AI');
  const event = (params: Omit<Parameters<typeof logEvent>[1], 'brandId' | 'connectorId' | 'agent' | 'taskId'>) => logEvent(env, {
    brandId: brand.id, connectorId: null, agent: assignee.name || '外部 AI', taskId: task.id, ...params,
  });

  if (name === 'claim_task') {
    const reason = task.status === 'queued' ? stopped() : null;
    if (reason) return no(reason);
    const claimed = await sql`
      UPDATE agent_tasks SET status = 'claimed', claimed_by_key_id = ${keyId}::uuid, claimed_at = now(), updated_at = now()
      WHERE id = ${task.id}::uuid AND status = 'queued' AND assignee_id = ${assignee.id}::uuid
      RETURNING id
    `;
    if (!claimed.length) {
      return no(task.status === 'cancelled' ? '這個任務已取消，請停止' : ['done', 'failed', 'needs_review'].includes(task.status) ? '這個任務已經做完，請停止'
        : '這個任務已被領取，請停止。如果是你自己先前領取、做到一半，直接做完並用 report_progress 回報，不用再領取');
    }
    const media = task.kind === 'card' || task.kind === 'video';
    await event({ type: 'progress', status: 'claimed', message: '已領取任務' });
    return {
      ok: true,
      payload: {
        summary: media ? '已領取，照 brief 做' : '已領取，開始做吧', task: { id: task.id, kind: task.kind, title: task.title, instruction: task.instruction, brand: brand.slug },
        ...(media ? { brief: await buildMediaBrief(env, brand.id, task.kind as 'card' | 'video', task.content_id) } : {}),
      },
    };
  }
  if (!['claimed', 'in_progress', 'needs_review'].includes(task.status)) {
    return no(task.status === 'queued' ? '請先用 claim_task 領取' : task.status === 'cancelled' ? '這個任務已取消，請停止' : '這個任務已經結束');
  }
  if (name === 'report_progress') {
    const status = ['in_progress', 'needs_review', 'done', 'failed'].includes(str(args.status, 20)) ? str(args.status, 20) : 'in_progress';
    const step = str(args.step, 120) || null;
    const saved = await sql`
      UPDATE agent_tasks SET status = ${status}, step = coalesce(${step}, step), updated_at = now(), claimed_by_key_id = ${keyId}::uuid,
        completed_at = CASE WHEN ${status} IN ('done', 'failed') THEN now() ELSE completed_at END
      WHERE id = ${task.id}::uuid AND assignee_id = ${assignee.id}::uuid AND status IN ('claimed', 'in_progress', 'needs_review')
      RETURNING id
    `;
    if (!saved.length) return no('這個任務剛剛被取消或改派，請停止');
    await event({ type: 'progress', step, status, message: str(args.message) });
    return { ok: true, payload: { summary: '已更新進度' } };
  }
  if (name === 'report_asset') {
    const url = str(args.url, 1000);
    const { mediaBelongsElsewhere } = await import('./post-submit');
    const { publicMediaProblem } = await import('./post-media');
    if (!/^https?:\/\//.test(url)) return no('網址要是 http(s)');
    const problem = publicMediaProblem(env, url) ?? await mediaBelongsElsewhere(env, brand.id, [url]);
    if (problem) return no(problem);
    if (task.content_id) {
      await sql`
        INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
        SELECT v.id, ${str(args.kind, 20) === 'video' ? 'video' : 'image'}::asset_type, ${url}, ${JSON.stringify({ source: 'org_produce', taskId: task.id })}::jsonb
        FROM contents c JOIN content_versions v ON v.content_id = c.id
        WHERE c.id = ${task.content_id}::uuid AND c.brand_id = ${brand.id}::uuid AND c.status IN ('draft', 'pending_review', 'needs_revision')
        ORDER BY v.version_number DESC LIMIT 1
      `;
    }
    await event({ type: 'asset', message: str(args.caption, 500) || null, assetUrl: url, payload: { kind: str(args.kind, 20) || 'image' } });
    return { ok: true, payload: { summary: '已收到產出' } };
  }
  const message = str(args.message);
  if (!message) return no('訊息是空的');
  await event({ type: 'message', message });
  return { ok: true, payload: { summary: 'Go 主控台已收到' } };
}

/** 個人金鑰只供查詢。已轉換的組織不能用它產稿、審核或發布。 */
export async function personalWriteBlocked(env: Env, args: Record<string, unknown>): Promise<string | null> {
  const ids = ['post_id', 'reply_id', 'video_id', 'content_id'].map((key) => str(args[key], 40)).filter((id) => UUID_RE.test(id));
  const slugs = [str(args.brand, 40), str(args.brand_slug, 40)].filter(Boolean);
  const rows = await getSql(env)`
    SELECT 1 FROM brands b JOIN organization_ai_settings s ON s.organization_id = b.organization_id AND s.migration_status = 'active'
    WHERE b.slug = ANY(${slugs}::text[])
      OR b.id IN (SELECT brand_id FROM pending_confirmations WHERE id = ANY(${ids}::uuid[]))
      OR b.id IN (SELECT brand_id FROM threads_reply_targets WHERE id = ANY(${ids}::uuid[]))
      OR b.id IN (SELECT brand_id FROM video_jobs WHERE id = ANY(${ids}::uuid[]))
      OR b.id IN (SELECT brand_id FROM contents WHERE id = ANY(${ids}::uuid[]))
    LIMIT 1
  `;
  return rows.length ? '個人金鑰只供你本人查詢資料。製作請用組織的共用製作連線，審核請用組織的審核連線或到 Go 待審頁' : null;
}
