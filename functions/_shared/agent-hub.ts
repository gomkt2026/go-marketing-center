import type { Env } from './env';
import { getSql } from './db';
import type { McpPrincipal } from './mcp-auth';
import { createBrandAgentKey } from './mcp-auth';
import {
  answerFromDocs,
  loadPublishedDocsForRole,
  replaceDocumentRoles,
  rolesForBrand,
  withProductHelp,
} from './product-help';
import { lintCaption } from './caption-lint';
import { SUBMIT_POST_TOOL } from './post-submit-tool';
import { callPlanTool, PLAN_TOOL_NAMES, PLAN_TOOLS } from './plan-tools';
import { loadExistingProfile } from './brand-interview';
import {
  buildMuseReplyBrief,
  ensureMusePatrolSchema,
  ingestMuseReplyCandidates,
  listApprovedMuseReplies,
  mapApprovedReplyForAgent,
  musePublishReply,
  type MuseReplyCandidate,
} from './threads-muse-replies';
import { getReplyQuotaState, replyQuotaIssue, publishReplyTarget } from './threads-replies';
import { getThreadsAccount } from './threads';
import { submitReviewDecision } from './review-flow';

export type AgentKind = 'muse' | 'grokbot';
export type TaskKind = 'instruction' | 'post' | 'draft' | 'reply' | 'card' | 'video' | 'review';
export const TASK_KINDS: TaskKind[] = ['instruction', 'post', 'draft', 'reply', 'card', 'video', 'review'];
export type ReplyPolicy = 'review_all' | 'review_risky' | 'auto';

export const AGENT_LABEL: Record<AgentKind, string> = { muse: 'Muse', grokbot: 'Grokbot' };

export interface AgentConnector {
  id: string;
  brandId: string;
  agent: AgentKind;
  label: string | null;
  externalAgentId: string | null;
  personaId: string | null;
  canPost: boolean;
  canDraft: boolean;
  canReply: boolean;
  canPatrol: boolean;
  platforms: string[];
  monthlyPostQuota: number;
  priority: number;
  claimTimeoutMin: number;
  replyPolicy: ReplyPolicy;
  enabled: boolean;
  paused: boolean;
  lastSeenAt: string | null;
  keyPrefix: string | null;
  postsThisMonth: number;
  createdAt: string;
}

function mapConnector(row: Record<string, unknown>): AgentConnector {
  return {
    id: String(row.id),
    brandId: String(row.brand_id),
    agent: row.agent === 'grokbot' ? 'grokbot' : 'muse',
    label: (row.label as string | null) ?? null,
    externalAgentId: (row.external_agent_id as string | null) ?? null,
    personaId: (row.persona_id as string | null) ?? null,
    canPost: Boolean(row.can_post),
    canDraft: Boolean(row.can_draft),
    canReply: Boolean(row.can_reply),
    canPatrol: Boolean(row.can_patrol),
    platforms: Array.isArray(row.platforms) ? (row.platforms as string[]) : [],
    monthlyPostQuota: Number(row.monthly_post_quota ?? 0),
    priority: Number(row.priority ?? 10),
    claimTimeoutMin: Number(row.claim_timeout_min ?? 30),
    replyPolicy: (['review_all', 'review_risky', 'auto'].includes(String(row.reply_policy)) ? row.reply_policy : 'review_all') as ReplyPolicy,
    enabled: Boolean(row.enabled),
    paused: Boolean(row.paused),
    lastSeenAt: row.last_seen_at ? String(row.last_seen_at) : null,
    keyPrefix: (row.key_prefix as string | null) ?? null,
    postsThisMonth: Number(row.posts_this_month ?? 0),
    createdAt: String(row.created_at),
  };
}

export async function listConnectors(env: Env, brandIds: string[]): Promise<AgentConnector[]> {
  if (!brandIds.length) return [];
  await ensureMusePatrolSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.*, k.key_prefix,
      (SELECT count(*)::int FROM publishing_jobs pj
        WHERE pj.connector_id = c.id AND pj.status = 'published'
          AND pj.published_at >= date_trunc('month', now())) AS posts_this_month
    FROM brand_agent_connectors c
    LEFT JOIN mcp_api_keys k ON k.id = c.mcp_key_id AND k.revoked_at IS NULL
    WHERE c.brand_id = ANY(${brandIds}::uuid[])
    ORDER BY c.priority ASC, c.agent ASC
  `;
  return (rows as Record<string, unknown>[]).map(mapConnector);
}

export async function getConnector(env: Env, connectorId: string): Promise<AgentConnector | null> {
  await ensureMusePatrolSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.*, k.key_prefix, 0 AS posts_this_month
    FROM brand_agent_connectors c
    LEFT JOIN mcp_api_keys k ON k.id = c.mcp_key_id AND k.revoked_at IS NULL
    WHERE c.id = ${connectorId}::uuid
  `;
  return rows[0] ? mapConnector(rows[0] as Record<string, unknown>) : null;
}

export interface ConnectorInput {
  agent: AgentKind;
  label?: string | null;
  externalAgentId?: string | null;
  canPost?: boolean;
  canDraft?: boolean;
  canReply?: boolean;
  canPatrol?: boolean;
  platforms?: string[];
  monthlyPostQuota?: number;
  priority?: number;
  claimTimeoutMin?: number;
  replyPolicy?: ReplyPolicy;
  enabled?: boolean;
  paused?: boolean;
}

const VALID_PLATFORMS = ['threads', 'facebook', 'instagram'];

export async function saveConnector(env: Env, brandId: string, input: ConnectorInput): Promise<AgentConnector> {
  await ensureMusePatrolSchema(env);
  const sql = getSql(env);
  const existingRows = await sql`
    SELECT * FROM brand_agent_connectors WHERE brand_id = ${brandId}::uuid AND agent = ${input.agent} LIMIT 1
  `;
  const existing = existingRows[0] as Record<string, unknown> | undefined;
  const platforms = (input.platforms ?? (existing?.platforms as string[] | undefined) ?? VALID_PLATFORMS)
    .filter((p) => VALID_PLATFORMS.includes(p));
  const policy: ReplyPolicy = input.replyPolicy && ['review_all', 'review_risky', 'auto'].includes(input.replyPolicy)
    ? input.replyPolicy
    : ((existing?.reply_policy as ReplyPolicy | undefined) ?? 'review_all');
  const canPost = false;
  const canDraft = input.canDraft ?? (existing ? Boolean(existing.can_draft) : input.agent === 'grokbot');
  const canReply = input.canReply ?? (existing ? Boolean(existing.can_reply) : false);
  const canPatrol = input.canPatrol ?? (existing ? Boolean(existing.can_patrol) : false);
  const rows = await sql`
    INSERT INTO brand_agent_connectors (
      brand_id, agent, label, external_agent_id, can_post, can_draft, can_reply, can_patrol,
      platforms, monthly_post_quota, priority, claim_timeout_min, reply_policy, enabled, paused
    ) VALUES (
      ${brandId}::uuid, ${input.agent}, ${input.label?.trim() || (existing?.label as string | null) || null}, ${input.externalAgentId?.trim() || (existing?.external_agent_id as string | null) || null},
      ${canPost}, ${canDraft}, ${canReply}, ${canPatrol},
      ${platforms}::text[], ${Math.max(0, Math.round(input.monthlyPostQuota ?? Number(existing?.monthly_post_quota ?? 0)))},
      ${Math.max(1, Math.min(99, Math.round(input.priority ?? Number(existing?.priority ?? 10))))},
      ${Math.max(5, Math.min(720, Math.round(input.claimTimeoutMin ?? Number(existing?.claim_timeout_min ?? 30))))},
      ${policy}, ${input.enabled ?? (existing ? Boolean(existing.enabled) : true)}, ${input.paused ?? (existing ? Boolean(existing.paused) : false)}
    )
    ON CONFLICT (brand_id, agent) DO UPDATE SET
      label = EXCLUDED.label,
      external_agent_id = EXCLUDED.external_agent_id,
      can_post = EXCLUDED.can_post,
      can_draft = EXCLUDED.can_draft,
      can_reply = EXCLUDED.can_reply,
      can_patrol = EXCLUDED.can_patrol,
      platforms = EXCLUDED.platforms,
      monthly_post_quota = EXCLUDED.monthly_post_quota,
      priority = EXCLUDED.priority,
      claim_timeout_min = EXCLUDED.claim_timeout_min,
      reply_policy = EXCLUDED.reply_policy,
      enabled = EXCLUDED.enabled,
      paused = EXCLUDED.paused,
      updated_at = now()
    RETURNING id
  `;
  const id = (rows[0] as { id: string }).id;
  return (await getConnector(env, id))!;
}

export async function setConnectorPaused(env: Env, connectorId: string, paused: boolean): Promise<void> {
  const sql = getSql(env);
  await sql`UPDATE brand_agent_connectors SET paused = ${paused}, updated_at = now() WHERE id = ${connectorId}::uuid`;
}

