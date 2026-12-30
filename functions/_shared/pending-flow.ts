import type { Env } from './env';
import { getSql } from './db';
import { logActivity } from './activity';
import { ensureOrgAiSchema } from './org-ai-schema';
import { producedBy } from './org-ai-settings';
import { brandPublishChannel } from './buffer-schema';
import { cleanMedia, mediaProblems, withPosition } from './post-media';
import { cancelBufferQueueItem, enqueueApprovedPost, type PlatformVariant } from './buffer-publish';

export type PendingKind = 'post' | 'seo_article' | 'reply';
export type PendingStatus = 'pending' | 'approved' | 'rejected' | 'revise' | 'expired';

export interface PendingItem {
  id: string;
  brandId: string;
  kind: PendingKind;
  status: PendingStatus;
  clientKey: string;
  platform: string | null;
  title: string | null;
  body: string;
  hashtags: string[];
  media: Array<{ url: string; kind?: string }>;
  scheduledAt: string | null;
  sourceUrls: string[];
  payload: Record<string, unknown>;
  videoKind: string | null;
  platforms: string[];
  submittedByAgent: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionComment: string | null;
  contentId: string | null;
  expiresAt: string;
  createdAt: string;
  /** 每次改文案或圖片就加 1。審核時要帶看到的版本，舊版本不能核准。 */
  revision: number;
  /** 原本由誰製作。轉換前的稿是空的，用 producedBy 推。 */
  productionMode: 'go' | 'external' | 'existing' | null;
  /** 外部 AI 製作時，負責的那個 AI */
  assigneeId: string | null;
  assigneeName: string | null;
}

let schemaReady = false;

export async function ensurePendingSchema(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS executor_agent TEXT NOT NULL DEFAULT 'grokbot'`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish_channel TEXT NOT NULL DEFAULT 'go'`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS seo_article_enabled BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS approved_flow BOOLEAN NOT NULL DEFAULT false`;
  await sql`
    CREATE TABLE IF NOT EXISTS pending_confirmations (
      id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind                TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'pending',
      client_key          TEXT NOT NULL,
      platform            TEXT,
      title               TEXT,
      body                TEXT NOT NULL DEFAULT '',
      hashtags            JSONB NOT NULL DEFAULT '[]',
      media               JSONB NOT NULL DEFAULT '[]',
      scheduled_at        TIMESTAMPTZ,
      source_urls         JSONB NOT NULL DEFAULT '[]',
      payload             JSONB NOT NULL DEFAULT '{}',
      submitted_by_agent  TEXT,
      decided_by          TEXT,
      decided_at          TIMESTAMPTZ,
      decision_comment    TEXT,
      content_id          UUID,
      expires_at          TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (brand_id, client_key)
    )
  `;
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS video_kind TEXT`.catch(() => undefined);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS platforms JSONB NOT NULL DEFAULT '[]'`.catch(() => undefined);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1`.catch(() => undefined);
  await ensureOrgAiSchema(env);
  await stopHomigoLegacySocial(env);
  schemaReady = true;
}

/** 影片成品送來的稿也要能審，不算舊稿。 */
export const HOMIGO_LIVE_SOURCES = ['approved_flow', 'video_output', 'video_job'];

