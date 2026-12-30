import type { Env } from './env';
import { getSql } from './db';
import { logActivity } from './activity';
import { ensureBufferSchema } from './buffer-schema';
import { runWithUsage } from './llm-usage';
import { socialChatJson } from './social-llm';
import { loadExistingProfile } from './brand-interview';
import { getPlatformReadiness } from './publish-channel';
import { SOCIAL_PLATFORMS } from './post-media';
import { slotKindLabel, type PostingSlotKind } from './posting-slots';
import { estimateTwd, releaseBudget, reserveBudget } from './ai-budget';
import { ensureOrgAiSchema } from './org-ai-schema';
import { productionStopped, resolveBrandAi } from './org-ai-settings';
import {
  adoptPlanItems, createPlanItem, notifyAssigned, loadTaken, nearestFree, readFormat, readPlatforms, similarTopic, type Taken,
} from './plan-items';

// ============================================================================
// 週計畫：每週替每個品牌排出下一週的建議，存進統一行程。
// 做法：先看自己帳號哪些貼文表現好（觀看 ÷ 中位數），配合內容支柱、市場情報和已有行程，
// 再由程式把重複的主題拿掉、把撞期的時間移開。建議要等使用者採用才會產內容。
// ============================================================================

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const DAY_NAMES = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
const PLATFORM_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };
const DEFAULT_HOURS = 'Threads 12:00、Facebook 19:00、Instagram 20:00';
/** 自動產生失敗時，同一週最多試幾次 */
const MAX_TRIES = 3;
const DONE = 'plan.weekly_done';
const FAILED = 'plan.weekly_failed';
const STARTED = 'plan.weekly_started';

/** 某個時間所在那一週的週一（台灣日期，例如 2026-12-28）。offset 1 是下一週。 */
export function weekStartOf(time = Date.now(), offset = 0): string {
  const local = new Date(time + 8 * HOUR);
  const sinceMonday = (local.getUTCDay() + 6) % 7;
  return new Date(local.getTime() + (offset * 7 - sinceMonday) * DAY).toISOString().slice(0, 10);
}

const startMs = (day: string) => Date.parse(`${day}T00:00:00+08:00`);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** 只能產下一週到四週後；以前和這一週不產。 */
export function readWeekStart(value: unknown): string | null {
  const next = weekStartOf(Date.now(), 1);
  if (value === undefined || value === null || value === '') return next;
  const allowed = [1, 2, 3, 4].map((n) => weekStartOf(Date.now(), n));
  return allowed.includes(String(value)) ? String(value) : null;
}

interface Post { title: string; platform: string; hour: number; views: number; engagement: number; pillar: string }

/** Go 直接發文和 Buffer 發的一起看，品牌換過發文方式也不會漏。 */
async function loadPerformance(env: Env, brandId: string): Promise<Post[]> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const [direct, buffer] = await Promise.all([
    sql`
      SELECT coalesce(nullif(c.title, ''), left(cv.body, 40)) AS title, pj.platform::text AS platform, coalesce(pr.impressions, 0)::int AS views,
             (coalesce(pr.comments, 0) + coalesce(pr.shares, 0) + coalesce(pr.saves, 0))::int AS engagement,
             coalesce(nullif(c.generation_prompt_meta->>'pillar', ''), p.payload->'plan'->>'pillar', '未分類') AS pillar,
             extract(hour FROM pj.published_at AT TIME ZONE 'Asia/Taipei')::int AS hour
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      LEFT JOIN content_versions cv ON cv.id = pj.content_version_id
      LEFT JOIN pending_confirmations p ON p.id::text = c.generation_prompt_meta->>'pendingId'
      LEFT JOIN LATERAL (
        SELECT impressions, comments, shares, saves FROM performance_reports WHERE publishing_job_id = pj.id ORDER BY captured_at DESC LIMIT 1
      ) pr ON true
      WHERE c.brand_id = ${brandId}::uuid AND pj.status = 'published'
        AND pj.platform::text IN ('threads', 'facebook', 'instagram') AND pj.published_at >= now() - interval '28 days'
      ORDER BY pj.published_at DESC LIMIT 120
    `.catch(() => []),
    sql`
      SELECT split_part(q.body, E'\n', 1) AS title, q.platform,
             coalesce((SELECT max(value::numeric) FROM jsonb_each_text(m.metrics)
                       WHERE key IN ('views', 'impressions', 'reach') AND value ~ '^[0-9.]+$'), 0)::int AS views,
             coalesce((SELECT max(value::numeric) FROM jsonb_each_text(m.metrics)
                       WHERE key IN ('likes', 'comments', 'shares', 'saves', 'engagements') AND value ~ '^[0-9.]+$'), 0)::int AS engagement,
             coalesce(nullif(c.generation_prompt_meta->>'pillar', ''), p.payload->'plan'->>'pillar', '未分類') AS pillar,
             extract(hour FROM coalesce(q.published_at, q.scheduled_at) AT TIME ZONE 'Asia/Taipei')::int AS hour
      FROM buffer_publish_queue q
      LEFT JOIN contents c ON c.id = q.content_id
      LEFT JOIN pending_confirmations p ON p.id = q.pending_id
      LEFT JOIN LATERAL (
        SELECT metrics FROM buffer_metric_snapshots WHERE queue_id = q.id ORDER BY captured_at DESC LIMIT 1
      ) m ON true
      WHERE q.brand_id = ${brandId}::uuid AND q.status = 'published' AND q.scheduled_at >= now() - interval '28 days'
      ORDER BY q.scheduled_at DESC LIMIT 120
    `.catch(() => []),
  ]);
  return [...direct, ...buffer].map((row) => {
    const r = row as { title: string | null; platform: string; views: number; engagement?: number; pillar?: string; hour: number | null };
    return {
      title: (r.title ?? '').slice(0, 60), platform: r.platform, views: Number(r.views),
      engagement: Number(r.engagement ?? 0), pillar: String(r.pillar ?? '未分類').slice(0, 40), hour: Number(r.hour ?? 12),
    };
  });
}

