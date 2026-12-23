import type { Env } from './env';
import { getSql } from './db';

export interface HomigoGuideDoc {
  title: string;
  extractedText: string;
  pagePaths: string[];
}

async function ensureHomigoDocs(env: Env): Promise<void> {
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS homigo_product_docs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      version TEXT NOT NULL,
      role TEXT NOT NULL,
      feature_id TEXT NOT NULL,
      title TEXT NOT NULL,
      guide TEXT NOT NULL,
      page_path TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (role, feature_id)
    )
  `;
}

export async function loadHomigoGuideDocs(env: Env, role: string): Promise<HomigoGuideDoc[]> {
  await ensureHomigoDocs(env);
  const sql = getSql(env);
  const cached = await sql`
    SELECT title, guide, page_path FROM homigo_product_docs
    WHERE role = ${role}
    ORDER BY title
  `;
  if (!env.HOMIGO_PRODUCT_MCP_URL || !env.HOMIGO_PRODUCT_MCP_KEY) {
    return (cached as Array<{ title: string; guide: string; page_path: string | null }>).map((row) => ({
      title: row.title,
      extractedText: row.guide,
      pagePaths: row.page_path ? [row.page_path] : [],
    }));
  }
  try {
    const res = await fetch(env.HOMIGO_PRODUCT_MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.HOMIGO_PRODUCT_MCP_KEY}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_features', arguments: { role } } }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`Homigo MCP ${res.status}`);
    const data = await res.json() as { result?: { features?: Array<{ id?: string; title?: string; path?: string }> } };
    const features = data.result?.features ?? [];
    for (const feature of features.slice(0, 40)) {
      if (!feature.id || !feature.title) continue;
      const guideRes = await fetch(env.HOMIGO_PRODUCT_MCP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.HOMIGO_PRODUCT_MCP_KEY}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_feature_guide', arguments: { feature_id: feature.id, role } },
        }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!guideRes.ok) continue;
      const guideData = await guideRes.json() as { result?: { guide?: string; version?: string } };
      const guide = guideData.result?.guide?.trim();
      if (!guide) continue;
      await sql`
        INSERT INTO homigo_product_docs (version, role, feature_id, title, guide, page_path, updated_at)
        VALUES (${guideData.result?.version ?? 'unknown'}, ${role}, ${feature.id}, ${feature.title}, ${guide}, ${feature.path ?? null}, now())
        ON CONFLICT (role, feature_id) DO UPDATE SET
          version = EXCLUDED.version,
          title = EXCLUDED.title,
          guide = EXCLUDED.guide,
          page_path = EXCLUDED.page_path,
          updated_at = now()
      `;
    }
  } catch (e) {
    console.error('[homigo-mcp] 讀取失敗，改用最後一版說明', e instanceof Error ? e.message : e);
  }
  const rows = await sql`
    SELECT title, guide, page_path FROM homigo_product_docs
    WHERE role = ${role}
    ORDER BY title
  `;
  return (rows as Array<{ title: string; guide: string; page_path: string | null }>).map((row) => ({
    title: row.title,
    extractedText: row.guide,
    pagePaths: row.page_path ? [row.page_path] : [],
  }));
}