export async function deleteConnector(env: Env, brandId: string, connectorId: string): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    DELETE FROM brand_agent_connectors WHERE id = ${connectorId}::uuid AND brand_id = ${brandId}::uuid
    RETURNING mcp_key_id
  `;
  const keyId = (rows[0] as { mcp_key_id: string | null } | undefined)?.mcp_key_id;
  if (keyId) await sql`UPDATE mcp_api_keys SET revoked_at = now() WHERE id = ${keyId}::uuid`;
  await sql`
    UPDATE publishing_jobs SET provider = 'go_direct', connector_id = NULL, assigned_at = NULL
    WHERE connector_id IS NULL AND provider <> 'go_direct' AND status = 'scheduled'
  `;
}

/** 重發金鑰會撤銷舊的，避免同一個 Agent 有兩把鑰匙。 */
export async function issueConnectorKey(
  env: Env,
  userId: string,
  brand: { id: string; slug: string; name: string },
  connector: AgentConnector,
): Promise<string> {
  const sql = getSql(env);
  await sql`
    UPDATE mcp_api_keys SET revoked_at = now()
    WHERE id = (SELECT mcp_key_id FROM brand_agent_connectors WHERE id = ${connector.id}::uuid)
      AND revoked_at IS NULL
  `;
  const { token, key } = await createBrandAgentKey(env, userId, brand.id, connector.agent, `${brand.name} ${AGENT_LABEL[connector.agent]}`);
  await sql`UPDATE brand_agent_connectors SET mcp_key_id = ${key.id}::uuid, updated_at = now() WHERE id = ${connector.id}::uuid`;
  return token;
}

function connectorAbilityLines(connector: AgentConnector): string[] {
  return [
    connector.canPost ? '代發 GO 排好的貼文（list_ready_posts → claim_post → report_publish_result）' : '',
    connector.canDraft ? '把寫好的稿送到 GO 待確認（submit_pending_post），使用者核准後再 decide_pending' : '',
    connector.canDraft ? '交稿給 GO 審核（submit_draft）' : '',
    connector.canDraft ? '看品牌行程並提建議（get_schedule → suggest_schedule_item）。使用者採用並交給你的，get_schedule 會標 canClaim：claim_schedule_item 領取，做好用 submit_pending_post 帶 schedule_item_id 交回同一篇，做不了就 release_schedule_item' : '',
    connector.canReply ? '回覆留言與私訊（answer_customer，必要時 create_ticket）' : '',
    connector.canPatrol
      ? 'Threads 海巡：get_threads_reply_brief → 你到 Threads 搜文 → submit_threads_reply_candidates 送 GO。核准後 GO 會通知海巡專員，用這個品牌的 Threads 帳號回覆，再 report_threads_reply 回報連結或失敗原因。不要自己改內容，同一則只發一次。'
      : '',
    '接 GO 主控台派的任務（list_tasks → claim_task → report_progress / report_asset）',
    '做圖卡與短影音：kind 是 card 或 video 的任務，claim_task 會給 brief（品牌色、Logo、產圖風格、貼文內文），照 brief 做，交件用 report_asset，再 report_progress status=needs_review',
  ].filter(Boolean);
}

export function buildAgentSystemInstructions(brand: { name: string }, connector: AgentConnector): string {
  const abilities = connectorAbilityLines(connector);
  return [
    `你是「${brand.name}」的社群小編，透過 go-marketing MCP 和 GO 行銷中心協作。`,
    '- 開工先呼叫 get_brand_context 讀品牌語氣，不要自己編品牌資料、數字或優惠。',
    ...abilities.map((a) => `- ${a}`),
    '- 每做完一步就 report_progress，讓 GO 主控台看得到進度。',
    connector.canReply ? '- 回覆客人一律先呼叫 answer_customer；回傳 action=hold 時不要自己回覆，等 GO 確認。' : '',
    connector.canPatrol ? '- 收到 reply_send 後，用這個品牌的 Threads 帳號回覆原文，不要改已核准內容。完成後 report_threads_reply。同一則只發一次。' : '',
    '- 你不可自己決定發不發，一定要先問品牌主。',
    '- 使用者可在你這邊或 GO 待確認核准。同一篇只確認一次。',
    '- 核准後把預定發布時間告訴使用者。要取消就呼叫 cancel_scheduled_post。',
    '- 發完文一定要 report_publish_result，之後每天回報一次 report_metrics。',
  ].filter(Boolean).join('\n');
}

export interface ConnectorSetupGuide {
  mcpUrl: string;
  mcpSteps: string[];
  systemInstructions: string;
}

export function buildConnectorSetupGuide(
  origin: string,
  brand: { name: string },
  connector: AgentConnector,
): ConnectorSetupGuide {
  const agentLabel = AGENT_LABEL[connector.agent];
  const mcpUrl = `${origin}/mcp`;
  const mcpSteps = [
    `在 ${agentLabel} 裡新增 MCP 伺服器（遠端 HTTP／自訂連接器都可以，名稱隨意，例如 go-marketing）。`,
    `伺服器網址貼：${mcpUrl}`,
    '自訂 HTTP 標頭新增一組：名稱填 x-api-key（全小寫、中間是連字號），值貼下方「API 金鑰」的整串字（以 gmc_ 開頭，請完整複製，不要只貼前幾個字，也不要加引號或空格）。',
    `請在 ${agentLabel} 裡說：「請呼叫 GO 的 ping_go。」成功後，這裡狀態會從「等待第一次連線」變成「已連線」。`,
    '把下方「系統指示」整段貼到 Agent 的角色說明或 instructions。',
  ];
  return { mcpUrl, mcpSteps, systemInstructions: buildAgentSystemInstructions(brand, connector) };
}

/** 純文字備份（給需要整包存檔的人）；畫面上請用 buildConnectorSetupGuide。 */
export function buildConfigPack(origin: string, brand: { slug: string; name: string }, connector: AgentConnector, token: string | null): string {
  const guide = buildConnectorSetupGuide(origin, brand, connector);
  const tokenText = token ?? '<請到「連接我的 AI」重新產生金鑰>';
  return [
    `# ${brand.name} × ${AGENT_LABEL[connector.agent]} 連線設定`,
    '',
    '## MCP 怎麼填',
    ...guide.mcpSteps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## API 金鑰',
    tokenText,
    '',
    '## 系統指示（貼到 Agent instructions）',
    guide.systemInstructions,
    '',
    '## 測試',
    '設定好後請 Agent 呼叫 ping_go，「連接我的 AI」顯示「已連線」即完成。',
  ].join('\n');
}

// ============================================================================
// 發文分流
// ============================================================================

/**
 * 到期前 30 分鐘把排好的貼文分派給品牌的外部 Agent。
 * Agent 逾時沒領，退回 GO 直發，所以沒接 Agent 的品牌不受影響。
 */
export async function routePublishingJobs(env: Env): Promise<{ assigned: number; fallback: number }> {
  // 貼文一律由 GO 直發。Muse 只送已核准的 Threads 回覆，不代發貼文。
  void env;
  return { assigned: 0, fallback: 0 };
  const sql = getSql(env);
  const fallbackRows = await sql`
    UPDATE publishing_jobs pj
    SET provider = 'go_direct', connector_id = NULL,
        provider_error = 'Agent 逾時沒有領取，改由 GO 直發'
    FROM brand_agent_connectors c
    WHERE pj.connector_id = c.id
      AND pj.provider <> 'go_direct'
      AND pj.status = 'scheduled'
      AND pj.claimed_at IS NULL
      AND pj.scheduled_at + make_interval(mins => c.claim_timeout_min) < now()
    RETURNING pj.id
  `;
  const due = await sql`
    SELECT pj.id, pj.platform::text AS platform, c.brand_id
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE pj.status = 'scheduled'
      AND pj.provider = 'go_direct'
      AND pj.assigned_at IS NULL
      AND pj.provider_error IS NULL
      AND pj.scheduled_at <= now() + interval '30 minutes'
      AND EXISTS (
        SELECT 1 FROM brand_agent_connectors bc
        WHERE bc.brand_id = c.brand_id AND bc.enabled AND NOT bc.paused AND bc.can_post AND bc.mcp_key_id IS NOT NULL
      )
    ORDER BY pj.scheduled_at ASC
    LIMIT 50
  ` as { id: string; platform: string; brand_id: string }[];
  let assigned = 0;
  for (const job of due) {
    const picked = await sql`
      SELECT bc.id, bc.agent
      FROM brand_agent_connectors bc
      WHERE bc.brand_id = ${job.brand_id}::uuid
        AND bc.enabled AND NOT bc.paused AND bc.can_post AND bc.mcp_key_id IS NOT NULL
        AND ${job.platform} = ANY(bc.platforms)
        AND (
          bc.monthly_post_quota = 0 OR bc.monthly_post_quota > (
            SELECT count(*) FROM publishing_jobs x
            WHERE x.connector_id = bc.id AND x.assigned_at >= date_trunc('month', now())
          )
        )
      ORDER BY bc.priority ASC
      LIMIT 1
    ` as { id: string; agent: string }[];
    const connector = picked[0];
    if (!connector) {
      await sql`UPDATE publishing_jobs SET assigned_at = now() WHERE id = ${job.id}::uuid`;
      continue;
    }
    await sql`
      UPDATE publishing_jobs
      SET provider = ${connector.agent}, connector_id = ${connector.id}::uuid, assigned_at = now()
      WHERE id = ${job.id}::uuid AND provider = 'go_direct' AND status = 'scheduled'
    `;
    assigned += 1;
  }
  return { assigned, fallback: fallbackRows.length };
}

// ============================================================================
// 客服風險判斷
// ============================================================================

const HIGH_RISK = /(退款|退費|客訴|投訴|申訴|律師|提告|告你|消保|詐騙|騙子|報警|媒體|爆料|受傷|賠償|退貨)/;
const MEDIUM_RISK = /(多少錢|價格|報價|費用|優惠|折扣|預約|改期|取消|發票|合約|地址|電話|身分證|帳號|密碼|壞了|故障|很爛|失望|生氣|不滿)/;

export function classifyRisk(text: string, answered: boolean): { level: 'low' | 'medium' | 'high'; reason: string | null } {
  if (HIGH_RISK.test(text)) return { level: 'high', reason: `提到「${text.match(HIGH_RISK)?.[0]}」，需要真人處理` };
  if (MEDIUM_RISK.test(text)) return { level: 'medium', reason: `提到「${text.match(MEDIUM_RISK)?.[0]}」，回覆前建議確認` };
  if (!answered) return { level: 'medium', reason: '客服資料庫沒有這題的答案' };
  return { level: 'low', reason: null };
}

function shouldAutoReply(policy: ReplyPolicy, risk: 'low' | 'medium' | 'high', answered: boolean): boolean {
  if (policy === 'auto') return risk !== 'high' && answered;
  if (policy === 'review_risky') return risk === 'low' && answered;
  return false;
}

// ============================================================================
// MCP：外部 Agent 工具
// ============================================================================

