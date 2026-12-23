import type { Env } from './env';
import { getSql } from './db';
import {
  buildBrandContext,
  trafficFormulaFor, settleTrafficFormula, pickBrandTrend, trendAnchor,
  GAME_PUBLIC_STILLS,
} from './prompts';
import { loadGamePromoBrief } from './game-daily';
import {
  generateTrafficPost, generateGamePromoPost,
  saveGeneratedContent, findBrandAgent, TrafficHoldError,
} from './generate';
import { logActivity } from './activity';
import { fetchGoogleTrendsTW, fetchTaiwanNews } from './sources';
import {
  countSlotsByBrand, listBrandThreadHours, sourceForBrandHour, listBrandPostingSlots, listAllPostingSlots,
  isHourlyFamily, isOfftopicFamily, isRetiredSlotKind, isSourceSlotKind, slotKindLabel,
  type PostingSlotKind,
} from './posting-slots';
import { autoPostSlugs, isDraftOnlyBrand, isScheduledBrand, loadAutomationModes } from './auto-post-brands';
import { finishOfficeDraft, loadOfficePack } from './office-directive';

/** 品牌相關跟風文時段(台灣時間)。0 點、6 點先留著，這三天一起觀察。 */
export const THREADS_POST_HOURS_TW: readonly number[] = [0, 6, 12, 18];
/** 生活哏文 / 愛情散文時段(台灣時間) */
export const THREADS_OFFTOPIC_HOURS_TW: readonly number[] = [9, 21];
/** 匠城出任務推廣(台灣時間)。一天一篇，用昨天的局數、排行榜或今日路況。 */
export const THREADS_GAME_HOURS_TW: readonly number[] = [10];
/** 小編工作台一天的 Threads 檔，含凌晨。 */
export const THREADS_DESK_HOURS_TW: readonly number[] = [0, 6, 9, 10, 12, 18, 21];

export const THREADS_SLOT_BRANDS = ['homigo', 'taskgo', 'washgo'] as const;
const THREADS_DAILY_CAP = 4;
const THREADS_OFFTOPIC_DAILY_CAP = 2;
const THREADS_GAME_DAILY_CAP = 1;
const THREADS_BRANDS_PER_TICK = 3;

export type ThreadsSlotSource = PostingSlotKind;

export interface ThreadsSlotWrite {
  slug: string;
  contentId: string;
  category?: string;
}

export interface ThreadsSlotSkip {
  slug: string;
  reason: string;
}

export interface ThreadsSlotBatchResult {
  generated: ThreadsSlotWrite[];
  skipped: ThreadsSlotSkip[];
}

export function taiwanDayStartUtc(now = new Date()): Date {
  const twMs = now.getTime() + 8 * 60 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;
  return new Date(Math.floor(twMs / dayMs) * dayMs - 8 * 60 * 60 * 1000);
}

export function slotAtToday(hourTW: number, now = new Date()): Date {
  return new Date(taiwanDayStartUtc(now).getTime() + hourTW * 60 * 60 * 1000);
}

export function hourTWFromIso(iso: string): number {
  return (new Date(iso).getUTCHours() + 8) % 24;
}

export function sourceForDeskHour(hourTW: number): ThreadsSlotSource {
  if (THREADS_GAME_HOURS_TW.includes(hourTW)) return 'threads_game';
  return THREADS_OFFTOPIC_HOURS_TW.includes(hourTW)
    ? 'threads_offtopic'
    : 'threads_hourly';
}

export function slotLabel(source: ThreadsSlotSource, _hourTW?: number): string {
  return slotKindLabel(source);
}

