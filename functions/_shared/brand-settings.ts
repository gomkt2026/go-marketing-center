import type { Env } from './env';
import { getSql } from './db';
import type { AuthUser } from './auth';
import { isSuperAdmin } from './auth';
import { loadAutomationModes, type AutomationMode } from './auto-post-brands';
import {
  grokbotWebhookStatus,
  loadBrandReviewSettings,
  saveBrandReviewSettings,
  saveGrokbotWebhook,
  buildMuseReviewPrompt,
} from './review-flow';
import { getConnections, type PublishConnection } from './connection-state';
import {
  brandPatrolBot, brandReviewBot, brandVideoProduceBot,
  listPatrolBots, listReviewBots, listVideoProduceBots,
  savePatrolBot, saveReviewBot, saveVideoProduceBot,
} from './bot-notify';

export interface ChecklistItem {
  id: string;
  label: string;
  done: boolean;
  required: boolean;
  hint: string;
  link: string;
}

export interface Organization {
  id: string;
  slug: string;
  name: string;
  defaultCta: string | null;
}

export async function listOrganizations(env: Env): Promise<Organization[]> {
  const sql = getSql(env);
  const rows = await sql`SELECT id, slug, name, default_cta FROM organizations ORDER BY name`;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    defaultCta: (r.default_cta as string | null) ?? null,
  }));
}

