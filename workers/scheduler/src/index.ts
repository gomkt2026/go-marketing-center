import type { ScheduledController, ExecutionContext, MessageBatch } from '@cloudflare/workers-types';
import type { Env } from '../../../functions/_shared/env';
import { enqueueBrandJobs, type BrandJobMessage } from '../../../functions/_shared/brand-jobs';
import { getSql } from '../../../functions/_shared/db';
import { chatCompleteJson } from '../../../functions/_shared/openai';
import {
  buildBrandContext, getBrandVoice,
  buildCollaborationContext, findEcosystemCollaborationId, pickEcosystemXAngle,
  pickAudience, audienceLaneInstruction,
} from '../../../functions/_shared/prompts';
import {
  generatePlatformPost,
  saveGeneratedContent, findBrandAgent, type SocialPlatform,
  generateEcosystemXPost, saveEcosystemXContent, findEcosystemAgent,
  pickBrandScreenshot, SPOTLIGHT_SLUG,
} from '../../../functions/_shared/generate';
import {
  generateThreadsSlot, generateThreadsOfftopicSlot, generateThreadsGameSlot, promoteDueThreadsSafetyNet,
  slotAtToday, brandHasSlotContent, hourTWFromIso,
  THREADS_POST_HOURS_TW, THREADS_OFFTOPIC_HOURS_TW,
} from '../../../functions/_shared/threads-slots';
import { listAllPostingSlots, isHourlyFamily, isOfftopicFamily, isThreadsSlotKind, slotKindLabel, type PostingSlot, type PostingSlotKind } from '../../../functions/_shared/posting-slots';
import { getThreadsAccount, publishThreadsPost, isThreadsAccessBlocked, THREADS_ACCESS_BLOCKED_NOTE, THREADS_API, refreshThreadsAccountScopes } from '../../../functions/_shared/threads';
import { isThreadsSafetyBlocked } from '../../../functions/_shared/social-safety';
import { threadsFetch } from '../../../functions/_shared/threads-api-log';
import { getMetaAccount, publishFacebookPost, publishFacebookVideo, publishInstagramPost, publishInstagramReel, composePostMessage, isMetaTokenInvalid, metaTokenInvalidNoteFromMessage, reelCoverSource } from '../../../functions/_shared/meta';
import { getXAccount, publishTweet, publishTweetThread, refreshXToken } from '../../../functions/_shared/x';
import { resolvePublishableMedia, toPublicMediaUrl } from '../../../functions/_shared/media';
import { loadGallery, publishMetaGallery } from '../../../functions/_shared/post-gallery';
import { processBrandReplyRound } from '../../../functions/_shared/threads-reply-round';
import { dispatchDueMusePatrols, ensureMusePatrolSchema } from '../../../functions/_shared/threads-muse-replies';
import { dispatchPendingReviews } from '../../../functions/_shared/review-flow';
import { encryptToken, decryptToken } from '../../../functions/_shared/crypto';
import { logActivity } from '../../../functions/_shared/activity';
import { fetchGoogleNews, fetchTaiwanNews } from '../../../functions/_shared/sources';
import { collectSignals, BRAND_SOURCES, findMarketAnalystAgent } from '../../../functions/_shared/market-collect';
import { createPodcastEpisode } from '../../../functions/_shared/podcast';
import { slugifyStoryKey } from '../../../functions/_shared/press';
import { syncPerformanceInsights, syncRecentPerformanceInsights } from '../../../functions/_shared/insights';
import { analyzeAllBrandPerformance } from '../../../functions/_shared/performance-learn';
import { notifyPendingReviewDigest, notifyPublishFailed } from '../../../functions/_shared/line-ops';
import { autoPostSlugs, isAutoPostBrand, isDraftOnlyBrand, isScheduledBrand, loadAutomationModes } from '../../../functions/_shared/auto-post-brands';
import { routePublishingJobs } from '../../../functions/_shared/agent-hub';
import { finishOfficeDraft, notePublisherBlocked } from '../../../functions/_shared/office-directive';
import { runOfficeStandup } from '../../../functions/_shared/office-standup';
import { runSeoAutoPublish } from '../../../functions/_shared/seo-autopublish';
import {
  SYSTEM_SHORT_SLOTS, catchupSystemShortSlot, generateSystemShortSlot, hasSystemShorts, isSystemShortDay,
} from '../../../functions/_shared/system-short-slots';

const AUTO_DRAFT_THRESHOLD = 0.75;

