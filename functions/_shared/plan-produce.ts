import type { Env } from './env';
import { getSql } from './db';
import { buildBrandContext, type BrandContext } from './prompts';
import { generatePlanSlide, generatePlatformPost } from './generate';
import { runWithUsage } from './llm-usage';
import { socialChatJson } from './social-llm';
import { ensurePendingSchema } from './pending-flow';
import { submitPostForReview } from './post-submit';
import { SOCIAL_PLATFORMS, type SocialPlatformId } from './post-media';
import { blockPlanItem, FORMAT_LABEL, getPlanItem, readPlatforms, settlePlanItem, startPlanItem, type PlanItem } from './plan-items';
import { estimateTwd, releaseBudget, reserveBudget } from './ai-budget';
import { productionStopped, resolveBrandAi } from './org-ai-settings';

// Go 照行程產內容。只處理已採用、由 Go 製作的項目；產完送待審，不會自己排程或發布。

const MAX_TRIES = 2;
const STUCK_MINUTES = 30;

function instructionOf(item: PlanItem): string {
  const { plan } = item;
  return [
    `這篇要做成「${FORMAT_LABEL[plan.format]}」。`,
    plan.hook ? `第一句可以用這個方向：${plan.hook}` : '',
    plan.cta ? `行動呼籲：${plan.cta}` : '',
    plan.note ? `使用者的補充：${plan.note}` : '',
    item.body ? `這是退回修改的稿，不是寫新的一篇。上一版：\n---\n${item.body}\n---` : '',
    item.decisionComment ? `審核的人要求：${item.decisionComment}。只改要求提到的地方，其他保留。` : '',
  ].filter(Boolean).join('\n');
}

/** 使用者自己選素材時，請 AI 先寫一版文案 */
export async function writePlanCopy(env: Env, brandId: string, params: { topic: string; note?: string; platform: SocialPlatformId; media?: string }): Promise<{ body: string; hashtags: string[] }> {
  const ai = await resolveBrandAi(env, brandId);
  const stopped = productionStopped(ai);
  if (stopped) throw new Error(stopped);
  const orgId = ai!.org!.organizationId;
  const key = `copy:${crypto.randomUUID()}`;
  const budget = await reserveBudget(env, orgId, key, estimateTwd(env, { kind: 'copy' }));
  if (!budget.ok) throw new Error(budget.error);
  try {
    return await draftCopy(env, brandId, params);
  } finally {
    await releaseBudget(env, orgId, key);
  }
}

async function draftCopy(env: Env, brandId: string, params: { topic: string; note?: string; platform: SocialPlatformId; media?: string }): Promise<{ body: string; hashtags: string[] }> {
  const brandCtx = await buildBrandContext(env, brandId);
  const { post } = await generatePlatformPost(env, {
    brandCtx, platform: params.platform, topic: params.topic, skipImage: true, skipPrediction: true,
    extraInstruction: [
      params.note ? `使用者的補充：${params.note}` : '',
      params.media ? `這篇會搭配使用者選的素材：${params.media}。沒看過畫面，不要描述看不到的細節。` : '',
    ].filter(Boolean).join('\n'),
  });
  return { body: post.body, hashtags: post.hashtags ?? [] };
}

/** 封面之後的每一張：各講一個重點 */
async function slidesFor(env: Env, brandCtx: BrandContext, title: string, body: string): Promise<string[]> {
  const plan = await runWithUsage({ brandId: brandCtx.brandId, feature: 'plan_carousel' }, () => socialChatJson<{
    slides?: Array<{ headline?: string; detail?: string; scene?: string }>;
  }>(env, {
    maxTokens: 1200,
    messages: [
      { role: 'system', content: `${brandCtx.systemPrompt}\n\n把貼文拆成輪播圖。只用貼文裡有的內容，不要加新的數字或承諾。` },
      {
        role: 'user',
        content: `標題：${title}\n貼文：\n${body}\n\n封面已經做好了。再規劃 3 張內頁，每張一個重點。\n回傳 JSON：{"slides":[{"headline":"4 到 10 字的繁體中文重點","detail":"8 到 16 字的補充","scene":"英文，描述畫面裡的場景和人物，不要有任何文字"}]}`,
      },
    ],
  }));
  const urls: string[] = [];
  for (const slide of (plan.slides ?? []).slice(0, 3)) {
    if (!slide.headline || !slide.scene) continue;
    try {
      urls.push(await generatePlanSlide(env, { brandCtx, scene: slide.scene, headline: slide.headline, detail: slide.detail, body }));
    } catch (e) {
      console.error('[plan] 多圖的其中一張沒有產出', e);
    }
  }
  return urls;
}