export async function brandHasSlotContent(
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
    SELECT c.id FROM contents c
    WHERE c.brand_id = ${brandId}::uuid
      AND c.target_platform = ${platform}
      AND c.generation_prompt_meta->>'source' = ${source}
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz
          BETWEEN ${from}::timestamptz AND ${to}::timestamptz
    LIMIT 1
  `;
  return rows.length > 0;
}

/** 同一個品牌、同一個台灣整點，今天已經有稿就不再產第二篇。 */
export async function brandHasHourContent(
  env: Env,
  brandId: string,
  slotAt: Date,
): Promise<boolean> {
  const sql = getSql(env);
  const hourTW = (slotAt.getUTCHours() + 8) % 24;
  const dayStart = taiwanDayStartUtc(slotAt);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const rows = await sql`
    SELECT c.id FROM contents c
    WHERE c.brand_id = ${brandId}::uuid
      AND c.target_platform = 'threads'
      AND coalesce(c.generation_prompt_meta->>'skipped', 'false') <> 'true'
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz >= ${dayStart.toISOString()}::timestamptz
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz < ${dayEnd.toISOString()}::timestamptz
      AND extract(hour FROM ((c.generation_prompt_meta->>'slotAt')::timestamptz AT TIME ZONE 'Asia/Taipei'))::int = ${hourTW}
    LIMIT 1
  `;
  return rows.length > 0;
}

/** 非匠城檔一律寫成已驗證的流量結構，待審後由安全網到期發布。 */
async function writeTrafficDraft(
  env: Env,
  brand: { id: string; slug: string; name: string },
  slotAt: Date,
  slotKind: PostingSlotKind,
): Promise<{ contentId: string; category: string } | null> {
  const sql = getSql(env);
  if (slotKind === 'source_case') {
    const assets = await sql`
      SELECT id FROM brand_assets WHERE brand_id = ${brand.id}::uuid LIMIT 1
    `.catch(() => []);
    if (!assets.length) return null;
  }
  const hourTW = (slotAt.getUTCHours() + 8) % 24;
  let formula = trafficFormulaFor(brand.slug, hourTW, slotAt.getTime());
  const slotMs = slotAt.getTime();
  const usedRows = await sql`
    SELECT c.title,
           left(regexp_replace(coalesce(cv.body, ''), E'[\\n\\r]+', ' ', 'g'), 80) AS opening
    FROM contents c
    LEFT JOIN LATERAL (
      SELECT body FROM content_versions
      WHERE content_id = c.id
      ORDER BY version_number DESC
      LIMIT 1
    ) cv ON true
    WHERE c.brand_id = ${brand.id}::uuid
      AND c.target_platform = 'threads'
      AND c.created_at > now() - interval '14 days'
    ORDER BY c.created_at DESC
    LIMIT 18
  `;
  const usedTopics = (usedRows as { title: string | null; opening: string | null }[])
    .map((r) => [r.title, r.opening].filter(Boolean).join('｜'))
    .filter((t) => t.length > 0);
  const [googleTrends, headlines] = await Promise.all([
    fetchGoogleTrendsTW(12).catch(() => []),
    fetchTaiwanNews(8).catch(() => []),
  ]);
  const theme = pickBrandTrend(
    [...googleTrends, ...headlines].map((item) => item.title),
    brand.slug,
    hourTW,
    slotMs,
    usedTopics,
  );
  formula = settleTrafficFormula(brand.slug, formula, theme, slotMs);
  const siblingRows = await sql`
    SELECT b.slug,
           left(regexp_replace(coalesce(cv.body, ''), E'[\\n\\r]+', ' ', 'g'), 36) AS opening
    FROM contents c
    JOIN brands b ON b.id = c.brand_id
    LEFT JOIN LATERAL (
      SELECT body FROM content_versions
      WHERE content_id = c.id
      ORDER BY version_number DESC
      LIMIT 1
    ) cv ON true
    WHERE b.slug IN ('taskgo', 'homigo', 'washgo')
      AND c.target_platform = 'threads'
      AND c.created_at > now() - interval '2 days'
    ORDER BY c.created_at DESC
    LIMIT 8
  `;
  const siblings = (siblingRows as { slug: string; opening: string | null }[])
    .map((r) => [r.slug, r.opening].filter(Boolean).join('｜'));
  const agentId = await findBrandAgent(env, brand.id);
  const anchor = formula === 'hook' && theme ? trendAnchor(theme) : '';
  if (await brandHasHourContent(env, brand.id, slotAt)) return null;
  const office = await loadOfficePack(env, brand.id, brand.slug);
  let post: Awaited<ReturnType<typeof generateTrafficPost>>;
  try {
    post = await generateTrafficPost(env, {
      brandSlug: brand.slug,
      formula,
      usedTopics,
      theme,
      siblings,
      hourTw: hourTW,
      now: slotMs,
      skipPrediction: true,
      office,
    });
  } catch (e) {
    if (!(e instanceof TrafficHoldError)) throw e;
    const reason = e.message;
    await saveGeneratedContent(env, {
      brandCtx: { brandId: brand.id, slug: brand.slug, name: brand.name, systemPrompt: '' },
      platform: 'threads',
      status: 'archived',
      result: {
        post: { title: '這一檔先不發', body: reason, hashtags: [], cta: '' },
        prediction: { score: 0, analysis: reason, suggestions: [] },
        imageUrl: null,
        imageError: null,
      },
      promptMeta: {
        source: slotKind,
        category: formula,
        trafficFormula: formula,
        slotAt: slotAt.toISOString(),
        skipped: 'true',
        skipReason: reason,
      },
    });
    console.log(`[threads] ${brand.slug} ${slotAt.toISOString()} ${reason}`);
    return null;
  }
  if (theme?.includes('洋流')) {
    const scrollStop: Record<string, string> = {
      taskgo: 'https://go-marketing-center.pages.dev/showcase/i/pain-boss.jpg',
      washgo: 'https://go-marketing-center.pages.dev/showcase/i/washgo-field.jpg',
      homigo: 'https://go-marketing-center.pages.dev/showcase/i/homigo-home.jpg',
    };
    post.imageUrl = scrollStop[brand.slug] ?? post.imageUrl;
  }
  if (await brandHasHourContent(env, brand.id, slotAt)) return null;
  const { contentId, versionId } = await saveGeneratedContent(env, {
    brandCtx: { brandId: brand.id, slug: brand.slug, name: brand.name, systemPrompt: '' },
    platform: 'threads',
    result: post,
    generatedByAgentId: agentId,
    status: 'pending_review',
    promptMeta: {
      source: slotKind,
      category: formula,
      trafficFormula: formula,
      trafficTheme: theme ?? formula,
      trendAnchor: anchor,
      slotAt: slotAt.toISOString(),
      audienceLane: 'b2c',
      why: isSourceSlotKind(slotKind)
        ? `這篇依「${slotKindLabel(slotKind)}」產出，並套用品牌智慧的口吻與規則。`
        : undefined,
    },
  });
  const placed = await finishOfficeDraft(env, {
    brandId: brand.id,
    brandSlug: brand.slug,
    contentId,
    versionId,
    platform: 'threads',
    slotAt: slotAt.toISOString(),
    active: !!post.office?.active,
    blocked: post.office?.blocked ?? null,
    theme: post.office?.theme || theme || formula,
    imageUrl: post.imageUrl,
  });
  await logActivity(env, {
    brandId: brand.id,
    actorType: 'ai_agent',
    actorAgentId: agentId,
    action: 'content.generated',
    entityType: 'content',
    entityId: contentId,
    afterState: { platform: 'threads', source: slotKind, category: formula, trafficTheme: theme, trendAnchor: anchor, scheduled: false, slotAt: slotAt.toISOString() },
  });
  if (placed !== 'left') console.log(`[office] ${brand.slug} threads ${placed}`);
  return { contentId, category: formula };
}

/**
 * Threads 流量檔:一律寫 pending_review,不建 publishing_jobs。
 * auto_publish 改成到期安全網,由 promoteDueThreadsSafetyNet 在 slot 到了才補單。
 */
export async function generateThreadsSlot(
  env: Env,
  slotAt: Date,
  opts?: { slugs?: string[]; ignoreInterval?: boolean; onlyMissing?: boolean; slotKind?: PostingSlotKind },
): Promise<ThreadsSlotBatchResult> {
  await loadAutomationModes(env);
  const sql = getSql(env);
  const result: ThreadsSlotBatchResult = { generated: [], skipped: [] };

  const brands = await sql`
    SELECT b.id, b.slug, b.name,
           (SELECT max(c.created_at) FROM contents c
            WHERE c.brand_id = b.id AND c.target_platform = 'threads'
              AND (c.generation_prompt_meta->>'source' LIKE 'threads_%' OR c.generation_prompt_meta->>'source' LIKE 'source_%')) AS last_at,
           (SELECT count(*)::int FROM contents c
            WHERE c.brand_id = b.id AND c.target_platform = 'threads'
              AND c.generation_prompt_meta->>'source' LIKE 'threads_%'
              AND coalesce(c.generation_prompt_meta->>'skipped', 'false') <> 'true'
              AND (c.generation_prompt_meta->>'slotAt')::timestamptz >= date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') - interval '8 hours'
              AND (c.generation_prompt_meta->>'slotAt')::timestamptz < date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') + interval '16 hours'
           ) AS today_count,
           (SELECT array_agg(cat) FROM (
              SELECT c.generation_prompt_meta->>'category' AS cat FROM contents c
              WHERE c.brand_id = b.id AND c.target_platform = 'threads'
                AND c.generation_prompt_meta->>'source' LIKE 'threads_%'
              ORDER BY c.created_at DESC LIMIT 2
            ) recent) AS recent_categories
    FROM brands b
    WHERE b.is_active = true
    ORDER BY last_at ASC NULLS FIRST
    LIMIT ${opts?.slugs?.length ? 20 : THREADS_BRANDS_PER_TICK}
  `;
  const selected = (brands as {
    id: string; slug: string; name: string; last_at: string | null; today_count: number;
    recent_categories: (string | null)[] | null;
  }[]).filter((b) => {
    if (b.slug === 'homigo') return false;
    if (opts?.slugs?.length) return opts.slugs.includes(b.slug);
    return isScheduledBrand(b.slug);
  });
  const hourlyCaps = await countSlotsByBrand(env, 'threads');

  if (opts?.slugs?.length) {
    for (const slug of opts.slugs) {
      if (!selected.some((b) => b.slug === slug)) {
        result.skipped.push({ slug, reason: '找不到這個品牌' });
      }
    }
  }

  for (const brand of selected) {
    const hourTW = (slotAt.getUTCHours() + 8) % 24;
    const brandSlots = await listBrandPostingSlots(env, brand.id);
    const slotKind = opts?.slotKind
      ?? brandSlots.find((s) => s.platform === 'threads' && s.enabled && s.hourTw === hourTW)?.slotKind
      ?? 'threads_hourly';
    if (isRetiredSlotKind(slotKind) || slotKind === 'threads_game' || isOfftopicFamily(slotKind)) {
      result.skipped.push({ slug: brand.slug, reason: '這一檔沒有可用來源，先不產稿' });
      continue;
    }
    if (await brandHasSlotContent(env, brand.id, 'threads', slotKind, slotAt)
      || await brandHasHourContent(env, brand.id, slotAt)) {
      const reason = '這一檔已經有稿';
      if (opts?.onlyMissing) {
        console.log(`[catchup] ${brand.slug} ${slotAt.toISOString()} Threads 跟風檔已存在,跳過`);
      }
      result.skipped.push({ slug: brand.slug, reason });
      continue;
    }
    const hourlyCap = hourlyCaps[brand.id] ?? THREADS_DAILY_CAP;
    if (brand.today_count >= hourlyCap) {
      result.skipped.push({ slug: brand.slug, reason: `今日跟風文已達 ${hourlyCap} 篇上限` });
      continue;
    }
    try {
      const written = await writeTrafficDraft(env, brand, slotAt, slotKind);
      if (!written) {
        result.skipped.push({ slug: brand.slug, reason: '這一檔已經有稿' });
        continue;
      }
      result.generated.push({ slug: brand.slug, contentId: written.contentId, category: written.category });
      console.log(`[threads] ${brand.slug} 已產 ${slotAt.toISOString()} 流量稿(${written.category},待工作台審核)`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : '生成失敗';
      result.skipped.push({ slug: brand.slug, reason });
      console.error(`[threads] 品牌 ${brand.slug} 生成失敗`, e);
    }
  }
  return result;
}

/**
 * Threads 生活哏文 / 愛情散文:一律 pending_review。
 * 21:00 愛情文不再繞過審核。
 */
export async function generateThreadsOfftopicSlot(
  env: Env,
  slotAt: Date,
  opts?: { slugs?: string[]; onlyMissing?: boolean; slotKind?: PostingSlotKind },
): Promise<ThreadsSlotBatchResult> {
  await loadAutomationModes(env);
  const sql = getSql(env);
  const result: ThreadsSlotBatchResult = { generated: [], skipped: [] };
  const targetSlugs = opts?.slugs?.length ? opts.slugs : autoPostSlugs();
  const offtopicCaps = await countSlotsByBrand(env, 'threads');

  for (const slug of targetSlugs) {
    if (slug === 'homigo') {
      result.skipped.push({ slug, reason: 'Homigo 已改由執行端產稿' });
      continue;
    }
    try {
      const brandRows = await sql`SELECT id, slug, name FROM brands WHERE slug = ${slug} AND is_active = true LIMIT 1`;
      if (!brandRows.length) {
        result.skipped.push({ slug, reason: '找不到這個品牌' });
        continue;
      }
      const brand = brandRows[0] as { id: string; slug: string; name: string };
      const hourTW = (slotAt.getUTCHours() + 8) % 24;
      const slotKind = opts?.slotKind ?? await sourceForBrandHour(env, brand.id, hourTW);
      if (isHourlyFamily(slotKind) || slotKind === 'threads_game') {
        result.skipped.push({ slug: brand.slug, reason: '這一檔不是生活／感情主題，改走另一條產稿' });
        continue;
      }
      if (await brandHasSlotContent(env, brand.id, 'threads', slotKind, slotAt)
        || await brandHasHourContent(env, brand.id, slotAt)) {
        if (opts?.onlyMissing) {
          console.log(`[catchup] ${brand.slug} ${slotAt.toISOString()} Threads 生活哏文已存在,跳過`);
        }
        result.skipped.push({ slug: brand.slug, reason: '這一檔已經有稿' });
        continue;
      }

      const todayRows = await sql`
        SELECT count(*)::int AS n FROM contents
        WHERE brand_id = ${brand.id}::uuid
          AND generation_prompt_meta->>'source' LIKE 'threads_%'
          AND coalesce(generation_prompt_meta->>'skipped', 'false') <> 'true'
          AND (generation_prompt_meta->>'slotAt')::timestamptz >= date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') - interval '8 hours'
          AND (generation_prompt_meta->>'slotAt')::timestamptz < date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') + interval '16 hours'
      `;
      const offtopicCap = offtopicCaps[brand.id] ?? THREADS_OFFTOPIC_DAILY_CAP;
      if ((todayRows[0] as { n: number }).n >= offtopicCap) {
        result.skipped.push({ slug: brand.slug, reason: `今日生活哏文已達 ${offtopicCap} 篇上限` });
        continue;
      }

      const written = await writeTrafficDraft(env, brand, slotAt, slotKind);
      if (!written) {
        result.skipped.push({ slug: brand.slug, reason: '這一檔已經有稿' });
        continue;
      }
      result.generated.push({ slug: brand.slug, contentId: written.contentId, category: written.category });
      console.log(`[offtopic] ${brand.slug} 已產流量稿 ${written.category},${slotAt.toISOString()}(待工作台審核)`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : '生成失敗';
      result.skipped.push({ slug, reason });
      console.error(`[offtopic] 品牌 ${slug} 生成失敗`, e);
    }
  }
  return result;
}

/**
 * 匠城出任務推廣:每天 10 點一篇。
 * 三個品牌各講一件當天的事實：昨天局數、本週排行榜、今日路況。
 * 不走跟風池,也不吃跟風的每日上限。
 */
export async function generateThreadsGameSlot(
  env: Env,
  slotAt: Date,
  opts?: { slugs?: string[]; onlyMissing?: boolean },
): Promise<ThreadsSlotBatchResult> {
  await loadAutomationModes(env);
  const sql = getSql(env);
  const result: ThreadsSlotBatchResult = { generated: [], skipped: [] };
  const targetSlugs = opts?.slugs?.length ? opts.slugs : autoPostSlugs();
  const hourTW = (slotAt.getUTCHours() + 8) % 24;

  for (const slug of targetSlugs) {
    if (slug === 'homigo') {
      result.skipped.push({ slug, reason: 'Homigo 已改由執行端產稿' });
      continue;
    }
    try {
      const brandRows = await sql`SELECT id, slug FROM brands WHERE slug = ${slug} AND is_active = true LIMIT 1`;
      if (!brandRows.length) {
        result.skipped.push({ slug, reason: '找不到這個品牌' });
        continue;
      }
      const brand = brandRows[0] as { id: string; slug: string };
      if (await brandHasSlotContent(env, brand.id, 'threads', 'threads_game', slotAt)) {
        if (opts?.onlyMissing) {
          console.log(`[catchup] ${brand.slug} ${slotAt.toISOString()} 匠城檔已存在,跳過`);
        }
        result.skipped.push({ slug: brand.slug, reason: '這一檔已經有稿' });
        continue;
      }

      const todayRows = await sql`
        SELECT count(*)::int AS n FROM contents
        WHERE brand_id = ${brand.id}::uuid
          AND target_platform = 'threads'
          AND generation_prompt_meta->>'source' = 'threads_game'
          AND (generation_prompt_meta->>'slotAt')::timestamptz >= date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') - interval '8 hours'
          AND (generation_prompt_meta->>'slotAt')::timestamptz < date_trunc('day', ${slotAt.toISOString()}::timestamptz + interval '8 hours') + interval '16 hours'
      `;
      if ((todayRows[0] as { n: number }).n >= THREADS_GAME_DAILY_CAP) {
        result.skipped.push({ slug: brand.slug, reason: `今日匠城推廣已達 ${THREADS_GAME_DAILY_CAP} 篇上限` });
        continue;
      }

      const usedRows = await sql`
        SELECT generation_prompt_meta->>'gameAngle' AS angle
        FROM contents
        WHERE brand_id = ${brand.id}::uuid
          AND target_platform = 'threads'
          AND generation_prompt_meta->>'source' = 'threads_game'
        ORDER BY created_at DESC
        LIMIT 6
      `;
      const usedAngles = (usedRows as { angle: string | null }[])
        .map((r) => r.angle)
        .filter((a): a is string => !!a);
      const brief = await loadGamePromoBrief(env, brand.slug);
      const angle = { id: `today-${brief.focus}-${brief.date}`, hook: brief.headline, fact: brief.fact };

      const assetRows = await sql`
        SELECT id, file_url FROM brand_assets
        WHERE brand_id = ${brand.id}::uuid
          AND asset_type = 'image'
          AND (
            name ILIKE '%匠城%'
            OR coalesce(caption, '') ILIKE '%匠城%'
            OR name ILIKE '%jiangcheng%'
          )
        ORDER BY used_in_threads_count ASC, last_used_at ASC NULLS FIRST
        LIMIT 6
      `.catch(() => [] as { id: string; file_url: string }[]);
      const library = assetRows as { id: string; file_url: string }[];
      const stills = [
        ...library.map((row) => row.file_url).filter(Boolean),
        ...GAME_PUBLIC_STILLS,
      ];
      const slotIndex = hourTW === 10 ? 0 : hourTW === 15 ? 1 : 2;
      const stillUrl = stills.length ? stills[(slotIndex + usedAngles.length) % stills.length] : null;
      const libraryHit = library.find((row) => row.file_url === stillUrl);

      const brandCtx = await buildBrandContext(env, brand.id);
      const agentId = await findBrandAgent(env, brand.id);
      const post = await generateGamePromoPost(env, {
        brandCtx,
        angle,
        usedHooks: usedAngles,
        stillUrl,
      });
      const { contentId } = await saveGeneratedContent(env, {
        brandCtx,
        platform: 'threads',
        result: post,
        generatedByAgentId: agentId,
        status: 'pending_review',
        promptMeta: {
          source: 'threads_game',
          category: 'game_promo',
          gameAngle: angle.id,
          slotAt: slotAt.toISOString(),
          audienceLane: 'b2c',
          stillUrl,
        },
        imageAssetMeta: libraryHit
          ? { sourceAssetId: libraryHit.id, generated: false, reused: true }
          : undefined,
      });
      if (libraryHit) {
        await sql`
          UPDATE brand_assets
          SET used_in_threads_count = used_in_threads_count + 1, last_used_at = now()
          WHERE id = ${libraryHit.id}::uuid
        `.catch(() => undefined);
      }
      await logActivity(env, {
        brandId: brand.id,
        actorType: 'ai_agent',
        actorAgentId: agentId,
        action: 'content.generated',
        entityType: 'content',
        entityId: contentId,
        afterState: { platform: 'threads', source: 'threads_game', gameAngle: angle.id, scheduled: false, slotAt: slotAt.toISOString() },
      });
      result.generated.push({ slug: brand.slug, contentId, category: angle.id });
      console.log(`[game] ${brand.slug} 已產匠城推廣 ${angle.hook},${slotAt.toISOString()}(待工作台審核)`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : '生成失敗';
      result.skipped.push({ slug, reason });
      console.error(`[game] 品牌 ${slug} 生成失敗`, e);
    }
  }
  return result;
}

/** 小編在工作台手動產「今天這一檔」 */
export async function generateThreadsDeskSlot(
  env: Env,
  slug: string,
  hourTW: number,
): Promise<ThreadsSlotBatchResult> {
  if (slug === 'homigo') {
    return { generated: [], skipped: [{ slug, reason: 'Homigo 已改由執行端產稿' }] };
  }
  const sql = getSql(env);
  const brandRows = await sql`SELECT id FROM brands WHERE slug = ${slug} AND is_active = true LIMIT 1`;
  const brandId = (brandRows[0] as { id: string } | undefined)?.id;
  const hours = brandId ? await listBrandThreadHours(env, brandId) : [...THREADS_DESK_HOURS_TW];
  if (!hours.includes(hourTW)) {
    return { generated: [], skipped: [{ slug, reason: `不是這個品牌的 Threads 時段(${hours.map((h) => `${String(h).padStart(2, '0')}:00`).join('/')})` }] };
  }
  const slotAt = slotAtToday(hourTW);
  const source = brandId
    ? await sourceForBrandHour(env, brandId, hourTW)
    : sourceForDeskHour(hourTW);
  if (source === 'threads_game') {
    return generateThreadsGameSlot(env, slotAt, { slugs: [slug], onlyMissing: true });
  }
  if (isOfftopicFamily(source)) {
    return generateThreadsOfftopicSlot(env, slotAt, { slugs: [slug], onlyMissing: true, slotKind: source });
  }
  return generateThreadsSlot(env, slotAt, { slugs: [slug], ignoreInterval: true, onlyMissing: true, slotKind: source });
}

/**
 * 到期安全網:slot 已到、仍待審、帳號開了 auto_publish → 補建 job,交給 publishDueJobs。
 * 小編已跳過(skipped)的不會補。
 */
export async function promoteDueThreadsSafetyNet(env: Env): Promise<number> {
  await loadAutomationModes(env);
  const sql = getSql(env);
  await sql`
    UPDATE contents
    SET generation_prompt_meta = generation_prompt_meta - 'replyBody',
        updated_at = now()
    WHERE target_platform = 'threads'
      AND status IN ('pending_review', 'scheduled')
      AND coalesce(generation_prompt_meta->>'source', '') NOT IN ('threads_game', 'showcase_book')
      AND coalesce(generation_prompt_meta->>'replyBody', '') <> ''
      AND created_at > now() - interval '3 days'
  `;
  const rows = await sql`
    SELECT c.id, c.generation_prompt_meta->>'slotAt' AS slot_at, v.id AS version_id, b.slug
    FROM contents c
    JOIN brands b ON b.id = c.brand_id
    JOIN content_versions v ON v.content_id = c.id
      AND v.version_number = (SELECT max(version_number) FROM content_versions WHERE content_id = c.id)
    JOIN brand_social_accounts acc
      ON acc.brand_id = c.brand_id AND acc.platform = 'threads' AND acc.is_primary
    WHERE c.target_platform = 'threads'
      AND b.slug <> 'homigo'
      AND c.status = 'pending_review'
      AND coalesce(c.generation_prompt_meta->>'skipped', 'false') <> 'true'
      AND c.generation_prompt_meta->>'source' LIKE 'threads_%'
      AND (c.generation_prompt_meta->>'slotAt')::timestamptz <= now()
      AND acc.auto_publish = true
      AND acc.status = 'connected'
      AND c.created_at > now() - interval '2 days'
      AND NOT EXISTS (
        SELECT 1 FROM publishing_jobs pj
        WHERE pj.content_id = c.id AND pj.status IN ('scheduled', 'publishing', 'published')
      )
    LIMIT 10
  `;

  let created = 0;
  const enabled = await listAllPostingSlots(env, { enabledOnly: true });
  const openHours = new Set(
    enabled.filter((slot) => slot.platform === 'threads').map((slot) => `${slot.brandSlug}|${slot.hourTw}`),
  );
  for (const row of rows as { id: string; slot_at: string | null; version_id: string; slug: string }[]) {
    if (isDraftOnlyBrand(row.slug)) continue;
    const hour = row.slot_at ? hourTWFromIso(row.slot_at) : null;
    if (hour == null || !openHours.has(`${row.slug}|${hour}`)) {
      await sql`
        UPDATE contents
        SET generation_prompt_meta = generation_prompt_meta || '{"skipped":"true","skipReason":"這一檔的時段已關閉"}'::jsonb,
            updated_at = now()
        WHERE id = ${row.id}::uuid
      `;
      console.log(`[threads-safety] ${row.slug} ${hour ?? '?'}:00 時段已關閉,不自動發布`);
      continue;
    }
    await sql`
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      VALUES (${row.id}::uuid, ${row.version_id}::uuid, 'threads', 'scheduled', now())
    `;
    await sql`UPDATE contents SET status = 'scheduled', updated_at = now() WHERE id = ${row.id}::uuid`;
    created += 1;
    console.log(`[threads-safety] ${row.slug} 到期無人審,已自動排入發布`);
  }
  return created;
}