function summarizePillars(posts: Post[]): { lines: string[]; adjust: string } {
  const groups = new Map<string, Post[]>();
  for (const post of posts.filter((p) => p.views > 0 || p.engagement > 0)) {
    groups.set(post.pillar, [...(groups.get(post.pillar) ?? []), post]);
  }
  const ranked = [...groups.entries()].map(([pillar, list]) => {
    const views = list.reduce((n, p) => n + p.views, 0) / list.length;
    const engagement = list.reduce((n, p) => n + p.engagement, 0) / list.length;
    return { pillar, n: list.length, views, engagement, score: views + engagement * 8 };
  }).filter((row) => row.n >= 2).sort((a, b) => b.score - a.score);
  if (!ranked.length) return { lines: [], adjust: '' };
  const best = ranked[0];
  const worst = ranked[ranked.length - 1];
  const lines = ranked.slice(0, 5).map((row) =>
    `- ${row.pillar}：${row.n} 篇，平均觀看 ${Math.round(row.views)}、平均互動 ${row.engagement.toFixed(1)}`);
  const adjust = ranked.length >= 2 && best.pillar !== worst.pillar
    ? `這週只調整一個變因：效率較好的「${best.pillar}」可多給 1 個名額；效率較弱的「${worst.pillar}」減量或換切角。不要一次改主題、時段和平台。`
    : '';
  return { lines, adjust };
}

