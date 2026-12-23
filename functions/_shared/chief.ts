import type { Env } from './env';
import { getSql } from './db';
import { aiChatJson } from './ai';

export interface ChiefMetrics {
  published28: number | null;
  failed28: number | null;
  impressions28: number | null;
  comments28: number | null;
  pendingConfirmations: number | null;
  scheduledUpcoming: number | null;
}

export interface ChiefAdvice {
  title: string;
  detail: string;
  evidence: string;
}

export async function loadChiefMetrics(env: Env, brandId: string): Promise<{ metrics: ChiefMetrics; gaps: string[] }> {
  const sql = getSql(env);
  const gaps: string[] = [];
  const jobRows = await sql`
    SELECT
      count(*) FILTER (WHERE pj.status = 'published' AND pj.published_at >= now() - interval '28 days')::int AS published28,
      count(*) FILTER (WHERE pj.status = 'failed' AND pj.updated_at >= now() - interval '28 days')::int AS failed28,
      count(*) FILTER (WHERE pj.status IN ('queued', 'scheduled'))::int AS scheduled_upcoming
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE c.brand_id = ${brandId}::uuid
  `;
  const perfRows = await sql`
    SELECT
      sum(pr.impressions)::int AS impressions28,
      sum(pr.comments)::int AS comments28,
      count(*)::int AS reports
    FROM performance_reports pr
    JOIN publishing_jobs pj ON pj.id = pr.publishing_job_id
    JOIN contents c ON c.id = pj.content_id
    WHERE c.brand_id = ${brandId}::uuid
      AND pj.published_at >= now() - interval '28 days'
  `;
  const pendingRows = await sql`
    SELECT count(*)::int AS n FROM pending_confirmations
    WHERE brand_id = ${brandId}::uuid AND status = 'pending'
  `.catch(() => [{ n: 0 }]);

  const jobs = (jobRows[0] ?? {}) as Record<string, number | null>;
  const perf = (perfRows[0] ?? {}) as Record<string, number | null>;
  const reports = Number(perf.reports ?? 0);
  if (reports === 0) gaps.push('近 28 天沒有成效回報，曝光與留言不能當成 0。');

  return {
    metrics: {
      published28: jobs.published28 ?? 0,
      failed28: jobs.failed28 ?? 0,
      impressions28: reports === 0 ? null : (perf.impressions28 ?? null),
      comments28: reports === 0 ? null : (perf.comments28 ?? null),
      pendingConfirmations: Number((pendingRows[0] as { n?: number } | undefined)?.n ?? 0),
      scheduledUpcoming: jobs.scheduled_upcoming ?? 0,
    },
    gaps,
  };
}

export async function buildChiefBrief(env: Env, brand: { id: string; name: string; slug: string }) {
  const { metrics, gaps } = await loadChiefMetrics(env, brand.id);
  let searchConsole: Awaited<ReturnType<typeof import('./search-console').loadHomigoSearchConsole>> | null = null;
  if (brand.slug === 'homigo') {
    const { loadHomigoSearchConsole } = await import('./search-console');
    searchConsole = await loadHomigoSearchConsole(env);
    if (searchConsole.connected && searchConsole.gap) gaps.push(searchConsole.gap);
  }
  let advice: ChiefAdvice[] = [];
  if (gaps.length && metrics.published28 === 0) {
    advice = [{
      title: '資料不足，先不要下結論',
      detail: '目前缺少足夠的發布或成效資料。',
      evidence: gaps.join(' '),
    }];
  } else {
    try {
      const result = await aiChatJson<{ advice?: ChiefAdvice[] }>(env, 'chief', {
        messages: [
          {
            role: 'system',
            content: '你是品牌行銷 Chief。只能根據提供的數字說話。資料不足就明講，不要補數字。用繁體中文。回 JSON：{"advice":[{"title":"","detail":"","evidence":""}]}',
          },
          {
            role: 'user',
            content: JSON.stringify({ brand: brand.name, metrics, gaps, searchConsole }),
          },
        ],
        maxTokens: 1200,
      });
      advice = Array.isArray(result.advice) ? result.advice.slice(0, 5) : [];
    } catch (e) {
      gaps.push(e instanceof Error ? e.message : 'Chief 模型暫時無法產生建議');
    }
  }

  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS chief_briefs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id UUID REFERENCES brands(id) ON DELETE CASCADE,
      organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      metrics JSONB NOT NULL DEFAULT '{}',
      gaps JSONB NOT NULL DEFAULT '[]',
      advice JSONB NOT NULL DEFAULT '[]',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  const modelRows = await sql`SELECT model FROM ai_model_settings WHERE purpose = 'chief' LIMIT 1`.catch(() => []);
  const model = (modelRows[0] as { model?: string } | undefined)?.model ?? 'claude-opus-5-6';
  await sql`
    INSERT INTO chief_briefs (brand_id, model, metrics, gaps, advice)
    VALUES (
      ${brand.id}::uuid, ${model},
      ${JSON.stringify(metrics)}::jsonb,
      ${JSON.stringify(gaps)}::jsonb,
      ${JSON.stringify(advice)}::jsonb
    )
  `;
  return { metrics, gaps, advice, model, searchConsole };
}

