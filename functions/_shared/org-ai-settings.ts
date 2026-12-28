import type { Env } from './env';
import { getSql } from './db';
import { ensureOrgAiSchema } from './org-ai-schema';

// ============================================================================
// 組織 AI 設定的唯一入口。所有製作、派工、通知和審核都從這裡查。
//   legacy    既有組織還沒轉換：沿用原本的品牌設定
//   switching 切換中：暫停派新工作，已領取的可以做完
//   active    整個組織用同一套設定，品牌沒有例外
// ============================================================================

export type ProductionMode = 'go' | 'external';
export type OrgAiStatus = 'legacy' | 'switching' | 'active';
export type BotKind = 'produce' | 'video' | 'review' | 'patrol';

export interface OrgBot { id: string; name: string; kind: BotKind; hasUrl: boolean; hasAuth: boolean }

export interface OrgAi {
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  status: OrgAiStatus;
  mode: ProductionMode;
  targetMode: ProductionMode | null;
  /** 現在真正生效的審核方式。簡易版固定用 LINE */
  reviewChannel: 'line' | 'review_bot';
  /** 選好的審核方式。簡易版準備換成外部 AI 版時，切換後才生效 */
  savedReviewChannel: 'line' | 'review_bot';
  reviewUserId: string | null;
  reviewLineEnabled: boolean;
  bots: Record<BotKind, OrgBot | null>;
  paused: boolean;
  canDraft: boolean;
  platforms: string[];
  weeklySuggestions: boolean;
  autoProduceWeekly: boolean;
  notifyPublishSuccess: boolean;
  monthlyBudgetTwd: number | null;
}

export interface BrandAi {
  brandId: string;
  brandSlug: string;
  brandName: string;
  isActive: boolean;
  aiPaused: boolean;
  patrolEnabled: boolean;
  executorAgent: 'grokbot' | 'muse';
  org: OrgAi | null;
}

const TABLE: Record<BotKind, string> = {
  produce: 'produce_bots', video: 'video_produce_bots', review: 'review_bots', patrol: 'patrol_bots',
};
export const BOT_LABEL: Record<BotKind, string> = { produce: '產稿 AI', video: '影片製作 AI', review: '審核 bot', patrol: '海巡 AI' };

function bot(row: Record<string, unknown>, kind: BotKind, prefix: string): OrgBot | null {
  const id = row[`${prefix}_id`];
  return id ? {
    id: String(id), kind, name: String(row[`${prefix}_name`] ?? ''),
    hasUrl: Boolean(row[`${prefix}_url`]), hasAuth: Boolean(row[`${prefix}_auth`]),
  } : null;
}

function mapOrg(row: Record<string, unknown>): OrgAi {
  return {
    organizationId: String(row.organization_id),
    organizationSlug: String(row.org_slug),
    organizationName: String(row.org_name),
    status: (row.migration_status as OrgAiStatus | null) ?? 'legacy',
    mode: row.production_mode === 'external' ? 'external' : 'go',
    targetMode: (row.target_mode as ProductionMode | null) ?? null,
    reviewChannel:
      row.migration_status === 'active' && row.production_mode === 'go' ? 'line'
        : row.migration_status === 'active' && row.production_mode === 'external' ? 'review_bot'
          : row.review_channel === 'review_bot' ? 'review_bot' : 'line',
    savedReviewChannel: row.review_channel === 'review_bot' ? 'review_bot' : 'line',
    reviewUserId: (row.review_user_id as string | null) ?? null,
    reviewLineEnabled: row.review_line_enabled !== false,
    // 只認同一個組織的 bot，join 時已經核對過
    bots: { produce: bot(row, 'produce', 'pb'), video: bot(row, 'video', 'vb'), review: bot(row, 'review', 'rb'), patrol: bot(row, 'patrol', 'tb') },
    paused: Boolean(row.org_paused),
    canDraft: row.can_draft !== false,
    platforms: Array.isArray(row.org_platforms) ? row.org_platforms as string[] : ['facebook', 'instagram', 'threads'],
    weeklySuggestions: row.weekly_suggestions_enabled !== false,
    autoProduceWeekly: Boolean(row.auto_produce_weekly),
    notifyPublishSuccess: Boolean(row.notify_publish_success),
    monthlyBudgetTwd: row.monthly_ai_budget_twd === null || row.monthly_ai_budget_twd === undefined ? null : Number(row.monthly_ai_budget_twd),
  };
}