function readPerformance(posts: Post[]) {
  const median = (list: number[]) => {
    const s = [...list].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const best: Array<Post & { multiple: number }> = [];
  const hours: string[] = [];
  for (const platform of SOCIAL_PLATFORMS) {
    const mine = posts.filter((p) => p.platform === platform && p.views > 0);
    if (mine.length < 3) continue;
    const mid = median(mine.map((p) => p.views));
    best.push(...mine.map((p) => ({ ...p, multiple: p.views / mid })).filter((p) => p.multiple >= 2));
    const byHour = new Map<number, number[]>();
    for (const p of mine) byHour.set(p.hour, [...(byHour.get(p.hour) ?? []), p.views]);
    const top = [...byHour].filter(([, views]) => views.length >= 2)
      .map(([hour, views]) => ({ hour, avg: views.reduce((a, b) => a + b, 0) / views.length }))
      .sort((a, b) => b.avg - a.avg).slice(0, 2);
    if (top.length) hours.push(`${PLATFORM_LABEL[platform]} ${top.map((t) => `${t.hour}:00`).join('、')}`);
  }
  return { best: best.sort((a, b) => b.multiple - a.multiple).slice(0, 6), hours };
}

interface Suggested {
  date?: string; time?: string; platforms?: string[]; platform?: string; format?: string;
  pillar?: string; topic?: string; hook?: string; cta?: string; reason?: string;
}

export interface WeeklyPlanResult { weekKey: string; created: number; kept: number; summary: string; ids?: string[]; adopted?: number }

/** 換掉的只有 Go 上次產、還沒採用也沒改過的建議；其他都保留。 */
export async function generateWeeklyPlan(
  env: Env,
  brand: { id: string; slug: string; name: string },
  weekKey: string,
  opts?: { fill?: boolean; noVideo?: boolean },
): Promise<WeeklyPlanResult> {
  const sql = getSql(env);
  const from = startMs(weekKey);
  const days = DAY_NAMES.map((name, i) => ({ date: addDays(weekKey, i), name }));
  const [profile, posts, slotRows, signals, readiness, takenAll, oldRows] = await Promise.all([
    loadExistingProfile(env, brand.id),
    loadPerformance(env, brand.id),
    sql`
      SELECT platform::text AS platform, hour_tw, slot_kind::text AS slot_kind FROM brand_posting_slots
      WHERE brand_id = ${brand.id}::uuid AND enabled ORDER BY platform, hour_tw
    `.catch(() => []),
    sql`
      SELECT title, left(coalesce(summary, ''), 120) AS summary FROM market_signals
      WHERE brand_id = ${brand.id}::uuid AND status::text IN ('new', 'discussed') AND discovered_at > now() - interval '14 days'
      ORDER BY relevance_score DESC NULLS LAST, discovered_at DESC LIMIT 8
    `.catch(() => []),
    getPlatformReadiness(env, brand.id).catch(() => null),
    loadTaken(env, brand.id, new Date(from - 28 * DAY).toISOString(), new Date(from + 21 * DAY).toISOString()),
    sql`
      SELECT id, title FROM pending_confirmations
      WHERE brand_id = ${brand.id}::uuid AND status = 'revise' AND payload->'plan'->>'stage' = 'suggested'
        AND payload->'plan'->>'origin' = 'weekly' AND payload->'plan'->>'weekKey' = ${weekKey}
        AND coalesce(payload->'plan'->>'edited', 'false') <> 'true'
    `,
  ]);
  const old = oldRows as Array<{ id: string; title: string }>;
  const oldIds = new Set(old.map((row) => row.id));
  const taken: Taken[] = opts?.fill ? takenAll : takenAll.filter((row) => !oldIds.has(row.id));
  const inWeek = taken.filter((row) => row.at && Date.parse(row.at) >= from && Date.parse(row.at) < from + 7 * DAY);
  const connected = SOCIAL_PLATFORMS.filter((p) => readiness?.platforms[p].ready);
  const platforms = connected.length ? connected : SOCIAL_PLATFORMS;
  const { best, hours } = readPerformance(posts);
  const pillarsPerf = summarizePillars(posts);
  const slots = (slotRows as { platform: string; hour_tw: number; slot_kind: string }[])
    .map((s) => `${PLATFORM_LABEL[s.platform] ?? s.platform} ${String(s.hour_tw).padStart(2, '0')}:00（${slotKindLabel(s.slot_kind as PostingSlotKind)}）`);
  const pillars = profile.contentPillars?.length
    ? profile.contentPillars.map((p) => `${p.title}${p.weight ? ` ${p.weight}%` : ''}`).join('、')
    : '教育 40%、案例 30%、幕後 20%、促銷 10%';
  const limits = await sql`SELECT coalesce(weekly_plan_count, 14) AS weekly_plan_count, coalesce(daily_post_cap, 2) AS daily_post_cap FROM brands WHERE id = ${brand.id}::uuid`.catch(() => [{ weekly_plan_count: 14, daily_post_cap: 2 }]);
  const weeklyCount = Math.max(1, Math.min(35, Number((limits[0] as { weekly_plan_count?: number })?.weekly_plan_count ?? 14)));
  const dailyCap = Math.max(1, Math.min(5, Number((limits[0] as { daily_post_cap?: number })?.daily_post_cap ?? 2)));
  const want = Math.max(0, weeklyCount - inWeek.length);
  const today = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
  const openDays = days.filter((day) => !opts?.fill || day.date >= today);
  if (opts?.fill && want === 0) return { weekKey, created: 0, kept: inWeek.length, summary: '這週篇數已經夠了，沒有新增建議' };
  const local = (iso: string) => new Date(Date.parse(iso) + 8 * HOUR).toISOString().slice(0, 16).replace('T', ' ');

  const raw = await runWithUsage({ brandId: brand.id, feature: 'weekly_plan' }, () => socialChatJson<{ summary?: string; items?: Suggested[] }>(env, {
    temperature: 0.6,
    maxTokens: 4000,
    messages: [
      {
        role: 'system',
        content: [
          `你是「${brand.name}」的社群內容企劃，用繁體中文（台灣用語）。`,
          `替下面這一週排發文建議。只能用給你的品牌資料，不要發明數字、優惠、客戶、案例或媒體名。`,
          '規則：',
          '- 每篇只講一個主題、一個行動呼籲。主題要具體到看得出要寫什麼，不要寫「品牌介紹」這種大題目。',
          `- platforms 只能用：${platforms.join('、')}。同一個主題適合多個平台時可以一起發。`,
          opts?.noVideo
            ? '- format 只能是 text、image、carousel，不要排影片。有步驟或清單用 carousel；Instagram 不能用 text。'
            : '- format 只能是 text、image、carousel、video。有步驟或清單用 carousel；要示範動作才用 video，一週最多 2 篇；Instagram 不能用 text。',
          `- 同一品牌兩篇至少隔 2 小時，一天最多 ${dailyCap} 篇，所有平台合計。一篇同時發多個平台算一篇。盡量分散在不同天。`,
          '- 照內容支柱的比例分配。表現好的貼文可以延伸切角，但不能重複主題。',
          '- 成效只用這個品牌近 4 週的資料。高效率主題可多給名額，低效率主題減量或換切角；一次只調整一個變因，不要照抄舊文。',
          '- 市場情報只有真的跟這個品牌的客人有關才用，不要硬扯。',
          '- reason 用一句話說為什麼排這篇，要講得出根據，例如哪類主題近 4 週效率較好、哪篇貼文表現好、哪則情報、哪個內容支柱。',
          '回傳 JSON：{"summary":"一句話說這週策略","items":[{"date":"2026-01-05","time":"12:00","platforms":["threads"],"format":"image","pillar":"內容支柱","topic":"主題，40 字內","hook":"第一句，60 字內","cta":"行動呼籲","reason":"原因"}]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `這一週：${openDays.map((d) => `${d.date}（${d.name}）`).join('、')}`,
          want ? `請排 ${want} 篇，不要超過。` : '這一週篇數已經夠了，不要再排。',
          `品牌：${profile.name ?? brand.name}｜${profile.tagline ?? ''}`,
          profile.industry ? `在做什麼：${profile.industry}` : '',
          profile.services?.length ? `服務：${profile.services.map((s) => s.name).join('、')}` : '',
          profile.audiences?.length ? `客群：${profile.audiences.map((a) => `${a.name}（${(a.painPoints ?? []).join('、')}）`).join('；')}` : '',
          profile.personality ? `語氣：${profile.personality}` : '',
          profile.facts?.length ? `可以說的事實：${profile.facts.slice(0, 8).join('；')}` : '',
          profile.bannedTopics?.length ? `不能講：${profile.bannedTopics.join('、')}` : '',
          profile.contact ? `行動呼籲可用：${profile.contact}` : '',
          `內容支柱：${pillars}`,
          slots.length ? `品牌設定的發文時段：${slots.join('、')}` : `品牌沒有設定時段，可參考：${DEFAULT_HOURS}`,
          hours.length ? `過去觀看較高的時間：${hours.join('；')}` : '',
          pillarsPerf.lines.length ? `近 4 週各主題效率（只看這個品牌）：\n${pillarsPerf.lines.join('\n')}` : '',
          pillarsPerf.adjust,
          best.length
            ? `近 4 週表現最好的（觀看是中位數的幾倍）：\n${best.map((o) => `- ${PLATFORM_LABEL[o.platform]} ${o.multiple.toFixed(1)} 倍：${o.title}`).join('\n')}`
            : '近 4 週的成效資料不夠，reason 不要宣稱哪篇表現好。',
          signals.length ? `最近的市場情報：\n${(signals as { title: string; summary: string }[]).map((s) => `- ${s.title}：${s.summary}`).join('\n')}` : '',
          inWeek.length ? `這一週已經有的，時間要避開：\n${inWeek.slice(0, 30).map((t) => `- ${local(t.at as string)} ${t.platforms.join('、')} ${t.title.slice(0, 40)}`).join('\n')}` : '',
          taken.length ? `已經有或用過的主題，不要重複：${taken.slice(-40).map((t) => t.title.slice(0, 30)).filter(Boolean).join('／')}` : '',
          old.length ? `上一版建議，請換不同的主題：${old.map((row) => row.title.slice(0, 30)).join('／')}` : '',
        ].filter(Boolean).join('\n'),
      },
    ],
  }));

  const ready: Array<{ at: string; platforms: typeof SOCIAL_PLATFORMS; item: Suggested; format: ReturnType<typeof readFormat> }> = [];
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    const topic = String(item.topic ?? '').trim();
    const day = openDays.find((d) => d.date === String(item.date));
    const dayCount = taken.filter((row) => row.at && new Date(Date.parse(row.at) + 8 * HOUR).toISOString().slice(0, 10) === day?.date).length;
    if (day && dayCount >= dailyCap) continue;
    const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(item.time ?? ''));
    const where = readPlatforms(item.platforms ?? item.platform).filter((p) => platforms.includes(p));
    if (!topic || !day || !time || !where.length || taken.some((row) => similarTopic(row.title, topic))) continue;
    const asked = `${day.date}T${time[1].padStart(2, '0')}:${time[2]}:00+08:00`;
    // 有一個平台撞期就先一起移開，整天都沒空檔才放棄這篇
    const at = nearestFree(taken, asked, where);
    if (!at) continue;
    const asIs = readFormat(item.format) ?? 'image';
    const format = opts?.noVideo && asIs === 'video' ? 'image' : asIs;
    ready.push({ at, platforms: where, item, format: format === 'text' && where.includes('instagram') ? 'image' : format });
    taken.push({ id: '', at, platforms: where, title: topic });
    if (ready.length >= want) break;
  }
  if (!ready.length) throw new Error('AI 沒有排出可用的建議');

  // 新的都準備好了才換掉舊的，產生失敗時原本的建議還在
  if (old.length && !opts?.fill) {
    await sql`
      UPDATE pending_confirmations
      SET status = 'rejected', updated_at = now(), payload = jsonb_set(payload, '{plan,stage}', '"replaced"')
      WHERE id = ANY(${[...oldIds]}::uuid[]) AND status = 'revise' AND payload->'plan'->>'stage' = 'suggested'
        AND coalesce(payload->'plan'->>'edited', 'false') <> 'true'
    `;
  }
  const ids: string[] = [];
  for (const { at, platforms: where, item, format } of ready) {
    const result = await createPlanItem(env, brand.id, {
      origin: 'weekly', actor: 'go', weekKey, checked: true, at, platforms: where, format: format ?? 'image',
      title: item.topic, reason: item.reason, pillar: item.pillar, hook: item.hook, cta: item.cta,
    });
    if (result.ok) ids.push(result.item.id);
  }
  const created = ids.length;
  if (!created && !opts?.fill) throw new Error('建議沒有存進行程');
  return { weekKey, created, kept: inWeek.length, summary: String(raw.summary ?? '').slice(0, 200), ids };
}

