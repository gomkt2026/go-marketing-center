import type { ScheduledController, ExecutionContext, MessageBatch } from '@cloudflare/workers-types';
import type { Env } from '../../../functions/_shared/env';
import { enqueueBrandJobs, type BrandJobMessage } from '../../../functions/_shared/brand-jobs';
import { getSql } from '../../../functions/_shared/db';
import { chatCompleteJson } from '../../../functions/_shared/openai';
import type { SocialPlatform } from '../../../functions/_shared/generate';
import { brandsDueForWeeklyPlan, runWeeklyPlan } from '../../../functions/_shared/weekly-plan';
import { goPlanQueue, producePlanItem } from '../../../functions/_shared/plan-produce';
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
import { retryBotNotices } from '../../../functions/_shared/bot-notify';
import { processNoticeAcks } from '../../../functions/_shared/notice-ack';
import { escalateStuckWork } from '../../../functions/_shared/work-escalation';
import {
  dispatchDueApprovedReplies,
  expireOldApprovedReplies,
  expireStuckReplyHandoffs,
  recoverStuckPatrolTasks,
} from '../../../functions/_shared/reply-patrol-jobs';
import { encryptToken, decryptToken } from '../../../functions/_shared/crypto';
import { logActivity } from '../../../functions/_shared/activity';
import { fetchGoogleNews, fetchTaiwanNews } from '../../../functions/_shared/sources';
import { collectSignals, BRAND_SOURCES, findMarketAnalystAgent } from '../../../functions/_shared/market-collect';
import { createPodcastEpisode } from '../../../functions/_shared/podcast';
import { slugifyStoryKey } from '../../../functions/_shared/press';
import { syncPerformanceInsights, syncRecentPerformanceInsights } from '../../../functions/_shared/insights';
import { analyzeAllBrandPerformance } from '../../../functions/_shared/performance-learn';
import { notifyPendingReviewDigest, notifyPublishFailed } from '../../../functions/_shared/line-ops';
import { autoPostSlugs, loadAutomationModes } from '../../../functions/_shared/auto-post-brands';
import { routePublishingJobs } from '../../../functions/_shared/agent-hub';
import { notePublisherBlocked } from '../../../functions/_shared/office-directive';
import { runOfficeStandup } from '../../../functions/_shared/office-standup';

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