export const AGENT_MCP_TOOLS = [
  {
    name: 'ping_go',
    description: '測試連線。回傳這把金鑰綁的品牌與 Agent 權限。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_ready_posts',
    description: '列出 GO 分派給你、時間快到要發的貼文。拿到後先 claim_post 再發。',
    inputSchema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
  },
  {
    name: 'claim_post',
    description: '領取一篇要代發的貼文，領取後 GO 就不會重複發。',
    inputSchema: { type: 'object', properties: { job_id: { type: 'string' } }, required: ['job_id'], additionalProperties: false },
  },
  {
    name: 'report_publish_result',
    description: '回報代發結果。成功帶 external_url 或 external_post_id；失敗帶 error。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        ok: { type: 'boolean' },
        external_url: { type: 'string' },
        external_post_id: { type: 'string' },
        error: { type: 'string' },
      },
      required: ['job_id', 'ok'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_metrics',
    description: '回報貼文成效，建議每天一次。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string' },
        views: { type: 'number' },
        likes: { type: 'number' },
        comments: { type: 'number' },
        shares: { type: 'number' },
        saves: { type: 'number' },
        clicks: { type: 'number' },
        reach: { type: 'number' },
      },
      required: ['job_id'],
      additionalProperties: false,
    },
  },
  SUBMIT_POST_TOOL,
  ...PLAN_TOOLS,
  {
    name: 'decide_pending',
    description: '把使用者對一篇待確認稿的決定寫回 GO。decision 只能是 approve、reject 或 revise。核准後 GO 才排程。',
    inputSchema: {
      type: 'object',
      properties: {
        pending_id: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'reject', 'revise'] },
        decided_by: { type: 'string' },
        comment: { type: 'string' },
        revision: { type: 'number' },
      },
      required: ['pending_id', 'decision', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_pending',
    description: '列出這個品牌尚未確認的稿件。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'cancel_scheduled_post',
    description: '依使用者指示取消尚未發布的貼文。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string' } },
      required: ['job_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_seo_article',
    description: '取得目前待確認的官網長文。',
    inputSchema: { type: 'object', properties: { pending_id: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'revise_seo_article',
    description: '請 GO 依使用者意見修改待確認長文。',
    inputSchema: {
      type: 'object',
      properties: { pending_id: { type: 'string' }, instruction: { type: 'string' } },
      required: ['pending_id', 'instruction'],
      additionalProperties: false,
    },
  },
  {
    name: 'approve_seo_article',
    description: '使用者核准長文後呼叫。GO 會檢查 SEO 並發布到官網。',
    inputSchema: {
      type: 'object',
      properties: { pending_id: { type: 'string' }, decided_by: { type: 'string' }, revision: { type: 'number' } },
      required: ['pending_id', 'decided_by', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_draft',
    description: '把你寫好的稿交給 GO 待審。回傳貼文檢查結果（前 125 字、Hashtag 數、行動呼籲）。',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['threads', 'facebook', 'instagram'] },
        title: { type: 'string' },
        body: { type: 'string' },
        hashtags: { type: 'array', items: { type: 'string' } },
        image_url: { type: 'string' },
        task_id: { type: 'string' },
      },
      required: ['platform', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'answer_customer',
    description: '收到留言或私訊時呼叫。GO 會查品牌客服資料庫並判斷風險。action=reply 才可回覆 reply 內容；action=hold 代表要等真人確認。',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'threads_comment、ig_dm、fb_comment、line…' },
        external_ref: { type: 'string', description: '留言或訊息在平台上的 id，用來避免重複' },
        author: { type: 'string' },
        question: { type: 'string' },
        role: { type: 'string', description: '客服資料庫角色，空白用預設' },
      },
      required: ['channel', 'question'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_ticket',
    description: '客人要找真人、或你無法回答時建立客服單。',
    inputSchema: {
      type: 'object',
      properties: {
        inbox_id: { type: 'string' },
        name: { type: 'string' },
        phone: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['note'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_inbox',
    description: '列出 GO 主控台已確認、等你送出的回覆。送出後呼叫 report_reply。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'report_reply',
    description: '回報回覆已送出或失敗。',
    inputSchema: {
      type: 'object',
      properties: { inbox_id: { type: 'string' }, sent: { type: 'boolean' }, error: { type: 'string' } },
      required: ['inbox_id', 'sent'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_tasks',
    description: '列出 GO 主控台派給你的任務。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'claim_task',
    description: '領取任務並開始做。',
    inputSchema: { type: 'object', properties: { task_id: { type: 'string' } }, required: ['task_id'], additionalProperties: false },
  },
  {
    name: 'report_progress',
    description: '回報任務進度。status 可給 in_progress、needs_review、done、failed。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        step: { type: 'string' },
        message: { type: 'string' },
        status: { type: 'string', enum: ['in_progress', 'needs_review', 'done', 'failed'] },
      },
      required: ['task_id', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_asset',
    description: '回報產出的圖、影片或檔案網址。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        url: { type: 'string' },
        kind: { type: 'string', description: 'image、video、doc' },
        caption: { type: 'string' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_review_decision',
    description: '把品牌主對一篇待審貼文的決定寫回 GO。decision 只能是 approve、reject 或 revise。你不能自己決定發不發。',
    inputSchema: {
      type: 'object',
      properties: {
        content_id: { type: 'string' },
        task_id: { type: 'string' },
        decision: { type: 'string', enum: ['approve', 'reject', 'revise'] },
        comment: { type: 'string' },
        revision: { type: 'number' },
      },
      required: ['decision', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_message',
    description: '回一段話給 GO 主控台（例如問問題、說明狀況）。',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' }, message: { type: 'string' } },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_patrol_brands',
    description: '組織海巡金鑰列出這個組織底下可海巡的品牌。不需要品牌代號。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_threads_reply_brief',
    description: '取得 Threads 海巡關鍵字、品牌回覆口吻、24 小時剩餘可發則數。組織海巡金鑰須帶 brand_slug。',
    inputSchema: { type: 'object', properties: { brand_slug: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'submit_threads_reply_candidates',
    description: '提交你在 Threads 找到的貼文與是否要回、回什麼。decision 為 reply 時必填 reply_text，並帶 posted_at。組織海巡金鑰須帶 brand_slug。提交後先問品牌主，不要自己發布。',
    inputSchema: {
      type: 'object',
      properties: {
        candidates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              post_id: { type: 'string' },
              text: { type: 'string' },
              username: { type: 'string' },
              permalink: { type: 'string' },
              keyword: { type: 'string' },
              posted_at: { type: 'string', description: '原文發布時間 ISO，用來判斷是否超過 7 天' },
              decision: { type: 'string', enum: ['reply', 'skip'] },
              reply_text: { type: 'string' },
              relevance: { type: 'number' },
              reason: { type: 'string' },
            },
            required: ['post_id', 'text', 'decision'],
          },
        },
      },
      required: ['candidates'],
      additionalProperties: false,
    },
  },
  {
    name: 'decide_threads_reply',
    description: '海巡執行端只能略過 pending 回覆，不能核准。decision 只能是 skip，且須帶 revision。核准請用審核 bot 的 approve_threads_reply。',
    inputSchema: {
      type: 'object',
      properties: {
        target_id: { type: 'string' },
        decision: { type: 'string', enum: ['skip'] },
        revision: { type: 'number' },
      },
      required: ['target_id', 'decision', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_approved_threads_replies',
    description: '列出 GO 已核准、尚未發出的 Threads 回覆。領取後用品牌帳號回覆，再 report_threads_reply。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'report_threads_reply',
    description: '海巡專員回覆完成或失敗後，把連結、時間或原因寫回 GO。同一則只記錄一次。',
    inputSchema: {
      type: 'object',
      properties: {
        reply_id: { type: 'string' },
        target_id: { type: 'string' },
        ok: { type: 'boolean' },
        permalink: { type: 'string' },
        error: { type: 'string' },
      },
      required: ['ok'],
      additionalProperties: false,
    },
  },
  {
    name: 'publish_threads_reply',
    description: '領取一則已核准的回覆。須帶通知上的 revision，且須與目前內容、使用者核准版本一致。',
    inputSchema: {
      type: 'object',
      properties: {
        target_id: { type: 'string' },
        post_id: { type: 'string' },
        revision: { type: 'number' },
      },
      required: ['target_id', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_pending_posts',
    description: '列出送審貼文。預設只列待審；status=revise 列被退回的稿、審核意見、client_key 和 revision。只能看這個品牌。',
    inputSchema: {
      type: 'object',
      properties: {
        brand_slug: { type: 'string' },
        status: { type: 'string', enum: ['pending', 'revise', 'rejected', 'approved'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'approve_and_schedule_post',
    description: '使用者明確說核准時，才核准並排程。一定要帶看到的 revision。核准後依品牌設定由 Buffer 或 Go 發布。',
    inputSchema: {
      type: 'object',
      properties: {
        brand_slug: { type: 'string' },
        post_id: { type: 'string' },
        revision: { type: 'number' },
        scheduled_at: { type: 'string' },
      },
      required: ['post_id', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'reject_or_revise_post',
    description: '依使用者指示退件，或退回修改並寫回原因。一定要帶看到的 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        brand_slug: { type: 'string' },
        post_id: { type: 'string' },
        revision: { type: 'number' },
        decision: { type: 'string', enum: ['reject', 'revise'] },
        comment: { type: 'string' },
        as_rule: { type: 'boolean' },
      },
      required: ['post_id', 'decision', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_pending_post',
    description: '依使用者指示修改待審稿，改完仍維持待審。要帶看到的 revision。',
    inputSchema: {
      type: 'object',
      properties: {
        brand_slug: { type: 'string' },
        post_id: { type: 'string' },
        revision: { type: 'number' },
        body: { type: 'string' },
        title: { type: 'string' },
        scheduled_at: { type: 'string' },
      },
      required: ['post_id', 'revision'],
      additionalProperties: false,
    },
  },
  {
    name: 'replace_pending_post',
    description: '一次替換同一篇待審稿的文案和全部圖片。仍維持待審，不新增、不核准、不排程。',
    inputSchema: {
      type: 'object',
      properties: {
        brand_slug: { type: 'string' },
        post_id: { type: 'string' },
        revision: { type: 'number' },
        body: { type: 'string' },
        title: { type: 'string' },
        media: { type: 'array' },
      },
      required: ['post_id', 'revision', 'body', 'media'],
      additionalProperties: false,
    },
  },
] as const;

export const AGENT_TOOL_NAMES = new Set<string>(AGENT_MCP_TOOLS.map((t) => t.name));

export interface AgentToolOutcome {
  ok: boolean;
  brandSlug: string | null;
  payload: unknown;
}

function str(value: unknown, max = 2000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
}

async function logEvent(env: Env, params: {
  brandId: string;
  connectorId: string | null;
  agent: string;
  taskId?: string | null;
  type: 'progress' | 'message' | 'asset' | 'publish_result' | 'metrics' | 'reply' | 'draft';
  step?: string | null;
  status?: string | null;
  message?: string | null;
  assetUrl?: string | null;
  payload?: Record<string, unknown>;
}) {
  const sql = getSql(env);
  await sql`
    INSERT INTO agent_task_events (task_id, brand_id, connector_id, agent, event_type, step, status, message, asset_url, payload)
    VALUES (
      ${params.taskId ?? null}, ${params.brandId}::uuid, ${params.connectorId}, ${params.agent}, ${params.type},
      ${params.step ?? null}, ${params.status ?? null}, ${params.message ?? null}, ${params.assetUrl ?? null},
      ${JSON.stringify(params.payload ?? {})}::jsonb
    )
  `;
}

async function ownTask(env: Env, brandId: string, taskId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) return null;
  const sql = getSql(env);
  const rows = await sql`SELECT id, status, kind, content_id FROM agent_tasks WHERE id = ${taskId}::uuid AND brand_id = ${brandId}::uuid`;
  return (rows[0] as { id: string; status: string; kind: string; content_id: string | null } | undefined) ?? null;
}

const MEDIA_RULES: Record<'card' | 'video', string[]> = {
  card: [
    '做 1080×1350 的社群圖卡，主色用 visual.colors，有 Logo 就放角落。',
    '圖上的字只放一句大標加一句短說明，繁體中文，不要塞整段內文。',
    '圖上不可出現品牌資料裡沒有的數字、價格、優惠或保證。',
  ],
  video: [
    '做 9:16、15 到 45 秒的短影音，前 2 秒就要講出重點。',
    '字幕用繁體中文，配色跟 visual.colors 一致，片尾放 contact。',
    '不可出現品牌資料裡沒有的數字、價格、優惠或保證。',
  ],
};

/**
 * Agent 領圖卡／影片任務時附上的品牌規範，讓它不用自己猜品牌長什麼樣。
 * 有連到貼文時一併附內文，做完要掛回那篇。
 */
export async function buildMediaBrief(env: Env, brandId: string, kind: 'card' | 'video', contentId: string | null) {
  const sql = getSql(env);
  const [profile, prompts, posts] = await Promise.all([
    loadExistingProfile(env, brandId),
    sql`SELECT slot, prompt FROM brand_image_prompts WHERE brand_id = ${brandId}::uuid ORDER BY slot`,
    contentId
      ? sql`
          SELECT c.id, c.title, c.target_platform::text AS platform,
            (SELECT body FROM content_versions v WHERE v.content_id = c.id ORDER BY version_number DESC LIMIT 1) AS body
          FROM contents c WHERE c.id = ${contentId}::uuid AND c.brand_id = ${brandId}::uuid
        `
      : Promise.resolve([]),
  ]);
  const post = posts[0] as { id: string; title: string | null; platform: string; body: string | null } | undefined;
  return {
    brand: {
      name: profile.name,
      tagline: profile.tagline,
      industry: profile.industry,
      personality: profile.personality,
      services: profile.services?.map((s) => s.name),
      audiences: profile.audiences?.map((a) => ({ name: a.name, painPoints: a.painPoints })),
      contact: profile.contact,
      bannedTopics: profile.bannedTopics,
      facts: profile.facts,
    },
    visual: {
      colors: profile.colors ?? [],
      logoUrl: profile.logoUrl ?? null,
      imageStyles: (prompts as { slot: string; prompt: string }[]).map((p) => ({ slot: p.slot, prompt: p.prompt })),
    },
    post: post ? { contentId: post.id, title: post.title, platform: post.platform, body: post.body } : null,
    rules: [
      ...MEDIA_RULES[kind],
      post
        ? `這是既有貼文，做好後用 attach_post_media 掛到 content_id ${post.id}（圖片給 image_base64；影片先 create_video_upload），再 report_asset 回報網址。`
        : '做好後 report_asset 回報網址；要存進素材庫就用 save_image_asset 或 create_video_upload。',
      '交件時 report_progress 用 status=needs_review，GO 確認後才算完成。',
    ],
  };
}

async function ownJob(env: Env, connectorId: string, jobId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const sql = getSql(env);
  const rows = await sql`
    SELECT pj.id, pj.status::text AS status, pj.content_id, pj.claimed_at
    FROM publishing_jobs pj
    WHERE pj.id = ${jobId}::uuid AND pj.connector_id = ${connectorId}::uuid
  `;
  return (rows[0] as { id: string; status: string; content_id: string; claimed_at: string | null } | undefined) ?? null;
}

export async function callAgentTool(
  env: Env,
  principal: McpPrincipal,
  name: string,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  const brandSlug = principal.brandSlug;
  if (!principal.brandId || !brandSlug) {
    return { ok: false, brandSlug: null, payload: { error: '這支工具要用品牌 Agent 金鑰（到「連接我的 AI」的進階區產生）。' } };
  }
  const brandId = principal.brandId;
  const connector = principal.connectorId ? await getConnector(env, principal.connectorId) : null;
  if (!connector) return { ok: false, brandSlug, payload: { error: '找不到這把金鑰對應的 Agent 設定' } };
  const agent = connector.agent;
  const sql = getSql(env);
  await sql`UPDATE brand_agent_connectors SET last_seen_at = now() WHERE id = ${connector.id}::uuid`;

  if (connector.paused || !connector.enabled) {
    if (name !== 'ping_go') {
      return { ok: false, brandSlug, payload: { error: 'GO 主控台已暫停這個 Agent，先不要動作。' } };
    }
  }

  if (name === 'ping_go') {
    const brand = await sql`SELECT name FROM brands WHERE id = ${brandId}::uuid`;
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: `已連上 GO 行銷中心：${(brand[0] as { name: string } | undefined)?.name ?? brandSlug} × ${AGENT_LABEL[agent]}`,
        paused: connector.paused,
        abilities: { post: connector.canPost, draft: connector.canDraft, reply: connector.canReply, patrol: connector.canPatrol, platforms: connector.platforms },
        replyPolicy: connector.replyPolicy,
      },
    };
  }

  if (name === 'list_ready_posts') {
    if (!connector.canPost) return { ok: false, brandSlug, payload: { error: '這個 Agent 沒有代發權限' } };
    const limit = Math.min(20, Math.max(1, num(args.limit) || 10));
    const rows = await sql`
      SELECT pj.id AS job_id, pj.platform::text AS platform, pj.scheduled_at, pj.claimed_at,
             c.title, cv.body, cv.hashtags, c.generation_prompt_meta->>'replyBody' AS reply_body,
             (SELECT file_url FROM content_assets WHERE content_version_id = cv.id AND asset_type = 'image' ORDER BY created_at DESC LIMIT 1) AS image_url,
             (SELECT file_url FROM content_assets WHERE content_version_id = cv.id AND asset_type = 'video' ORDER BY created_at DESC LIMIT 1) AS video_url
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      LEFT JOIN content_versions cv ON cv.id = pj.content_version_id
      WHERE pj.connector_id = ${connector.id}::uuid
        AND pj.status IN ('scheduled', 'publishing')
        AND (pj.claimed_at IS NULL OR pj.status = 'publishing')
      ORDER BY pj.scheduled_at ASC
      LIMIT ${limit}
    ` as Record<string, unknown>[];
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: rows.length ? `有 ${rows.length} 篇等你發。` : '目前沒有要代發的貼文。',
        posts: rows.map((r) => ({
          jobId: r.job_id,
          platform: r.platform,
          scheduledAt: r.scheduled_at,
          claimed: Boolean(r.claimed_at),
          title: r.title,
          body: r.body,
          hashtags: r.hashtags,
          replyBody: r.reply_body,
          imageUrl: typeof r.image_url === 'string' && !r.image_url.startsWith('data:') ? r.image_url : null,
          videoUrl: r.video_url,
        })),
      },
    };
  }

  if (name === 'claim_post') {
    const job = await ownJob(env, connector.id, str(args.job_id, 40));
    if (!job) return { ok: false, brandSlug, payload: { error: '找不到這篇，或不是分派給你的' } };
    if (job.claimed_at) return { ok: true, brandSlug, payload: { summary: '你已經領過這篇了', jobId: job.id } };
    if (job.status !== 'scheduled') return { ok: false, brandSlug, payload: { error: `這篇狀態是 ${job.status}，不能領取` } };
    await sql`UPDATE publishing_jobs SET claimed_at = now(), status = 'publishing' WHERE id = ${job.id}::uuid`;
    await sql`INSERT INTO publishing_logs (publishing_job_id, event, detail) VALUES (${job.id}::uuid, 'claimed', ${`${AGENT_LABEL[agent]} 領取`})`;
    return { ok: true, brandSlug, payload: { summary: '已領取，發完請 report_publish_result', jobId: job.id } };
  }

  if (name === 'report_publish_result') {
    const job = await ownJob(env, connector.id, str(args.job_id, 40));
    if (!job) return { ok: false, brandSlug, payload: { error: '找不到這篇，或不是分派給你的' } };
    const externalUrl = str(args.external_url, 500) || null;
    const externalId = str(args.external_post_id, 200) || externalUrl;
    if (args.ok === true) {
      await sql`
        UPDATE publishing_jobs
        SET status = 'published', published_at = now(), external_post_id = ${externalId},
            external_url = ${externalUrl}, provider_error = NULL
        WHERE id = ${job.id}::uuid
      `;
      await sql`UPDATE contents SET status = 'published', updated_at = now() WHERE id = ${job.content_id}::uuid`;
      await sql`INSERT INTO publishing_logs (publishing_job_id, event, detail) VALUES (${job.id}::uuid, 'published', ${externalUrl ?? externalId ?? AGENT_LABEL[agent]})`;
      const { notifyPublishResult, siblingPublishPermalinks } = await import('./bot-notify');
      const grouped = await siblingPublishPermalinks(env, { brandId, jobId: job.id, contentId: job.content_id });
      await notifyPublishResult(env, brandId, {
        id: grouped.entityId, ok: true, kind: 'post', contentType: '文章審核',
        permalink: externalUrl, permalinks: grouped.permalinks, error: null,
      }).catch(() => undefined);
    } else {
      const err = str(args.error, 500) || 'Agent 回報失敗';
      await sql`UPDATE publishing_jobs SET status = 'failed', provider_error = ${err} WHERE id = ${job.id}::uuid`;
      await sql`INSERT INTO publishing_logs (publishing_job_id, event, detail) VALUES (${job.id}::uuid, 'failed', ${`${AGENT_LABEL[agent]}：${err}`})`;
      const { notifyPublishResult } = await import('./bot-notify');
      await notifyPublishResult(env, brandId, {
        id: job.id, ok: false, kind: 'post', contentType: '貼文', permalink: null, error: err,
      }).catch(() => undefined);
    }
    await logEvent(env, {
      brandId, connectorId: connector.id, agent, type: 'publish_result',
      status: args.ok === true ? 'done' : 'failed', message: externalUrl ?? str(args.error, 300), payload: { jobId: job.id },
    });
    return { ok: true, brandSlug, payload: { summary: args.ok === true ? '已記錄發布成功' : '已記錄失敗，GO 主控台會看到' } };
  }

  if (name === 'report_metrics') {
    const job = await ownJob(env, connector.id, str(args.job_id, 40));
    if (!job) return { ok: false, brandSlug, payload: { error: '找不到這篇，或不是分派給你的' } };
    const views = num(args.views);
    const raw = { likes: num(args.likes), reach: num(args.reach), views, source: agent };
    await sql`
      INSERT INTO performance_reports (publishing_job_id, impressions, clicks, comments, shares, saves, raw_metrics)
      VALUES (${job.id}::uuid, ${views}, ${num(args.clicks)}, ${num(args.comments)}, ${num(args.shares)}, ${num(args.saves)}, ${JSON.stringify(raw)}::jsonb)
    `;
    await logEvent(env, { brandId, connectorId: connector.id, agent, type: 'metrics', message: `觀看 ${views}`, payload: { jobId: job.id, ...raw } });
    return { ok: true, brandSlug, payload: { summary: '已記錄成效' } };
  }

  if (['list_pending_posts', 'approve_and_schedule_post', 'reject_or_revise_post', 'replace_pending_post', 'update_pending_post'].includes(name)) {
    const { listPendingPosts, approveAndSchedulePost, rejectOrRevisePost, replacePendingPost, editPendingPost } = await import('./review-publish-tools');
    const requestedSlug = str(args.brand_slug, 40) || str(args.brand, 40) || brandSlug;
    if (requestedSlug !== brandSlug) {
      return { ok: false, brandSlug, payload: { error: '沒有這個品牌的權限', status: 403 } };
    }
    if (name === 'list_pending_posts') {
      const wanted = str(args.status, 20);
      const status = wanted === 'revise' || wanted === 'rejected' || wanted === 'approved' ? wanted : 'pending';
      const listed = await listPendingPosts(env, principal.user, brandSlug, status);
      if ('error' in listed) return { ok: false, brandSlug, payload: { error: listed.error, status: listed.status } };
      return { ok: true, brandSlug, payload: listed };
    }
    const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
    if (!Number.isInteger(revision) || revision < 1) return { ok: false, brandSlug, payload: { error: '請帶上看到的 revision' } };
    if (name === 'approve_and_schedule_post') {
      const result = await approveAndSchedulePost(env, principal.user, {
        brandSlug,
        postId: str(args.post_id, 40),
        scheduledAt: str(args.scheduled_at, 40) || undefined,
        decidedBy: agent,
        revision,
      });
      if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error, status: 'status' in result ? result.status : undefined } };
      return { ok: true, brandSlug, payload: { summary: result.item?.payload?.dryRun ? '測試稿已核准，不會對外發布' : `已核准，預定 ${result.scheduledAt ?? '稍後'} 發布`, scheduledAt: result.scheduledAt } };
    }
    if (name === 'replace_pending_post') {
      const result = await replacePendingPost(env, principal.user, {
        brandSlug, postId: str(args.post_id, 40), revision, body: str(args.body, 6000), media: args.media,
        title: str(args.title, 120) || undefined, decidedBy: agent,
      });
      if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error } };
      return { ok: true, brandSlug, payload: { summary: '已替換，仍在待審', revision: result.item.revision, status: result.item.status } };
    }
    if (name === 'update_pending_post') {
      const result = await editPendingPost(env, principal.user, {
        brandSlug, postId: str(args.post_id, 40), revision,
        body: str(args.body, 6000) || undefined, title: str(args.title, 120) || undefined,
        scheduledAt: str(args.scheduled_at, 40) || undefined, decidedBy: agent,
      });
      if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error } };
      return { ok: true, brandSlug, payload: { summary: '已修改，仍在待審', revision: result.item.revision, status: result.item.status } };
    }
    const decision = args.decision === 'reject' ? 'reject' : 'revise';
    const result = await rejectOrRevisePost(env, principal.user, {
      brandSlug,
      postId: str(args.post_id, 40),
      decision,
      comment: str(args.comment, 500) || undefined,
      asRule: Boolean(args.as_rule),
      decidedBy: agent,
      revision,
    });
    if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error, status: 'status' in result ? result.status : undefined } };
    return { ok: true, brandSlug, payload: { summary: decision === 'reject' ? '已退件' : '已退回重寫' } };
  }

  if (PLAN_TOOL_NAMES.has(name)) {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = name === 'get_schedule' ? null : await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    return { ...await callPlanTool(env, { id: brandId, slug: brandSlug }, agent, name, args), brandSlug };
  }

  if (['submit_pending_post', 'decide_pending', 'list_pending', 'cancel_scheduled_post', 'get_seo_article', 'revise_seo_article', 'approve_seo_article', 'submit_draft', 'submit_review_decision'].includes(name)) {
    const { assertCurrentExecutor, brandUsesApprovedFlow, decidePending, listPending, cancelScheduledPost } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    const approvedFlow = await brandUsesApprovedFlow(env, brandId);
    if (approvedFlow && (name === 'submit_draft' || name === 'submit_review_decision')) {
      return { ok: false, brandSlug, payload: { error: '這個品牌已改走待確認流程，請改用 submit_pending_post 與 decide_pending' } };
    }
    if (name === 'list_pending') {
      const items = await listPending(env, brandId);
      return { ok: true, brandSlug, payload: { items } };
    }
    if (name === 'submit_pending_post') {
      const { submitPostForReview } = await import('./post-submit');
      const result = await submitPostForReview(env, { brand: { id: brandId, slug: brandSlug ?? '' }, args, agent });
      return { ...result, brandSlug };
    }
    if (name === 'decide_pending' || name === 'approve_seo_article') {
      const decision = name === 'approve_seo_article' ? 'approve' : (['approve', 'reject', 'revise'].includes(String(args.decision)) ? String(args.decision) as 'approve' | 'reject' | 'revise' : null);
      if (!decision) return { ok: false, brandSlug, payload: { error: 'decision 只能是 approve、reject 或 revise' } };
      const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
      if (!Number.isInteger(revision) || revision < 1) {
        return { ok: false, brandSlug, payload: { error: '請帶 list_pending 看到的 revision' } };
      }
      const result = await decidePending(env, {
        brandId,
        pendingId: str(args.pending_id, 40),
        decision,
        decidedBy: str(args.decided_by, 80) || agent,
        comment: str(args.comment, 500) || undefined,
        revision,
      });
      if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error } };
      return { ok: true, brandSlug, payload: { summary: decision === 'approve' ? `已核准，預定 ${result.scheduledAt ?? '稍後'} 發布` : '已記錄決定', ...result } };
    }
    if (name === 'cancel_scheduled_post') {
      const result = await cancelScheduledPost(env, brandId, str(args.job_id, 40));
      if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error } };
      return { ok: true, brandSlug, payload: { summary: '已取消排程' } };
    }
    if (name === 'get_seo_article') {
      const items = (await listPending(env, brandId)).filter((item) => item.kind === 'seo_article');
      const item = args.pending_id ? items.find((row) => row.id === str(args.pending_id, 40)) : items[0];
      if (!item) return { ok: false, brandSlug, payload: { error: '目前沒有待確認長文' } };
      return { ok: true, brandSlug, payload: { item } };
    }
    if (name === 'revise_seo_article') {
      return { ok: false, brandSlug, payload: { error: '請把修改意見告訴使用者，由 GO 待確認退回後重寫', instruction: str(args.instruction, 500) } };
    }
  }

  if (name === 'submit_draft') {
    if (!connector.canDraft) return { ok: false, brandSlug, payload: { error: '這個 Agent 沒有交稿權限' } };
    const platform = VALID_PLATFORMS.includes(str(args.platform, 20)) ? str(args.platform, 20) : 'threads';
    const body = str(args.body, 6000);
    if (!body) return { ok: false, brandSlug, payload: { error: '內文是空的' } };
    const hashtags = Array.isArray(args.hashtags) ? args.hashtags.map((h) => String(h).replace(/^#/, '').trim()).filter(Boolean).slice(0, 15) : [];
    const issues = lintCaption(body, { platform, hashtags });
    const title = str(args.title, 120) || body.split('\n')[0].slice(0, 40);
    const taskId = str(args.task_id, 40);
    const task = taskId ? await ownTask(env, brandId, taskId) : null;
    const contentRows = await sql`
      INSERT INTO contents (brand_id, content_type, target_platform, title, status, source_agent, generation_prompt_meta)
      VALUES (
        ${brandId}::uuid, ${platform === 'instagram' ? 'image' : 'article'}, ${platform}, ${title}, 'pending_review', ${agent},
        ${JSON.stringify({ source: agent, captionIssues: issues.map((i) => i.message), agentTaskId: task?.id ?? null })}::jsonb
      ) RETURNING id
    `;
    const contentId = (contentRows[0] as { id: string }).id;
    const versionRows = await sql`
      INSERT INTO content_versions (content_id, version_number, body, hashtags, cta)
      VALUES (${contentId}::uuid, 1, ${body}, ${JSON.stringify(hashtags)}::jsonb, '')
      RETURNING id
    `;
    const imageUrl = str(args.image_url, 1000);
    if (/^https?:\/\//.test(imageUrl)) {
      await sql`
        INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
        VALUES (${(versionRows[0] as { id: string }).id}::uuid, 'image', ${imageUrl}, ${JSON.stringify({ source: agent })}::jsonb)
      `;
    }
    if (task) {
      await sql`UPDATE agent_tasks SET content_id = ${contentId}::uuid, status = 'needs_review', updated_at = now() WHERE id = ${task.id}::uuid`;
    }
    await logEvent(env, {
      brandId, connectorId: connector.id, agent, taskId: task?.id ?? null, type: 'draft',
      status: 'needs_review', message: title, payload: { contentId, issues },
    });
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: issues.length ? `已交稿，但有 ${issues.length} 個要注意的地方` : '已交稿，等 GO 審核',
        contentId,
        issues,
      },
    };
  }

  if (name === 'answer_customer') {
    if (!connector.canReply) return { ok: false, brandSlug, payload: { error: '這個 Agent 沒有回覆客人權限' } };
    const question = str(args.question, 2000);
    const channel = str(args.channel, 40) || 'unknown';
    if (!question) return { ok: false, brandSlug, payload: { error: '沒有問題內容' } };
    const externalRef = str(args.external_ref, 200) || null;
    if (externalRef) {
      const dup = await sql`
        SELECT id, status, final_reply, draft_reply FROM agent_inbox
        WHERE brand_id = ${brandId}::uuid AND channel = ${channel} AND external_ref = ${externalRef}
      ` as { id: string; status: string; final_reply: string | null; draft_reply: string | null }[];
      if (dup[0]) {
        const row = dup[0];
        const canSend = (row.status === 'auto_replied' || row.status === 'approved') && row.final_reply;
        return {
          ok: true,
          brandSlug,
          payload: canSend
            ? { action: 'reply', inboxId: row.id, reply: row.final_reply }
            : { action: 'hold', inboxId: row.id, summary: '這則已在 GO 主控台等人工處理' },
        };
      }
    }
    const brandRows = await sql`SELECT name FROM brands WHERE id = ${brandId}::uuid`;
    const brandName = (brandRows[0] as { name: string } | undefined)?.name ?? brandSlug;
    const roles = rolesForBrand(brandSlug);
    const roleId = roles.some((r) => r.id === str(args.role, 40)) ? str(args.role, 40) : roles[0].id;
    const roleLabel = roles.find((r) => r.id === roleId)?.label ?? '使用者';
    let answer = '';
    let answered = false;
    try {
      const docs = await withProductHelp(env, () => loadPublishedDocsForRole(env, brandId, roleId));
      if (brandSlug === 'homigo') {
        const { loadHomigoGuideDocs } = await import('./homigo-product-mcp');
        const guides = await loadHomigoGuideDocs(env, roleId, roleId === 'manager' ? 'cc' : 'liff');
        for (const guide of guides) {
          docs.push({
            id: `mcp:${guide.title}`,
            brandId,
            title: guide.title,
            fileUrl: null,
            fileName: null,
            mimeType: null,
            extractedText: guide.extractedText,
            extractStatus: 'ready',
            publishStatus: 'published',
            pagePaths: guide.pagePaths,
            roles: [roleId],
            uploadedBy: null,
            publishedBy: null,
            publishedAt: null,
            createdAt: new Date().toISOString(),
          });
        }
      }
      const result = await answerFromDocs(env, { brandName, roleLabel, question, history: [], docs });
      answer = result.answer;
      answered = result.answered;
    } catch (e) {
      console.error('[agent-hub] answer_customer', e);
    }
    const risk = classifyRisk(question, answered);
    const auto = connector.canReply && shouldAutoReply(connector.replyPolicy, risk.level, answered);
    const inboxRows = await sql`
      INSERT INTO agent_inbox (
        brand_id, connector_id, agent, channel, external_ref, author, body,
        risk_level, risk_reason, status, draft_reply, final_reply
      ) VALUES (
        ${brandId}::uuid, ${connector.id}::uuid, ${agent}, ${channel}, ${externalRef}, ${str(args.author, 120) || null}, ${question},
        ${risk.level}, ${risk.reason}, ${auto ? 'auto_replied' : 'draft_ready'}, ${answer || null}, ${auto ? answer : null}
      )
      ON CONFLICT (brand_id, channel, external_ref) WHERE external_ref IS NOT NULL DO NOTHING
      RETURNING id
    `;
    const inboxId = (inboxRows[0] as { id: string } | undefined)?.id ?? null;
    await logEvent(env, {
      brandId, connectorId: connector.id, agent, type: 'reply',
      status: auto ? 'auto_replied' : 'held', message: question.slice(0, 200), payload: { inboxId, risk: risk.level },
    });
    if (auto) return { ok: true, brandSlug, payload: { action: 'reply', inboxId, reply: answer, risk: risk.level } };
    return {
      ok: true,
      brandSlug,
      payload: {
        action: 'hold',
        inboxId,
        risk: risk.level,
        reason: risk.reason ?? '品牌設定要人工確認回覆',
        summary: '已送進 GO 主控台等人確認。請先不要回覆，確認後會出現在 list_inbox。',
      },
    };
  }

  if (name === 'create_ticket') {
    if (!connector.canReply) return { ok: false, brandSlug, payload: { error: '這個 Agent 沒有回覆客人權限' } };
    const note = str(args.note, 2000);
    if (!note) return { ok: false, brandSlug, payload: { error: '請寫客人需要什麼' } };
    const inboxId = str(args.inbox_id, 40);
    const ticketRows = await withProductHelp(env, () => sql`
      INSERT INTO product_help_tickets (brand_id, source, name, phone, request_note, transcript_snapshot)
      VALUES (
        ${brandId}::uuid, ${`agent:${agent}`}, ${str(args.name, 80) || '社群客人'}, ${str(args.phone, 40)},
        ${note}, '[]'::jsonb
      ) RETURNING id
    `);
    const ticketId = (ticketRows[0] as { id: string }).id;
    if (/^[0-9a-f-]{36}$/i.test(inboxId)) {
      await sql`
        UPDATE agent_inbox SET status = 'human', ticket_id = ${ticketId}::uuid, updated_at = now()
        WHERE id = ${inboxId}::uuid AND brand_id = ${brandId}::uuid
      `;
    }
    return { ok: true, brandSlug, payload: { summary: '已建立客服單，真人會接手', ticketId } };
  }

  if (name === 'list_inbox') {
    const rows = await sql`
      SELECT id, channel, external_ref, author, body, final_reply
      FROM agent_inbox
      WHERE brand_id = ${brandId}::uuid AND connector_id = ${connector.id}::uuid
        AND status = 'approved' AND final_reply IS NOT NULL
      ORDER BY updated_at ASC
      LIMIT 30
    `;
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: rows.length ? `有 ${rows.length} 則已確認的回覆等你送出` : '沒有要送的回覆',
        replies: rows,
      },
    };
  }

  if (name === 'report_reply') {
    const inboxId = str(args.inbox_id, 40);
    if (!/^[0-9a-f-]{36}$/i.test(inboxId)) return { ok: false, brandSlug, payload: { error: 'inbox_id 不正確' } };
    if (args.sent === true) {
      await sql`UPDATE agent_inbox SET status = 'resolved', updated_at = now() WHERE id = ${inboxId}::uuid AND brand_id = ${brandId}::uuid`;
    } else {
      await sql`
        UPDATE agent_inbox SET status = 'human', risk_reason = ${`送出失敗：${str(args.error, 300)}`}, updated_at = now()
        WHERE id = ${inboxId}::uuid AND brand_id = ${brandId}::uuid
      `;
    }
    return { ok: true, brandSlug, payload: { summary: '已記錄' } };
  }

  if (name === 'get_threads_reply_brief') {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const brand = await sql`SELECT name, slug FROM brands WHERE id = ${brandId}::uuid`;
    const row = brand[0] as { name: string; slug: string } | undefined;
    if (!row) return { ok: false, brandSlug, payload: { error: '找不到品牌' } };
    const brief = await buildMuseReplyBrief(env, brandId, row.slug, row.name);
    return { ok: true, brandSlug, payload: { summary: `24h 還可發 ${brief.slotsRemaining24h} 則`, brief } };
  }

  if (name === 'submit_threads_reply_candidates') {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const raw = Array.isArray(args.candidates) ? args.candidates : [];
    const candidates: MuseReplyCandidate[] = raw.map((c) => {
      const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
      return {
        postId: str(o.post_id, 120),
        text: str(o.text, 2000),
        username: str(o.username, 80) || null,
        permalink: str(o.permalink, 500) || null,
        keyword: str(o.keyword, 80) || null,
        postedAt: str(o.posted_at, 40) || str(o.timestamp, 40) || null,
        decision: o.decision === 'skip' ? 'skip' : 'reply',
        replyText: str(o.reply_text, 500) || null,
        relevance: Number(o.relevance),
        reason: str(o.reason, 500) || null,
      };
    });
    const result = await ingestMuseReplyCandidates(env, brandId, candidates);
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: `已送 GO 待審 ${result.inserted} 則，核准前不要發布`,
        ...result,
        published: 0,
      },
    };
  }

  if (name === 'decide_threads_reply') {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const decision = str(args.decision, 20);
    if (decision === 'approve') {
      return {
        ok: false,
        brandSlug,
        payload: { error: '海巡執行端不能核准回覆。請由審核 bot 使用 approve_threads_reply（須帶 revision）。' },
      };
    }
    if (decision !== 'skip') {
      return { ok: false, brandSlug, payload: { error: 'decision 只能是 skip（海巡不能 approve）' } };
    }
    const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return { ok: false, brandSlug, payload: { error: '略過時請帶 list 看到的 revision' } };
    }
    const targetId = str(args.target_id, 40);
    if (!targetId) return { ok: false, brandSlug, payload: { error: '缺少 target_id' } };
    const skipped = await sql`
      UPDATE threads_reply_targets
      SET status = 'skipped', updated_at = now()
      WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid
        AND status = 'pending' AND revision = ${revision}
      RETURNING id
    `;
    if (!skipped.length) {
      return { ok: false, brandSlug, payload: { error: '找不到這則、已處理過，或 revision 已變更' } };
    }
    return { ok: true, brandSlug, payload: { summary: '已略過這則回覆' } };
  }

  if (name === 'list_approved_threads_replies') {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const replies = await listApprovedMuseReplies(env, brandId);
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: replies.length ? `有 ${replies.length} 則已核准待發` : '目前沒有已核准待發的回覆',
        replies: replies.map(mapApprovedReplyForAgent),
      },
    };
  }

  if (name === 'report_threads_reply') {
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const { reportPatrolReply } = await import('./reply-handoff');
    const reported = await reportPatrolReply(env, brandId, {
      targetId: str(args.reply_id, 40) || str(args.target_id, 40),
      ok: args.ok === true,
      permalink: str(args.permalink, 500) || null,
      error: str(args.error, 500) || null,
    });
    if (!reported.ok) return { ok: false, brandSlug, payload: { error: reported.error ?? '沒有記錄成功' } };
    return { ok: true, brandSlug, payload: { summary: args.ok === true ? '已記錄回覆連結和時間' : '已記錄失敗原因' } };
  }

  if (name === 'publish_threads_reply') {
    const { assertCurrentExecutor } = await import('./pending-flow');
    const blocked = await assertCurrentExecutor(env, brandId, agent);
    if (blocked) return { ok: false, brandSlug, payload: { error: blocked } };
    if (!connector.canPatrol) {
      return { ok: false, brandSlug, payload: { error: '這個品牌尚未開啟 Threads 海巡' } };
    }
    const account = await getThreadsAccount(env, brandId);
    const quota = await getReplyQuotaState(env, brandId);
    const capIssue = replyQuotaIssue({
      replied1h: quota.replied1h,
      replied24h: quota.replied24h,
      hourlyCap: account?.replyHourlyCap ?? 5,
      dailyCap: account?.replyDailyCap ?? 12,
    });
    if (capIssue) {
      return { ok: false, brandSlug, payload: { warning: `已達上限。${capIssue}`, error: `已達上限。${capIssue}` } };
    }
    const targetId = str(args.target_id, 40);
    if (!targetId) return { ok: false, brandSlug, payload: { error: '需要 target_id' } };
    const { claimReplyForPatrol } = await import('./reply-handoff');
    const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
    const claimed = await claimReplyForPatrol(env, brandId, targetId, principal.keyId, revision);
    if (!claimed.ok) {
      return { ok: false, brandSlug, payload: { error: claimed.error ?? '這則不是待發送，或已經有人在發' } };
    }
    return { ok: true, brandSlug, payload: { summary: '已領取。請用這個品牌的 Threads 帳號回覆，完成後呼叫 report_threads_reply', targetId, revision } };
  }

  if (name === 'list_patrol_brands') {
    const rows = await sql`
      SELECT b.slug, b.name FROM brands b
      WHERE b.id = ${brandId}::uuid
    `;
    return { ok: true, brandSlug, payload: { brands: rows, summary: '品牌金鑰只看得到自己的品牌。組織海巡請用組織海巡金鑰。' } };
  }

  if (name === 'list_tasks') {
    const rows = await sql`
      SELECT t.id, t.kind, t.title, t.instruction, t.status, t.step, t.content_id, t.created_at,
             coalesce(p.revision, cv.version_number, 1) AS revision,
             o.slug AS organization_slug, o.name AS organization_name
      FROM agent_tasks t
      JOIN brands b ON b.id = t.brand_id
      LEFT JOIN organizations o ON o.id = b.organization_id
      LEFT JOIN pending_confirmations p ON p.id = t.content_id
      LEFT JOIN LATERAL (
        SELECT version_number FROM content_versions
        WHERE content_id = t.content_id ORDER BY version_number DESC LIMIT 1
      ) cv ON true
      WHERE t.brand_id = ${brandId}::uuid AND t.agent = ${agent}
        AND t.status IN ('queued', 'claimed', 'in_progress')
      ORDER BY t.created_at ASC
      LIMIT 20
    `;
    const hasMedia = (rows as { kind: string }[]).some((r) => r.kind === 'card' || r.kind === 'video');
    const orgRows = await sql`
      SELECT o.slug, o.name FROM brands b
      LEFT JOIN organizations o ON o.id = b.organization_id
      WHERE b.id = ${brandId}::uuid LIMIT 1
    `;
    const org = orgRows[0] as { slug?: string | null; name?: string | null } | undefined;
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: rows.length ? `有 ${rows.length} 個任務` : '目前沒有任務',
        ...(hasMedia ? { hint: 'card／video 任務先 claim_task，回傳的 brief 有品牌色、Logo、產圖風格與貼文內文，照 brief 做。' } : {}),
        ...((rows as { kind: string }[]).some((r) => r.kind === 'review')
          ? { reviewHint: 'review 任務先 claim_task，把圖文拿給品牌主看。品牌主決定後呼叫 submit_review_decision（須帶 revision），不要自己決定發不發。' }
          : {}),
        organization: org?.slug || org?.name ? { slug: org.slug ?? null, name: org.name ?? null } : null,
        tasks: rows,
      },
    };
  }

  if (name === 'claim_task') {
    const task = await ownTask(env, brandId, str(args.task_id, 40));
    if (!task) return { ok: false, brandSlug, payload: { error: '找不到這個任務' } };
    const isMedia = task.kind === 'card' || task.kind === 'video';
    const brief = isMedia ? await buildMediaBrief(env, brandId, task.kind as 'card' | 'video', task.content_id) : undefined;
    if (task.status !== 'queued') return { ok: true, brandSlug, payload: { summary: `任務狀態是 ${task.status}`, brief } };
    await sql`
      UPDATE agent_tasks SET status = 'claimed', connector_id = ${connector.id}::uuid, claimed_at = now(), updated_at = now()
      WHERE id = ${task.id}::uuid
    `;
    await logEvent(env, { brandId, connectorId: connector.id, agent, taskId: task.id, type: 'progress', status: 'claimed', message: '已領取任務' });
    return { ok: true, brandSlug, payload: { summary: isMedia ? '已領取，照 brief 做' : '已領取，開始做吧', brief } };
  }

  if (name === 'report_progress') {
    const task = await ownTask(env, brandId, str(args.task_id, 40));
    if (!task) return { ok: false, brandSlug, payload: { error: '找不到這個任務' } };
    const status = ['in_progress', 'needs_review', 'done', 'failed'].includes(str(args.status, 20)) ? str(args.status, 20) : 'in_progress';
    const step = str(args.step, 120) || null;
    const message = str(args.message, 2000);
    await sql`
      UPDATE agent_tasks
      SET status = ${status}, step = coalesce(${step}, step), updated_at = now(),
          completed_at = CASE WHEN ${status} IN ('done', 'failed') THEN now() ELSE completed_at END
      WHERE id = ${task.id}::uuid
    `;
    await logEvent(env, { brandId, connectorId: connector.id, agent, taskId: task.id, type: 'progress', step, status, message });
    return { ok: true, brandSlug, payload: { summary: '已更新進度' } };
  }

  if (name === 'report_asset') {
    const url = str(args.url, 1000);
    if (!/^https?:\/\//.test(url)) return { ok: false, brandSlug, payload: { error: '網址要是 http(s)' } };
    const taskId = str(args.task_id, 40);
    const task = taskId ? await ownTask(env, brandId, taskId) : null;
    if (task?.content_id) {
      const versions = await sql`
        SELECT id FROM content_versions WHERE content_id = ${task.content_id}::uuid ORDER BY version_number DESC LIMIT 1
      `;
      const versionId = (versions[0] as { id: string } | undefined)?.id;
      if (versionId) {
        const assetType = str(args.kind, 20) === 'video' ? 'video' : 'image';
        await sql`
          INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
          VALUES (${versionId}::uuid, ${assetType}, ${url}, ${JSON.stringify({ source: agent, taskId: task.id })}::jsonb)
        `;
      }
    }
    await logEvent(env, {
      brandId, connectorId: connector.id, agent, taskId: task?.id ?? null, type: 'asset',
      message: str(args.caption, 500) || null, assetUrl: url, payload: { kind: str(args.kind, 20) || 'image' },
    });
    return { ok: true, brandSlug, payload: { summary: '已收到產出' } };
  }

  if (name === 'submit_review_decision') {
    const decision = str(args.decision, 20);
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'revise') {
      return { ok: false, brandSlug, payload: { error: 'decision 只能是 approve、reject 或 revise' } };
    }
    let contentId = str(args.content_id, 40);
    const taskId = str(args.task_id, 40);
    if (!contentId && taskId) {
      const task = await ownTask(env, brandId, taskId);
      contentId = task?.content_id ?? '';
    }
    if (!contentId) return { ok: false, brandSlug, payload: { error: '請提供 content_id 或 review 任務的 task_id' } };
    const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
    if (!Number.isInteger(revision) || revision < 1) {
      return { ok: false, brandSlug, payload: { error: '請帶上 review 任務或內容的 revision' } };
    }
    const result = await submitReviewDecision(env, brandId, contentId, decision, str(args.comment, 1000) || undefined, revision);
    if (!result.ok) return { ok: false, brandSlug, payload: { error: result.error } };
    return { ok: true, brandSlug, payload: { summary: decision === 'approve' ? '已記下品牌主核准' : decision === 'revise' ? '已記下修改建議' : '已記下不發' } };
  }

  if (name === 'report_message') {
    const message = str(args.message, 2000);
    if (!message) return { ok: false, brandSlug, payload: { error: '訊息是空的' } };
    const taskId = str(args.task_id, 40);
    const task = taskId ? await ownTask(env, brandId, taskId) : null;
    await logEvent(env, { brandId, connectorId: connector.id, agent, taskId: task?.id ?? null, type: 'message', message });
    return { ok: true, brandSlug, payload: { summary: 'GO 主控台已收到' } };
  }

  return { ok: false, brandSlug, payload: { error: '未知工具' } };
}