// ============================================================================
// 品牌名監測:Google News + 台灣媒體 RSS → press_coverages.inbox
//   不自動核准、不自動發文。Google News 503 時仍可靠台灣 RSS。
// ============================================================================
async function collectPressMentions(env: Env): Promise<void> {
  const sql = getSql(env);
  const brands = await sql`SELECT id, slug, name FROM brands WHERE is_active = true`;
  const generalNews = await fetchTaiwanNews();
  const analystId = await findMarketAnalystAgent(env);

  for (const brand of brands as { id: string; slug: string; name: string }[]) {
    try {
      const config = BRAND_SOURCES[brand.slug] ?? {
        newsQuery: brand.name, filterKeywords: [], brandQueries: [brand.name], brandNames: [brand.name],
      };
      const gnews = (await Promise.all(config.brandQueries.map((q) => fetchGoogleNews(q, 6)))).flat();
      const nameHits = generalNews.filter((n) =>
        config.brandNames.some((name) => (n.title + (n.snippet ?? '')).includes(name)),
      );
      const seen = new Set<string>();
      const candidates = [...gnews, ...nameHits].filter((c) => {
        const key = (c.url || c.title).toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 20);
      if (!candidates.length) continue;

      const existing = await sql`
        SELECT article_url, headline FROM press_coverages WHERE brand_id = ${brand.id}::uuid
      `;
      const existingUrls = new Set((existing as { article_url: string | null }[]).map((r) => r.article_url).filter(Boolean));
      const existingTitles = new Set((existing as { headline: string }[]).map((r) => r.headline));
      const fresh = candidates.filter((c) => {
        if (c.url && existingUrls.has(c.url)) return false;
        if (existingTitles.has(c.title)) return false;
        return true;
      });
      if (!fresh.length) continue;

      const listText = fresh.map((c, i) => `${i}. ${c.title}${c.snippet ? ` — ${c.snippet.slice(0, 120)}` : ''}`).join('\n');
      const classified = await chatCompleteJson<{ items: { index: number; kind: string; outlet: string; summary: string }[] }>(env, {
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content: `你在幫品牌「${brand.name}」分辨新聞。own_coverage=這則是在報導或點名本品牌/產品;industry_news=產業新聞但沒有報導本品牌;noise=無關。`,
          },
          {
            role: 'user',
            content: [
              `品牌名/產品名:${config.brandNames.join('、')}`,
              listText,
              '回傳 JSON:{"items":[{"index":編號,"kind":"own_coverage|industry_news|noise","outlet":"媒體名(不知道就寫來源網站)","summary":"40字內摘要,不可抄全文"}]}',
            ].join('\n'),
          },
        ],
      });

      for (const item of classified.items ?? []) {
        if (item.kind !== 'own_coverage') continue;
        const src = fresh[item.index];
        if (!src) continue;
        try {
          await sql`
            INSERT INTO press_coverages (
              brand_id, story_key, outlet, headline, article_url, published_on,
              status, discovery_source, summary, key_quotes, claimable_facts, is_primary
            ) VALUES (
              ${brand.id}::uuid,
              ${slugifyStoryKey(`${brand.slug}-${src.title}`)},
              ${item.outlet || '未標示媒體'},
              ${src.title},
              ${src.url ?? null},
              ${new Date().toISOString().slice(0, 10)},
              'inbox',
              'scheduler',
              ${item.summary || null},
              ${JSON.stringify([])},
              ${JSON.stringify([])},
              true
            )
          `;
          await logActivity(env, {
            brandId: brand.id,
            actorType: 'ai_agent',
            actorAgentId: analystId,
            action: 'press_coverage.created',
            entityType: 'press_coverage',
            afterState: { headline: src.title, source: 'scheduler' },
          });
        } catch (e) {
          console.log(`[press] ${brand.slug} 略過重複或寫入失敗`, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.error(`[press] 品牌 ${brand.slug} 監測失敗`, e);
    }
  }
}

// ============================================================================
// 主流程 1b:高分情報自動生成三平台草稿
// 每次只處理「一則」尚未有草稿的最高分情報,避免超過 Workers 單次子請求上限
// ============================================================================
async function generateSignalDrafts(env: Env): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT ms.id, ms.brand_id, ms.title, ms.summary, b.slug
    FROM market_signals ms
    JOIN brands b ON b.id = ms.brand_id
    WHERE ms.auto_generated = true
      AND ms.relevance_score >= ${AUTO_DRAFT_THRESHOLD}
      AND ms.status = 'new'
      AND ms.discovered_at > now() - interval '48 hours'
      AND b.slug = ANY(${autoPostSlugs()}::text[])
      AND NOT EXISTS (SELECT 1 FROM contents c WHERE c.source_market_signal_id = ms.id)
    ORDER BY ms.relevance_score DESC, ms.discovered_at DESC
    LIMIT 1
  `;
  if (!rows.length) return;
  const signal = rows[0] as { id: string; brand_id: string; title: string; summary: string | null; slug: string };
  console.log(`[drafts] 為情報「${signal.title}」(${signal.slug}) 生成三平台草稿`);

  const brandCtx = await buildBrandContext(env, signal.brand_id);
  const agentId = await findBrandAgent(env, signal.brand_id);
  for (const platform of ['facebook', 'instagram', 'threads'] as const) {
    try {
      const result = await generatePlatformPost(env, {
        brandCtx, platform,
        topic: signal.title,
        topicSummary: signal.summary ?? undefined,
        skipImage: true,
        skipPrediction: true,
        applyOffice: true,
      });
      const { contentId, versionId } = await saveGeneratedContent(env, {
        brandCtx, platform, result,
        sourceMarketSignalId: signal.id,
        generatedByAgentId: agentId,
        status: 'draft',
        promptMeta: { source: 'auto_signal', signalId: signal.id, audienceLane: result.audienceLane, audienceName: result.audienceName },
      });
      await finishOfficeDraft(env, {
        brandId: signal.brand_id,
        brandSlug: signal.slug,
        contentId,
        versionId,
        platform,
        active: !!result.office?.active,
        blocked: result.office?.blocked ?? null,
        theme: result.office?.theme || signal.title,
        imageUrl: result.imageUrl,
      });
      await logActivity(env, {
        brandId: signal.brand_id,
        actorType: 'ai_agent',
        actorAgentId: agentId,
        action: 'content.generated',
        entityType: 'content',
        entityId: contentId,
        afterState: { platform, auto: true, fromSignal: signal.id },
      });
    } catch (e) {
      console.error(`[drafts] ${signal.slug}/${platform} 草稿生成失敗`, e);
    }
  }
}

// ============================================================================
// 主流程 2:Threads 熱門議題貼文(固定 4 檔:台灣 06:00 / 12:00 / 18:00 / 00:00)
//   產稿邏輯在 functions/_shared/threads-slots.ts:一律 pending_review,先不建 job。
//   auto_publish 是到期安全網,由 promoteDueThreadsSafetyNet 在 slot 到了才補單。
// ============================================================================
const CATCHUP_GENERATIONS_PER_TICK = 1; // 每 tick 只補 1 則,避開 Workers 子請求上限(Neon 每條 SQL 都算 1 次)

async function listAutoPostSlugs(env: Env): Promise<string[]> {
  const slots = await listAllPostingSlots(env, { enabledOnly: true });
  const slugs = [...new Set(slots.map((s) => s.brandSlug))].filter(isScheduledBrand);
  return slugs.length ? slugs : autoPostSlugs();
}

async function brandHasSlotJob(
  env: Env,
  brandId: string,
  platform: string,
  source: string,
  slotAt: Date,
  windowMin = 90,
): Promise<boolean> {
  const sql = getSql(env);
  const from = new Date(slotAt.getTime() - windowMin * 60 * 1000).toISOString();
  const to = new Date(slotAt.getTime() + windowMin * 60 * 1000).toISOString();
  const rows = await sql`
    SELECT pj.id FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE c.brand_id = ${brandId}::uuid
      AND pj.platform = ${platform}
      AND c.generation_prompt_meta->>'source' = ${source}
      AND coalesce((c.generation_prompt_meta->>'slotAt')::timestamptz, pj.scheduled_at)
          BETWEEN ${from}::timestamptz AND ${to}::timestamptz
    LIMIT 1
  `;
  return rows.length > 0;
}

function slotGenerationDue(hourTW: number, now = new Date()): boolean {
  const slot = slotAtToday(hourTW, now);
  return Date.now() >= slot.getTime() - GENERATION_LEAD_HOURS * 60 * 60 * 1000;
}

/** 已生成但沒建 publishing_job 的自動檔(常見於 Worker 產完文就逾時)→ 補單 */
async function ensureAutoPublishJobs(env: Env): Promise<number> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.id, c.brand_id, b.slug, c.target_platform AS platform,
           c.generation_prompt_meta->>'slotAt' AS slot_at,
           v.id AS version_id,
           a.file_url AS image_url,
           acc.status AS account_status,
           acc.auto_publish
    FROM contents c
    JOIN brands b ON b.id = c.brand_id
    JOIN content_versions v ON v.content_id = c.id
      AND v.version_number = (SELECT max(version_number) FROM content_versions WHERE content_id = c.id)
    JOIN brand_social_accounts acc
      ON acc.brand_id = c.brand_id AND acc.platform = c.target_platform
    LEFT JOIN LATERAL (
      SELECT file_url FROM content_assets
      WHERE content_version_id = v.id AND asset_type IN ('image', 'video') LIMIT 1
    ) a ON true
    WHERE b.is_active = true
      AND b.slug <> 'homigo'
      AND c.target_platform IN ('facebook', 'instagram', 'threads')
      AND c.status IN ('scheduled', 'approved')
      AND acc.auto_publish = true
      AND acc.status = 'connected'
      AND c.created_at > now() - interval '2 days'
      AND NOT EXISTS (SELECT 1 FROM publishing_jobs pj WHERE pj.content_id = c.id)
  `;

  let created = 0;
  for (const row of rows as {
    id: string; brand_id: string; slug: string; platform: string;
    slot_at: string | null; version_id: string; image_url: string | null;
  }[]) {
    if (row.platform === 'instagram' && !row.image_url) {
      console.log(`[catchup] ${row.slug} IG 仍無配圖,略過建單`);
      continue;
    }
    const slotAt = row.slot_at ?? new Date().toISOString();
    await sql`
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      VALUES (${row.id}::uuid, ${row.version_id}::uuid, ${row.platform}, 'scheduled', ${slotAt}::timestamptz)
    `;
    await sql`UPDATE contents SET status = 'scheduled', updated_at = now() WHERE id = ${row.id}::uuid`;
    created += 1;
    console.log(`[catchup] ${row.slug}/${row.platform} 已補發布單`);
  }
  return created;
}

/** 一次查出下一則該補的 Threads 檔,避免每個品牌/時段各打一槍 SQL */
async function findNextMissingThreadsSlot(
  env: Env,
  slugs: string[],
): Promise<{ slug: string; hour: number; source: PostingSlot['slotKind']; slotAt: Date } | null> {
  const sql = getSql(env);
  const now = new Date();
  const configured = await listAllPostingSlots(env, { enabledOnly: true });
  const dueSlots = configured.filter((s) => {
    if (s.platform !== 'threads' || !slugs.includes(s.brandSlug) || !isThreadsSlotKind(s.slotKind)) return false;
    if (!slotGenerationDue(s.hourTw, now)) return false;
    if (s.slotKind === 'threads_game') {
      const ageMs = now.getTime() - slotAtToday(s.hourTw, now).getTime();
      if (ageMs > 90 * 60 * 1000) return false;
    }
    return true;
  });
  const due = dueSlots.length
    ? dueSlots.map((s) => ({ slug: s.brandSlug, hour: s.hourTw, source: s.slotKind }))
    : [];
  const targetSlugs = slugs;
  if (!due.length || !targetSlugs.length) return null;

  const rows = await sql`
    SELECT b.slug,
           c.generation_prompt_meta->>'source' AS source,
           extract(hour from (c.generation_prompt_meta->>'slotAt')::timestamptz AT TIME ZONE 'Asia/Taipei')::int AS hour
    FROM contents c
    JOIN brands b ON b.id = c.brand_id
    WHERE b.slug = ANY(${targetSlugs}::text[])
      AND c.target_platform = 'threads'
      AND c.generation_prompt_meta->>'source' LIKE 'threads_%'
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz
          >= date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei'
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz
          < date_trunc('day', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei' + interval '1 day'
  `;
  const have = new Set((rows as { slug: string; hour: number }[])
    .map((r) => `${r.slug}|${r.hour}`));

  for (const slot of due) {
    const slug = 'slug' in slot ? slot.slug : undefined;
    const candidates = slug ? [slug] : targetSlugs;
    for (const nextSlug of candidates) {
      if (!have.has(`${nextSlug}|${slot.hour}`)) {
        return { slug: nextSlug, hour: slot.hour, source: slot.source, slotAt: slotAtToday(slot.hour, now) };
      }
    }
  }
  return null;
}

/** 補今天已到生成時間、但還沒產出的 Threads 檔(每 tick 預設 1 則) */
async function catchupMissingThreadsSlots(env: Env, slugs: string[], limit = CATCHUP_GENERATIONS_PER_TICK): Promise<number> {
  let generated = 0;
  while (generated < limit) {
    const missing = await findNextMissingThreadsSlot(env, slugs);
    if (!missing) break;
    if (missing.source === 'threads_game') {
      console.log(`[catchup] 補 ${missing.slug} Threads 匠城 ${missing.hour}:00`);
      await generateThreadsGameSlot(env, missing.slotAt, { slugs: [missing.slug], onlyMissing: true });
    } else if (isOfftopicFamily(missing.source)) {
      console.log(`[catchup] 補 ${missing.slug} Threads ${missing.source} ${missing.hour}:00`);
      await generateThreadsOfftopicSlot(env, missing.slotAt, { slugs: [missing.slug], onlyMissing: true, slotKind: missing.source });
    } else {
      console.log(`[catchup] 補 ${missing.slug} Threads ${missing.source} ${missing.hour}:00`);
      await generateThreadsSlot(env, missing.slotAt, { slugs: [missing.slug], ignoreInterval: true, onlyMissing: true, slotKind: missing.source });
    }
    generated += 1;
  }
  return generated;
}

/** 手動補發:Homigo / TaskGo / Washgo 今天已過、但還沒產出或還沒發出的自動檔 */
async function catchupTodayAutoPosts(env: Env): Promise<void> {
  const slugs = await listAutoPostSlugs(env);
  console.log(`[catchup] 開始補齊 ${slugs.join(' / ')} 今日自動發文`);
  await recoverStuckPublishingJobs(env);
  await ensureDailyThemePublishJobs(env, slugs);
  await ensureAutoPublishJobs(env);
  await promoteDueThreadsSafetyNet(env);
  await publishDueJobs(env);
  const threadsFilled = await catchupMissingThreadsSlots(env, slugs, 1);
  if (!threadsFilled) {
    await fillMissingDailyThemePlatforms(env, slugs, {
      maxPlatforms: 1,
      onlyAutoPublish: true,
    });
  }
  await ensureAutoPublishJobs(env);
  await promoteDueThreadsSafetyNet(env);
  await publishDueJobs(env);
  console.log('[catchup] 補齊與發布輪結束');
}

// ============================================================================
// 主流程 2c:Threads 熱門貼文自動回覆(互動引流)
//   - 每 30 分鐘 :30 tick 跑一次(凌晨 2-6 點靜默),每輪最多 2 個品牌
//   - 已開 auto_reply 的品牌優先(TaskGo / Washgo 衝回覆觸及)
//   - Keyword Search(TOP)搜行業痛點關鍵字 → AI 挑相關文寫真人語氣回覆
//   - auto_reply 開啟 → 在小時/日上限內自動發布;否則存 pending 待前台審核
//   - 防封號:小時上限(預設 5 / 硬頂 20)、每日上限、失敗即暫停、去重、作者冷卻、禁連結促銷
// ============================================================================
const REPLY_BRANDS_PER_ROUND = 2;

async function threadsReplyRound(env: Env): Promise<void> {
  const sql = getSql(env);
  // 已開自動回覆的品牌優先,同組再輪最久沒處理的;每輪最多處理 REPLY_BRANDS_PER_ROUND 個
  const brands = await sql`
    SELECT b.id, b.slug, b.name,
           COALESCE(a.auto_reply, false) AS auto_reply,
           (SELECT max(t.created_at) FROM threads_reply_targets t WHERE t.brand_id = b.id) AS last_at
    FROM brands b
    LEFT JOIN brand_social_accounts a
      ON a.brand_id = b.id AND a.platform = 'threads' AND a.is_primary
    WHERE b.is_active = true
    ORDER BY COALESCE(a.auto_reply, false) DESC, last_at ASC NULLS FIRST
  `;

  let processed = 0;
  for (const brand of brands as { id: string; slug: string; name: string; auto_reply: boolean; last_at: string | null }[]) {
    if (processed >= REPLY_BRANDS_PER_ROUND) break;
    try {
      const result = await processBrandReplyRound(env, {
        brandId: brand.id,
        brandSlug: brand.slug,
        brandName: brand.name,
        mode: 'cron',
      });
      if (result.counted) processed += 1;
    } catch (e) {
      console.error(`[replies] 品牌 ${brand.slug} 回覆輪失敗`, e);
    }
  }
}

// ============================================================================
// 主流程 2b:FB/IG 每日主題圖文(每天每品牌 1 篇,固定台灣 19:00 檔)
//   已接 FB/IG 的品牌同一輪各產 1 則(Washgo / TaskGo 不會互搶名額)
//   生成與發布拆開:這裡只生成 + 存 scheduled 排程,實際發布交給 publishDueJobs
//   (18:00 整點檔留給 Threads 發文輪,主題生成在 18:00 的 tick 觸發,提前 1 小時)
// ============================================================================
const DAILY_THEME_TARGET = 1;
const DAILY_THEME_SOURCE = 'daily_theme';

type DailyThemeBrand = { id: string; slug: string; name: string; theme_count: number };

/** 回傳 true 表示這次已經做了主題生成(呼叫端可據此決定要不要跳過其他任務) */
async function generateDailyTheme(env: Env, slotAt: Date): Promise<boolean> {
  const sql = getSql(env);
  const hour = hourTWFromIso(slotAt.toISOString());
  const configured = await listAllPostingSlots(env, { enabledOnly: true });
  const dueSlots = configured.filter((s) => (s.slotKind === 'daily_theme' || s.slotKind.startsWith('source_')) && s.hourTw === hour);
  const byBrand = new Map<string, DailyThemeBrand & { platforms: Array<'facebook' | 'instagram'> }>();

  if (dueSlots.length) {
    for (const slot of dueSlots) {
      if (!isScheduledBrand(slot.brandSlug)) continue;
      if (slot.platform !== 'facebook' && slot.platform !== 'instagram') continue;
      let brand = byBrand.get(slot.brandId);
      if (!brand) {
        brand = { id: slot.brandId, slug: slot.brandSlug, name: slot.brandSlug, theme_count: 0, platforms: [] };
        byBrand.set(slot.brandId, brand);
      }
      if (!brand.platforms.includes(slot.platform)) brand.platforms.push(slot.platform);
    }
  } else if (hour === DAILY_THEME_HOUR_TW) {
    try {
      const brands = await sql`
        SELECT b.id, b.slug, b.name
        FROM brands b
        WHERE b.is_active = true
          AND EXISTS (
            SELECT 1 FROM brand_social_accounts a
            WHERE a.brand_id = b.id
              AND a.platform IN ('facebook', 'instagram')
              AND a.status = 'connected'
          )
        ORDER BY b.slug
      `;
      for (const row of brands as DailyThemeBrand[]) {
        byBrand.set(row.id, { ...row, theme_count: 0, platforms: ['facebook', 'instagram'] });
      }
    } catch (e) {
      console.error('[themes] 品牌篩選查詢失敗', e);
      return false;
    }
  }

  if (!byBrand.size) return false;

  let any = false;
  for (const brand of byBrand.values()) {
    for (const platform of brand.platforms) {
      const slot = dueSlots.find((s) => s.brandId === brand.id && s.platform === platform && s.hourTw === hour);
      const source = (slot?.slotKind && slot.slotKind.startsWith('source_') ? slot.slotKind : 'source_news') as PostingSlotKind;
      const mediaKind = slot?.mediaKind ?? 'image';
      if (await brandHasSlotContent(env, brand.id, platform, source, slotAt)) continue;
      if (await brandHasSlotContent(env, brand.id, platform, DAILY_THEME_SOURCE, slotAt)) continue;
      const ok = await generateDailyThemeForBrand(env, brand, slotAt, [platform], source, mediaKind);
      if (ok) any = true;
    }
  }
  return any;
}

async function generateDailyThemePlatforms(
  env: Env,
  brand: DailyThemeBrand,
  slotAt: Date,
  platforms: Array<'facebook' | 'instagram'>,
  theme: { theme: string; angle: string; summary: string; themeKey: string },
  source: PostingSlotKind = 'source_news',
  mediaKind: 'text' | 'image' | 'video' = 'image',
): Promise<void> {
  const sql = getSql(env);
  const brandCtx = await buildBrandContext(env, brand.id);
  const agentId = await findBrandAgent(env, brand.id);
  const audience = await pickAudience(env, brand.id, brand.slug, 'b2b');

  for (const platform of platforms) {
    try {
      const result = await generatePlatformPost(env, {
        brandCtx, platform,
        topic: theme.theme,
        topicSummary: theme.summary,
        applyOffice: true,
          extraInstruction: platform === 'instagram'
            ? `切入角度:${theme.angle}。這是今天的每日主題貼文。IG:第一句=顧客搜得到的痛點,整篇只打一個標籤主題。配圖做成痛點海報(現場煩惱+主標+系統重點卡),不要整頁截圖直發。${brand.slug === 'taskgo' ? '禁止使用匠城出任務遊戲畫面,每篇換成不同的工地場面。' : ''}${brand.slug === 'bbbox' ? '文案結尾用預約賞屋：04-2355-0256 或 LINE @BBBOX。不要寫匠管。' : '文案結尾要有明確匠管 CTA。'}主受眾:${audience.name}。`
            : `切入角度:${theme.angle}。這是今天的每日主題貼文,FB 與 IG 共用主題但要用各自平台的表達方式。配圖做成痛點海報,系統畫面當解法卡。${brand.slug === 'taskgo' ? '禁止使用匠城出任務遊戲畫面,每篇換成不同的工地場面。' : ''}主受眾:${audience.name}。`,
        audienceLane: 'b2b',
        audienceName: audience.name,
        skipPrediction: true,
      });

      const account = await getMetaAccount(env, brand.id, platform);
      const preparedImage = await resolvePublishableMedia(env, result.imageUrl, brand.slug);
      if (preparedImage.rehosted && preparedImage.storedPath) result.imageUrl = preparedImage.storedPath;
      const publicImage = preparedImage.publicUrl;
      const willAutoPublish = !isDraftOnlyBrand(brand.slug)
        && !!account?.autoPublish
        && (platform !== 'instagram' || !!publicImage || mediaKind === 'text');

      const { contentId, versionId } = await saveGeneratedContent(env, {
        brandCtx, platform, result,
        generatedByAgentId: agentId,
        status: willAutoPublish ? 'scheduled' : 'pending_review',
        promptMeta: {
          source, mediaKind, theme: theme.theme, themeKey: theme.themeKey, slotAt: slotAt.toISOString(),
          audienceLane: 'b2b', audienceName: audience.name,
          why: `這篇依「${slotKindLabel(source)}」產出，並套用品牌智慧的口吻與規則。`,
        },
      });

      const placed = await finishOfficeDraft(env, {
        brandId: brand.id,
        brandSlug: brand.slug,
        contentId,
        versionId,
        platform,
        slotAt: slotAt.toISOString(),
        active: !!result.office?.active,
        blocked: result.office?.blocked ?? null,
        theme: result.office?.theme || theme.theme,
        imageUrl: result.imageUrl,
      });
      const scheduled = placed === 'scheduled' || (placed === 'left' && willAutoPublish);
      if (placed === 'left' && willAutoPublish) {
        await sql`
          INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
          VALUES (${contentId}::uuid, ${versionId}::uuid, ${platform}, 'scheduled', ${slotAt.toISOString()}::timestamptz)
        `;
      }

      await logActivity(env, {
        brandId: brand.id,
        actorType: 'ai_agent',
        actorAgentId: agentId,
        action: 'content.generated',
        entityType: 'content',
        entityId: contentId,
        afterState: { platform, auto: true, dailyTheme: theme.theme, scheduled, slotAt: slotAt.toISOString() },
      });
      console.log(`[themes] ${brand.slug}/${platform} 已排定 ${slotAt.toISOString()} 發布(${scheduled ? '自動' : '待審核'})`);
    } catch (e) {
      console.error(`[themes] ${brand.slug}/${platform} 主題貼文生成失敗`, e);
    }
  }
}

/** 卡住的 publishing 標成待對帳，不自動重發，避免同一篇發兩次。 */
async function recoverStuckPublishingJobs(env: Env): Promise<number> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE publishing_jobs SET status = 'pending_reconcile', updated_at = now()
    WHERE status = 'publishing' AND updated_at < now() - interval '2 minutes'
    RETURNING id, platform
  `;
  for (const row of rows as { id: string; platform: string }[]) {
    await sql`
      INSERT INTO publishing_logs (publishing_job_id, event, detail)
      VALUES (${row.id}::uuid, 'failed', '發布逾時，標為待對帳，不自動重發')
    `;
    console.log(`[catchup] ${row.platform} job ${row.id} 待對帳`);
  }
  return rows.length;
}

/** 今日每日主題已有內容但沒有 publishing_job(常見於 IG 當時沒配圖)→ 補圖並建單 */
async function ensureDailyThemePublishJobs(env: Env, slugs: string[]): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT c.id, c.brand_id, b.slug, c.target_platform AS platform,
           c.generation_prompt_meta->>'themeKey' AS theme_key,
           c.generation_prompt_meta->>'slotAt' AS slot_at,
           v.id AS version_id,
           a.file_url AS image_url
    FROM contents c
    JOIN brands b ON b.id = c.brand_id
    JOIN content_versions v ON v.content_id = c.id
      AND v.version_number = (SELECT max(version_number) FROM content_versions WHERE content_id = c.id)
    LEFT JOIN LATERAL (
      SELECT file_url FROM content_assets
      WHERE content_version_id = v.id AND asset_type = 'image' LIMIT 1
    ) a ON true
    WHERE b.is_active = true
      AND c.generation_prompt_meta->>'source' = ${DAILY_THEME_SOURCE}
      AND c.created_at > date_trunc('day', now() + interval '8 hours') - interval '8 hours'
      AND NOT EXISTS (SELECT 1 FROM publishing_jobs pj WHERE pj.content_id = c.id)
  `;

  for (const row of rows as {
    id: string; brand_id: string; slug: string; platform: string;
    theme_key: string | null; slot_at: string | null; version_id: string; image_url: string | null;
  }[]) {
    if (!slugs.includes(row.slug)) continue;
    let imageUrl = row.image_url;
    if (!imageUrl && row.theme_key) {
      const sibling = await sql`
        SELECT a.file_url FROM contents c
        JOIN content_versions v ON v.content_id = c.id
        JOIN content_assets a ON a.content_version_id = v.id AND a.asset_type = 'image'
        WHERE c.brand_id = ${row.brand_id}::uuid
          AND c.generation_prompt_meta->>'themeKey' = ${row.theme_key}
          AND a.file_url IS NOT NULL
        ORDER BY c.created_at ASC
        LIMIT 1
      `;
      imageUrl = (sibling[0] as { file_url: string } | undefined)?.file_url ?? null;
      if (imageUrl) {
        await sql`
          INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
          VALUES (${row.version_id}::uuid, 'image', ${imageUrl}, ${JSON.stringify({ reusedFromSibling: true })})
        `;
        console.log(`[catchup] ${row.slug}/${row.platform} 補上同主題配圖`);
      }
    }
    if (row.platform === 'instagram' && !imageUrl) {
      console.log(`[catchup] ${row.slug} IG 仍無配圖,略過建單`);
      continue;
    }
    if (row.platform === 'facebook' || row.platform === 'instagram') {
      const account = await getMetaAccount(env, row.brand_id, row.platform);
      if (!account?.autoPublish) {
        console.log(`[catchup] ${row.slug}/${row.platform} 未開自動發布,不補每日主題單`);
        continue;
      }
    }
    const slotAt = row.slot_at ?? new Date().toISOString();
    await sql`
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      VALUES (${row.id}::uuid, ${row.version_id}::uuid, ${row.platform}, 'scheduled', ${slotAt}::timestamptz)
    `;
    await sql`UPDATE contents SET status = 'scheduled', updated_at = now() WHERE id = ${row.id}::uuid`;
    console.log(`[catchup] ${row.slug}/${row.platform} 已補發布單`);
  }
}

