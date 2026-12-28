import type { Env } from './env';
import { getSql } from './db';
import type { AuthUser } from './auth';
import { isSuperAdmin } from './auth';
import { loadAutomationModes, type AutomationMode } from './auto-post-brands';
import { resolveBrandAi, SETTINGS_MOVED } from './org-ai-settings';
import { moveBrandOrganization } from './org-cutover';
import { getConnections, type PublishConnection } from './connection-state';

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
      EXISTS (SELECT 1 FROM brand_posting_slots ps WHERE ps.brand_id = b.id AND ps.enabled) AS slots_ok,
      EXISTS (SELECT 1 FROM cs_knowledge_documents d WHERE d.brand_id = b.id AND d.publish_status = 'published') AS cs_ok,
      EXISTS (SELECT 1 FROM brand_members m WHERE m.brand_id = b.id) AS member_ok
    FROM brands b
    LEFT JOIN brand_versions bv ON bv.id = b.current_version_id
    WHERE b.id = ${brand.id}::uuid
  `.catch(() => []);
  const r = (rows[0] ?? {}) as Record<string, boolean>;
  const slug = brand.slug;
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
      id: 'channel', label: '社群發文已連上', done: connection.ready, required: true,
      hint: `${connection.summary}。`,
      link: `/${slug}/brand-settings`,
    },
    {
      id: 'slots', label: '偏好的發文時段', done: Boolean(r.slots_ok), required: false,
      hint: 'AI 排每週建議時會參考。沒設定也能用。', link: `/${slug}/posting-times`,
    },
    {
      id: 'cs', label: '客服資料庫有已發布文件', done: Boolean(r.cs_ok), required: false,
      hint: '回覆客人時會查這裡。沒有的話留言都會轉給真人。', link: `/${slug}/help`,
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
  const ai = await resolveBrandAi(env, brand.id);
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
    organizationName: ai?.org?.organizationName ?? null,
    aiPaused: Boolean(ai?.aiPaused),
  };
}

export async function updateBrandSettings(
  env: Env,
  user: AuthUser,
  brand: { id: string; slug: string },
  patch: Record<string, unknown> & { automationMode?: string; organizationId?: string | null },
): Promise<{ ok: true; note?: string } | { ok: false; error: string; moved?: boolean }> {
  // 品牌不再有自己的 AI 或通知 bot，舊的寫入一律拒絕
  if (Object.keys(patch).some((key) => /^(reviewAgent|mediaAgent|executorAgent|museReviewIntervalMin|grokbotWebhook|reviewBot|patrolBot|videoProduceBot)/.test(key))) {
    return { ok: false, error: SETTINGS_MOVED, moved: true };
  }
  let note: string | undefined;
  const sql = getSql(env);
  if (patch.automationMode !== undefined) {
    const mode = patch.automationMode;
    if (!['off', 'draft_only', 'auto'].includes(mode)) return { ok: false, error: '自動化模式不正確' };
    if (brand.slug === 'homigo' && mode !== 'off') {
      return { ok: false, error: 'Homigo 改用行程產稿，舊的自動產稿已停用' };
    }
    if (mode === 'auto') {
      return { ok: false, error: '品牌主審核完成前，先用只產草稿。核准後才會發出。' };
    }
    await sql`UPDATE brands SET automation_mode = ${mode}, updated_at = now() WHERE id = ${brand.id}::uuid`;
    await loadAutomationModes(env, true);
  }
  if (patch.organizationId !== undefined) {
    if (!isSuperAdmin(user)) return { ok: false, error: '只有集團管理者可以改品牌所屬組織' };
    const moved = await moveBrandOrganization(env, brand.id, patch.organizationId || null);
    if (!moved.ok) return moved;
    note = moved.note;
  }
  return { ok: true, note };
}

export async function visibleBrandIds(env: Env, user: AuthUser): Promise<string[]> {
  if (!isSuperAdmin(user)) return user.brandIds;
  const sql = getSql(env);
  const rows = await sql`SELECT id FROM brands ORDER BY name`;
  return (rows as { id: string }[]).map((r) => r.id);
}
