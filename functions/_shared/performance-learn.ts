import type { Env } from './env';
import { getSql } from './db';
import { chatCompleteJson } from './openai';
import { factProblem } from './office-facts';
import { medianOf } from './ig-craft';
import { interactionCount, summarizeAnalyticsQuality } from './analytics-quality';

const MIN_SYNCED_POSTS = 3;
const LOOKBACK_DAYS = 28;
const DEDUPE_DAYS = 7;

const VALID_TYPES = ['content_performance', 'cta_effectiveness', 'audience_engagement', 'channel_insight'] as const;
type LearningType = typeof VALID_TYPES[number];

interface PostSnapshot {
  contentId: string;
  title: string;
  platform: string;
  genSource: string | null;
  bodyPreview: string;
  cta: string | null;
  predictedScore: number | null;
  impressions: number;
  comments: number;
  shares: number;
  saves: number;
  likes: number;
  engagementRate: number;
}

interface AiInsight {
  recordType?: string;
  insight?: string;
  relatedContentId?: string;
  doMore?: string[];
  doLess?: string[];
  winningHooks?: string[];
  weakCta?: string[];
  platform?: string;
  genSource?: string;
}

export interface AnalyzeBrandResult {
  brandId: string;
  created: number;
  skipped: string | null;
}

async function findAnalystAgent(env: Env, brandId: string): Promise<string | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT a.id FROM ai_agents a
    JOIN agent_roles r ON r.id = a.role_id
    WHERE a.is_active = true AND r.code IN ('content_strategist', 'brand_ai')
    ORDER BY (r.code = 'content_strategist') DESC, (a.brand_id = ${brandId}::uuid) DESC
    LIMIT 1
  `;
  return rows.length ? (rows[0] as { id: string }).id : null;
}

async function loadSyncedPosts(env: Env, brandId: string): Promise<PostSnapshot[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT
      c.id AS content_id,
      c.title,
      pj.platform,
      c.generation_prompt_meta->>'source' AS gen_source,
      LEFT(COALESCE(cv.body, ''), 180) AS body_preview,
      cv.cta,
      c.predicted_engagement_score,
      pr.impressions, pr.comments, pr.shares, pr.saves, pr.engagement_rate,
      COALESCE((pr.raw_metrics->>'likes')::bigint, 0) AS likes
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    JOIN performance_reports pr ON pr.publishing_job_id = pj.id
    LEFT JOIN LATERAL (
      SELECT body, cta FROM content_versions
      WHERE content_id = c.id
      ORDER BY version_number DESC
      LIMIT 1
    ) cv ON true
    WHERE c.brand_id = ${brandId}::uuid
      AND pj.status = 'published'
      AND pj.published_at >= now() - interval '28 days'
    ORDER BY pr.engagement_rate DESC NULLS LAST
    LIMIT 24
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    contentId: String(r.content_id),
    title: String(r.title ?? ''),
    platform: String(r.platform),
    genSource: r.gen_source ? String(r.gen_source) : null,
    bodyPreview: String(r.body_preview ?? ''),
    cta: r.cta ? String(r.cta) : null,
    predictedScore: r.predicted_engagement_score != null ? Number(r.predicted_engagement_score) : null,
    impressions: Number(r.impressions ?? 0),
    comments: Number(r.comments ?? 0),
    shares: Number(r.shares ?? 0),
    saves: Number(r.saves ?? 0),
    likes: Number(r.likes ?? 0),
    engagementRate: Number(r.engagement_rate ?? 0),
  }));
}

function compactPosts(posts: PostSnapshot[]): string {
  const medians = new Map<string, number>();
  for (const platform of new Set(posts.map((p) => p.platform))) {
    const same = posts.filter((p) => p.platform === platform).map((p) => p.impressions);
    const median = same.length >= 3 ? medianOf(same) : null;
    if (median && median > 0) medians.set(platform, median);
  }
  return posts.map((p, i) => {
    const rank = i === 0 ? 'TOP' : i >= posts.length - 2 ? 'BOTTOM' : 'MID';
    const median = medians.get(p.platform);
    const multiple = median ? Math.round((p.impressions / median) * 10) / 10 : null;
    const signal = multiple == null ? '樣本不足，不看倍數' : multiple >= 3 ? '高出自己平常 3 倍' : multiple < 1.5 ? '平常的一天' : '有看頭，還不到 3 倍';
    return [
      `[${rank}] ${p.title || '(無標題)'}`,
      `id=${p.contentId} 平台=${p.platform} 來源=${p.genSource ?? '-'} 預測分=${p.predictedScore ?? '-'}`,
      `曝光=${p.impressions} 留言=${p.comments} 分享=${p.shares} 收藏=${p.saves} 按讚=${p.likes} 互動率=${(p.engagementRate * 100).toFixed(2)}%`,
      median ? `相對這個平台自己的中位數 ${median}：${multiple} 倍（${signal}）` : '這個平台不足 3 篇，不用原始曝光判斷爆不爆',
      p.cta ? `CTA:${p.cta}` : '',
      p.bodyPreview ? `開頭:${p.bodyPreview}` : '',
    ].filter(Boolean).join('\n');
  }).join('\n\n');
}

export async function analyzeBrandPerformance(env: Env, brandId: string): Promise<AnalyzeBrandResult> {
  const sql = getSql(env);
  const posts = await loadSyncedPosts(env, brandId);
  if (posts.length < MIN_SYNCED_POSTS) {
    return { brandId, created: 0, skipped: `已同步貼文不足 ${MIN_SYNCED_POSTS} 篇` };
  }
  const quality = summarizeAnalyticsQuality(posts.map((p) => ({ perf: p, recent: true })));
  if (!quality.canLearn) {
    return { brandId, created: 0, skipped: quality.reason };
  }
  const engaged = posts.filter((p) => interactionCount(p) > 0);
  if (engaged.length < 8) {
    return { brandId, created: 0, skipped: quality.reason };
  }

  const recent = await sql`
    SELECT record_type FROM learning_records
    WHERE brand_id = ${brandId}::uuid
      AND status IN ('pending_review', 'approved')
      AND created_at >= now() - interval '7 days'
  `;
  const claimRows = await sql`
    SELECT statement FROM brand_rules
    WHERE brand_id = ${brandId}::uuid
      AND rule_type IN ('cannot_claim', 'negative_rule')
    ORDER BY sort_order
    LIMIT 12
  `;
  const cannotClaims = (claimRows as { statement: string }[]).map((row) => row.statement);
  const blocked = new Set((recent as { record_type: string }[]).map((r) => r.record_type));

  const brandRows = await sql`SELECT name, slug FROM brands WHERE id = ${brandId}::uuid LIMIT 1`;
  const brand = brandRows[0] as { name: string; slug: string } | undefined;
  if (!brand) return { brandId, created: 0, skipped: '找不到品牌' };

  const result = await chatCompleteJson<{ insights?: AiInsight[] }>(env, {
    temperature: 0.4,
    maxTokens: 1600,
    messages: [
      {
        role: 'system',
        content: [
          '你是台灣社群操盤手,根據真實發文成效產出可執行的學習洞察。',
          '禁止空話(例如「加強互動」「優化內容」);每條必須指出具體模式,並告訴下次發文要多做或少做什麼。',
          '不可改寫品牌定位、不可發明沒出現在資料裡的數字。',
          '曝光高但沒有按讚、留言、分享、收藏，不能當成內容比較好。多數貼文互動是 0 時，不要產出洞察。',
          '看 IG 不要用原始曝光排名。用相對該平台自己中位數的倍數：3 倍以上才算找到東西，1.5 倍以下是平常的一天。不足 3 篇就不要下公式結論。',
          '回傳 JSON:{"insights":[{"recordType":"content_performance|cta_effectiveness|audience_engagement|channel_insight","insight":"繁中一句到三段可執行結論","relatedContentId":"對應貼文 id 或空","doMore":["..."],"doLess":["..."],"winningHooks":["..."],"weakCta":["..."],"platform":"threads|facebook|instagram|x","genSource":"來源字串"}]}',
          '最多 4 條,每種 recordType 最多 1 條。',
        ].join('\n'),
      },
      {
        role: 'user',
        content: `品牌:${brand.name}(${brand.slug})\n近 ${LOOKBACK_DAYS} 天已同步貼文(依互動率排序):\n有互動 ${quality.engagedPosts} 篇，完全沒互動 ${quality.zeroEngagement} 篇，總互動 ${quality.interactions}。\n\n${compactPosts(posts)}`,
      },
    ],
  });

  const agentId = await findAnalystAgent(env, brandId);
  const contentIds = new Set(posts.map((p) => p.contentId));
  let created = 0;

  for (const item of (result.insights ?? []).slice(0, 4)) {
    const recordType = VALID_TYPES.includes(item.recordType as LearningType) ? item.recordType as LearningType : 'content_performance';
    if (blocked.has(recordType)) continue;
    const insight = item.insight?.trim();
    if (!insight) continue;
    if (factProblem(insight, cannotClaims, [compactPosts(posts)])) continue;

    const related = item.relatedContentId && contentIds.has(item.relatedContentId) ? item.relatedContentId : posts[0]?.contentId ?? null;
    const supporting = {
      source: 'performance_learn',
      usable: true,
      evidence: {
        engagedPosts: quality.engagedPosts,
        zeroEngagement: quality.zeroEngagement,
        interactions: quality.interactions,
        impressions: quality.impressions,
      },
      do_more: item.doMore ?? [],
      do_less: item.doLess ?? [],
      winning_hooks: item.winningHooks ?? [],
      weak_cta: item.weakCta ?? [],
      platform: item.platform ?? null,
      gen_source: item.genSource ?? null,
    };

    await sql`
      INSERT INTO learning_records (
        brand_id, record_type, insight, supporting_data, related_content_id, generated_by_agent_id, status
      ) VALUES (
        ${brandId}::uuid, ${recordType}, ${insight},
        ${JSON.stringify(supporting)}::jsonb, ${related}::uuid, ${agentId}, 'pending_review'
      )
    `;
    blocked.add(recordType);
    created += 1;
  }

  return { brandId, created, skipped: created ? null : '本週已有採用中的建議，或這次回來的洞察碰了不可宣稱' };
}

export async function analyzeAllBrandPerformance(env: Env): Promise<AnalyzeBrandResult[]> {
  const sql = getSql(env);
  const brands = await sql`SELECT id FROM brands WHERE is_active = true`;
  const out: AnalyzeBrandResult[] = [];
  for (const row of brands as { id: string }[]) {
    try {
      out.push(await analyzeBrandPerformance(env, row.id));
    } catch (e) {
      console.error('[performance-learn] 品牌分析失敗', row.id, e);
      out.push({ brandId: row.id, created: 0, skipped: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