async function buildPost(env: Env, item: PlanItem): Promise<Record<string, unknown>> {
  const brandCtx = await buildBrandContext(env, item.brandId);
  const { format } = item.plan;
  const platforms = readPlatforms(item.platforms);
  const topic = item.title ?? '';
  const common = { brandCtx, topic, topicSummary: item.plan.reason, extraInstruction: instructionOf(item), skipPrediction: true };
  // 圖只做一套給所有平台。直式圖三個平台都能放，只發 Facebook 時才用橫式。
  const visual: SocialPlatformId = platforms.length === 1 && platforms[0] === 'facebook' ? 'facebook' : 'instagram';
  const wantsImage = format !== 'text';
  const media: Array<{ url: string; kind: 'image' }> = [];
  const copy: Partial<Record<SocialPlatformId, { body: string; hashtags: string[]; title: string }>> = {};

  if (wantsImage) {
    const { post, imageUrl, imageError } = await generatePlatformPost(env, { ...common, platform: visual });
    if (!imageUrl) throw new Error(`圖片沒有產出${imageError ? `：${imageError}` : ''}`);
    media.push({ url: imageUrl, kind: 'image' });
    copy[visual] = { body: post.body, hashtags: post.hashtags ?? [], title: post.title };
  }
  for (const platform of platforms) {
    if (copy[platform]) continue;
    const { post } = await generatePlatformPost(env, { ...common, platform, skipImage: true });
    copy[platform] = { body: post.body, hashtags: post.hashtags ?? [], title: post.title };
  }
  const main = copy[platforms[0]];
  if (!main?.body) throw new Error('文案沒有產出');
  if (format === 'carousel') {
    const pages = await slidesFor(env, brandCtx, topic, main.body);
    if (!pages.length) throw new Error('多圖只產出封面，內頁沒有產出');
    media.push(...pages.map((url) => ({ url, kind: 'image' as const })));
  }
  return {
    title: topic, body: main.body, hashtags: main.hashtags, media,
    ...Object.fromEntries(SOCIAL_PLATFORMS.filter((p) => platforms.includes(p) && copy[p]).map((p) => [`${p}_body`, copy[p]?.body])),
  };
}

export async function producePlanItem(env: Env, brandId: string, itemId: string): Promise<'submitted' | 'failed' | 'skipped'> {
  // 排進佇列後才暫停或切換的也要擋下來，恢復後會再排
  const ai = await resolveBrandAi(env, brandId);
  if (productionStopped(ai)) return 'skipped';
  const waiting = await getPlanItem(env, brandId, itemId);
  if (!waiting || waiting.plan.stage !== 'assigned' || waiting.plan.mode !== 'go') return 'skipped';
  const orgId = ai!.org!.organizationId;
  const budget = await reserveBudget(env, orgId, itemId, estimateTwd(env, { kind: 'post', format: waiting.plan.format, platforms: waiting.platforms.length }));
  if (!budget.ok) {
    await blockPlanItem(env, itemId, budget.error);
    return 'failed';
  }
  try {
    return await produceNow(env, brandId, itemId);
  } finally {
    await releaseBudget(env, orgId, itemId);
  }
}

async function produceNow(env: Env, brandId: string, itemId: string): Promise<'submitted' | 'failed' | 'skipped'> {
  const item = await startPlanItem(env, brandId, itemId, 'go', 'go');
  if (!item) return 'skipped';
  try {
    const rows = await getSql(env)`SELECT id, slug FROM brands WHERE id = ${brandId}::uuid AND is_active = true`;
    const brand = rows[0] as { id: string; slug: string } | undefined;
    if (!brand) throw new Error('品牌已停用');
    const result = await submitPostForReview(env, { brand, args: await buildPost(env, item), agent: 'go', planItem: item });
    if (!result.ok) throw new Error(String(result.payload.error));
    return 'submitted';
  } catch (e) {
    const error = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    console.error(`[plan] ${itemId} 產出失敗`, error);
    const again = (item.plan.attempts ?? 1) < MAX_TRIES;
    await settlePlanItem(env, item.id, 'go', { stage: again ? 'assigned' : 'failed', error });
    return 'failed';
  }
}

/** 背景排程每 10 分鐘拿一次，照發文時間先後，一次最多 4 篇。中途斷掉的先放回來。 */
export async function goPlanQueue(env: Env): Promise<Array<{ id: string; brandId: string }>> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  await sql`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || jsonb_build_object(
          'stage', CASE WHEN coalesce((payload->'plan'->>'attempts')::int, 1) < ${MAX_TRIES}::int THEN 'assigned' ELSE 'failed' END,
          'claimedBy', NULL, 'claimedAt', NULL, 'error', '產製中斷，沒有完成')), updated_at = now()
    WHERE status = 'revise' AND payload->'plan'->>'stage' = 'working' AND payload->'plan'->>'claimedBy' = 'go'
      AND updated_at < now() - make_interval(mins => ${STUCK_MINUTES}::int)
  `;
  const rows = await sql`
    SELECT p.id, p.brand_id FROM pending_confirmations p
    JOIN brands b ON b.id = p.brand_id AND b.is_active = true AND b.ai_paused = false
    JOIN organization_ai_settings s ON s.organization_id = b.organization_id
      AND (s.migration_status = 'legacy' OR (s.migration_status = 'active' AND s.paused = false))
    WHERE p.status = 'revise' AND p.payload->'plan'->>'stage' = 'assigned' AND p.payload->'plan'->>'mode' = 'go'
    ORDER BY p.scheduled_at LIMIT 4
  `;
  return (rows as Array<{ id: string; brand_id: string }>).map((row) => ({ id: row.id, brandId: row.brand_id }));
}