/** 帶入組織既有的審核 bot：品牌上最常用的 review_bot_id，其次組織 review_bots 第一筆 */
export async function pickDefaultReviewBot(env: Env, organizationId: string): Promise<string | null> {
  const rows = await getSql(env)`
  WITH top AS (
    SELECT b.review_bot_id AS id FROM brands b
    WHERE b.organization_id = ${organizationId}::uuid AND b.is_active AND b.review_bot_id IS NOT NULL
    GROUP BY b.review_bot_id ORDER BY count(*) DESC, b.review_bot_id LIMIT 1
  )
  SELECT coalesce(
    (SELECT id FROM top),
    (SELECT r.id FROM review_bots r WHERE r.organization_id = ${organizationId}::uuid ORDER BY r.created_at LIMIT 1)
  ) AS id
  `;
  const id = (rows[0] as { id: string | null } | undefined)?.id;
  return id ? String(id) : null;
}

export async function getOrgAi(env: Env, organizationId: string): Promise<OrgAi | null> {
  await ensureOrgAiSchema(env);
  const rows = await getSql(env)`
    SELECT o.id AS organization_id, o.slug AS org_slug, o.name AS org_name, s.migration_status, s.production_mode, s.target_mode,
      s.review_channel, s.review_user_id, s.review_line_enabled, s.paused AS org_paused, s.can_draft, s.platforms AS org_platforms,
      s.weekly_suggestions_enabled, s.auto_produce_weekly, s.notify_publish_success, s.monthly_ai_budget_twd,
      pb.id AS pb_id, pb.name AS pb_name, pb.webhook_url IS NOT NULL AS pb_url, pb.webhook_auth IS NOT NULL AS pb_auth,
      vb.id AS vb_id, vb.name AS vb_name, vb.webhook_url IS NOT NULL AS vb_url, vb.webhook_auth IS NOT NULL AS vb_auth,
      rb.id AS rb_id, rb.name AS rb_name, rb.webhook_url IS NOT NULL AS rb_url, rb.webhook_auth IS NOT NULL AS rb_auth,
      tb.id AS tb_id, tb.name AS tb_name, tb.webhook_url IS NOT NULL AS tb_url, tb.webhook_auth IS NOT NULL AS tb_auth
    FROM organizations o
    LEFT JOIN organization_ai_settings s ON s.organization_id = o.id
    LEFT JOIN produce_bots pb ON pb.id = s.produce_bot_id AND pb.organization_id = o.id
    LEFT JOIN video_produce_bots vb ON vb.id = s.video_bot_id AND vb.organization_id = o.id
    LEFT JOIN review_bots rb ON rb.id = s.review_bot_id AND rb.organization_id = o.id
    LEFT JOIN patrol_bots tb ON tb.id = s.patrol_bot_id AND tb.organization_id = o.id
    WHERE o.id = ${organizationId}::uuid
  `;
  return rows[0] ? mapOrg(rows[0] as Record<string, unknown>) : null;
}

export async function resolveBrandAi(env: Env, brandId: string): Promise<BrandAi | null> {
  await ensureOrgAiSchema(env);
  const rows = await getSql(env)`
    SELECT id, slug, name, is_active, ai_paused, patrol_enabled, executor_agent, organization_id FROM brands WHERE id = ${brandId}::uuid
  `;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    brandId: String(row.id),
    brandSlug: String(row.slug),
    brandName: String(row.name),
    isActive: Boolean(row.is_active),
    aiPaused: Boolean(row.ai_paused),
    patrolEnabled: Boolean(row.patrol_enabled),
    executorAgent: row.executor_agent === 'muse' ? 'muse' : 'grokbot',
    org: row.organization_id ? await getOrgAi(env, String(row.organization_id)) : null,
  };
}

/** 為什麼現在不能開始新的製作。可以就回 null。 */
export function productionStopped(ai: BrandAi | null): string | null {
  if (!ai || !ai.isActive) return '這個品牌已停用';
  if (!ai.org) return '這個品牌還沒有組織，請先指定組織';
  if (ai.aiPaused) return '這個品牌已暫停製作';
  // 轉換前的組織維持原本運作，組織層級的開關還沒生效
  if (ai.org.status === 'legacy') return null;
  if (ai.org.status === 'switching') return '組織正在切換 AI，完成後會自動派出';
  if (ai.org.paused) return '組織已暫停製作';
  return null;
}

export type Assignment =
  | { ok: true; mode: 'go' }
  | { ok: true; mode: 'external'; botId: string; botName: string }
  | { ok: false; error: string; needsUpload?: boolean };

export const UPLOAD_VIDEO_HINT = 'Go 不產短影音，請上傳現成影片';