/** 已核准、行程時間還沒到，卻沒有發布單的貼文：照原本的時間補上。沒有時間或已經過期的不補，避免突然發出去。 */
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
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz > now()
      AND NOT EXISTS (SELECT 1 FROM publishing_jobs pj WHERE pj.content_id = c.id)
  `;

  let created = 0;
  for (const row of rows as {
    id: string; brand_id: string; slug: string; platform: string;
    slot_at: string; version_id: string; image_url: string | null;
  }[]) {
    if (row.platform === 'instagram' && !row.image_url) {
      console.log(`[catchup] ${row.slug} IG 仍無配圖,略過建單`);
      continue;
    }
    await sql`
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      VALUES (${row.id}::uuid, ${row.version_id}::uuid, ${row.platform}, 'scheduled', ${row.slot_at}::timestamptz)
    `;
    await sql`UPDATE contents SET status = 'scheduled', updated_at = now() WHERE id = ${row.id}::uuid`;
    created += 1;
    console.log(`[catchup] ${row.slug}/${row.platform} 已補發布單`);
  }
  return created;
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
    WHERE b.is_active = true AND b.patrol_enabled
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

/** 內容只從品牌行程產生：每週建議、使用者採用後選「Go 產生」的項目。這裡不再有依時段或新聞自己產稿的工作。 */
async function handleBrandJob(env: Env, job: BrandJobMessage): Promise<void> {
  switch (job.kind) {
    case 'weekly_plan':
      // 失敗會記在行程上，下一輪排程再試，不用佇列重試
      await runWeeklyPlan(env, job.brand, job.weekKey, {}).catch((e) => console.error(`[plan] ${job.brand.slug} 週計畫失敗`, e));
      return;
    case 'produce_plan':
      await producePlanItem(env, job.brandId, job.itemId);
      return;
    case 'reply_round':
      await processBrandReplyRound(env, {
        brandId: job.brandId, brandSlug: job.slug, brandName: job.name, mode: 'cron',
      });
      return;
    case 'publish':
      await publishDueJobs(env);
      return;
    default:
      console.log(`[brand-jobs] 略過已停用的工作 ${(job as { kind: string }).kind}`);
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

/** 每 15 分鐘（低流量期）：發布到期的已核准貼文、產下一週建議、產使用者選「Go 產生」的內容 */
async function planDispatch(env: Env): Promise<void> {
  const jobs: BrandJobMessage[] = [{ kind: 'publish' }];
  try {
    for (const item of await goPlanQueue(env)) jobs.push({ kind: 'produce_plan', brandId: item.brandId, itemId: item.id });
    const weekly = await brandsDueForWeeklyPlan(env);
    for (const brand of weekly.brands) jobs.push({ kind: 'weekly_plan', brand, weekKey: weekly.weekKey });
  } catch (e) {
    console.error('[plan] 讀取行程失敗，仍繼續發布到期貼文', e);
  }
  await runBrandJobs(env, jobs);
  try {
    await dispatchDueApprovedReplies(env);
    await expireOldApprovedReplies(env);
  } catch (e) {
    console.error('[reply-handoff] 48h 自動通知或過期失敗', e);
  }
  try {
    await retryBotNotices(env);
  } catch (e) {
    console.error('[notice] 重送通知失敗', e);
  }
  try {
    await processNoticeAcks(env);
  } catch (e) {
    console.error('[notice] 回條逾時處理失敗', e);
  }
}

/** 每小時：發布前的整理、海巡、審核提醒。凌晨 2 到 6 點不回覆貼文。 */
async function halfHourlyDispatch(env: Env): Promise<void> {
  const twHour = (new Date().getUTCHours() + 8) % 24;
  const minute = new Date().getUTCMinutes();
  const isTopOfHour = minute < 15 || minute >= 45;
  const jobs: BrandJobMessage[] = [];

  await recoverStuckPublishingJobs(env);
  await ensureAutoPublishJobs(env);

  try {
    await ensureMusePatrolSchema(env);
    await dispatchDueMusePatrols(env);
  } catch (e) {
    console.error('[patrol] 海巡專員派單失敗', e);
  }

  try {
    await dispatchPendingReviews(env);
  } catch (e) {
    console.error('[review] 待審派單失敗', e);
  }

  try {
    await recoverStuckPatrolTasks(env);
    await expireStuckReplyHandoffs(env);
  } catch (e) {
    console.error('[patrol] 卡任務或逾時回覆釋放失敗', e);
  }

  if (!(twHour >= 2 && twHour < 6) && !isTopOfHour) {
    const sql = getSql(env);
    await ensureMusePatrolSchema(env);
    const brands = await sql`
      SELECT b.id, b.slug, b.name
      FROM brands b
      WHERE b.is_active = true AND b.patrol_enabled
        AND coalesce(b.patrol_search_driver, 'agent') = 'go'
        AND b.slug = ANY(${autoPostSlugs()}::text[])
      ORDER BY b.slug
    `;
    for (const brand of brands as { id: string; slug: string; name: string }[]) {
      jobs.push({ kind: 'reply_round', brandId: brand.id, slug: brand.slug, name: brand.name });
    }
  }

  await refreshXTokens(env);
  await requeueRecentFailedThreads(env);
  await notifyPendingReviewDigest(env);
  try {
    await escalateStuckWork(env);
  } catch (e) {
    console.error('[escalate] 卡住工作升級失敗', e);
  }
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
      // 兩輪同時跑到同一篇時，只有先搶到的會發
      const claimed = await sql`
        UPDATE publishing_jobs SET status = 'publishing', updated_at = now()
        WHERE id = ${row.job_id}::uuid AND status = 'scheduled' RETURNING id
      `;
      if (!claimed.length) continue;
      if (!row.body) throw new Error('內容缺少貼文全文(content_versions.body 為空)');
      if (row.brand_id && row.platform !== 'x') {
        const { isBrandPlatformPaused } = await import('../../../functions/_shared/platform-pause');
        if (await isBrandPlatformPaused(env, row.brand_id, row.platform)) {
          throw new Error(`${row.platform} 帳號已暫停，無法發送`);
        }
      }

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
          external_post_id = ${published.postId},
          external_url = ${published.permalink}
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
      if (row.brand_id) {
        const { notifyPublishResult, siblingPublishPermalinks } = await import('../../../functions/_shared/bot-notify');
        const grouped = await siblingPublishPermalinks(env, { brandId: row.brand_id, jobId: row.job_id, contentId: row.content_id });
        await notifyPublishResult(env, row.brand_id, {
          id: grouped.entityId, ok: true, kind: 'post', contentType: '文章審核',
          permalink: published.permalink, permalinks: grouped.permalinks, error: null,
        }).catch(() => undefined);
      }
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
      if (row.brand_id) {
        const { notifyPublishResult } = await import('../../../functions/_shared/bot-notify');
        await notifyPublishResult(env, row.brand_id, {
          id: row.job_id, ok: false, kind: 'post', contentType: row.platform, permalink: null, error: msg,
        }).catch(() => undefined);
      }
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
      case '*/15 * * * *':
        ctx.waitUntil(planDispatch(env));
        ctx.waitUntil(
          import('../../../functions/_shared/homigo-product-mcp')
            .then(({ syncHomigoProductDocs }) => syncHomigoProductDocs(env, { force: false }))
            .catch((e) => console.error('[homigo-mcp] 版本核對失敗', e)),
        );
        break;
      case '15 * * * *':
        ctx.waitUntil(halfHourlyDispatch(env));
        ctx.waitUntil(
          syncRecentPerformanceInsights(env)
            .catch((e) => console.error('[insights] 近期成效回收失敗', e)),
        );
        ctx.waitUntil(
          import('../../../functions/_shared/buffer-publish')
            .then(({ syncBufferMetrics }) => syncBufferMetrics(env))
            .catch((e) => console.error('[buffer] 成效落地失敗', e)),
        );
        break;
      case '30 18 * * *':
        ctx.waitUntil(cleanupOldMedia(env));
        ctx.waitUntil(refreshThreadsTokens(env).catch((e) => console.error('[token-refresh] 整輪失敗', e)));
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

  // 手動觸發除錯用:GET /?task=…（需帶 secret）。產內容只走品牌行程，這裡沒有產稿任務。
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // 部署程式用這個確認背景排程真的換成最新版
    if (url.pathname === '/version') return Response.json({ commit: env.DEPLOY_COMMIT ?? null });
    const task = url.searchParams.get('task');
    const secret = url.searchParams.get('secret');
    if (!secret || secret !== (env.SESSION_SECRET ?? env.ADMIN_PASSWORD)) {
      return new Response('Unauthorized', { status: 401 });
    }
    const run = async (): Promise<unknown> => {
      if (task === 'collect') return collectSignals(env);
      if (task === 'press') return collectPressMentions(env);
      if (task === 'replies') return threadsReplyRound(env);
      if (task === 'plan') return planDispatch(env);
      if (task === 'publish') return publishDueJobs(env);
      if (task === 'cleanup') return cleanupOldMedia(env);
      if (task === 'refresh-tokens') return refreshThreadsTokens(env);
      if (task === 'refresh-x-tokens') return refreshXTokens(env);
      if (task === 'insights') return syncPerformanceInsights(env);
      if (task === 'learn') return analyzeAllBrandPerformance(env);
      if (task === 'podcast') return createPodcastEpisode(env);
      if (task === 'office') return runOfficeStandup(env);
      if (task === 'homigo-mcp') {
        const { syncHomigoProductDocs } = await import('../../../functions/_shared/homigo-product-mcp');
        return syncHomigoProductDocs(env, { force: true });
      }
      return null;
    };
    const known = ['collect', 'press', 'replies', 'plan', 'publish', 'cleanup', 'podcast', 'refresh-tokens', 'refresh-x-tokens', 'insights', 'learn', 'office', 'homigo-mcp'];
    if (!task || !known.includes(task)) {
      return new Response(`task 必須為 ${known.join(' / ')}`, { status: 400 });
    }
    // 這幾個要等做完：waitUntil 在 HTTP 回應後約 30 秒就會被取消
    const awaitTasks = ['plan', 'publish', 'office', 'homigo-mcp'];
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