/** 記錄每次執行，行程表看得到上次什麼時候產、有沒有失敗。同一週同時只跑一個。 */
export async function runWeeklyPlan(
  env: Env,
  brand: { id: string; slug: string; name: string },
  weekKey: string,
  actor: { userId?: string },
  opts?: { fill?: boolean },
): Promise<WeeklyPlanResult> {
  const ai = await resolveBrandAi(env, brand.id);
  const stopped = productionStopped(ai);
  if (stopped) throw new Error(stopped);
  const org = ai!.org!;
  const goOnly = org.status === 'active' && org.mode === 'go';
  const sql = getSql(env);
  const state = JSON.stringify({ weekKey });
  const lock = await sql`
    INSERT INTO activity_logs (brand_id, actor_type, actor_user_id, action, entity_type, after_state)
    SELECT ${brand.id}::uuid, ${actor.userId ? 'user' : 'ai_agent'}, ${actor.userId ?? null}::uuid, ${STARTED}, 'schedule', ${state}::jsonb
    WHERE NOT EXISTS (
      SELECT 1 FROM activity_logs s
      WHERE s.brand_id = ${brand.id}::uuid AND s.action = ${STARTED} AND s.after_state->>'weekKey' = ${weekKey}
        AND s.created_at > now() - interval '5 minutes'
        AND NOT EXISTS (
          SELECT 1 FROM activity_logs e
          WHERE e.brand_id = s.brand_id AND e.action IN (${DONE}, ${FAILED}) AND e.after_state->>'weekKey' = ${weekKey} AND e.created_at >= s.created_at
        )
    )
    RETURNING id
  `;
  if (!lock.length) throw new Error('這一週的建議正在產生，請稍等一下再看');
  const note = (action: string, extra: Record<string, unknown>) => logActivity(env, {
    brandId: brand.id, actorType: actor.userId ? 'user' : 'ai_agent', actorUserId: actor.userId ?? null,
    action, entityType: 'schedule', afterState: { weekKey, ...extra },
  });
  try {
    const key = `weekly:${brand.id}`;
    const budget = await reserveBudget(env, org.organizationId, key, estimateTwd(env, { kind: 'weekly' }));
    if (!budget.ok) throw new Error(budget.error);
    let result: WeeklyPlanResult;
    try {
      result = await generateWeeklyPlan(env, brand, weekKey, { ...opts, noVideo: goOnly });
    } finally {
      await releaseBudget(env, org.organizationId, key);
    }
    // 組織開了「自動製作每週建議」才直接交給 Go；使用者手動產生的一律先看過再採用
    if (!actor.userId && goOnly && org.autoProduceWeekly && org.monthlyBudgetTwd !== null && result.ids?.length) {
      const adopted = await adoptPlanItems(env, brand.id, { ids: result.ids });
      result.adopted = adopted.adopted.length;
      if (adopted.mode === 'external') await notifyAssigned(env, brand.id, adopted.adopted, `assigned:${Date.now()}`);
    }
    await note(DONE, { created: result.created, adopted: result.adopted ?? 0, summary: result.summary });
    return result;
  } catch (e) {
    await note(FAILED, { error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }).catch(() => undefined);
    throw e;
  }
}

