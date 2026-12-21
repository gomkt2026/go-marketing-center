import type { Env } from './env';
import { getSql } from './db';
import { claudeChatJson } from './claude';
import { runWithUsage } from './llm-usage';
import { loadExistingProfile } from './brand-interview';
import { lintCaption } from './caption-lint';

/**
 * 一週內容計畫。做法取自 instagram-agent-skill 的 ig-plan：
 * 先看自己帳號哪些貼文是爆款（觀看 ÷ 中位數），再照內容支柱比例排 7 天，每篇一個鉤子、一個行動呼籲。
 */
export interface WeeklyPlanItem {
  day: string;
  time: string;
  platform: 'threads' | 'facebook' | 'instagram';
  pillar: string;
  format: string;
  topic: string;
  hook: string;
  cta: string;
  why: string;
}

export interface WeeklyPlan {
  summary: string;
  outliers: { title: string; platform: string; multiple: number }[];
  items: WeeklyPlanItem[];
}

const DAYS = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];

export async function generateWeeklyPlan(env: Env, brand: { id: string; slug: string; name: string }): Promise<WeeklyPlan> {
  const sql = getSql(env);
  const [profile, perfRows, slotRows] = await Promise.all([
    loadExistingProfile(env, brand.id),
    sql`
      SELECT c.title, pj.platform::text AS platform, left(coalesce(cv.body, ''), 160) AS body,
             coalesce(pr.impressions, 0)::bigint AS views
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      LEFT JOIN content_versions cv ON cv.id = pj.content_version_id
      LEFT JOIN LATERAL (
        SELECT impressions FROM performance_reports WHERE publishing_job_id = pj.id ORDER BY captured_at DESC LIMIT 1
      ) pr ON true
      WHERE c.brand_id = ${brand.id}::uuid AND pj.status = 'published'
        AND pj.platform IN ('threads', 'facebook', 'instagram')
        AND pj.published_at >= now() - interval '45 days'
      ORDER BY pj.published_at DESC
      LIMIT 120
    `,
    sql`
      SELECT platform::text AS platform, hour_tw FROM brand_posting_slots
      WHERE brand_id = ${brand.id}::uuid AND enabled ORDER BY hour_tw
    `.catch(() => []),
  ]);

  const perf = perfRows as { title: string | null; platform: string; body: string; views: number }[];
  const byPlatform = new Map<string, number[]>();
  for (const p of perf) {
    if (Number(p.views) <= 0) continue;
    byPlatform.set(p.platform, [...(byPlatform.get(p.platform) ?? []), Number(p.views)]);
  }
  const median = (list: number[]) => {
    const s = [...list].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const medians = new Map([...byPlatform].filter(([, l]) => l.length >= 3).map(([k, l]) => [k, median(l)]));
  const outliers = perf
    .map((p) => ({ ...p, multiple: medians.get(p.platform) ? Number(p.views) / medians.get(p.platform)! : 0 }))
    .filter((p) => p.multiple >= 2)
    .sort((a, b) => b.multiple - a.multiple)
    .slice(0, 6);

  const slots = (slotRows as { platform: string; hour_tw: number }[])
    .map((s) => `${s.platform} ${String(s.hour_tw).padStart(2, '0')}:00`);
  const pillars = profile.contentPillars?.length
    ? profile.contentPillars.map((p) => `${p.title}${p.weight ? ` ${p.weight}%` : ''}`).join('、')
    : '教育 40%、案例 30%、幕後 20%、促銷 10%';

  const raw = await runWithUsage({ brandId: brand.id, feature: 'weekly_plan' }, () => claudeChatJson<{
    summary?: string;
    items?: Partial<WeeklyPlanItem>[];
  }>(env, {
    temperature: 0.6,
    maxTokens: 2600,
    messages: [
      {
        role: 'system',
        content: [
          `你是「${brand.name}」的社群內容企劃，用繁體中文（台灣用語）。`,
          '排下週 7 天的發文計畫，只能用下面給的品牌資料，不要發明數字、優惠、媒體名。',
          '規則：每篇只一個主題、一個行動呼籲；鉤子要在 125 字內講完；Hashtag 最多 5 個（這裡不用寫）。',
          '照內容支柱比例分配；有爆款就延伸它的切角，但不要重複標題。',
          '回傳 JSON：{"summary":"一句話說這週策略","items":[{"day":"週一","time":"12:00","platform":"threads|facebook|instagram","pillar":"內容支柱","format":"文字|圖卡|輪播|短影音","topic":"主題","hook":"第一句","cta":"行動呼籲","why":"為什麼排這篇"}]}',
        ].join('\n'),
      },
      {
        role: 'user',
        content: [
          `品牌：${profile.name ?? brand.name}｜${profile.tagline ?? ''}`,
          profile.industry ? `在做什麼：${profile.industry}` : '',
          profile.services?.length ? `服務：${profile.services.map((s) => s.name).join('、')}` : '',
          profile.audiences?.length ? `客群：${profile.audiences.map((a) => `${a.name}（${(a.painPoints ?? []).join('、')}）`).join('；')}` : '',
          profile.personality ? `語氣：${profile.personality}` : '',
          profile.bannedTopics?.length ? `不能講：${profile.bannedTopics.join('、')}` : '',
          profile.contact ? `行動呼籲可用：${profile.contact}` : '',
          `內容支柱：${pillars}`,
          slots.length ? `發文時段：${slots.join('、')}` : '發文時段：Threads 12:00、FB 19:00、IG 20:00',
          outliers.length
            ? `近 45 天爆款（觀看 ÷ 中位數）：\n${outliers.map((o) => `- ${o.platform} ${o.multiple.toFixed(1)} 倍：${o.title ?? o.body.slice(0, 40)}`).join('\n')}`
            : '近 45 天還沒有足夠成效資料判斷爆款。',
          perf.length ? `最近發過（避免重複）：${perf.slice(0, 15).map((p) => p.title ?? p.body.slice(0, 20)).join('／')}` : '',
          '請排 7–10 篇。',
        ].filter(Boolean).join('\n'),
      },
    ],
  }));

  const items = (raw.items ?? [])
    .map((it) => ({
      day: DAYS.includes(String(it.day)) ? String(it.day) : '週一',
      time: /^\d{1,2}:\d{2}$/.test(String(it.time)) ? String(it.time) : '12:00',
      platform: (['threads', 'facebook', 'instagram'].includes(String(it.platform)) ? it.platform : 'threads') as WeeklyPlanItem['platform'],
      pillar: String(it.pillar ?? '').slice(0, 30),
      format: String(it.format ?? '文字').slice(0, 20),
      topic: String(it.topic ?? '').slice(0, 120),
      hook: String(it.hook ?? '').slice(0, 200),
      cta: String(it.cta ?? '').slice(0, 120),
      why: String(it.why ?? '').slice(0, 200),
    }))
    .filter((it) => it.topic)
    .map((it) => ({
      ...it,
      why: lintCaption(`${it.hook}\n${it.cta}`).some((i) => i.code === 'hook_too_late') ? `${it.why}（鉤子太長，發文前再縮短）` : it.why,
    }))
    .sort((a, b) => DAYS.indexOf(a.day) - DAYS.indexOf(b.day) || a.time.localeCompare(b.time));

  return {
    summary: String(raw.summary ?? '').slice(0, 200),
    outliers: outliers.map((o) => ({ title: o.title ?? o.body.slice(0, 40), platform: o.platform, multiple: Math.round(o.multiple * 10) / 10 })),
    items,
  };
}