/** 品牌可以切「全自動」前要過的檢查。 */
export async function goLiveChecklist(
  env: Env,
  brand: { id: string; slug: string },
  connection: PublishConnection,
): Promise<ChecklistItem[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT
      b.interview_completed_at IS NOT NULL OR coalesce(bv.confidence_score, 0) >= 0.6 AS knowledge_ok,
      EXISTS (SELECT 1 FROM brand_image_prompts p WHERE p.brand_id = b.id) AS image_ok,
      EXISTS (
        SELECT 1 FROM brand_agent_connectors c
        WHERE c.brand_id = b.id AND c.enabled AND c.can_post AND c.mcp_key_id IS NOT NULL AND c.last_seen_at IS NOT NULL
      ) AS agent_ok,
      EXISTS (SELECT 1 FROM brand_posting_slots ps WHERE ps.brand_id = b.id AND ps.enabled) AS slots_ok,
      EXISTS (SELECT 1 FROM cs_knowledge_documents d WHERE d.brand_id = b.id AND d.publish_status = 'published') AS cs_ok,
      EXISTS (SELECT 1 FROM brand_members m WHERE m.brand_id = b.id) AS member_ok
    FROM brands b
    LEFT JOIN brand_versions bv ON bv.id = b.current_version_id
    WHERE b.id = ${brand.id}::uuid
  `.catch(() => []);
  const r = (rows[0] ?? {}) as Record<string, boolean>;
  const slug = brand.slug;
  const agentPosts = connection.channel === 'go' && Boolean(r.agent_ok);
  return [
    {
      id: 'knowledge', label: '品牌智慧已建立', done: Boolean(r.knowledge_ok), required: true,
      hint: '跑過一次品牌問答，AI 才知道品牌在做什麼、能講什麼。', link: `/${slug}/intelligence`,
    },
    {
      id: 'image', label: '產圖風格已產生', done: Boolean(r.image_ok), required: true,
      hint: '品牌問答完成後會自動產生，不用自己寫 Prompt。', link: `/${slug}/intelligence`,
    },
    {
      id: 'channel', label: '社群發文已連上', done: connection.ready || agentPosts, required: true,
      hint: !connection.ready && agentPosts ? 'Muse／Grokbot 已接上並測試成功。' : `${connection.summary}。`,
      link: `/${slug}/brand-settings`,
    },
    {
      id: 'slots', label: '偏好的發文時段', done: Boolean(r.slots_ok), required: false,
      hint: 'AI 排每週建議時會參考。沒設定也能用。', link: `/${slug}/posting-times`,
    },
    {
      id: 'cs', label: '客服資料庫有已發布文件', done: Boolean(r.cs_ok), required: false,
      hint: 'Agent 回覆客人時會查這裡。沒有的話留言都會轉給真人。', link: `/${slug}/help`,
    },
    {
      id: 'member', label: '品牌負責人帳號', done: Boolean(r.member_ok), required: false,
      hint: '讓品牌方自己登入審稿。', link: '/settings?tab=accounts',
    },
  ];
}

export async function getBrandSettings(env: Env, brand: { id: string; slug: string; name?: string }) {
  const { ensurePendingSchema } = await import('./pending-flow');
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const { connection, bufferConnection } = await getConnections(env, brand.id);
  const [rows, organizations, checklist, switchRows] = await Promise.all([
    sql`SELECT automation_mode, organization_id, interview_completed_at FROM brands WHERE id = ${brand.id}::uuid`,
    listOrganizations(env),
    goLiveChecklist(env, brand, connection),
    sql`
      SELECT a.id, a.created_at, a.before_state, a.after_state, u.display_name
      FROM activity_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id
      WHERE a.brand_id = ${brand.id}::uuid AND a.action = 'brand.publish_channel_changed'
      ORDER BY a.created_at DESC
      LIMIT 5
    `.catch(() => []),
  ]);
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  const review = await loadBrandReviewSettings(env, brand.id);
  const webhook = await grokbotWebhookStatus(env, brand.id);
  const executorRows = await sql`SELECT executor_agent FROM brands WHERE id = ${brand.id}::uuid`.catch(() => []);
  const executorAgent = ((executorRows[0] as { executor_agent?: string } | undefined)?.executor_agent === 'muse' ? 'muse' : 'grokbot') as 'muse' | 'grokbot';
  return {
    automationMode: (String(row.automation_mode ?? 'off') as AutomationMode),
    organizationId: (row.organization_id as string | null) ?? null,
    interviewCompletedAt: (row.interview_completed_at as string | null) ?? null,
    organizations,
    checklist,
    connection,
    bufferConnection,
    channelHistory: (switchRows as Record<string, unknown>[]).map((h) => ({
      id: String(h.id),
      at: String(h.created_at),
      by: (h.display_name as string | null) ?? null,
      from: (h.before_state as { publishChannel?: string } | null)?.publishChannel ?? null,
      to: (h.after_state as { publishChannel?: string } | null)?.publishChannel ?? null,
    })),
    reviewAgent: executorAgent,
    executorAgent,
    mediaAgent: review.mediaAgent,
    museReviewIntervalMin: review.museReviewIntervalMin,
    museReviewPrompt: buildMuseReviewPrompt(brand.name ?? brand.slug, review.museReviewIntervalMin),
    grokbotWebhook: webhook,
    reviewBot: await brandReviewBot(env, brand.id),
    reviewBots: row.organization_id ? await listReviewBots(env, String(row.organization_id)) : [],
    patrolBot: await brandPatrolBot(env, brand.id),
    patrolBots: row.organization_id ? await listPatrolBots(env, String(row.organization_id)) : [],
    videoProduceBot: await brandVideoProduceBot(env, brand.id),
    videoProduceBots: row.organization_id ? await listVideoProduceBots(env, String(row.organization_id)) : [],
  };
}

export async function updateBrandSettings(
  env: Env,
  user: AuthUser,
  brand: { id: string; slug: string },
  patch: {
    automationMode?: string;
    organizationId?: string | null;
    reviewAgent?: string;
    mediaAgent?: string;
    museReviewIntervalMin?: number;
    grokbotWebhookUrl?: string;
    grokbotWebhookAuth?: string;
    executorAgent?: string;
    reviewBotId?: string | null;
    reviewBotName?: string;
    reviewBotWebhookUrl?: string;
    reviewBotWebhookAuth?: string;
    patrolBotId?: string | null;
    patrolBotName?: string;
    patrolBotWebhookUrl?: string;
    patrolBotWebhookAuth?: string;
    videoProduceBotId?: string | null;
    videoProduceBotName?: string;
    videoProduceBotWebhookUrl?: string;
    videoProduceBotWebhookAuth?: string;
  },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const sql = getSql(env);
  if (patch.automationMode !== undefined) {
    const mode = patch.automationMode;
    if (!['off', 'draft_only', 'auto'].includes(mode)) return { ok: false, error: '自動化模式不正確' };
    if (brand.slug === 'homigo' && mode !== 'off') {
      return { ok: false, error: 'Homigo 已改由執行端產稿，舊的自動產稿已停用' };
    }
    if (mode === 'auto') {
      return { ok: false, error: '品牌主審核完成前，先用只產草稿。核准後才會發出。' };
    }
    await sql`UPDATE brands SET automation_mode = ${mode}, updated_at = now() WHERE id = ${brand.id}::uuid`;
    await loadAutomationModes(env, true);
  }
  if (patch.organizationId !== undefined) {
    if (!isSuperAdmin(user)) return { ok: false, error: '只有集團管理者可以改品牌所屬組織' };
    await sql`UPDATE brands SET organization_id = ${patch.organizationId || null}, updated_at = now() WHERE id = ${brand.id}::uuid`;
  }
  if (patch.reviewAgent !== undefined || patch.mediaAgent !== undefined || patch.museReviewIntervalMin !== undefined) {
    await saveBrandReviewSettings(env, brand.id, {
      reviewAgent: patch.reviewAgent,
      mediaAgent: patch.mediaAgent,
      museReviewIntervalMin: patch.museReviewIntervalMin,
    });
  }
  if (patch.executorAgent !== undefined) {
    const executor = patch.executorAgent === 'muse' ? 'muse' : 'grokbot';
    await sql`UPDATE brands SET executor_agent = ${executor}, review_agent = ${executor}, media_agent = ${executor}, updated_at = now() WHERE id = ${brand.id}::uuid`;
    const patrolOn = await sql`
      SELECT 1 FROM brand_agent_connectors
      WHERE brand_id = ${brand.id}::uuid AND can_patrol AND enabled AND NOT paused
      LIMIT 1
    `;
    if (patrolOn.length) {
      await sql`
        UPDATE brand_agent_connectors
        SET can_patrol = (agent = ${executor}), can_draft = CASE WHEN agent = ${executor} THEN true ELSE can_draft END, updated_at = now()
        WHERE brand_id = ${brand.id}::uuid
      `;
    }
  }
  if (patch.grokbotWebhookUrl !== undefined || patch.grokbotWebhookAuth !== undefined) {
    await saveGrokbotWebhook(env, brand.id, patch.grokbotWebhookUrl ?? '', patch.grokbotWebhookAuth ?? '');
  }
  if (patch.reviewBotId !== undefined || patch.reviewBotName !== undefined || patch.reviewBotWebhookUrl !== undefined || patch.reviewBotWebhookAuth !== undefined) {
    const org = await sql`SELECT organization_id FROM brands WHERE id = ${brand.id}::uuid`;
    const saved = await saveReviewBot(env, { id: brand.id, organizationId: (org[0] as { organization_id: string | null } | undefined)?.organization_id ?? null }, {
      botId: patch.reviewBotId,
      name: patch.reviewBotName,
      webhookUrl: patch.reviewBotWebhookUrl,
      webhookAuth: patch.reviewBotWebhookAuth,
    });
    if (!saved.ok) return saved;
  }
  if (patch.patrolBotId !== undefined || patch.patrolBotName !== undefined || patch.patrolBotWebhookUrl !== undefined || patch.patrolBotWebhookAuth !== undefined) {
    const org = await sql`SELECT organization_id FROM brands WHERE id = ${brand.id}::uuid`;
    const saved = await savePatrolBot(env, { id: brand.id, organizationId: (org[0] as { organization_id: string | null } | undefined)?.organization_id ?? null }, {
      botId: patch.patrolBotId,
      name: patch.patrolBotName,
      webhookUrl: patch.patrolBotWebhookUrl,
      webhookAuth: patch.patrolBotWebhookAuth,
    });
    if (!saved.ok) return saved;
  }
  if (patch.videoProduceBotId !== undefined || patch.videoProduceBotName !== undefined || patch.videoProduceBotWebhookUrl !== undefined || patch.videoProduceBotWebhookAuth !== undefined) {
    const org = await sql`SELECT organization_id FROM brands WHERE id = ${brand.id}::uuid`;
    const saved = await saveVideoProduceBot(env, { id: brand.id, organizationId: (org[0] as { organization_id: string | null } | undefined)?.organization_id ?? null }, {
      botId: patch.videoProduceBotId,
      name: patch.videoProduceBotName,
      webhookUrl: patch.videoProduceBotWebhookUrl,
      webhookAuth: patch.videoProduceBotWebhookAuth,
    });
    if (!saved.ok) return saved;
  }
  return { ok: true };
}

export async function visibleBrandIds(env: Env, user: AuthUser): Promise<string[]> {
  if (!isSuperAdmin(user)) return user.brandIds;
  const sql = getSql(env);
  const rows = await sql`SELECT id FROM brands ORDER BY name`;
  return (rows as { id: string }[]).map((r) => r.id);
}