async function stopHomigoLegacySocial(env: Env): Promise<void> {
  const sql = getSql(env);
  await sql`
    UPDATE brands
    SET automation_mode = 'off', approved_flow = true, updated_at = now()
    WHERE slug = 'homigo'
  `.catch(() => undefined);
  const archived = await sql`
    UPDATE contents c
    SET status = 'archived', updated_at = now()
    FROM brands b
    WHERE c.brand_id = b.id
      AND b.slug = 'homigo'
      AND c.status IN ('draft', 'pending_review', 'approved', 'scheduled', 'needs_revision')
      AND c.target_platform IN ('facebook', 'instagram', 'threads')
      AND NOT (coalesce(c.generation_prompt_meta->>'source', '') = ANY(${HOMIGO_LIVE_SOURCES}::text[]))
    RETURNING c.id
  `.catch(() => []);
  const ids = (archived as Array<{ id: string }>).map((row) => row.id);
  if (!ids.length) return;
  await sql`
    UPDATE publishing_jobs
    SET status = 'cancelled', updated_at = now()
    WHERE content_id = ANY(${ids}::uuid[])
      AND status IN ('queued', 'scheduled', 'failed')
  `.catch(() => undefined);
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

export function mapPending(row: Record<string, unknown>): PendingItem {
  return {
    id: String(row.id),
    brandId: String(row.brand_id),
    kind: row.kind as PendingKind,
    status: row.status as PendingStatus,
    clientKey: String(row.client_key),
    platform: row.platform ? String(row.platform) : null,
    title: row.title ? String(row.title) : null,
    body: String(row.body ?? ''),
    hashtags: asStringArray(row.hashtags),
    media: Array.isArray(row.media) ? row.media as Array<{ url: string; kind?: string }> : [],
    scheduledAt: row.scheduled_at ? String(row.scheduled_at) : null,
    sourceUrls: asStringArray(row.source_urls),
    videoKind: row.video_kind ? String(row.video_kind) : null,
    platforms: asStringArray(row.platforms),
    payload: (() => {
      if (row.payload && typeof row.payload === 'object') return row.payload as Record<string, unknown>;
      if (typeof row.payload === 'string') {
        try { return JSON.parse(row.payload) as Record<string, unknown>; } catch { return {}; }
      }
      return {};
    })(),
    submittedByAgent: row.submitted_by_agent ? String(row.submitted_by_agent) : null,
    decidedBy: row.decided_by ? String(row.decided_by) : null,
    decidedAt: row.decided_at ? String(row.decided_at) : null,
    decisionComment: row.decision_comment ? String(row.decision_comment) : null,
    contentId: row.content_id ? String(row.content_id) : null,
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
    revision: Number(row.revision ?? 1) || 1,
    productionMode: (row.production_mode as PendingItem['productionMode']) ?? null,
    assigneeId: row.assignee_id ? String(row.assignee_id) : null,
    assigneeName: row.assignee_name ? String(row.assignee_name) : null,
  };
}

export async function brandUsesApprovedFlow(env: Env, brandId: string): Promise<boolean> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const rows = await sql`SELECT approved_flow, slug FROM brands WHERE id = ${brandId}::uuid`;
  const row = rows[0] as { approved_flow?: boolean; slug?: string } | undefined;
  return Boolean(row?.approved_flow) || row?.slug === 'homigo';
}

export async function currentExecutor(env: Env, brandId: string): Promise<string> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const rows = await sql`SELECT executor_agent FROM brands WHERE id = ${brandId}::uuid`;
  const agent = (rows[0] as { executor_agent?: string } | undefined)?.executor_agent;
  return agent === 'muse' ? 'muse' : 'grokbot';
}

export async function assertCurrentExecutor(env: Env, brandId: string, agent: string): Promise<string | null> {
  if (!(await brandUsesApprovedFlow(env, brandId))) return null;
  const current = await currentExecutor(env, brandId);
  if (agent !== current) return `這個品牌目前由 ${current} 交稿，這個連線不能送件`;
  return null;
}