/** 只補已到生成時間、但還沒產出的 FB/IG 每日主題 */
async function fillMissingDailyThemePlatforms(
  env: Env,
  slugs: string[],
  opts?: { maxPlatforms?: number; onlyAutoPublish?: boolean },
): Promise<number> {
  const sql = getSql(env);
  let generated = 0;
  const maxPlatforms = opts?.maxPlatforms ?? 4;
  const now = new Date();
  const configured = await listAllPostingSlots(env, { enabledOnly: true });
  const due: PostingSlot[] = configured.filter((s) =>
    (s.slotKind === 'daily_theme' || s.slotKind.startsWith('source_'))
    && slugs.includes(s.brandSlug)
    && (s.platform === 'facebook' || s.platform === 'instagram')
    && slotGenerationDue(s.hourTw, now)
  );
  const fallbackHours = due.length ? [] : [DAILY_THEME_HOUR_TW].filter((h) => slotGenerationDue(h, now));

  const work: Array<{
    brand: DailyThemeBrand;
    platform: 'facebook' | 'instagram';
    slotAt: Date;
    source: PostingSlotKind;
    mediaKind: 'text' | 'image' | 'video';
  }> = [];
  if (due.length) {
    for (const slot of due) {
      work.push({
        brand: { id: slot.brandId, slug: slot.brandSlug, name: slot.brandSlug, theme_count: 0 },
        platform: slot.platform as 'facebook' | 'instagram',
        slotAt: slotAtToday(slot.hourTw, now),
        source: slot.slotKind.startsWith('source_') ? slot.slotKind : 'source_news',
        mediaKind: slot.mediaKind ?? 'image',
      });
    }
  } else {
    for (const hour of fallbackHours) {
      for (const slug of slugs) {
        const brandRows = await sql`SELECT id, slug, name FROM brands WHERE slug = ${slug} AND is_active = true LIMIT 1`;
        if (!brandRows.length) continue;
        const brand = brandRows[0] as DailyThemeBrand;
        brand.theme_count = 0;
        work.push({ brand, platform: 'facebook', slotAt: slotAtToday(hour, now), source: 'source_news', mediaKind: 'image' });
        work.push({ brand, platform: 'instagram', slotAt: slotAtToday(hour, now), source: 'source_knowledge', mediaKind: 'image' });
      }
    }
  }

  for (const item of work) {
    if (generated >= maxPlatforms) break;
    if (await brandHasSlotContent(env, item.brand.id, item.platform, item.source, item.slotAt)) continue;
    if (await brandHasSlotContent(env, item.brand.id, item.platform, DAILY_THEME_SOURCE, item.slotAt)) continue;
    if (opts?.onlyAutoPublish && !isDraftOnlyBrand(item.brand.slug)) {
      const account = await getMetaAccount(env, item.brand.id, item.platform);
      if (!account?.autoPublish) {
        console.log(`[catchup] ${item.brand.slug}/${item.platform} 帳號未連線或未開自動發布,不補每日主題`);
        continue;
      }
    }
    const existing = await sql`
      SELECT c.generation_prompt_meta->>'theme' AS theme,
             c.generation_prompt_meta->>'themeKey' AS theme_key
      FROM contents c
      WHERE c.brand_id = ${item.brand.id}::uuid
        AND c.generation_prompt_meta->>'source' IN ('daily_theme', ${item.source})
        AND (c.generation_prompt_meta->>'slotAt')::timestamptz
            BETWEEN ${(new Date(item.slotAt.getTime() - 90 * 60 * 1000)).toISOString()}::timestamptz
            AND ${(new Date(item.slotAt.getTime() + 90 * 60 * 1000)).toISOString()}::timestamptz
      LIMIT 1
    `;
    const reused = existing[0] as { theme: string | null; theme_key: string | null } | undefined;
    if (reused?.theme) {
      console.log(`[catchup] ${item.brand.slug} 補 ${item.platform} 每日主題(沿用「${reused.theme}」)`);
      await generateDailyThemePlatforms(env, item.brand, item.slotAt, [item.platform], {
        theme: reused.theme,
        angle: '',
        summary: reused.theme,
        themeKey: reused.theme_key ?? `${new Date().toISOString().slice(0, 10)}-${item.brand.slug}-1`,
      }, item.source, item.mediaKind);
    } else {
      console.log(`[catchup] ${item.brand.slug} 補 ${item.platform} ${item.source} ${item.slotAt.toISOString()}`);
      await generateDailyThemeForBrand(env, item.brand, item.slotAt, [item.platform], item.source, item.mediaKind);
    }
    generated += 1;
  }
  return generated;
}

