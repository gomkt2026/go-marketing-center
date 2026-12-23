import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { buildChiefBrief, loadChiefMetrics } from '../../../_shared/chief';
import { getSql } from '../../../_shared/db';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const snapshot = await loadChiefMetrics(context.env, brand.id);
  if (brand.slug === 'homigo') {
    const { loadHomigoSearchConsole } = await import('../../../_shared/search-console');
    const searchConsole = await loadHomigoSearchConsole(context.env);
    if (searchConsole.connected && searchConsole.gap) snapshot.gaps.push(searchConsole.gap);
    return json({
      ...snapshot,
      searchConsole,
      latest: await latestBrief(context.env, brand.id),
    });
  }
  return json({
    ...snapshot,
    latest: await latestBrief(context.env, brand.id),
  });
};

async function latestBrief(env: Env, brandId: string) {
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
  `.catch(() => []);
  const latest = await sql`
    SELECT model, metrics, gaps, advice, created_at
    FROM chief_briefs
    WHERE brand_id = ${brandId}::uuid
    ORDER BY created_at DESC
    LIMIT 1
  `.catch(() => []);
  const row = latest[0] as Record<string, unknown> | undefined;
  const parse = (value: unknown) => {
    if (typeof value === 'string') {
      try { return JSON.parse(value); } catch { return value; }
    }
    return value;
  };
  return row ? { ...row, metrics: parse(row.metrics), gaps: parse(row.gaps), advice: parse(row.advice) } : null;
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以產生建議', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  return json(await buildChiefBrief(context.env, brand));
};