// ============================================================================
// 主控台
// ============================================================================

export async function agentOverview(env: Env, brandIds: string[]) {
  if (!brandIds.length) return { brands: [], connectors: [] };
  const sql = getSql(env);
  const [brands, connectors, stats] = await Promise.all([
    sql`
      SELECT id, slug, name, primary_color, automation_mode, interview_completed_at
      FROM brands WHERE id = ANY(${brandIds}::uuid[]) ORDER BY name
    `,
    listConnectors(env, brandIds),
    sql`
      SELECT b.id AS brand_id,
        (SELECT count(*)::int FROM agent_inbox i WHERE i.brand_id = b.id AND i.status IN ('open', 'draft_ready')) AS inbox_open,
        (SELECT count(*)::int FROM agent_inbox i WHERE i.brand_id = b.id AND i.status IN ('open', 'draft_ready') AND i.risk_level = 'high') AS inbox_high,
        (SELECT count(*)::int FROM agent_tasks t WHERE t.brand_id = b.id AND t.status IN ('queued', 'claimed', 'in_progress')) AS tasks_active,
        (SELECT count(*)::int FROM agent_tasks t WHERE t.brand_id = b.id AND t.status = 'needs_review') AS tasks_review,
        (SELECT count(*)::int FROM contents c WHERE c.brand_id = b.id AND c.status = 'pending_review') AS pending_review,
        (SELECT count(*)::int FROM publishing_jobs pj JOIN contents c ON c.id = pj.content_id
          WHERE c.brand_id = b.id AND pj.status = 'published' AND pj.published_at >= now() - interval '7 days') AS published_7d,
        (SELECT count(*)::int FROM publishing_jobs pj JOIN contents c ON c.id = pj.content_id
          WHERE c.brand_id = b.id AND pj.status = 'failed' AND pj.updated_at >= now() - interval '7 days') AS failed_7d
      FROM brands b WHERE b.id = ANY(${brandIds}::uuid[])
    `,
  ]);
  const statMap = new Map((stats as Record<string, unknown>[]).map((s) => [String(s.brand_id), s]));
  return {
    brands: (brands as Record<string, unknown>[]).map((b) => {
      const s = statMap.get(String(b.id)) ?? {};
      return {
        id: String(b.id),
        slug: String(b.slug),
        name: String(b.name),
        primaryColor: (b.primary_color as string | null) ?? null,
        automationMode: String(b.automation_mode ?? 'off'),
        interviewDone: Boolean(b.interview_completed_at),
        inboxOpen: Number((s as Record<string, unknown>).inbox_open ?? 0),
        inboxHigh: Number((s as Record<string, unknown>).inbox_high ?? 0),
        tasksActive: Number((s as Record<string, unknown>).tasks_active ?? 0),
        tasksReview: Number((s as Record<string, unknown>).tasks_review ?? 0),
        pendingReview: Number((s as Record<string, unknown>).pending_review ?? 0),
        published7d: Number((s as Record<string, unknown>).published_7d ?? 0),
        failed7d: Number((s as Record<string, unknown>).failed_7d ?? 0),
      };
    }),
    connectors,
  };
}