async function generateDailyThemeForBrand(
  env: Env,
  brand: DailyThemeBrand,
  slotAt: Date,
  platforms: Array<'facebook' | 'instagram'> = ['facebook', 'instagram'],
  source: PostingSlotKind = 'source_news',
  mediaKind: 'text' | 'image' | 'video' = 'image',
): Promise<boolean> {
  if (brand.slug === 'homigo') {
    console.log('[themes] Homigo 已改由執行端產稿，略過舊主題檔');
    return false;
  }
  const sql = getSql(env);
  try {
    if (source === 'source_case' || source === 'source_scene') {
      const assets = await sql`SELECT id FROM brand_assets WHERE brand_id = ${brand.id}::uuid LIMIT 1`.catch(() => []);
      if (!assets.length) {
        console.log(`[themes] ${brand.slug} ${source} 沒有素材，這一檔先不產`);
        return false;
      }
    }
    // 近 48 小時高分情報 + 今日已用主題(避免重複)
    const [signalRows, usedThemeRows] = await Promise.all([
      sql`
        SELECT title, summary, relevance_score FROM market_signals
        WHERE brand_id = ${brand.id}::uuid AND discovered_at > now() - interval '48 hours'
        ORDER BY relevance_score DESC LIMIT 6
      `,
      brand.slug === 'taskgo'
        ? sql`
          SELECT DISTINCT generation_prompt_meta->>'theme' AS theme FROM contents
          WHERE brand_id = ${brand.id}::uuid
            AND generation_prompt_meta->>'source' IN ('daily_theme', ${source})
            AND created_at > now() - interval '14 days'
        `
        : sql`
          SELECT DISTINCT generation_prompt_meta->>'theme' AS theme FROM contents
          WHERE brand_id = ${brand.id}::uuid
            AND generation_prompt_meta->>'source' IN ('daily_theme', ${source})
            AND created_at > date_trunc('day', now() + interval '8 hours') - interval '8 hours'
        `,
    ]);

    const voice = getBrandVoice(brand.slug);
    const signalText = (signalRows as { title: string; summary: string | null }[])
      .map((s, i) => `${i + 1}. ${s.title}${s.summary ? ` — ${s.summary}` : ''}`)
      .join('\n');
    const usedThemes = (usedThemeRows as { theme: string | null }[]).map((r) => r.theme).filter(Boolean);
    const audience = await pickAudience(env, brand.id, brand.slug, 'b2b');

    const theme = await chatCompleteJson<{ theme: string; angle: string; summary: string }>(env, {
      temperature: 0.6,
      messages: [
        { role: 'system', content: `你是品牌「${brand.name}」的內容企劃。今天的 FB/IG 圖文只寫給業者/SaaS 買家,不是一般消費者。${audienceLaneInstruction(brand.slug, 'b2b')}` },
        {
          role: 'user',
          content: [
            source === 'source_knowledge'
              ? '請從品牌常被問的問題裡選「一個」知識問答主題，一篇只講一件事。'
              : source === 'source_case'
                ? '請從品牌做過的真實案例裡選「一個」可匿名講述的主題。'
                : source === 'source_scene'
                  ? '請從品牌現場、照片或作業畫面裡選「一個」可寫成貼文的主題。'
                  : '請從以下近期情報歸納出「一個」今天最值得做的時事主題。接不上品牌就換一個接得上的。',
            '這篇是寫給業者的:手寫單、派工、對帳、多門市、客源、系統操作。不要出換季、媽媽加班、羽絨被這類 C 端生活題。',
            `主受眾:${audience.name}。痛點:${JSON.stringify(audience.painPoints)}。訴求:${audience.appealAngle ?? ''}`,
            signalText || '(目前沒有新情報,請從業者日常痛點自選一個)',
            usedThemes.length
              ? `${brand.slug === 'taskgo' ? '近兩週' : '今天'}已做過的主題(不要重複):${usedThemes.join('、')}`
              : '',
            `業者每天在煩的事:${voice.operatorConcerns ?? voice.dailyConcerns}`,
            brand.slug === 'taskgo'
              ? 'TaskGo 的 FB／IG 不要做「匠城出任務」。遊戲只留在 Threads 每天 10:00。這裡寫工程行與工班：派工、打卡、現場回報、報價、請款、調度。每天換一個痛點。'
              : '',
            '',
            '回傳 JSON:{"theme":"主題標題","angle":"切入角度一句話","summary":"主題背景說明(100字內)"}',
          ].filter(Boolean).join('\n'),
        },
      ],
    });

    const taskgoFallbackThemes = [
      { theme: '白板派工對不上', angle: '今天誰去哪一案,白板和 LINE 各講一套', summary: '工程行早上對班,人到了案子還在群組裡找。' },
      { theme: '工地打卡補不回', angle: '人在現場,出勤紀錄還是晚上才補', summary: '沒有當下的定位和照片,月底請款對不到人。' },
      { theme: '報價和現場兩套帳', angle: '報價單寫一套,師傅做到另一套', summary: '變更沒留下,結案才發現這案在賠。' },
      { theme: '現場回報停在群組', angle: '照片在 LINE,進度在頭裡', summary: '業主問做到哪,內勤要翻半天聊天紀錄。' },
      { theme: '月底請款對不到班', angle: '做完的工,請款時少一截', summary: '打卡、回報、簽名沒放在同一處,帳就是對不攏。' },
      { theme: '調度還在看誰有空', angle: '一通奪命 call,整組人要重排', summary: '臨時改案沒有班表,空班和趕工一起出現。' },
    ];
    const themeIsGame = brand.slug === 'taskgo'
      && /匠城|出任務|jiangcheng/i.test(`${theme.theme} ${theme.angle} ${theme.summary}`);
    const fresh = taskgoFallbackThemes.find((item) => !usedThemes.includes(item.theme));
    const themeForToday = themeIsGame
      ? (fresh ?? taskgoFallbackThemes[Math.floor(Date.now() / 86_400_000) % taskgoFallbackThemes.length])
      : theme;

    const themeKey = `${new Date().toISOString().slice(0, 10)}-${brand.slug}-${brand.theme_count + 1}`;
    await generateDailyThemePlatforms(env, brand, slotAt, platforms, {
      theme: themeForToday.theme, angle: themeForToday.angle, summary: themeForToday.summary, themeKey,
    }, source, mediaKind);
    console.log(`[themes] ${brand.slug} 今日主題 #${brand.theme_count + 1}:${themeForToday.theme}`);
    return true;
  } catch (e) {
    console.error(`[themes] 品牌 ${brand.slug} 主題生成失敗`, e);
    return false;
  }
}

// ============================================================================
// 主流程 2e:Go 生態系跨品牌導流貼文(Homigo 房東 TA 看見 TaskGo 修繕/Washgo 洗衣等)
//   - 每週固定 2 檔(週三/週日 台灣 20:00),三品牌輪流:每次挑「近 7 天內做過生態系導流
//     貼文次數最少」的品牌,確保三品牌長期均勻輪替,而不是每次都同一個品牌
//   - 內容素材只能來自 Go 生態系 Collaboration Brief(見 prompts.ts 的
//     buildCollaborationContext),不得跨讀對方完整 Brand Knowledge(Principle 3)
//   - 平台與角度依品牌各自設定(ECOSYSTEM_ANGLES),沿用該品牌自己的 FB/IG/Threads 帳號發文,
//     不需要另外的社群帳號;狀態一律先 pending_review,除非帳號已開 auto_publish
// ============================================================================
const ECOSYSTEM_CROSS_PROMO_SOURCE = 'ecosystem_cross_promo';
const ECOSYSTEM_CROSS_PROMO_WEEKLY_TARGET = 1; // 每品牌每週目標 1 篇(輪流機制的判斷基準)

interface EcosystemAngle {
  platform: SocialPlatform;
  instruction: string;
}

// 各品牌對外提及其他品牌時的貼文角度指示;實際可引用的事實仍受 collaborationContext 限制
const ECOSYSTEM_ANGLES: Record<string, EcosystemAngle[]> = {
  homigo: [
    {
      platform: 'facebook',
      instruction: '這篇要對「房東」與「包租代管業者」這兩個目標受眾寫:房客報修不用再自己找工班,' +
        '直接串接 TaskGo 認證師傅完成派工與施工,全程留痕。用房東真實會遇到的深夜報修場景開頭。',
    },
    {
      platform: 'threads',
      instruction: '這篇要提到:透過 Homigo 管理房子的房東,也可以把 Washgo 洗衣收送服務一起接給房客,' +
        '當作租屋加值福利(不用租客自己找洗衣店)。用短文、口語的方式帶出,不要寫成正式公告。',
    },
  ],
  taskgo: [
    {
      platform: 'threads',
      instruction: '這篇從工班/師傅的角度寫:最近接到不少透過 Homigo 房東/包租代管業者串接進來的修繕案,' +
        '案源比以前穩定。用工地日常的口吻帶出,不要寫成業配文。',
    },
    {
      platform: 'facebook',
      instruction: '這篇寫給工程行老闆看:透過 Homigo 生態系接到的房東案源,如何讓派工排程更穩定、' +
        '減少空班,用具體場景帶出,結尾不用強力促銷。',
    },
  ],
  washgo: [
    {
      platform: 'facebook',
      instruction: '這篇寫給洗衣店主/連鎖業者:加入 Washgo 平台後,可以接到 Homigo 包租代管的床單布巾案源,' +
        '訂單、調撥、司機都在同一套系統。用業者會懂的場景開頭,不要寫成房客或媽媽送洗文。' +
        'CTA 一律導向匠管 Service@inforcraft.com.tw 或電話 0972-395-117。',
    },
    {
      platform: 'threads',
      instruction: '這篇提一下:透過 Homigo 管理房子的租屋族,也可以用 Washgo 到府收送洗衣服務,' +
        '或者 GoCoin 跨品牌點數可以在 Washgo 折抵。用短文、輕鬆口吻帶出,60-120 字內。',
    },
  ],
};

