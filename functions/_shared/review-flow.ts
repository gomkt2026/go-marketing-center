import type { Env } from './env';
import { getSql } from './db';
import { createTasks } from './agent-hub';
import { ensureOrgAiSchema } from './org-ai-schema';

export type ReviewAgent = 'muse' | 'grokbot';

export type MediaAgent = 'muse' | 'grokbot';

export interface BrandReviewSettings {
  reviewAgent: ReviewAgent;
  mediaAgent: MediaAgent;
  museReviewIntervalMin: number;
}

let reviewSchemaReady = false;

export async function ensureReviewSchema(env: Env): Promise<void> {
  if (reviewSchemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS review_agent TEXT NOT NULL DEFAULT 'grokbot'`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS media_agent TEXT NOT NULL DEFAULT 'grokbot'`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS muse_review_interval_min INT NOT NULL DEFAULT 5`;
  await sql`ALTER TABLE brand_agent_connectors ADD COLUMN IF NOT EXISTS webhook_url TEXT`;
  await sql`ALTER TABLE brand_agent_connectors ADD COLUMN IF NOT EXISTS webhook_auth TEXT`;
  await sql`ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_kind_check`;
  await sql`
    ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_kind_check
    CHECK (kind IN ('instruction', 'post', 'draft', 'reply', 'card', 'video', 'review'))
  `;
  await ensureOrgAiSchema(env);
  reviewSchemaReady = true;
}

export async function loadBrandReviewSettings(env: Env, brandId: string): Promise<BrandReviewSettings> {
  await ensureReviewSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT review_agent, media_agent, muse_review_interval_min FROM brands WHERE id = ${brandId}::uuid
  `;
  const row = (rows[0] ?? {}) as { review_agent?: string; media_agent?: string; muse_review_interval_min?: number };
  const interval = Number(row.muse_review_interval_min ?? 5);
  return {
    reviewAgent: row.review_agent === 'muse' ? 'muse' : 'grokbot',
    mediaAgent: row.media_agent === 'muse' ? 'muse' : 'grokbot',
    museReviewIntervalMin: [5, 10, 15].includes(interval) ? interval : 5,
  };
}

export async function saveBrandReviewSettings(
  env: Env,
  brandId: string,
  patch: { reviewAgent?: string; mediaAgent?: string; museReviewIntervalMin?: number },
): Promise<BrandReviewSettings> {
  await ensureReviewSchema(env);
  const current = await loadBrandReviewSettings(env, brandId);
  const reviewAgent: ReviewAgent = patch.reviewAgent === 'muse' ? 'muse' : (patch.reviewAgent === 'grokbot' ? 'grokbot' : current.reviewAgent);
  const mediaAgent: MediaAgent = patch.mediaAgent === 'muse' || patch.mediaAgent === 'grokbot'
    ? patch.mediaAgent
    : current.mediaAgent;
  const interval = [5, 10, 15].includes(Number(patch.museReviewIntervalMin))
    ? Number(patch.museReviewIntervalMin)
    : current.museReviewIntervalMin;
  const sql = getSql(env);
  await sql`
    UPDATE brands
    SET review_agent = ${reviewAgent}, media_agent = ${mediaAgent}, muse_review_interval_min = ${interval}, updated_at = now()
    WHERE id = ${brandId}::uuid
  `;
  return { reviewAgent, mediaAgent, museReviewIntervalMin: interval };
}

function sourceLabel(source: string | null | undefined): string {
  if (source === 'source_news') return '時事';
  if (source === 'source_knowledge') return '知識問答';
  if (source === 'source_case') return '實戰案例';
  if (source === 'source_scene') return '品牌現場';
  return source || '未標來源';
}

export async function dispatchPendingReviews(env: Env): Promise<number> {
  await ensureReviewSchema(env);
  const { ensurePendingSchema } = await import('./pending-flow');
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.id, c.brand_id, c.title, c.target_platform, c.content_type, c.generation_prompt_meta,
           b.slug, b.name AS brand_name, s.migration_status,
           EXISTS (
             SELECT 1 FROM content_versions cv
             JOIN content_assets ca ON ca.content_version_id = cv.id
             WHERE cv.content_id = c.id
           ) AS has_media
    FROM contents c
    JOIN brands b ON b.id = c.brand_id AND b.is_active = true
    JOIN organization_ai_settings s ON s.organization_id = b.organization_id AND s.migration_status <> 'switching'
    WHERE c.status = 'pending_review'
      AND coalesce(b.approved_flow, false) = false
      AND b.slug <> 'homigo'
      AND (
        c.target_platform IN ('facebook', 'instagram', 'threads')
        OR (c.content_type = 'article' AND (c.target_platform = 'website' OR c.target_platform IS NULL))
      )
      AND c.updated_at > now() - interval '3 days'
      AND NOT EXISTS (
        SELECT 1 FROM agent_tasks t
        WHERE t.content_id = c.id AND t.kind = 'review' AND t.status NOT IN ('cancelled', 'failed')
      )
      AND NOT EXISTS (SELECT 1 FROM bot_notices n WHERE n.entity_id = c.id AND n.payload->>'event' = 'review_task')
    ORDER BY c.updated_at ASC
    LIMIT 20
  `;
  let created = 0;
  for (const row of rows as Array<{
    id: string;
    brand_id: string;
    title: string | null;
    target_platform: string | null;
    content_type: string | null;
    generation_prompt_meta: { source?: string; why?: string; mediaKind?: string } | null;
    slug: string;
    brand_name: string;
    migration_status: string;
    has_media: boolean;
  }>) {
    const platform = row.target_platform ?? '';
    const mediaKind = row.generation_prompt_meta?.mediaKind
      ?? (platform === 'threads' || row.content_type === 'article' ? 'text' : 'image');
    const needsMedia = mediaKind === 'image' || mediaKind === 'video';
    if (row.migration_status === 'active') {
      // 用組織設定的審核管道通知，不再派任務給品牌執行端
      const { queueReviewNotice } = await import('./bot-notify');
      await queueReviewNotice(env, {
        brandId: row.brand_id, entityId: row.id, versionKey: 'review_task', orgOnly: true,
        payload: {
          event: 'review_task', headline: `${row.brand_name}｜${row.title ?? '內容'} 待審`, contentId: row.id, title: row.title,
          instruction: `${row.brand_name} 有一篇內容待審，請使用者到 Go 待審頁查看並決定。`,
        },
      }).catch((e) => console.error('[review] 待審通知失敗', e));
      created += 1;
      continue;
    }
    if (needsMedia && !row.has_media) {
      const taskKind = mediaKind === 'video' ? 'video' : 'card';
      const mediaExists = await sql`
        SELECT id FROM agent_tasks
        WHERE content_id = ${row.id}::uuid AND kind = ${taskKind} AND status NOT IN ('cancelled', 'failed')
        LIMIT 1
      `;
      if (!mediaExists.length) {
        await createTasks(env, {
          brandIds: [row.brand_id],
          agent: 'grokbot',
          kind: taskKind,
          title: row.title,
          instruction: mediaKind === 'video'
            ? `幫這篇 ${platform} 貼文做影片。完成後用 report_asset 交回，不要自己發布。`
            : `幫這篇 ${platform} 貼文做圖卡。完成後用 report_asset 交回，不要自己發布。`,
          contentId: row.id,
          createdBy: null,
        }).catch((e) => console.error('[review] 建圖影任務失敗', e));
      }
      continue;
    }
    const source = sourceLabel(row.generation_prompt_meta?.source);
    const why = row.generation_prompt_meta?.why || `這篇依「${source}」產出，請品牌主決定要不要發。`;
    const result = await createTasks(env, {
      brandIds: [row.brand_id],
      agent: 'grokbot',
      kind: 'review',
      title: row.title,
      instruction: [
        row.content_type === 'article'
          ? '這是待品牌主審核的官網長文。你不能自己決定發不發。'
          : '這是待品牌主審核的貼文。你不能自己決定發不發。',
        `來源：${source}`,
        `為什麼發：${why}`,
        '請把圖文、來源、理由拿給品牌主看。',
        '品牌主回覆後，呼叫 submit_review_decision，decision 只能是 approve、reject 或 revise。',
        'revise 時把品牌主的建議寫進 comment。',
      ].join('\n'),
      contentId: row.id,
      createdBy: null,
    });
    if (result.created) {
      created += 1;
    }
  }
  return created;
}

export async function submitReviewDecision(
  env: Env,
  brandId: string,
  contentId: string,
  decision: 'approve' | 'reject' | 'revise',
  comment?: string,
  revision?: number,
): Promise<{ ok: boolean; error?: string }> {
  if (revision === undefined || !Number.isInteger(revision) || revision < 1) {
    return { ok: false, error: '請帶上你看到的 content revision（版本號）' };
  }
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.id, c.status, c.title,
           coalesce(cv.version_number, 1) AS content_revision,
           left(cv.body, 2000) AS body_preview,
           coalesce(c.generation_prompt_meta->>'agent', c.generation_prompt_meta->>'producerAgent') AS producer_agent
    FROM contents c
  LEFT JOIN LATERAL (
      SELECT version_number, body FROM content_versions
      WHERE content_id = c.id ORDER BY version_number DESC LIMIT 1
    ) cv ON true
    WHERE c.id = ${contentId}::uuid AND c.brand_id = ${brandId}::uuid
  `;
  const content = rows[0] as {
    id: string; status: string; title: string | null; content_revision: number; body_preview: string | null;
    producer_agent: string | null;
  } | undefined;
  if (!content) return { ok: false, error: '找不到這篇貼文' };
  if (Number(content.content_revision) !== revision) {
    return { ok: false, error: '內容版本已變更，請重新讀取再決定' };
  }
  if (content.status !== 'pending_review' && content.status !== 'needs_revision') {
    return { ok: false, error: `目前狀態是 ${content.status}，不能再審` };
  }
  const next = decision === 'approve' ? 'approved' : decision === 'revise' ? 'needs_revision' : 'rejected';
  await sql`UPDATE contents SET status = ${next}, updated_at = now() WHERE id = ${contentId}::uuid`;
  await sql`
    UPDATE contents
    SET generation_prompt_meta = coalesce(generation_prompt_meta, '{}'::jsonb) || ${JSON.stringify({ reviewComment: comment?.trim() || null, reviewDecision: decision })}::jsonb
    WHERE id = ${contentId}::uuid
  `;
  await sql`
    UPDATE agent_tasks
    SET status = 'done', updated_at = now(), completed_at = now()
    WHERE content_id = ${contentId}::uuid AND kind = 'review' AND status NOT IN ('cancelled', 'done')
  `;
  if (decision === 'revise') {
    const { notifyContentRevise } = await import('./bot-notify');
    await notifyContentRevise(env, brandId, {
      id: contentId,
      title: content.title,
      revision,
      reason: comment?.trim() || '請依審核意見修改後重新送審',
      kind: 'post',
      originalBody: content.body_preview,
      producerAgent: content.producer_agent,
    }).catch(() => undefined);
  }
  return { ok: true };
}