/** 新工作交給誰。只有轉換完成的組織才用這裡，設定不完整時說缺什麼，不改送別人。 */
export function assignProduction(ai: BrandAi, format: string | null | undefined): Assignment {
  const org = ai.org;
  if (!org) return { ok: false, error: '這個品牌還沒有組織，請先指定組織' };
  const video = format === 'video';
  if (org.mode === 'go') return video ? { ok: false, error: UPLOAD_VIDEO_HINT, needsUpload: true } : { ok: true, mode: 'go' };
  if (!org.canDraft) return { ok: false, error: '組織已關閉外部 AI 交稿' };
  const target = video ? org.bots.video ?? org.bots.produce : org.bots.produce;
  if (!target) return { ok: false, error: `還沒設定${video ? '影片製作 AI，也沒有產稿 AI 可沿用' : '產稿 AI'}，請到組織 AI 設定` };
  return { ok: true, mode: 'external', botId: target.id, botName: target.name };
}

export interface ProductionInfo {
  organizationId: string | null; organizationName: string | null;
  status: OrgAiStatus | null;
  mode: ProductionMode | null;
  /** 圖文和影片各由誰做。name 是空的時候 problem 會說明原因 */
  post: { name: string | null; problem: string | null };
  video: { name: string | null; problem: string | null };
  /** 現在不能開始新製作的原因 */
  stopped: string | null;
}

/** 給頁面看的「目前由誰製作」。行程、品牌頁、派任務都用同一份。 */
export function describeProduction(ai: BrandAi | null): ProductionInfo {
  const active = ai?.org?.status === 'active';
  const who = (format: string) => {
    const to = active && ai ? assignProduction(ai, format) : null;
    return { name: to?.ok ? (to.mode === 'go' ? 'Go' : to.botName) : null, problem: to && !to.ok ? to.error : null };
  };
  return {
    organizationId: ai?.org?.organizationId ?? null, organizationName: ai?.org?.organizationName ?? null,
    status: ai?.org?.status ?? null, mode: active ? ai!.org!.mode : null, post: who('image'), video: who('video'), stopped: productionStopped(ai),
  };
}

export interface BotDestination { url: string; auth: string; botId: string | null; botName: string | null }

/** 只找得到同一個組織的 bot。別的組織的 id 一律當成不存在。 */
export async function orgBotDestination(env: Env, organizationId: string, kinds: BotKind[], botId: string): Promise<BotDestination | null> {
  const sql = getSql(env);
  for (const kind of kinds) {
    const rows = kind === 'produce'
      ? await sql`SELECT id, name, webhook_url, webhook_auth FROM produce_bots WHERE id = ${botId}::uuid AND organization_id = ${organizationId}::uuid`
      : kind === 'video'
        ? await sql`SELECT id, name, webhook_url, webhook_auth FROM video_produce_bots WHERE id = ${botId}::uuid AND organization_id = ${organizationId}::uuid`
        : kind === 'review'
          ? await sql`SELECT id, name, webhook_url, webhook_auth FROM review_bots WHERE id = ${botId}::uuid AND organization_id = ${organizationId}::uuid`
          : await sql`SELECT id, name, webhook_url, webhook_auth FROM patrol_bots WHERE id = ${botId}::uuid AND organization_id = ${organizationId}::uuid`;
    const row = rows[0] as { id: string; name: string; webhook_url: string | null; webhook_auth: string | null } | undefined;
    if (row) return { url: row.webhook_url ?? '', auth: row.webhook_auth ?? '', botId: row.id, botName: row.name };
  }
  return null;
}

export async function listOrgBots(env: Env, organizationId: string): Promise<OrgBot[]> {
  await ensureOrgAiSchema(env);
  const rows = await getSql(env)`
    SELECT 'produce' AS kind, id, name, webhook_url IS NOT NULL AS u, webhook_auth IS NOT NULL AS a, created_at FROM produce_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT 'video', id, name, webhook_url IS NOT NULL, webhook_auth IS NOT NULL, created_at FROM video_produce_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT 'review', id, name, webhook_url IS NOT NULL, webhook_auth IS NOT NULL, created_at FROM review_bots WHERE organization_id = ${organizationId}::uuid
    UNION ALL SELECT 'patrol', id, name, webhook_url IS NOT NULL, webhook_auth IS NOT NULL, created_at FROM patrol_bots WHERE organization_id = ${organizationId}::uuid
    ORDER BY 1, 6
  `;
  return (rows as Array<{ kind: BotKind; id: string; name: string; u: boolean; a: boolean }>)
    .map((row) => ({ id: row.id, name: row.name, kind: row.kind, hasUrl: row.u, hasAuth: row.a }));
}

/**
 * 新增或修改組織的 bot。網址和驗證要成對；編輯時留空代表保留原值。
 * 一律確認真的寫進去，沒寫到就回錯誤。
 */