export interface WeeklyRun { at: string; ok: boolean; created: number | null; summary: string | null }

export async function lastWeeklyRun(env: Env, brandId: string, weekKey: string): Promise<WeeklyRun | null> {
  const rows = await getSql(env)`
    SELECT action, after_state, created_at FROM activity_logs
    WHERE brand_id = ${brandId}::uuid AND action IN (${DONE}, ${FAILED}) AND after_state->>'weekKey' = ${weekKey}
    ORDER BY created_at DESC LIMIT 1
  `;
  const row = rows[0] as { action: string; after_state: { created?: number; summary?: string }; created_at: string } | undefined;
  if (!row) return null;
  return { at: new Date(row.created_at).toISOString(), ok: row.action === DONE, created: row.after_state.created ?? null, summary: row.after_state.summary || null };
}

/** 台灣週五 10 點到週日深夜，找出下一週還沒產過建議的品牌。每 10 分鐘看一次，一次最多兩個。 */
export async function brandsDueForWeeklyPlan(env: Env, now = Date.now()): Promise<{ weekKey: string; brands: Array<{ id: string; slug: string; name: string }> }> {
  const local = new Date(now + 8 * HOUR);
  const day = local.getUTCDay();
  const weekKey = weekStartOf(now, 1);
  const open = day === 6 || day === 0 || (day === 5 && local.getUTCHours() >= 10);
  if (!open) return { weekKey, brands: [] };
  await ensureOrgAiSchema(env);
  const rows = await getSql(env)`
    SELECT b.id, b.slug, b.name FROM brands b
    JOIN organization_ai_settings s ON s.organization_id = b.organization_id
      AND (s.migration_status = 'legacy' OR (s.migration_status = 'active' AND s.weekly_suggestions_enabled AND NOT s.paused))
    WHERE b.is_active = true AND NOT b.ai_paused
      AND NOT EXISTS (
        SELECT 1 FROM activity_logs a
        WHERE a.brand_id = b.id AND a.after_state->>'weekKey' = ${weekKey}
          AND (a.action = ${DONE} OR (a.action IN (${STARTED}, ${FAILED}) AND a.created_at > now() - interval '50 minutes'))
      )
      AND (SELECT count(*) FROM activity_logs a WHERE a.brand_id = b.id AND a.action = ${FAILED} AND a.after_state->>'weekKey' = ${weekKey}) < ${MAX_TRIES}::int
    ORDER BY b.slug LIMIT 2
  `;
  return { weekKey, brands: rows as Array<{ id: string; slug: string; name: string }> };
}
