import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, forbidden } from '../../../_shared/auth';
import { json, error } from '../../../_shared/response';
import { canManageOrg, canViewOrg } from '../../../_shared/org-access';
import { buildOrgChiefBrief, loadOrgChiefSnapshot } from '../../../_shared/chief';
import { getSql } from '../../../_shared/db';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const organizationId = context.params.id as string;
  if (!(await canViewOrg(context.env, auth, organizationId))) return forbidden();
  const snapshot = await loadOrgChiefSnapshot(context.env, organizationId);
  if (!snapshot) return error('找不到這個組織', 404);
  const sql = getSql(context.env);
  const latest = await sql`
    SELECT model, metrics, gaps, advice, created_at
    FROM chief_briefs
    WHERE organization_id = ${organizationId}::uuid AND brand_id IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `.catch(() => []);
  return json({ ...snapshot, latest: latest[0] ?? null });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const organizationId = context.params.id as string;
  if (!(await canManageOrg(context.env, auth, organizationId))) return forbidden('只有組織管理者可以產生建議');
  return json(await buildOrgChiefBrief(context.env, organizationId));
};