export async function expirePending(env: Env): Promise<number> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    UPDATE pending_confirmations
    SET status = 'expired', updated_at = now()
    WHERE status = 'pending' AND expires_at < now()
    RETURNING id
  `;
  return rows.length;
}

export async function listPending(env: Env, brandId: string, status: PendingStatus | 'all' = 'pending'): Promise<PendingItem[]> {
  await ensurePendingSchema(env);
  await expirePending(env);
  const sql = getSql(env);
  const rows = status === 'all'
    ? await sql`
        SELECT * FROM pending_confirmations
        WHERE brand_id = ${brandId}::uuid
        ORDER BY created_at DESC
        LIMIT 80
      `
    : await sql`
        SELECT * FROM pending_confirmations
        WHERE brand_id = ${brandId}::uuid AND status = ${status}
        ORDER BY created_at DESC
        LIMIT 80
      `;
  return (rows as Record<string, unknown>[]).map(mapPending);
}

export async function submitPending(
  env: Env,
  params: {
    brandId: string;
    kind: PendingKind;
    clientKey: string;
    platform?: string | null;
    title?: string | null;
    body: string;
    hashtags?: string[];
    media?: Array<{ url: string; kind?: string }>;
    scheduledAt?: string | null;
    sourceUrls?: string[];
    payload?: Record<string, unknown>;
    submittedByAgent?: string | null;
    videoKind?: string | null;
    platforms?: string[];
    /** 交回行程上的哪一篇。要先領取，claimedBy 對不上就不收。 */
    planItem?: { id: string; claimedBy: string };
    silent?: boolean;
    revision?: number;
    /** 不是從行程來的稿，記下由誰製作，退回時才送得回去 */
    productionMode?: 'go' | 'external' | 'existing';
    assignee?: { id: string; name: string } | null;
  },
): Promise<PendingItem> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const videoKind = params.videoKind ?? (typeof params.payload?.videoKind === 'string' ? params.payload.videoKind : null);
  const hasVideo = (params.media ?? []).some((item) => item.kind === 'video');
  if (params.kind === 'post' && hasVideo && !videoKind && await brandUsesApprovedFlow(env, params.brandId)) {
    throw new Error('影片工單必須標註類型：short_drama、pain_point_video、repair_weekly 或 tutorial');
  }
  if (params.kind === 'post' && videoKind === 'tutorial') {
    throw new Error('教學片只歸檔，不進社群待審');
  }
  const existing = await sql`
    SELECT * FROM pending_confirmations
    WHERE brand_id = ${params.brandId}::uuid AND client_key = ${params.clientKey}
    LIMIT 1
  `;
  if (existing[0]) {
    const old = mapPending(existing[0] as Record<string, unknown>);
    const plan = old.payload.plan as Record<string, unknown> | undefined;
    if (plan && old.id !== params.planItem?.id) {
      throw new Error('這個編號是行程上的工作，請用 schedule_item_id 交稿');
    }
    if (params.assignee && old.assigneeId && old.assigneeId !== params.assignee.id) {
      throw new Error(`這篇由「${old.assigneeName ?? '另一個 AI'}」負責，請停止製作`);
    }
    // 退回修改或過期的稿用同一個 client_key 再送，就是改好的新版，回到待審。
    if (params.kind !== 'post' || (old.status !== 'revise' && old.status !== 'expired')) return old;
    if (old.decidedAt && (params.revision === undefined || params.revision !== old.revision)) {
      throw new Error(params.revision === undefined ? '退回稿請帶上看到的 revision' : '內容版本已變更，請重新讀取再送');
    }
    if (params.revision !== undefined && params.revision !== old.revision) {
      throw new Error('內容版本已變更，請重新讀取再送');
    }
    const again = await sql`
      UPDATE pending_confirmations SET
        status = 'pending', platform = ${params.platform ?? 'all'}, title = ${params.title ?? null}, body = ${params.body},
        hashtags = ${JSON.stringify(params.hashtags ?? [])}::jsonb, media = ${JSON.stringify(params.media ?? [])}::jsonb,
        scheduled_at = ${params.scheduledAt ?? null}, source_urls = ${JSON.stringify(params.sourceUrls ?? [])}::jsonb,
        payload = ${JSON.stringify({
          ...(params.payload ?? {}), videoKind, lastComment: old.decisionComment,
          ...(plan ? { plan: { ...plan, stage: 'submitted', error: null } } : {}),
        })}::jsonb,
        submitted_by_agent = ${params.submittedByAgent ?? null}, video_kind = ${videoKind},
        platforms = ${JSON.stringify(params.platforms?.length ? params.platforms : ['facebook', 'instagram', 'threads'])}::jsonb,
        decided_by = NULL, decided_at = NULL, decision_comment = NULL,
        production_mode = coalesce(production_mode, ${params.productionMode ?? null}),
        assignee_id = coalesce(assignee_id, ${params.assignee?.id ?? null}::uuid), assignee_name = coalesce(assignee_name, ${params.assignee?.name ?? null}),
        revision = revision + 1,
        expires_at = greatest(now() + interval '7 days', ${params.scheduledAt ?? null}::timestamptz + interval '1 day'),
        created_at = now(), updated_at = now()
      WHERE id = ${old.id}::uuid AND status IN ('revise', 'expired')
        AND (${params.revision ?? null}::int IS NULL OR revision = ${params.revision ?? null}::int)
        AND (${params.planItem?.claimedBy ?? null}::text IS NULL OR (
          payload->'plan'->>'stage' = 'working' AND payload->'plan'->>'claimedBy' = ${params.planItem?.claimedBy ?? null}::text
        ))
      RETURNING *
    `;
    if (!again[0] && params.planItem) throw new Error('這篇行程剛剛被修改、刪除或交給別人了，稿子沒有送出');
    const resent = again[0] ? mapPending(again[0] as Record<string, unknown>) : old;
    if (resent.status === 'pending' && again[0]) {
      const { notifyReviewDraft } = await import('./bot-notify');
      await notifyReviewDraft(env, resent).catch((e) => console.error('[review] 審核通知失敗', e));
    }
    return resent;
  }

  const rows = await sql`
    INSERT INTO pending_confirmations (
      brand_id, kind, client_key, platform, title, body, hashtags, media,
      scheduled_at, source_urls, payload, submitted_by_agent, video_kind, platforms, expires_at,
      production_mode, assignee_id, assignee_name
    ) VALUES (
      ${params.brandId}::uuid, ${params.kind}, ${params.clientKey},
      ${params.platform ?? 'all'}, ${params.title ?? null}, ${params.body},
      ${JSON.stringify(params.hashtags ?? [])}::jsonb,
      ${JSON.stringify(params.media ?? [])}::jsonb,
      ${params.scheduledAt ?? null},
      ${JSON.stringify(params.sourceUrls ?? [])}::jsonb,
      ${JSON.stringify({ ...(params.payload ?? {}), videoKind })}::jsonb,
      ${params.submittedByAgent ?? null},
      ${videoKind},
      ${JSON.stringify(params.platforms?.length ? params.platforms : ['facebook', 'instagram', 'threads'])}::jsonb,
      greatest(now() + interval '7 days', ${params.scheduledAt ?? null}::timestamptz + interval '1 day'),
      ${params.productionMode ?? null}, ${params.assignee?.id ?? null}::uuid, ${params.assignee?.name ?? null}
    )
    ON CONFLICT (brand_id, client_key) DO NOTHING
    RETURNING *
  `;
  // 同一篇同時送兩次，第二次回第一次寫進去的那篇
  if (!rows[0]) return submitPending(env, params);
  const item = mapPending(rows[0] as Record<string, unknown>);
  if (item.status === 'pending' && !params.silent) {
    const { notifyReviewDraft } = await import('./bot-notify');
    await notifyReviewDraft(env, item).catch((e) => console.error('[review] 審核通知失敗', e));
  }
  return item;
}

function publishAt(requested?: string | null): string {
  const min = Date.now() + 10 * 60 * 1000;
  const want = requested ? Date.parse(requested) : min;
  return new Date(Number.isFinite(want) ? Math.max(want, min) : min).toISOString();
}

async function promotePost(env: Env, item: PendingItem): Promise<{ contentId: string; scheduledAt: string }> {
  const sql = getSql(env);
  const { getPlatformReadiness, isSocialPlatform } = await import('./publish-channel');
  const wanted = (item.platform && item.platform !== 'all' ? [item.platform] : item.platforms).filter(isSocialPlatform);
  const platforms = wanted.length ? [...new Set(wanted)] : ['facebook', 'instagram', 'threads'] as const;
  const { platforms: readiness } = await getPlatformReadiness(env, item.brandId, 'go');
  const problems = platforms.flatMap((platform) => readiness[platform].reason ?? []);
  if (problems.length) throw new Error(problems.join('；'));
  const { assertBrandPlatformsActive } = await import('./platform-pause');
  const pauseMsg = await assertBrandPlatformsActive(env, item.brandId, [...platforms]);
  if (pauseMsg) throw new Error(pauseMsg);
  const files = cleanMedia(item.media);
  const tooMany = mediaProblems([...platforms], files, 'go');
  if (tooMany.length) throw new Error(tooMany.join('；'));

  const title = item.title || item.body.split('\n')[0].slice(0, 40);
  const scheduledAt = publishAt(item.scheduledAt);
  const variants = Array.isArray(item.payload.variants) ? item.payload.variants as PlatformVariant[] : [];
  const plan = item.payload.plan as { pillar?: string; origin?: string } | undefined;
  const meta = JSON.stringify({
    source: 'approved_flow', pendingId: item.id, clientKey: item.clientKey,
    pillar: plan?.pillar ?? null, planOrigin: plan?.origin ?? null,
  });
  const media = withPosition(files);
  let firstId = '';
  for (const platform of platforms) {
    const variant = variants.find((row) => row.platform === platform);
    const rows = await sql`
      WITH c AS (
        INSERT INTO contents (brand_id, content_type, target_platform, title, status, source_agent, generation_prompt_meta)
        VALUES (
          ${item.brandId}::uuid, ${platform === 'instagram' ? 'image' : 'article'}, ${platform}, ${title},
          'scheduled', ${item.submittedByAgent}, ${meta}::jsonb
        )
        RETURNING id
      ), v AS (
        INSERT INTO content_versions (content_id, version_number, body, hashtags, cta)
        SELECT id, 1, ${variant?.body || item.body}, ${JSON.stringify(variant?.hashtags ?? item.hashtags)}::jsonb, '' FROM c
        RETURNING id, content_id
      ), a AS (
        INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
        SELECT v.id, (m->>'kind')::asset_type, m->>'url', jsonb_build_object('source', 'approved_flow', 'position', m->'position')
        FROM v, jsonb_array_elements(${media}::jsonb) m
      )
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      SELECT v.content_id, v.id, ${platform}::publishing_platform, 'scheduled', ${scheduledAt}::timestamptz FROM v
      RETURNING content_id
    `;
    firstId ||= (rows[0] as { content_id: string }).content_id;
  }
  return { contentId: firstId, scheduledAt };
}

async function promoteSeo(env: Env, item: PendingItem): Promise<{ contentId: string; scheduledAt: string }> {
  const { saveSeoArticle, findBrandAgent } = await import('./generate');
  const article = item.payload.article as Parameters<typeof saveSeoArticle>[1]['article'] | undefined;
  if (!article) throw new Error('長文暫存缺少正文');
  const brandRows = await getSql(env)`SELECT id, slug, name FROM brands WHERE id = ${item.brandId}::uuid`;
  const brand = brandRows[0] as { id: string; slug: string; name: string };
  const agentId = await findBrandAgent(env, brand.id);
  const saved = await saveSeoArticle(env, {
    brandCtx: { brandId: brand.id, slug: brand.slug, name: brand.name, systemPrompt: '' },
    article,
    generatedByAgentId: agentId,
    status: 'approved',
    promptMeta: { source: 'seo_auto', pendingId: item.id },
  });
  return { contentId: saved.contentId, scheduledAt: publishAt(item.scheduledAt) };
}

/** 審過的人看得懂的名字 */
async function deciderName(env: Env, by: string | null): Promise<string> {
  if (!by) return '其他人';
  if (!by.startsWith('user:')) return by.startsWith('system') ? '系統' : '審核 bot';
  const rows = await getSql(env)`SELECT display_name FROM users WHERE id::text = ${by.slice(5).split(':')[0]}`.catch(() => []);
  return (rows[0] as { display_name?: string } | undefined)?.display_name ?? '其他人';
}

/** 不能再審的原因：已被誰處理、已換版、已過期或取消 */
export async function whyNotReviewable(env: Env, item: PendingItem, revision?: number): Promise<string> {
  if (item.status === 'pending') {
    return revision !== undefined && revision !== item.revision ? '這篇內容已更新，請看新版本再審' : '這篇已過期，請重新送審';
  }
  if (item.status === 'expired') return '這篇已過期，請重新送審';
  // 退回後重新採用的行程沒有審核紀錄
  if (!item.decidedAt) return '這篇還沒交稿，目前不能審';
  const what = item.status === 'approved' ? '核准' : item.status === 'revise' ? '退回修改' : '取消';
  return `這篇已由${await deciderName(env, item.decidedBy)}處理（${what}）`;
}

async function lostRace(env: Env, brandId: string, id: string, revision?: number) {
  const rows = await getSql(env)`SELECT * FROM pending_confirmations WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid`;
  if (!rows[0]) return { ok: false as const, error: '找不到這篇待確認' };
  const item = mapPending(rows[0] as Record<string, unknown>);
  return { ok: false as const, error: await whyNotReviewable(env, item, revision), item };
}

export async function decidePending(
  env: Env,
  params: {
    brandId: string;
    pendingId: string;
    decision: 'approve' | 'reject' | 'revise';
    decidedBy: string;
    comment?: string;
    /** 審稿時改過的預計時間 */
    scheduledAt?: string;
    /** 審核的人看到的版本。沒帶就不檢查，帶了就必須是現在這一版。 */
    revision?: number;
  },
): Promise<{ ok: boolean; error?: string; item?: PendingItem; scheduledAt?: string; sendState?: string; sendLabel?: string }> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT * FROM pending_confirmations
    WHERE id = ${params.pendingId}::uuid AND brand_id = ${params.brandId}::uuid
    LIMIT 1
  `;
  if (!rows[0]) return { ok: false, error: '找不到這篇待確認' };
  const item = mapPending(rows[0] as Record<string, unknown>);
  if (item.status !== 'pending') return { ok: false, error: await whyNotReviewable(env, item), item };
  if (params.revision !== undefined && params.revision !== item.revision) {
    return { ok: false, error: '這篇內容已更新，請看新版本再審', item };
  }
  if (Date.parse(item.expiresAt) < Date.now()) {
    await sql`UPDATE pending_confirmations SET status = 'expired', updated_at = now() WHERE id = ${item.id}::uuid AND status = 'pending'`;
    return { ok: false, error: '這篇已過期，請重新送審' };
  }

  if (params.decision !== 'approve') {
    const status = params.decision === 'revise' ? 'revise' : 'rejected';
    // 退回後交給原本製作的那一方：Go 重做同一篇、外部 AI 改好交回、使用者自己改
    const maker = producedBy({ productionMode: item.productionMode, planMode: (item.payload.plan as { mode?: string } | undefined)?.mode, submittedBy: item.submittedByAgent });
    const isVideo = Boolean(item.videoKind) || item.media.some((m) => m.kind === 'video');
    const back = params.decision === 'revise'
      ? { stage: 'assigned', claimedBy: null, claimedAt: null, attempts: 0, error: null } : {};
    // Go 做的稿不一定有行程資料，補上才進得了 Go 的製作佇列
    const goPlan = params.decision === 'revise' && maker === 'go' && !item.payload.plan && !item.payload.dryRun && item.kind === 'post' && !isVideo
      ? JSON.stringify({ mode: 'go', origin: 'manual', format: item.media.length > 1 ? 'carousel' : item.media.length ? 'image' : 'text', ...back }) : null;
    const updated = await sql`
      UPDATE pending_confirmations
      SET status = ${status}, decided_by = ${params.decidedBy}, decided_at = now(),
          decision_comment = ${params.comment ?? null}, updated_at = now(),
          payload = CASE WHEN payload ? 'plan' THEN jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(back)}::jsonb) WHEN ${goPlan}::text IS NOT NULL THEN jsonb_set(payload, '{plan}', coalesce(${goPlan}::jsonb, '{}'::jsonb)) ELSE payload END,
          production_mode = coalesce(production_mode, ${maker})
      WHERE id = ${item.id}::uuid AND status = 'pending'
        AND (${params.revision ?? null}::int IS NULL OR revision = ${params.revision ?? null}::int)
      RETURNING *
    `;
    if (!updated[0]) return lostRace(env, params.brandId, item.id, params.revision);
    const decided = mapPending(updated[0] as Record<string, unknown>);
    if (params.decision === 'revise' && maker === 'external') {
      const plan = decided.payload.plan as { mode?: string; format?: string } | undefined;
      const { notifyContentRevise, notifyProduceWork } = await import('./bot-notify');
      const reason = params.comment?.trim() || '請依審核意見修改後重新送審';
      const sent = plan
        ? notifyProduceWork(env, params.brandId, {
          id: decided.id, title: decided.title, scheduledAt: decided.scheduledAt, platforms: decided.platforms,
          format: typeof plan.format === 'string' ? plan.format : null, reason,
          feedback: decided.decisionComment, updatedAt: decided.decidedAt ?? new Date().toISOString(),
          producerAgent: (item.payload.plan as { claimedBy?: string } | undefined)?.claimedBy ?? decided.submittedByAgent,
          revision: decided.revision,
        })
        : notifyContentRevise(env, params.brandId, {
          id: decided.id, title: decided.title, revision: decided.revision, reason, kind: isVideo ? 'video' : decided.kind,
          originalBody: decided.body?.slice(0, 2000) ?? null, producerAgent: decided.submittedByAgent,
        });
      await sent.catch((e) => console.error('[pending] 退回製作通知失敗', e));
    }
    if (maker === 'external') {
      const { notifyDecided } = await import('./bot-notify');
      await notifyDecided(env, params.brandId, { pendingId: item.id, decision: params.decision }).catch(() => false);
    }
    return { ok: true, item: decided };
  }

  let contentId: string | null = null;
  let scheduledAt: string | undefined;
  if (item.payload?.dryRun) {
    const updated = await sql`
      UPDATE pending_confirmations
      SET status = 'approved', decided_by = ${params.decidedBy}, decided_at = now(),
          decision_comment = ${params.comment ?? '測試核准，未對外發布'}, updated_at = now()
      WHERE id = ${item.id}::uuid AND status = 'pending'
        AND (${params.revision ?? null}::int IS NULL OR revision = ${params.revision ?? null}::int)
      RETURNING *
    `;
    if (!updated[0]) return lostRace(env, params.brandId, item.id, params.revision);
    return { ok: true, item: mapPending(updated[0] as Record<string, unknown>) };
  }
  const claimed = await sql`
    UPDATE pending_confirmations
    SET status = 'approved', decided_by = ${params.decidedBy}, decided_at = now(),
        decision_comment = ${params.comment ?? null}, updated_at = now()
    WHERE id = ${item.id}::uuid AND status = 'pending'
      AND (${params.revision ?? null}::int IS NULL OR revision = ${params.revision ?? null}::int)
    RETURNING *
  `;
  if (!claimed[0]) return lostRace(env, params.brandId, item.id, params.revision);
  if (params.scheduledAt && Number.isFinite(Date.parse(params.scheduledAt))) {
    item.scheduledAt = new Date(params.scheduledAt).toISOString();
    await sql`UPDATE pending_confirmations SET scheduled_at = ${item.scheduledAt}::timestamptz WHERE id = ${item.id}::uuid`;
  }
  if (item.kind === 'post') {
    const when = item.scheduledAt && Date.parse(item.scheduledAt) > Date.now() ? item.scheduledAt : new Date().toISOString();
    const { postLimitIssue } = await import('./post-limits');
    const limitIssue = await postLimitIssue(env, item.brandId, when, item.id);
    if (limitIssue) {
      await sql`
        UPDATE pending_confirmations
        SET status = 'pending', decided_by = NULL, decided_at = NULL, decision_comment = NULL, updated_at = now()
        WHERE id = ${item.id}::uuid AND status = 'approved'
      `;
      return { ok: false, error: limitIssue };
    }
    try {
      const channel = await brandPublishChannel(env, item.brandId);
      if (channel === 'buffer') {
        const scheduled = publishAt(item.scheduledAt);
        const variants = Array.isArray(item.payload.variants) ? item.payload.variants as PlatformVariant[] : undefined;
        const platforms = item.platforms.length
          ? item.platforms
          : (item.platform && item.platform !== 'all' ? [item.platform] : ['facebook', 'instagram', 'threads']);
        const queued = await enqueueApprovedPost(env, {
          brandId: item.brandId,
          pendingId: item.id,
          body: item.body,
          hashtags: item.hashtags,
          media: item.media,
          scheduledAt: scheduled,
          variants,
          videoKind: item.videoKind,
          platforms,
        });
        scheduledAt = queued.scheduledAt;
      } else {
        const promoted = await promotePost(env, item);
        contentId = promoted.contentId;
        scheduledAt = promoted.scheduledAt;
      }
    } catch (e) {
      await sql`
        UPDATE pending_confirmations
        SET status = 'pending', decided_by = NULL, decided_at = NULL, decision_comment = NULL, updated_at = now()
        WHERE id = ${item.id}::uuid AND status = 'approved'
      `;
      await cancelBufferQueueItem(env, item.brandId, item.id).catch(() => undefined);
      return { ok: false, error: e instanceof Error ? e.message : '核准後排程失敗', item };
    }
  } else if (item.kind === 'seo_article') {
    const promoted = await promoteSeo(env, item);
    contentId = promoted.contentId;
    scheduledAt = promoted.scheduledAt;
    const { publishBrandSeoApproved } = await import('./seo-autopublish');
    await publishBrandSeoApproved(env, item.brandId, promoted.contentId);
  }

  const updated = await sql`
    UPDATE pending_confirmations
    SET content_id = ${contentId}::uuid, updated_at = now()
    WHERE id = ${item.id}::uuid AND status = 'approved'
    RETURNING *
  `;
  await logActivity(env, {
    brandId: params.brandId,
    actorType: params.decidedBy.startsWith('user:') ? 'user' : 'ai_agent',
    action: 'pending.approved',
    entityType: 'content',
    entityId: contentId ?? item.id,
    afterState: { pendingId: item.id, decidedBy: params.decidedBy, scheduledAt },
  });
  if (producedBy({ productionMode: item.productionMode, planMode: (item.payload.plan as { mode?: string } | undefined)?.mode, submittedBy: item.submittedByAgent }) === 'external') {
    const { notifyDecided } = await import('./bot-notify');
    await notifyDecided(env, params.brandId, { pendingId: item.id, decision: 'approve', scheduledAt }).catch(() => false);
  }
  const waiting = Boolean(scheduledAt && Date.parse(scheduledAt) > Date.now() + 3 * 60_000);
  return {
    ok: true,
    item: mapPending(updated[0] as Record<string, unknown>),
    scheduledAt,
    sendState: item.kind === 'seo_article' ? 'sent' : waiting ? 'waiting' : 'sending',
    sendLabel: item.kind === 'seo_article' ? '已發送' : waiting ? '已核准，等待排程' : '已核准，發送中',
  };
}

export async function cancelScheduledPost(
  env: Env,
  brandId: string,
  jobId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return { ok: false, error: '找不到這則排程' };
  const sql = getSql(env);
  const rows = await sql`
    SELECT pj.id, pj.content_id, pj.status::text AS status
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE pj.id = ${jobId}::uuid AND c.brand_id = ${brandId}::uuid
    LIMIT 1
  `;
  const job = rows[0] as { id: string; content_id: string; status: string } | undefined;
  if (job) {
    if (!['queued', 'scheduled'].includes(job.status)) return { ok: false, error: '這則已不能取消' };
    await sql`UPDATE publishing_jobs SET status = 'cancelled', updated_at = now() WHERE id = ${job.id}::uuid`;
    await sql`UPDATE contents SET status = 'approved', updated_at = now() WHERE id = ${job.content_id}::uuid`;
    return { ok: true };
  }
  return cancelBufferQueueItem(env, brandId, jobId);
}