export async function saveOrgBot(env: Env, organizationId: string, input: {
  kind: BotKind; id?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string;
}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  await ensureOrgAiSchema(env);
  const { normalizeWebhookAuth } = await import('./webhook-auth');
  const name = input.name?.trim().slice(0, 40) ?? '';
  const url = input.webhookUrl?.trim() ?? '';
  const auth = normalizeWebhookAuth(input.webhookAuth);
  if (url && !/^https:\/\/[^\s]+$/i.test(url)) return { ok: false, error: '通知網址要用 https:// 開頭' };
  const table = TABLE[input.kind];
  const sql = getSql(env);
  const old = input.id ? await orgBotDestination(env, organizationId, [input.kind], input.id) : null;
  if (input.id && !old) return { ok: false, error: `找不到這個${BOT_LABEL[input.kind]}，或它屬於另一個組織` };
  const nextName = name || old?.botName || '';
  const nextUrl = url || old?.url || '';
  const nextAuth = auth || old?.auth || '';
  if (!nextName) return { ok: false, error: '請填負責的 AI 名稱' };
  if (Boolean(nextUrl) !== Boolean(nextAuth)) return { ok: false, error: '通知網址和驗證資料要一起填，不能只存一半' };
  if (!nextUrl) return { ok: false, error: '請填通知網址和驗證資料' };
  // 換了網址就要換驗證，舊的驗證不送到新網址
  if (old?.url && url && url !== old.url && !auth) return { ok: false, error: '換了通知網址，驗證資料也要重新填' };
  const query = old
    ? `UPDATE ${table} SET name = $1, webhook_url = $2, webhook_auth = $3, updated_at = now() WHERE id = $4::uuid AND organization_id = $5::uuid RETURNING id`
    : `INSERT INTO ${table} (name, webhook_url, webhook_auth, organization_id) VALUES ($1, $2, $3, $4::uuid) RETURNING id`;
  const params = old ? [nextName, nextUrl, nextAuth, old.botId, organizationId] : [nextName, nextUrl, nextAuth, organizationId];
  const saved = await runQuery(sql, query, params);
  const id = (saved[0] as { id: string } | undefined)?.id;
  if (!id) return { ok: false, error: '沒有寫進資料庫，請再試一次' };
  if (old && (nextUrl !== old.url || nextAuth !== old.auth)) {
    await sql`UPDATE organization_ai_bot_checks SET webhook_ok = NULL, webhook_at = NULL, webhook_error = NULL WHERE organization_id = ${organizationId}::uuid AND bot_id = ${id}::uuid`;
  }
  return { ok: true, id };
}

/** 表名不能用參數帶，表名只來自上面的 TABLE。 */
async function runQuery(sql: ReturnType<typeof getSql>, query: string, params: unknown[]): Promise<unknown[]> {
  const parts = query.split(/\$\d+/);
  return sql(Object.assign(parts, { raw: parts }) as unknown as TemplateStringsArray, ...params);
}

export async function noteBotCheck(env: Env, organizationId: string, botId: string, patch: 'ping' | 'list' | { ok: boolean; error?: string | null }): Promise<void> {
  const sql = getSql(env);
  if (patch === 'ping' || patch === 'list') {
    await sql`
      INSERT INTO organization_ai_bot_checks (organization_id, bot_id, ping_at, list_at)
      VALUES (${organizationId}::uuid, ${botId}::uuid, CASE WHEN ${patch === 'ping'} THEN now() END, CASE WHEN ${patch === 'list'} THEN now() END)
      ON CONFLICT (organization_id, bot_id) DO UPDATE SET
        ping_at = coalesce(EXCLUDED.ping_at, organization_ai_bot_checks.ping_at),
        list_at = coalesce(EXCLUDED.list_at, organization_ai_bot_checks.list_at), updated_at = now()
    `;
    return;
  }
  await sql`
    INSERT INTO organization_ai_bot_checks (organization_id, bot_id, webhook_at, webhook_ok, webhook_error)
    VALUES (${organizationId}::uuid, ${botId}::uuid, now(), ${patch.ok}, ${patch.error ?? null})
    ON CONFLICT (organization_id, bot_id) DO UPDATE SET
      webhook_at = now(), webhook_ok = EXCLUDED.webhook_ok, webhook_error = EXCLUDED.webhook_error, updated_at = now()
  `;
}

/** 原本負責這篇的是誰。轉換前的資料沒有欄位，照行程方式和送件者推。 */
export function producedBy(item: { productionMode?: string | null; planMode?: string | null; submittedBy?: string | null }): 'go' | 'external' | 'existing' {
  const mode = item.productionMode ?? item.planMode;
  if (mode === 'go' || mode === 'external' || mode === 'existing') return mode;
  const by = item.submittedBy ?? '';
  return by === 'go' ? 'go' : by.startsWith('user:') ? 'existing' : 'external';
}

export const SETTINGS_MOVED = 'AI 由組織統一設定，請到「組織 AI 設定」修改';