async function generateEcosystemCrossPromo(env: Env, slotAt: Date): Promise<void> {
  const sql = getSql(env);
  // 挑近 7 天內做過生態系導流貼文次數最少的品牌(確保三品牌均勻輪替)
  const brands = await sql`
    SELECT b.id, b.slug, b.name,
      (SELECT count(*)::int FROM contents c
        WHERE c.brand_id = b.id AND c.generation_prompt_meta->>'source' = ${ECOSYSTEM_CROSS_PROMO_SOURCE}
          AND c.created_at > now() - interval '7 days') AS recent_count
    FROM brands b
    WHERE b.is_active = true AND b.slug IN ('taskgo', 'washgo')
    ORDER BY recent_count ASC, b.slug ASC
    LIMIT 1
  `;
  if (!brands.length) return;
  const brand = brands[0] as { id: string; slug: string; name: string; recent_count: number };
  if (brand.recent_count >= ECOSYSTEM_CROSS_PROMO_WEEKLY_TARGET) {
    console.log(`[ecosystem] 本輪最少的品牌 ${brand.slug} 這週已輪過,先不生成`);
    return;
  }

  const angles = ECOSYSTEM_ANGLES[brand.slug];
  if (!angles?.length) return;
  const angle = angles[Math.floor(Math.random() * angles.length)];

  try {
    const collabId = await findEcosystemCollaborationId(env, brand.slug);
    if (!collabId) {
      console.error(`[ecosystem] 找不到 ${brand.slug} 所屬的 Go 生態系 Collaboration(請先執行 008 migration)`);
      return;
    }
    const collaborationContext = await buildCollaborationContext(env, collabId);
    if (!collaborationContext) {
      console.error('[ecosystem] Go 生態系 Collaboration 尚無 Brief 版本');
      return;
    }

    const brandCtx = await buildBrandContext(env, brand.id);
    const agentId = await findBrandAgent(env, brand.id);

    const ecoLane = angle.platform === 'threads' ? 'b2c' as const : 'b2b' as const;
    const result = await generatePlatformPost(env, {
      brandCtx,
      platform: angle.platform,
      topic: 'Go 生態系跨品牌導流內容',
      extraInstruction: angle.instruction,
      collaborationContext,
      audienceLane: ecoLane,
    });

    const account = angle.platform === 'threads'
      ? await getThreadsAccount(env, brand.id)
      : await getMetaAccount(env, brand.id, angle.platform as 'facebook' | 'instagram');
    const willAutoPublish = !!account?.autoPublish;

    const { contentId, versionId } = await saveGeneratedContent(env, {
      brandCtx, platform: angle.platform, result,
      generatedByAgentId: agentId,
      status: willAutoPublish ? 'scheduled' : 'pending_review',
      promptMeta: {
        source: ECOSYSTEM_CROSS_PROMO_SOURCE, collaborationId: collabId, slotAt: slotAt.toISOString(),
        audienceLane: ecoLane, audienceName: result.audienceName,
      },
    });

    if (willAutoPublish) {
      await sql`
        INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
        VALUES (${contentId}::uuid, ${versionId}::uuid, ${angle.platform}, 'scheduled', ${slotAt.toISOString()}::timestamptz)
      `;
    }

    await logActivity(env, {
      brandId: brand.id,
      collaborationId: collabId,
      actorType: 'ai_agent',
      actorAgentId: agentId,
      action: 'content.generated',
      entityType: 'content',
      entityId: contentId,
      afterState: { platform: angle.platform, source: ECOSYSTEM_CROSS_PROMO_SOURCE, scheduled: willAutoPublish, slotAt: slotAt.toISOString() },
    });
    console.log(`[ecosystem] ${brand.slug}/${angle.platform} 已排定生態系導流貼文 ${slotAt.toISOString()}(${willAutoPublish ? '自動' : '待審核'})`);
  } catch (e) {
    console.error(`[ecosystem] 品牌 ${brand.slug} 生成失敗`, e);
  }
}

// ============================================================================
// 主流程 2f:Go 生態系 X(Twitter) 帳號 — 英文獨立人格,主打國際 PropTech/SaaS 圈
//   - 每天固定 2 檔(台灣時間 09:00 / 21:00),角度輪替(單推觀點/Thread敘事/操盤手視角/
//     單品牌聚焦 TaskGo·Homigo·Washgo),排除最近 3 篇用過的角度,讓生態系整體與單品牌介紹交替出現
//   - 素材只能來自 Go 生態系 Collaboration Brief(collaborationContext),不吃任何單一品牌
//     的 BrandContext(Principle 2/3);掛名 Agent 是 brand_id=NULL 的「Go Ecosystem AI」
//   - 沿用生成/發布分離的既有模式:這裡只生成 + 存 scheduled 排程,真正發布交給 publishDueJobs
// ============================================================================
const ECOSYSTEM_X_SOURCE = 'ecosystem_x';

async function generateEcosystemXPostSlot(env: Env, slotAt: Date): Promise<void> {
  const sql = getSql(env);
  const collabId = await findEcosystemCollaborationId(env);
  if (!collabId) {
    console.error('[ecosystem-x] 找不到 Go 生態系 Collaboration(請先執行 008/009 migration)');
    return;
  }

  try {
    const collaborationContext = await buildCollaborationContext(env, collabId);
    if (!collaborationContext) {
      console.error('[ecosystem-x] Go 生態系 Collaboration 尚無 Brief 版本');
      return;
    }

    // 避免連續用同一種角度:排除最近 3 篇用過的 angleId
    const recentRows = await sql`
      SELECT generation_prompt_meta->>'angleId' AS angle_id FROM contents
      WHERE collaboration_id = ${collabId}::uuid AND generation_prompt_meta->>'source' = ${ECOSYSTEM_X_SOURCE}
      ORDER BY created_at DESC LIMIT 3
    `;
    const recentAngleIds = (recentRows as { angle_id: string | null }[]).map((r) => r.angle_id).filter((a): a is string => !!a);
    const angle = pickEcosystemXAngle(recentAngleIds);

    const agentId = await findEcosystemAgent(env);
    const spotlightSlug = SPOTLIGHT_SLUG[angle.id];
    const screenshot = spotlightSlug ? await pickBrandScreenshot(env, spotlightSlug).catch(() => null) : null;
    const result = await generateEcosystemXPost(env, {
      angle, collaborationContext,
      screenshotUrl: screenshot?.fileUrl,
      screenshotAssetId: screenshot?.id,
    });

    const account = await getXAccount(env, collabId);
    const willAutoPublish = !!account?.autoPublish;

    const { contentId, versionId } = await saveEcosystemXContent(env, {
      collaborationId: collabId,
      result,
      generatedByAgentId: agentId,
      status: willAutoPublish ? 'scheduled' : 'pending_review',
    });

    if (willAutoPublish) {
      await sql`
        INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
        VALUES (${contentId}::uuid, ${versionId}::uuid, 'x', 'scheduled', ${slotAt.toISOString()}::timestamptz)
      `;
    }

    await logActivity(env, {
      collaborationId: collabId,
      actorType: 'ai_agent',
      actorAgentId: agentId,
      action: 'content.generated',
      entityType: 'content',
      entityId: contentId,
      afterState: { platform: 'x', source: ECOSYSTEM_X_SOURCE, angle: angle.id, format: result.post.format, scheduled: willAutoPublish, slotAt: slotAt.toISOString() },
    });
    console.log(`[ecosystem-x] 已排定 ${angle.label}(${result.post.format}, ${result.post.tweets.length} 則),${slotAt.toISOString()}(${willAutoPublish ? '自動' : '待審核'})`);
  } catch (e) {
    console.error('[ecosystem-x] 生成失敗', e);
  }
}