export async function listInbox(env: Env, brandIds: string[], status: 'pending' | 'all' = 'pending') {
  if (!brandIds.length) return [];
  const sql = getSql(env);
  const rows = status === 'pending'
    ? await sql`
        SELECT i.*, b.slug AS brand_slug, b.name AS brand_name
        FROM agent_inbox i JOIN brands b ON b.id = i.brand_id
        WHERE i.brand_id = ANY(${brandIds}::uuid[]) AND i.status IN ('open', 'draft_ready', 'human')
        ORDER BY CASE i.risk_level WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, i.created_at DESC
        LIMIT 100
      `
    : await sql`
        SELECT i.*, b.slug AS brand_slug, b.name AS brand_name
        FROM agent_inbox i JOIN brands b ON b.id = i.brand_id
        WHERE i.brand_id = ANY(${brandIds}::uuid[])
        ORDER BY i.created_at DESC
        LIMIT 150
      `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    brandId: String(r.brand_id),
    brandSlug: String(r.brand_slug),
    brandName: String(r.brand_name),
    agent: (r.agent as string | null) ?? null,
    channel: String(r.channel),
    author: (r.author as string | null) ?? null,
    body: String(r.body),
    riskLevel: String(r.risk_level),
    riskReason: (r.risk_reason as string | null) ?? null,
    status: String(r.status),
    draftReply: (r.draft_reply as string | null) ?? null,
    finalReply: (r.final_reply as string | null) ?? null,
    ticketId: (r.ticket_id as string | null) ?? null,
    createdAt: String(r.created_at),
  }));
}

