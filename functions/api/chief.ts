import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_shared/env';
import { requireSuperAdmin } from '../_shared/auth';
import { json } from '../_shared/response';
import { buildPlatformChiefBrief, loadPlatformChiefSnapshot } from '../_shared/chief';
import { getSql } from '../_shared/db';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  const snapshot = await loadPlatformChiefSnapshot(context.env);
  const sql = getSql(context.env);
  const latest = await sql`
    SELECT model, metrics, gaps, advice, created_at
    FROM chief_briefs
    WHERE brand_id IS NULL AND organization_id IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `.catch(() => []);
  return json({ ...snapshot, latest: latest[0] ?? null });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  return json(await buildPlatformChiefBrief(context.env));
};