// ============================================================================
// 主流程 4b:Go 生態系 X 帳號 token 自動續期
//   X OAuth2 access token 僅 2 小時效期,遠比 Threads 的 60 天短,因此用「快到期就續期」的
//   輕量檢查(SQL WHERE 已篩選,大部分 tick 都是 no-op),掛在每個 30 分鐘 tick 上而非每天一次
// ============================================================================
async function refreshXTokens(env: Env): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT collaboration_id FROM brand_social_accounts
    WHERE platform = 'x' AND collaboration_id IS NOT NULL
      AND access_token_enc IS NOT NULL AND refresh_token_enc IS NOT NULL
      AND (token_expires_at IS NULL OR token_expires_at < now() + interval '20 minutes')
  `;
  for (const row of rows as { collaboration_id: string }[]) {
    try {
      const account = await getXAccount(env, row.collaboration_id);
      if (!account) continue;
      await refreshXToken(env, account);
      console.log(`[x-token-refresh] collaboration=${row.collaboration_id} 已續期`);
    } catch (e) {
      console.error(`[x-token-refresh] collaboration=${row.collaboration_id} 續期失敗`, e);
    }
  }
}

// ============================================================================
// 生成與發布拆開後的統一調度:
//   - 固定時段(台灣時間):Threads 品牌相關 00/06/12/18、Threads 生活哏文 09/21、FB+IG 每日主題 19
//   - 生成階段:每個時段提前 1 小時,在對應的整點 tick 生成 Threads 待審稿(工作台批准後才建 job)
//     (例如 06:00 檔在 05:00 的 tick 生成)。auto_publish 開著時,到期還沒人審會當安全網自動發出。
//   - 發布階段:每個 tick 都檢查有沒有到期的 scheduled 排程,到了時間才真正呼叫平台 API 發布
//     (由 publishDueJobs 負責;因為排程時段本身就避開凌晨 2-6 點,不需要額外的靜默判斷)
//   - Threads 熱門貼文回覆輪:凌晨 2-6 點靜默(避免被平台判定為機器人),其餘偶數小時的半點 tick 跑一次
// ============================================================================
const DAILY_THEME_HOUR_TW = 19;                     // FB/IG 每日主題
const ECOSYSTEM_CROSS_PROMO_HOUR_TW = 20;           // Go 生態系跨品牌導流(僅週三、週日)
const ECOSYSTEM_CROSS_PROMO_DAYS_TW = [0, 3];       // 0=週日, 3=週三(以台灣時區換算後的星期)
const ECOSYSTEM_X_HOURS_TW = [9, 21];                // Go 生態系 X 帳號:每天 2 篇(台灣 09:00 / 21:00,對應美東晚間/早晨)
const GENERATION_LEAD_HOURS = 1;                    // 生成提前量:每個時段提前 1 小時生成

/** 計算「台灣時區」星期幾(0=週日),用於 ECOSYSTEM_CROSS_PROMO_DAYS_TW 的判斷 */
function weekdayTW(date: Date): number {
  const twMs = date.getTime() + 8 * 60 * 60 * 1000;
  return new Date(twMs).getUTCDay();
}

/** 計算「台灣時間 hourTW 點」下一次發生的時間點(已經過去就排到明天) */
function slotDateFor(hourTW: number): Date {
  const nowMs = Date.now();
  const twOffsetMs = 8 * 60 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;
  const twMidnightMs = Math.floor((nowMs + twOffsetMs) / dayMs) * dayMs;
  let slotUtcMs = twMidnightMs + hourTW * 60 * 60 * 1000 - twOffsetMs;
  if (slotUtcMs <= nowMs) slotUtcMs += dayMs;
  return new Date(slotUtcMs);
}

async function handleBrandJob(env: Env, job: BrandJobMessage): Promise<void> {
  if (
    (job.kind === 'generate_threads'
      || job.kind === 'generate_offtopic'
      || job.kind === 'generate_game'
      || job.kind === 'generate_theme'
      || job.kind === 'generate_short')
    && !isScheduledBrand(job.slug)
  ) return;
  switch (job.kind) {
    case 'generate_threads':
      await generateThreadsSlot(env, new Date(job.slotAt), {
        slugs: [job.slug], ignoreInterval: true, onlyMissing: true,
        slotKind: job.slotKind && isThreadsSlotKind(job.slotKind) ? job.slotKind : undefined,
      });
      return;
    case 'generate_offtopic':
      await generateThreadsOfftopicSlot(env, new Date(job.slotAt), {
        slugs: [job.slug], onlyMissing: true,
        slotKind: job.slotKind && isThreadsSlotKind(job.slotKind) ? job.slotKind : undefined,
      });
      return;
    case 'generate_game':
      await generateThreadsGameSlot(env, new Date(job.slotAt), {
        slugs: [job.slug], onlyMissing: true,
      });
      return;
    case 'generate_theme': {
      let brandId = job.brandId;
      let name = job.name;
      if (!brandId) {
        const sql = getSql(env);
        const rows = await sql`SELECT id, name FROM brands WHERE slug = ${job.slug} AND is_active = true LIMIT 1`;
        if (!rows.length) return;
        brandId = (rows[0] as { id: string }).id;
        name = (rows[0] as { name: string }).name;
      }
      const slotAt = new Date(job.slotAt);
      const hour = hourTWFromIso(slotAt.toISOString());
      const slots = (await listAllPostingSlots(env, { enabledOnly: true }))
        .filter((s) => s.brandId === brandId && s.hourTw === hour && (s.platform === 'facebook' || s.platform === 'instagram'));
      const platforms = (job.platforms?.length ? job.platforms : ['facebook', 'instagram']) as Array<'facebook' | 'instagram'>;
      for (const platform of platforms) {
        const slot = slots.find((s) => s.platform === platform);
        const source = (slot?.slotKind?.startsWith('source_') ? slot.slotKind : 'source_news') as PostingSlotKind;
        await generateDailyThemeForBrand(env, {
          id: brandId, slug: job.slug, name, theme_count: 0,
        }, slotAt, [platform], source, slot?.mediaKind ?? 'image');
      }
      return;
    }
    case 'generate_short':
      await generateSystemShortSlot(env, { slug: job.slug, platform: job.platform, slotAt: new Date(job.slotAt) });
      return;
    case 'catchup_brand': {
      const threadsFilled = await catchupMissingThreadsSlots(env, [job.slug], 1);
      const shortFilled = !threadsFilled
        && await catchupSystemShortSlot(env, job.slug, GENERATION_LEAD_HOURS).catch((e) => {
          console.error(`[shorts] ${job.slug} 補短影片檔失敗`, e);
          return false;
        });
      if (!threadsFilled && !shortFilled) {
        await fillMissingDailyThemePlatforms(env, [job.slug], {
          maxPlatforms: 1, onlyAutoPublish: true,
        });
      }
      return;
    }
    case 'reply_round':
      await processBrandReplyRound(env, {
        brandId: job.brandId, brandSlug: job.slug, brandName: job.name, mode: 'cron',
      });
      return;
    case 'publish':
      await publishDueJobs(env);
      return;
  }
}

async function runBrandJobs(env: Env, jobs: BrandJobMessage[]): Promise<void> {
  if (!jobs.length) return;
  const queued = await enqueueBrandJobs(env, jobs);
  if (queued) return;
  for (const job of jobs) {
    try {
      await handleBrandJob(env, job);
    } catch (e) {
      console.error(`[brand-jobs] ${job.kind} 失敗`, e);
    }
  }
}

async function halfHourlyDispatch(env: Env): Promise<void> {
  const twHour = (new Date().getUTCHours() + 8) % 24;
  const minute = new Date().getUTCMinutes();
  const isTopOfHour = minute < 15 || minute >= 45;
  const configured = (await listAllPostingSlots(env, { enabledOnly: true })).filter((s) => isScheduledBrand(s.brandSlug));
  const themeHours = new Set(configured.filter((s) => s.slotKind === 'daily_theme').map((s) => s.hourTw));
  if (!themeHours.size) themeHours.add(DAILY_THEME_HOUR_TW);
  const jobs: BrandJobMessage[] = [];

  // 生成階段:提前 1 小時,每個品牌各 enqueue 一則,避免單 tick 串行產圖逾時
  if (isTopOfHour) {
    const genHour = (twHour + GENERATION_LEAD_HOURS) % 24;
    const slotAt = slotDateFor(genHour);
    const due = configured.filter((s) => s.hourTw === genHour);
    const needHourly = due.some((s) => isHourlyFamily(s.slotKind)) || (!configured.length && THREADS_POST_HOURS_TW.includes(genHour));
    const needOfftopic = due.some((s) => isOfftopicFamily(s.slotKind)) || (!configured.length && THREADS_OFFTOPIC_HOURS_TW.includes(genHour));
    const needGame = due.some((s) => s.slotKind === 'threads_game') || (!configured.length && genHour === 10);
    const needTheme = due.some((s) => s.slotKind === 'daily_theme' || s.slotKind.startsWith('source_')) || (!configured.length && genHour === DAILY_THEME_HOUR_TW);
    const autoSlugs = due.length ? [...new Set(due.map((s) => s.brandSlug))] : await listAutoPostSlugs(env);

    if (needHourly) {
      const slugs = due.filter((s) => isHourlyFamily(s.slotKind)).map((s) => s.brandSlug);
      for (const slug of (slugs.length ? [...new Set(slugs)] : autoSlugs)) {
        const slot = due.find((s) => s.brandSlug === slug && isHourlyFamily(s.slotKind));
        jobs.push({ kind: 'generate_threads', slug, slotAt: slotAt.toISOString(), slotKind: slot?.slotKind });
      }
    }
    if (needOfftopic) {
      const slugs = due.filter((s) => isOfftopicFamily(s.slotKind)).map((s) => s.brandSlug);
      for (const slug of (slugs.length ? [...new Set(slugs)] : autoSlugs)) {
        const slot = due.find((s) => s.brandSlug === slug && isOfftopicFamily(s.slotKind));
        jobs.push({ kind: 'generate_offtopic', slug, slotAt: slotAt.toISOString(), slotKind: slot?.slotKind });
      }
    }
    if (needGame) {
      const slugs = due.filter((s) => s.slotKind === 'threads_game').map((s) => s.brandSlug);
      for (const slug of (slugs.length ? [...new Set(slugs)] : autoSlugs)) {
        jobs.push({ kind: 'generate_game', slug, slotAt: slotAt.toISOString() });
      }
    }
    if (needTheme) {
      const themeDue = due.filter((s) => (s.slotKind === 'daily_theme' || s.slotKind.startsWith('source_')) && (s.platform === 'facebook' || s.platform === 'instagram'));
      const byBrand = new Map<string, { brandId: string; slug: string; platforms: Array<'facebook' | 'instagram'> }>();
      for (const slot of themeDue) {
        const cur = byBrand.get(slot.brandId) ?? { brandId: slot.brandId, slug: slot.brandSlug, platforms: [] };
        if (slot.platform === 'facebook' || slot.platform === 'instagram') {
          if (!cur.platforms.includes(slot.platform)) cur.platforms.push(slot.platform);
        }
        byBrand.set(slot.brandId, cur);
      }
      if (!byBrand.size) {
        for (const slug of autoSlugs) {
          jobs.push({
            kind: 'generate_theme', brandId: '', slug, name: slug,
            slotAt: slotAt.toISOString(), platforms: ['facebook', 'instagram'],
          });
        }
      } else {
        for (const row of byBrand.values()) {
          jobs.push({
            kind: 'generate_theme', brandId: row.brandId, slug: row.slug, name: row.slug,
            slotAt: slotAt.toISOString(), platforms: row.platforms,
          });
        }
      }
    }
    const shortDue = SYSTEM_SHORT_SLOTS.filter((s) => s.hourTw === genHour);
    if (shortDue.length && isSystemShortDay(slotAt)) {
      const shortSlugs = (await listAutoPostSlugs(env)).filter(hasSystemShorts);
      for (const slug of shortSlugs) {
        for (const slot of shortDue) {
          jobs.push({ kind: 'generate_short', slug, platform: slot.platform, slotAt: slotAt.toISOString() });
        }
      }
    }
    if (genHour === ECOSYSTEM_CROSS_PROMO_HOUR_TW && ECOSYSTEM_CROSS_PROMO_DAYS_TW.includes(weekdayTW(slotAt))) {
      await generateEcosystemCrossPromo(env, slotAt);
    }
    if (ECOSYSTEM_X_HOURS_TW.includes(genHour)) {
      await generateEcosystemXPostSlot(env, slotAt);
    }
  }

  await recoverStuckPublishingJobs(env);
  await ensureAutoPublishJobs(env);
  const heavyThemeTick = isTopOfHour && themeHours.has((twHour + GENERATION_LEAD_HOURS) % 24);
  if (!heavyThemeTick) {
    try {
      const autoSlugs = await listAutoPostSlugs(env);
      for (const slug of autoSlugs) jobs.push({ kind: 'catchup_brand', slug });
    } catch (e) {
      console.error('[catchup] 列品牌失敗,仍繼續發布到期排程', e);
    }
  }

  try {
    await ensureMusePatrolSchema(env);
    await dispatchDueMusePatrols(env);
  } catch (e) {
    console.error('[patrol] Muse 海巡派單失敗', e);
  }

  try {
    await dispatchPendingReviews(env);
  } catch (e) {
    console.error('[review] 待審派單失敗', e);
  }

  if (!(twHour >= 2 && twHour < 6) && !isTopOfHour) {
    const sql = getSql(env);
    await ensureMusePatrolSchema(env);
    const brands = await sql`
      SELECT b.id, b.slug, b.name
      FROM brands b
      WHERE b.is_active = true
        AND b.slug = ANY(${autoPostSlugs()}::text[])
        AND NOT EXISTS (
          SELECT 1 FROM brand_agent_connectors c
          WHERE c.brand_id = b.id
            AND c.agent = CASE WHEN b.executor_agent = 'muse' THEN 'muse' ELSE 'grokbot' END
            AND c.enabled AND NOT c.paused AND c.can_patrol
        )
      ORDER BY b.slug
    `;
    for (const brand of brands as { id: string; slug: string; name: string }[]) {
      jobs.push({ kind: 'reply_round', brandId: brand.id, slug: brand.slug, name: brand.name });
    }
  }

  await refreshXTokens(env);
  await requeueRecentFailedThreads(env);
  await promoteDueThreadsSafetyNet(env);
  jobs.push({ kind: 'publish' });
  await notifyPendingReviewDigest(env);
  await runBrandJobs(env, jobs);
}

// ============================================================================
// 統一發布 Worker:讀取 publishing_jobs 依 scheduled_at 執行(補上 docs/09-api-roadmap.md 早就規劃的缺口)
//   - 每個 tick 都跑一次,查詢已到期(scheduled_at <= now)且還是 scheduled 狀態的排程
//   - 依平台呼叫對應的 Graph API / Threads API,成功寫回 published_at + external_post_id、
//     失敗則標記 failed 並把錯誤訊息記到 publishing_logs(行程表會顯示這個原因)
// ============================================================================
/** 近期失敗的 Threads 先確認沒有發出，才重排。已有外部貼文編號的改待對帳。 */
async function requeueRecentFailedThreads(env: Env): Promise<void> {
  const sql = getSql(env);
  try {
    const rows = await sql`
      SELECT pj.id, pj.external_post_id FROM publishing_jobs pj
      WHERE pj.platform = 'threads' AND pj.status = 'failed'
        AND pj.updated_at > now() - interval '48 hours'
        AND (
          SELECT count(*) FROM publishing_logs
          WHERE publishing_job_id = pj.id AND event = 'retried'
        ) < 3
        AND NOT EXISTS (
          SELECT 1 FROM publishing_logs lg
          WHERE lg.publishing_job_id = pj.id AND lg.event = 'failed'
            AND lg.detail ILIKE '%API access blocked%'
        )
      ORDER BY pj.scheduled_at ASC
      LIMIT 1
    `;
    for (const row of rows as { id: string; external_post_id: string | null }[]) {
      if (row.external_post_id) {
        await sql`
          UPDATE publishing_jobs SET status = 'pending_reconcile', updated_at = now()
          WHERE id = ${row.id}::uuid
        `;
        await sql`
          INSERT INTO publishing_logs (publishing_job_id, event, detail)
          VALUES (${row.id}::uuid, 'failed', 'Threads 失敗但已有貼文編號，改待對帳，不自動重發')
        `;
        continue;
      }
      await sql`
        UPDATE publishing_jobs SET status = 'scheduled', scheduled_at = now(), updated_at = now()
        WHERE id = ${row.id}::uuid
      `;
      await sql`
        INSERT INTO publishing_logs (publishing_job_id, event, detail)
        VALUES (${row.id}::uuid, 'retried', '系統自動重試近期 Threads 失敗排程')
      `;
      console.log(`[publish] 已重排失敗 Threads job ${row.id}`);
    }
  } catch (e) {
    console.error('[publish] 重排失敗 Threads 排程時出錯', e);
  }
}

async function imageForPublish(
  env: Env,
  versionId: string,
  fileUrl: string | null,
  brandSlug: string | null,
): Promise<string | null> {
  const resolved = await resolvePublishableMedia(env, fileUrl, brandSlug ?? 'shared');
  if (resolved.rehosted && resolved.storedPath && fileUrl) {
    const sql = getSql(env);
    await sql`
      UPDATE content_assets SET file_url = ${resolved.storedPath}
      WHERE content_version_id = ${versionId}::uuid AND asset_type = 'image' AND file_url = ${fileUrl}
    `;
  }
  return resolved.publicUrl;
}

function threadsReplyBody(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const reply = (meta as { replyBody?: unknown }).replyBody;
  return typeof reply === 'string' && reply.trim() ? reply.trim() : undefined;
}

function threadsTopicTag(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const tag = (meta as { topicTag?: unknown }).topicTag;
  return typeof tag === 'string' && tag.trim() ? tag.trim() : undefined;
}

/** 把素材庫與待發貼文裡的 data URI 轉成 R2 公開路徑，避免 Graph API 9004 / 324。 */
async function rehostBrokenMedia(env: Env): Promise<void> {
  try {
    const sql = getSql(env);
    const rows = await sql`
      SELECT file_url FROM brand_assets
      WHERE file_url LIKE 'data:image%' OR file_url LIKE '%/data:image%'
      UNION
      SELECT file_url FROM content_assets
      WHERE file_url LIKE 'data:image%' OR file_url LIKE '%/data:image%'
      LIMIT 5
    `;
    for (const row of rows as { file_url: string }[]) {
      const resolved = await resolvePublishableMedia(env, row.file_url, 'library');
      if (!resolved.rehosted || !resolved.storedPath) continue;
      await sql`UPDATE brand_assets SET file_url = ${resolved.storedPath} WHERE file_url = ${row.file_url}`;
      await sql`UPDATE content_assets SET file_url = ${resolved.storedPath} WHERE file_url = ${row.file_url}`;
      console.log(`[publish] 內嵌圖片已改存 ${resolved.storedPath}`);
    }
  } catch (e) {
    console.error('[publish] 內嵌圖片轉存失敗', e);
  }
}

async function publishDueJobs(env: Env): Promise<void> {
  try {
    const { routeGoJobsToBuffer } = await import('../../../functions/_shared/publish-channel');
    const moved = await routeGoJobsToBuffer(env);
    if (moved) console.log(`[buffer] ${moved} 篇排程轉由 Buffer 發布`);
  } catch (e) {
    console.error('[buffer] 排程轉送失敗', e);
  }
  try {
    const { refillBufferQueue } = await import('../../../functions/_shared/buffer-publish');
    const pushed = await refillBufferQueue(env);
    if (pushed) console.log(`[buffer] 補送 ${pushed} 則排程`);
  } catch (e) {
    console.error('[buffer] 補位失敗', e);
  }
  await rehostBrokenMedia(env);
  try {
    const routed = await routePublishingJobs(env);
    if (routed.assigned || routed.fallback) {
      console.log(`[publish] 分派給外部 Agent ${routed.assigned} 篇，逾時退回 GO 直發 ${routed.fallback} 篇`);
    }
  } catch (e) {
    console.error('[publish] Agent 分流失敗，照常由 GO 直發', e);
  }
  const sql = getSql(env);
  const rows = await sql`
    SELECT pj.id AS job_id, pj.content_id, pj.content_version_id, pj.platform,
           to_jsonb(pj)->>'social_account_id' AS social_account_id,
           c.brand_id, c.collaboration_id, b.slug AS brand_slug,
           cv.body, cv.hashtags,
           c.generation_prompt_meta,
           a.file_url AS image_url,
           v.file_url AS video_url,
           v.metadata AS video_meta
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    LEFT JOIN brands b ON b.id = c.brand_id
    LEFT JOIN content_versions cv ON cv.id = pj.content_version_id
    LEFT JOIN LATERAL (
      SELECT file_url FROM content_assets WHERE content_version_id = cv.id AND asset_type = 'image' LIMIT 1
    ) a ON true
    LEFT JOIN LATERAL (
      SELECT file_url, metadata FROM content_assets WHERE content_version_id = cv.id AND asset_type = 'video' LIMIT 1
    ) v ON true
    WHERE pj.status = 'scheduled' AND pj.scheduled_at <= now()
      AND coalesce(to_jsonb(pj)->>'provider', 'go_direct') = 'go_direct'
      AND NOT (
        coalesce(b.publish_channel, 'go') = 'buffer'
        AND pj.platform::text IN ('facebook', 'instagram', 'threads')
      )
    ORDER BY pj.scheduled_at ASC
    LIMIT 10
  `;
  if (!rows.length) return;

  for (const row of rows as {
    job_id: string; content_id: string; content_version_id: string; platform: SocialPlatform | 'x';
    social_account_id: string | null;
    brand_id: string | null; collaboration_id: string | null; brand_slug: string | null;
    body: string | null; hashtags: string[] | null; generation_prompt_meta: unknown;
    image_url: string | null; video_url: string | null; video_meta: unknown;
  }[]) {
    const label = row.brand_slug ?? 'go-ecosystem';
    let threadsAccountId: string | null = null;
    try {
      await sql`UPDATE publishing_jobs SET status = 'publishing' WHERE id = ${row.job_id}::uuid`;
      if (!row.body) throw new Error('內容缺少貼文全文(content_versions.body 為空)');

      const gallery = row.platform === 'x' ? null : await loadGallery(env, row.content_version_id, row.platform);
      if (gallery?.problem) throw new Error(gallery.problem);

      let published: { postId: string; permalink: string | null };
      if (row.platform === 'threads' && row.brand_id) {
        const account = await getThreadsAccount(env, row.brand_id, row.social_account_id);
        if (!account) throw new Error('Threads 帳號未連線或憑證失效');
        threadsAccountId = account.accountId;
        published = await publishThreadsPost(account, {
          text: row.body,
          ...(gallery ? { media: gallery.media } : {
            imageUrl: await imageForPublish(env, row.content_version_id, row.image_url, row.brand_slug),
            videoUrl: toPublicMediaUrl(env, row.video_url),
          }),
          replyText: threadsReplyBody(row.generation_prompt_meta),
          topicTag: threadsTopicTag(row.generation_prompt_meta),
        });
      } else if (gallery && row.platform !== 'x' && row.platform !== 'threads' && row.brand_id) {
        const account = await getMetaAccount(env, row.brand_id, row.platform);
        if (!account) throw new Error(`${row.platform === 'facebook' ? 'Facebook' : 'Instagram'} 帳號未連線或憑證失效`);
        published = await publishMetaGallery(account, row.platform, composePostMessage(row.body, row.hashtags), gallery.media);
      } else if (row.platform === 'facebook' && row.brand_id) {
        const account = await getMetaAccount(env, row.brand_id, 'facebook');
        if (!account) throw new Error('Facebook 帳號未連線或憑證失效');
        const message = composePostMessage(row.body, row.hashtags);
        const publicVideo = toPublicMediaUrl(env, row.video_url);
        published = publicVideo
          ? await publishFacebookVideo(account, { message, videoUrl: publicVideo })
          : await publishFacebookPost(account, {
            message,
            imageUrl: await imageForPublish(env, row.content_version_id, row.image_url, row.brand_slug),
          });
      } else if (row.platform === 'instagram' && row.brand_id) {
        const account = await getMetaAccount(env, row.brand_id, 'instagram');
        const publicImage = await imageForPublish(env, row.content_version_id, row.image_url, row.brand_slug);
        const publicVideo = toPublicMediaUrl(env, row.video_url);
        if (!account) throw new Error('Instagram 帳號未連線或憑證失效');
        const message = composePostMessage(row.body, row.hashtags);
        if (publicVideo) {
          const coverUrl = toPublicMediaUrl(env, reelCoverSource(row.video_url, row.video_meta));
          published = await publishInstagramReel(account, { caption: message, videoUrl: publicVideo, coverUrl });
        } else if (publicImage) {
          published = await publishInstagramPost(account, { caption: message, imageUrl: publicImage });
        } else {
          throw new Error('Instagram 發文需要配圖或短影音');
        }
      } else if (row.platform === 'x' && row.collaboration_id) {
        const account = await getXAccount(env, row.collaboration_id);
        if (!account) throw new Error('X 帳號未連線或憑證失效');
        // Thread 的多則推文存成同一個 body,用 "\n---\n" 分隔(見 saveEcosystemXContent)
        const tweets = row.body.split('\n---\n').map((t) => t.trim()).filter(Boolean);
        const publicImage = await imageForPublish(env, row.content_version_id, row.image_url, row.brand_slug);
        const firstTweet = tweets.length > 1
          ? (await publishTweetThread(account, tweets, publicImage))[0]
          : await publishTweet(account, { text: tweets[0] ?? row.body, imageUrl: publicImage });
        published = { postId: firstTweet.tweetId, permalink: firstTweet.permalink };
      } else {
        throw new Error(`不支援自動發布的平台或缺少對應的帳號範圍:${row.platform}`);
      }

      await sql`
        UPDATE publishing_jobs SET status = 'published', published_at = now(),
          external_post_id = ${published.postId}
        WHERE id = ${row.job_id}::uuid
      `;
      if (threadsAccountId && !row.social_account_id) {
        try {
          await sql`UPDATE publishing_jobs SET social_account_id = ${threadsAccountId}::uuid WHERE id = ${row.job_id}::uuid`;
        } catch { /* 057 migration 前沒有這個欄位 */ }
      }
      await sql`UPDATE contents SET status = 'published', updated_at = now() WHERE id = ${row.content_id}::uuid`;
      await sql`
        INSERT INTO publishing_logs (publishing_job_id, event, detail)
        VALUES (${row.job_id}::uuid, 'published', ${published.permalink ?? published.postId})
      `;
      console.log(`[publish] ${label}/${row.platform} 已發布:${published.permalink ?? published.postId}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (isThreadsSafetyBlocked(e)) {
        await sql`UPDATE publishing_jobs SET status = 'cancelled' WHERE id = ${row.job_id}::uuid`;
        await sql`
          INSERT INTO publishing_logs (publishing_job_id, event, detail)
          VALUES (${row.job_id}::uuid, 'blocked', ${msg.slice(0, 500)})
        `;
        console.log(`[publish] ${label}/${row.platform} ${msg}`);
        continue;
      }
      await sql`UPDATE publishing_jobs SET status = 'failed' WHERE id = ${row.job_id}::uuid`;
      await sql`
        INSERT INTO publishing_logs (publishing_job_id, event, detail)
        VALUES (${row.job_id}::uuid, 'failed', ${msg.slice(0, 500)})
      `;
      if (row.platform === 'threads' && row.brand_id && isThreadsAccessBlocked(msg)) {
        if (threadsAccountId) {
          await sql`
            UPDATE brand_social_accounts
            SET status = 'error', notes = ${THREADS_ACCESS_BLOCKED_NOTE}, updated_at = now()
            WHERE id = ${threadsAccountId}::uuid
          `;
        } else {
          await sql`
            UPDATE brand_social_accounts
            SET status = 'error', notes = ${THREADS_ACCESS_BLOCKED_NOTE}, updated_at = now()
            WHERE brand_id = ${row.brand_id}::uuid AND platform = 'threads'
          `;
        }
        console.error(`[publish] ${label} Threads API access blocked,已暫停自動發文`);
        await notePublisherBlocked(env, `${label} Threads 權杖失效，先停發`);
      }
      if ((row.platform === 'facebook' || row.platform === 'instagram') && row.brand_id && isMetaTokenInvalid(msg)) {
        const note = metaTokenInvalidNoteFromMessage(msg);
        await sql`
          UPDATE brand_social_accounts
          SET status = 'error', notes = ${note}, updated_at = now()
          WHERE brand_id = ${row.brand_id}::uuid AND platform IN ('facebook', 'instagram')
        `;
        console.error(`[publish] ${label} FB/IG 權杖失效,已暫停自動發文`);
        await notePublisherBlocked(env, `${label} ${row.platform} 權杖失效，先停發`);
      }
      console.error(`[publish] ${label}/${row.platform} 發布失敗`, e);
      await notifyPublishFailed(env, {
        brandId: row.brand_id,
        brandSlug: row.brand_slug,
        platform: row.platform,
        title: row.body?.slice(0, 40) ?? null,
        error: msg,
      });
    }
  }
}