export async function loadOrgChiefSnapshot(env: Env, organizationId: string) {
  const sql = getSql(env);
  const orgRows = await sql`SELECT id, slug, name FROM organizations WHERE id = ${organizationId}::uuid LIMIT 1`;
  const org = orgRows[0] as { id: string; slug: string; name: string } | undefined;
  if (!org) return null;
  const brands = await sql`
    SELECT id, slug, name FROM brands
    WHERE organization_id = ${organizationId}::uuid AND is_active = true
    ORDER BY name
  `;
  const brandRows = brands as Array<{ id: string; slug: string; name: string }>;
  const items = [];
  const gaps: string[] = [];
  for (const brand of brandRows) {
    const snapshot = await loadChiefMetrics(env, brand.id);
    items.push({ brand, ...snapshot });
    if (snapshot.gaps.length) gaps.push(`${brand.name}：${snapshot.gaps.join(' ')}`);
  }
  if (!brandRows.length) gaps.push('這個組織還沒有啟用中的品牌。');
  return { organization: org, brands: items, gaps };
}

export async function buildOrgChiefBrief(env: Env, organizationId: string) {
  const snapshot = await loadOrgChiefSnapshot(env, organizationId);
  if (!snapshot) throw new Error('找不到這個組織');
  const metrics = {
    brandCount: snapshot.brands.length,
    published28: snapshot.brands.reduce((n, item) => n + Number(item.metrics.published28 ?? 0), 0),
    failed28: snapshot.brands.reduce((n, item) => n + Number(item.metrics.failed28 ?? 0), 0),
  };
  let advice: ChiefAdvice[] = [];
  if (snapshot.gaps.length && metrics.published28 === 0) {
    advice = [{ title: '資料不足，先不要下結論', detail: '組織內品牌缺少足夠成效資料。', evidence: snapshot.gaps.join(' ') }];
  } else {
    try {
      const result = await aiChatJson<{ advice?: ChiefAdvice[] }>(env, 'chief', {
        messages: [
          { role: 'system', content: '你是組織行銷 Chief。只能比較旗下品牌的真實數字。資料不足就明講。用繁體中文。回 JSON：{"advice":[{"title":"","detail":"","evidence":""}]}' },
          { role: 'user', content: JSON.stringify(snapshot) },
        ],
        maxTokens: 1200,
      });
      advice = Array.isArray(result.advice) ? result.advice.slice(0, 5) : [];
    } catch (e) {
      snapshot.gaps.push(e instanceof Error ? e.message : 'Chief 模型暫時無法產生建議');
    }
  }
  const sql = getSql(env);
  const modelRows = await sql`SELECT model FROM ai_model_settings WHERE purpose = 'chief' LIMIT 1`.catch(() => []);
  const model = (modelRows[0] as { model?: string } | undefined)?.model ?? 'claude-opus-5-6';
  await sql`
    INSERT INTO chief_briefs (organization_id, model, metrics, gaps, advice)
    VALUES (${organizationId}::uuid, ${model}, ${JSON.stringify({ ...metrics, brands: snapshot.brands })}::jsonb, ${JSON.stringify(snapshot.gaps)}::jsonb, ${JSON.stringify(advice)}::jsonb)
  `;
  return { ...snapshot, metrics, advice, model };
}

export async function loadPlatformChiefSnapshot(env: Env) {
  const sql = getSql(env);
  const orgs = await sql`SELECT id, slug, name FROM organizations ORDER BY name`;
  const items = [];
  const gaps: string[] = [];
  for (const org of orgs as Array<{ id: string; slug: string; name: string }>) {
    const snapshot = await loadOrgChiefSnapshot(env, org.id);
    if (!snapshot) continue;
    items.push(snapshot);
    if (snapshot.gaps.length) gaps.push(`${org.name}：${snapshot.gaps.join(' ')}`);
  }
  return { organizations: items, gaps };
}

export async function buildPlatformChiefBrief(env: Env) {
  const snapshot = await loadPlatformChiefSnapshot(env);
  const metrics = {
    organizationCount: snapshot.organizations.length,
    published28: snapshot.organizations.reduce((n, org) => n + org.brands.reduce((m, item) => m + Number(item.metrics.published28 ?? 0), 0), 0),
  };
  let advice: ChiefAdvice[] = [];
  if (snapshot.gaps.length && metrics.published28 === 0) {
    advice = [{ title: '資料不足，先不要下結論', detail: '平台缺少足夠成效資料。', evidence: snapshot.gaps.join(' ') }];
  } else {
    try {
      const result = await aiChatJson<{ advice?: ChiefAdvice[] }>(env, 'chief', {
        messages: [
          { role: 'system', content: '你是平台行銷 Chief。只能比較各組織的真實數字。資料不足就明講。用繁體中文。回 JSON：{"advice":[{"title":"","detail":"","evidence":""}]}' },
          { role: 'user', content: JSON.stringify(snapshot) },
        ],
        maxTokens: 1200,
      });
      advice = Array.isArray(result.advice) ? result.advice.slice(0, 5) : [];
    } catch (e) {
      snapshot.gaps.push(e instanceof Error ? e.message : 'Chief 模型暫時無法產生建議');
    }
  }
  const sql = getSql(env);
  const modelRows = await sql`SELECT model FROM ai_model_settings WHERE purpose = 'chief' LIMIT 1`.catch(() => []);
  const model = (modelRows[0] as { model?: string } | undefined)?.model ?? 'claude-opus-5-6';
  await sql`
    INSERT INTO chief_briefs (model, metrics, gaps, advice)
    VALUES (${model}, ${JSON.stringify({ ...metrics, organizations: snapshot.organizations })}::jsonb, ${JSON.stringify(snapshot.gaps)}::jsonb, ${JSON.stringify(advice)}::jsonb)
  `;
  return { ...snapshot, metrics, advice, model };
}