const KNOWLEDGE_DOC_TITLE = '主控台補充問答';

export async function updateInboxItem(
  env: Env,
  brandIds: string[],
  id: string,
  action: 'approve' | 'takeover' | 'resolve' | 'save_knowledge',
  userId: string,
  reply?: string,
): Promise<{ ok: boolean; message: string }> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT i.*, b.slug AS brand_slug FROM agent_inbox i JOIN brands b ON b.id = i.brand_id
    WHERE i.id = ${id}::uuid AND i.brand_id = ANY(${brandIds}::uuid[])
  `;
  const item = rows[0] as Record<string, unknown> | undefined;
  if (!item) return { ok: false, message: '找不到這則訊息' };
  if (action === 'approve') {
    const finalReply = (reply ?? String(item.draft_reply ?? '')).trim();
    if (!finalReply) return { ok: false, message: '回覆內容是空的' };
    await sql`
      UPDATE agent_inbox SET status = 'approved', final_reply = ${finalReply}, handled_by = ${userId}::uuid, updated_at = now()
      WHERE id = ${id}::uuid
    `;
    return { ok: true, message: 'Agent 下次檢查時會送出這則回覆' };
  }
  if (action === 'takeover') {
    await sql`UPDATE agent_inbox SET status = 'human', handled_by = ${userId}::uuid, updated_at = now() WHERE id = ${id}::uuid`;
    return { ok: true, message: '已改由真人處理，Agent 不會回覆這則' };
  }
  if (action === 'resolve') {
    await sql`UPDATE agent_inbox SET status = 'resolved', handled_by = ${userId}::uuid, updated_at = now() WHERE id = ${id}::uuid`;
    return { ok: true, message: '已結案' };
  }
  const answer = (reply ?? String(item.final_reply ?? item.draft_reply ?? '')).trim();
  if (!answer) return { ok: false, message: '先寫好回答再存成知識' };
  const brandId = String(item.brand_id);
  const entry = `\n\n## ${String(item.body).slice(0, 200)}\n${answer}`;
  await withProductHelp(env, async () => {
    const existing = await sql`
      SELECT id FROM cs_knowledge_documents
      WHERE brand_id = ${brandId}::uuid AND title = ${KNOWLEDGE_DOC_TITLE} AND publish_status = 'draft'
      LIMIT 1
    ` as { id: string }[];
    if (existing[0]) {
      await sql`
        UPDATE cs_knowledge_documents SET extracted_text = coalesce(extracted_text, '') || ${entry}, updated_at = now()
        WHERE id = ${existing[0].id}::uuid
      `;
      return;
    }
    const created = await sql`
      INSERT INTO cs_knowledge_documents (brand_id, title, extracted_text, extract_status, publish_status, uploaded_by)
      VALUES (${brandId}::uuid, ${KNOWLEDGE_DOC_TITLE}, ${`# ${KNOWLEDGE_DOC_TITLE}${entry}`}, 'done', 'draft', ${userId}::uuid)
      RETURNING id
    ` as { id: string }[];
    await replaceDocumentRoles(env, created[0].id, rolesForBrand(String(item.brand_slug)).map((r) => r.id));
  });
  return { ok: true, message: `已加進客服資料庫草稿「${KNOWLEDGE_DOC_TITLE}」，發布後 AI 客服就會用` };
}

export async function listTasks(env: Env, brandIds: string[]) {
  if (!brandIds.length) return [];
  const sql = getSql(env);
  const tasks = await sql`
    SELECT t.*, b.slug AS brand_slug, b.name AS brand_name
    FROM agent_tasks t JOIN brands b ON b.id = t.brand_id
    WHERE t.brand_id = ANY(${brandIds}::uuid[])
      AND (t.status NOT IN ('done', 'cancelled', 'failed') OR t.updated_at >= now() - interval '7 days')
    ORDER BY t.created_at DESC
    LIMIT 80
  ` as Record<string, unknown>[];
  const ids = tasks.map((t) => String(t.id));
  const events = ids.length
    ? await sql`
        SELECT * FROM agent_task_events WHERE task_id = ANY(${ids}::uuid[]) ORDER BY created_at ASC
      ` as Record<string, unknown>[]
    : [];
  const byTask = new Map<string, Record<string, unknown>[]>();
  for (const e of events) {
    const list = byTask.get(String(e.task_id)) ?? [];
    list.push(e);
    byTask.set(String(e.task_id), list);
  }
  return tasks.map((t) => ({
    id: String(t.id),
    brandId: String(t.brand_id),
    brandSlug: String(t.brand_slug),
    brandName: String(t.brand_name),
    agent: String(t.agent),
    kind: String(t.kind),
    title: (t.title as string | null) ?? null,
    instruction: String(t.instruction),
    status: String(t.status),
    step: (t.step as string | null) ?? null,
    contentId: (t.content_id as string | null) ?? null,
    createdAt: String(t.created_at),
    updatedAt: String(t.updated_at),
    events: (byTask.get(String(t.id)) ?? []).map((e) => ({
      id: String(e.id),
      type: String(e.event_type),
      step: (e.step as string | null) ?? null,
      status: (e.status as string | null) ?? null,
      message: (e.message as string | null) ?? null,
      assetUrl: (e.asset_url as string | null) ?? null,
      createdAt: String(e.created_at),
    })),
  }));
}

export async function listRecentEvents(env: Env, brandIds: string[], limit = 60) {
  if (!brandIds.length) return [];
  const sql = getSql(env);
  const rows = await sql`
    SELECT e.*, b.slug AS brand_slug, b.name AS brand_name
    FROM agent_task_events e JOIN brands b ON b.id = e.brand_id
    WHERE e.brand_id = ANY(${brandIds}::uuid[])
    ORDER BY e.created_at DESC
    LIMIT ${limit}
  ` as Record<string, unknown>[];
  return rows.map((e) => ({
    id: String(e.id),
    brandSlug: String(e.brand_slug),
    brandName: String(e.brand_name),
    agent: String(e.agent),
    type: String(e.event_type),
    status: (e.status as string | null) ?? null,
    message: (e.message as string | null) ?? null,
    assetUrl: (e.asset_url as string | null) ?? null,
    taskId: (e.task_id as string | null) ?? null,
    createdAt: String(e.created_at),
  }));
}

export async function createTasks(env: Env, params: {
  brandIds: string[];
  agent: AgentKind;
  kind: TaskKind;
  title?: string | null;
  instruction: string;
  contentId?: string | null;
  createdBy?: string | null;
}): Promise<{ created: number; skipped: string[] }> {
  const sql = getSql(env);
  const connectors = await sql`
    SELECT c.id, c.brand_id, b.name FROM brand_agent_connectors c JOIN brands b ON b.id = c.brand_id
    WHERE c.brand_id = ANY(${params.brandIds}::uuid[]) AND c.agent = ${params.agent} AND c.enabled
  ` as { id: string; brand_id: string; name: string }[];
  const byBrand = new Map(connectors.map((c) => [c.brand_id, c]));
  const skipped: string[] = [];
  let created = 0;
  for (const brandId of params.brandIds) {
    const connector = byBrand.get(brandId);
    if (!connector) {
      const name = await sql`SELECT name FROM brands WHERE id = ${brandId}::uuid`;
      skipped.push((name[0] as { name: string } | undefined)?.name ?? brandId);
      continue;
    }
    const inserted = await sql`
      INSERT INTO agent_tasks (brand_id, connector_id, agent, kind, title, instruction, content_id, created_by)
      VALUES (${brandId}::uuid, ${connector.id}::uuid, ${params.agent}, ${params.kind},
              ${params.title?.trim() || null}, ${params.instruction.trim()}, ${params.contentId ?? null}, ${params.createdBy ?? null})
      RETURNING id, created_at
    `;
    const task = inserted[0] as { id: string; created_at: string };
    if (params.kind !== 'review' && params.kind !== 'reply') {
      const { notifyAgentTask } = await import('./bot-notify');
      await notifyAgentTask(env, brandId, {
        taskId: task.id,
        title: params.title?.trim() || params.instruction.trim().slice(0, 80),
        instruction: params.instruction.trim(),
        kind: params.kind,
      }).catch(() => undefined);
    }
    created += 1;
  }
  return { created, skipped };
}

export async function updateTaskStatus(env: Env, brandIds: string[], taskId: string, status: 'cancelled' | 'done' | 'queued') {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE agent_tasks
    SET status = ${status}, updated_at = now(),
        completed_at = CASE WHEN ${status} IN ('done', 'cancelled') THEN now() ELSE NULL END
    WHERE id = ${taskId}::uuid AND brand_id = ANY(${brandIds}::uuid[])
    RETURNING id
  `;
  return rows.length > 0;
}

/** 組織海巡金鑰：只能列已核准、領取發送、回報結果。 */
export const PATROL_ORG_TOOL_NAMES = new Set([
  'list_patrol_brands',
  'get_threads_reply_brief',
  'submit_threads_reply_candidates',
  'list_approved_threads_replies',
  'publish_threads_reply',
  'report_threads_reply',
]);

export async function callPatrolOrgTool(
  env: Env,
  principal: McpPrincipal,
  name: string,
  args: Record<string, unknown>,
): Promise<AgentToolOutcome> {
  if (!principal.organizationId || principal.keyRole !== 'patrol') {
    return { ok: false, brandSlug: null, payload: { error: '這支工具要用組織海巡金鑰。' } };
  }
  if (!PATROL_ORG_TOOL_NAMES.has(name)) {
    return { ok: false, brandSlug: null, payload: { error: '海巡金鑰不能呼叫這個工具。' } };
  }
  const sql = getSql(env);
  if (name === 'list_patrol_brands') {
    const rows = await sql`
      SELECT b.slug, b.name, coalesce(b.patrol_search_driver, 'agent') AS patrol_search_driver,
             a.patrol_times, a.patrol_keywords, a.account_name AS threads_username
      FROM brands b
      LEFT JOIN brand_social_accounts a ON a.brand_id = b.id AND a.platform = 'threads' AND a.is_primary
      WHERE b.organization_id = ${principal.organizationId}::uuid AND b.is_active = true
      ORDER BY b.name
    `;
    return {
      ok: true,
      brandSlug: null,
      payload: {
        brands: rows,
        summary: `組織內 ${rows.length} 個品牌`,
      },
    };
  }

  const brandSlug = str(args.brand_slug, 40) || str(args.brand, 40);
  if (!brandSlug) return { ok: false, brandSlug: null, payload: { error: '請帶 brand_slug' } };
  if (!principal.user.brandSlugs.includes(brandSlug)) {
    return { ok: false, brandSlug, payload: { error: '沒有這個品牌的權限' } };
  }
  const brands = await sql`
    SELECT id FROM brands
    WHERE slug = ${brandSlug} AND organization_id = ${principal.organizationId}::uuid AND is_active = true
    LIMIT 1
  `;
  const brandId = (brands[0] as { id: string } | undefined)?.id;
  if (!brandId) return { ok: false, brandSlug, payload: { error: '找不到品牌' } };

  if (name === 'get_threads_reply_brief') {
    const { buildMuseReplyBrief } = await import('./threads-muse-replies');
    const brand = await sql`SELECT name, slug FROM brands WHERE id = ${brandId}::uuid`;
    const row = brand[0] as { name: string; slug: string } | undefined;
    if (!row) return { ok: false, brandSlug, payload: { error: '找不到品牌' } };
    const brief = await buildMuseReplyBrief(env, brandId, row.slug, row.name);
    return { ok: true, brandSlug, payload: { summary: `24h 還可發 ${brief.slotsRemaining24h} 則`, brief } };
  }

  if (name === 'submit_threads_reply_candidates') {
    const { ingestMuseReplyCandidates } = await import('./threads-muse-replies');
    const raw = Array.isArray(args.candidates) ? args.candidates : [];
    const candidates = raw.map((c) => {
      const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
      return {
        postId: str(o.post_id, 120),
        text: str(o.text, 2000),
        username: str(o.username, 80) || null,
        permalink: str(o.permalink, 500) || null,
        keyword: str(o.keyword, 80) || null,
        postedAt: str(o.posted_at, 40) || str(o.timestamp, 40) || null,
        decision: o.decision === 'skip' ? 'skip' : 'reply',
        replyText: str(o.reply_text, 500) || null,
        relevance: Number(o.relevance),
        reason: str(o.reason, 500) || null,
      };
    });
    const result = await ingestMuseReplyCandidates(env, brandId, candidates as MuseReplyCandidate[]);
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: `已送 GO 待審 ${result.inserted} 則，核准前不要發布`,
        ...result,
        published: 0,
      },
    };
  }

  if (name === 'list_approved_threads_replies') {
    const replies = await listApprovedMuseReplies(env, brandId);
    return {
      ok: true,
      brandSlug,
      payload: {
        summary: replies.length ? `有 ${replies.length} 則待發或發送中` : '目前沒有待發回覆',
        replies: replies.map(mapApprovedReplyForAgent),
      },
    };
  }

  if (name === 'publish_threads_reply') {
    const targetId = str(args.target_id, 40);
    if (!targetId) return { ok: false, brandSlug, payload: { error: '需要 target_id' } };
    const revision = typeof args.revision === 'number' ? args.revision : Number(args.revision);
    const { claimReplyForPatrol } = await import('./reply-handoff');
    const claimed = await claimReplyForPatrol(env, brandId, targetId, principal.keyId, revision);
    if (!claimed.ok) return { ok: false, brandSlug, payload: { error: claimed.error ?? '無法領取' } };
    return { ok: true, brandSlug, payload: { summary: '已領取。請用該品牌 Threads 回覆，完成後呼叫 report_threads_reply', targetId, revision } };
  }

  if (name === 'report_threads_reply') {
    const { reportPatrolReply } = await import('./reply-handoff');
    const reported = await reportPatrolReply(env, brandId, {
      targetId: str(args.reply_id, 40) || str(args.target_id, 40),
      ok: args.ok === true,
      permalink: str(args.permalink, 500) || null,
      error: str(args.error, 500) || null,
    });
    if (!reported.ok) return { ok: false, brandSlug, payload: { error: reported.error ?? '沒有記錄成功' } };
    return { ok: true, brandSlug, payload: { summary: args.ok === true ? '已記錄回覆連結和時間' : '已記錄失敗原因' } };
  }

  return { ok: false, brandSlug, payload: { error: '不支援的工具' } };
}