// ============================================================================
// 主流程 4:Threads 長效 token 自動續期
//   Threads 長效 token 效期 60 天,且必須「已存在超過 24 小時」才能續期;
//   續期本身只需帶著現有 token 呼叫 th_refresh_token,不需要 App Secret。
//   策略:token_expires_at 距今 < 10 天,或完全未知(NULL,且已建立超過 24 小時)→ 嘗試續期。
// ============================================================================
async function refreshThreadsTokens(env: Env): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT a.id, a.brand_id, a.access_token_enc, b.slug
    FROM brand_social_accounts a
    JOIN brands b ON b.id = a.brand_id
    WHERE a.platform = 'threads' AND a.access_token_enc IS NOT NULL
      AND (
        a.token_expires_at IS NULL
        OR a.token_expires_at < now() + interval '10 days'
      )
      AND a.updated_at < now() - interval '24 hours'
  `;
  for (const row of rows as { id: string; brand_id: string; access_token_enc: string; slug: string }[]) {
    try {
      const token = await decryptToken(env, row.access_token_enc);
      const res = await threadsFetch(
        { env, accountId: row.id, brandId: row.brand_id, action: 'refresh' },
        `${THREADS_API}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`,
      );
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        console.error(`[token-refresh] ${row.slug} threads 續期失敗 (${res.status}): ${text.slice(0, 200)}`);
        await sql`UPDATE brand_social_accounts SET status = 'error', notes = ${'token 續期失敗,請重新產生長效 token: ' + text.slice(0, 200)}, updated_at = now() WHERE id = ${row.id}::uuid`;
        continue;
      }
      const data = await res.json() as { access_token: string; expires_in: number };
      const enc = await encryptToken(env, data.access_token);
      await sql`
        UPDATE brand_social_accounts
        SET access_token_enc = ${enc}, token_expires_at = now() + (${data.expires_in} || ' seconds')::interval,
            status = 'connected', notes = NULL, updated_at = now()
        WHERE id = ${row.id}::uuid
      `;
      try {
        await sql`UPDATE brand_social_accounts SET last_refreshed_at = now() WHERE id = ${row.id}::uuid`;
      } catch { /* 057 migration 前沒有這個欄位 */ }
      await refreshThreadsAccountScopes(env, row.id, row.brand_id, data.access_token);
      console.log(`[token-refresh] ${row.slug} threads token 已續期,效期 ${(data.expires_in / 86400).toFixed(1)} 天`);
    } catch (e) {
      console.error(`[token-refresh] ${row.slug} 處理失敗`, e);
    }
  }
}

// ============================================================================
// 主流程 3:清理超過 31 天的 R2 生成圖片,控制儲存成長
// ============================================================================
async function cleanupOldMedia(env: Env): Promise<void> {
  try {
    const sql = getSql(env);
    const removed = await sql`
      DELETE FROM social_api_requests WHERE created_at < now() - interval '90 days' RETURNING 1
    `;
    if (removed.length) console.log(`[cleanup] 已刪除 ${removed.length} 筆超過 90 天的 API 請求紀錄`);
  } catch (e) {
    console.warn('[cleanup] 清理 social_api_requests 失敗', e instanceof Error ? e.message : e);
  }
  console.log('[cleanup] 已暫停 31 天自動刪圖，待補上引用檢查後再恢復');
}

export default {
  async queue(batch: MessageBatch<BrandJobMessage>, env: Env): Promise<void> {
    await loadAutomationModes(env);
    for (const msg of batch.messages) {
      try {
        await handleBrandJob(env, msg.body);
        msg.ack();
      } catch (e) {
        console.error(`[brand-jobs] ${msg.body.kind} 失敗`, e);
        msg.retry();
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    await loadAutomationModes(env);
    try {
      const { expirePending } = await import('../../../functions/_shared/pending-flow');
      await expirePending(env);
    } catch (e) {
      console.error('[pending] 清理過期待確認失敗', e);
    }
    switch (controller.cron) {
      case '0 0,6,12,18 * * *':
        ctx.waitUntil(runOfficeStandup(env).catch((e) => console.error('[office] 晨會失敗', e)));
        break;
      case '15 */3 * * *':
        ctx.waitUntil(collectSignals(env));
        ctx.waitUntil(collectPressMentions(env));
        ctx.waitUntil(
          syncPerformanceInsights(env)
            .then(() => analyzeAllBrandPerformance(env))
            .catch((e) => console.error('[insights] 成效回收或歸因失敗', e)),
        );
        break;
      case '45 * * * *':
        ctx.waitUntil(generateSignalDrafts(env));
        break;
      case '*/10 * * * *':
        ctx.waitUntil(
          import('../../../functions/_shared/homigo-product-mcp')
            .then(({ syncHomigoProductDocs }) => syncHomigoProductDocs(env, { force: false }))
            .catch((e) => console.error('[homigo-mcp] 版本核對失敗', e)),
        );
        break;
      case '*/30 * * * *':
        ctx.waitUntil(halfHourlyDispatch(env));
        if (new Date().getUTCMinutes() >= 15 && new Date().getUTCMinutes() < 45) {
          ctx.waitUntil(
            syncRecentPerformanceInsights(env)
              .catch((e) => console.error('[insights] 近期成效回收失敗', e)),
          );
          ctx.waitUntil(
            import('../../../functions/_shared/buffer-publish')
              .then(({ syncBufferMetrics }) => syncBufferMetrics(env))
              .catch((e) => console.error('[buffer] 成效落地失敗', e)),
          );
        }
        break;
      case '30 18 * * *':
        ctx.waitUntil(cleanupOldMedia(env));
        ctx.waitUntil(refreshThreadsTokens(env).catch((e) => console.error('[token-refresh] 整輪失敗', e)));
        // 台灣 02:30。函式內再判斷是否已滿 3 天，輪流發一個品牌的官網長文。
        ctx.waitUntil(runSeoAutoPublish(env).catch((e) => console.error('[seo-auto] 整輪失敗', e)));
        break;
      case '0 23 * * 1,4':
        // 台灣週二、五早上 7 點:生成 Podcast 逐字稿(語音合成由人工在後台觸發,控 ElevenLabs 用量)
        ctx.waitUntil(createPodcastEpisode(env).catch((e) => console.error('[podcast] 生成節目失敗', e)));
        break;
      default:
        ctx.waitUntil(collectSignals(env));
        ctx.waitUntil(collectPressMentions(env));
    }
  },

  // 手動觸發除錯用:GET /?task=collect|drafts|threads|offtopic|replies|themes|catchup|ecosystem|ecosystem-x|publish|cleanup|podcast|refresh-tokens|refresh-x-tokens|insights|learn|office(需帶 secret)
  // threads/offtopic/themes 可帶 &slotAt=ISO時間 指定要排定發布的時段(預設現在,方便測試)
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const task = url.searchParams.get('task');
    const secret = url.searchParams.get('secret');
    if (!secret || secret !== (env.SESSION_SECRET ?? env.ADMIN_PASSWORD)) {
      return new Response('Unauthorized', { status: 401 });
    }
    const slotAt = new Date(url.searchParams.get('slotAt') ?? Date.now());
    const run = async (): Promise<unknown> => {
      if (task === 'collect') return collectSignals(env);
      if (task === 'press') return collectPressMentions(env);
      if (task === 'drafts') return generateSignalDrafts(env);
      if (task === 'threads') return generateThreadsSlot(env, slotAt);
      if (task === 'offtopic') return generateThreadsOfftopicSlot(env, slotAt);
      if (task === 'replies') return threadsReplyRound(env);
      if (task === 'themes') return generateDailyTheme(env, slotAt);
      if (task === 'catchup') return catchupTodayAutoPosts(env);
      if (task === 'ecosystem') return generateEcosystemCrossPromo(env, slotAt);
      if (task === 'ecosystem-x') return generateEcosystemXPostSlot(env, slotAt);
      if (task === 'publish') return publishDueJobs(env);
      if (task === 'cleanup') return cleanupOldMedia(env);
      if (task === 'refresh-tokens') return refreshThreadsTokens(env);
      if (task === 'refresh-x-tokens') return refreshXTokens(env);
      if (task === 'insights') return syncPerformanceInsights(env);
      if (task === 'learn') return analyzeAllBrandPerformance(env);
      if (task === 'podcast') return createPodcastEpisode(env);
      if (task === 'seo') return runSeoAutoPublish(env);
      if (task === 'office') return runOfficeStandup(env);
      if (task === 'homigo-mcp') {
        const { syncHomigoProductDocs } = await import('../../../functions/_shared/homigo-product-mcp');
        return syncHomigoProductDocs(env, { force: true });
      }
      if (task === 'shorts') {
        const slugs = (await listAutoPostSlugs(env)).filter(hasSystemShorts);
        for (const slug of slugs) {
          while (await catchupSystemShortSlot(env, slug, GENERATION_LEAD_HOURS)) { /* 補到今天該有的都有 */ }
        }
        return publishDueJobs(env);
      }
      return null;
    };
    const known = ['collect', 'press', 'drafts', 'threads', 'offtopic', 'replies', 'themes', 'catchup', 'ecosystem', 'ecosystem-x', 'publish', 'cleanup', 'podcast', 'refresh-tokens', 'refresh-x-tokens', 'insights', 'learn', 'seo', 'shorts', 'office', 'homigo-mcp'];
    if (!task || !known.includes(task)) {
      return new Response(`task 必須為 ${known.join(' / ')}`, { status: 400 });
    }
    // catchup / 生成必須等做完:waitUntil 在 HTTP 回應後約 30 秒就會被取消,補檔會做到一半被砍
    const awaitTasks = ['catchup', 'threads', 'offtopic', 'themes', 'publish', 'seo', 'shorts', 'office', 'homigo-mcp'];
    if (awaitTasks.includes(task)) {
      try {
        await run();
        return new Response(JSON.stringify({ ok: true, task, done: true }), { headers: { 'Content-Type': 'application/json' } });
      } catch (e) {
        console.error(`[manual] ${task} 失敗`, e);
        const msg = e instanceof Error ? e.message : String(e);
        return new Response(JSON.stringify({ ok: false, task, error: msg.slice(0, 300) }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    ctx.waitUntil(run().catch((e) => console.error(`[manual] ${task} 失敗`, e)));
    return new Response(JSON.stringify({ ok: true, task, accepted: true }), { headers: { 'Content-Type': 'application/json' } });
  },
};
