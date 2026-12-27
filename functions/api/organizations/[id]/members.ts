import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, forbidden } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { canManageOrg } from '../../../_shared/org-access';

const ORG_ROLES = new Set(['brand_manager', 'brand_editor', 'viewer']);

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const organizationId = context.params.id as string;
  if (auth.role !== 'super_admin') {
    const sql = getSql(context.env);
    const mine = await sql`
      SELECT 1 FROM organization_members
      WHERE organization_id = ${organizationId}::uuid AND user_id = ${auth.id}::uuid
      LIMIT 1
    `;
    if (!mine.length) return forbidden();
  }
  const sql = getSql(context.env);
  const rows = await sql`
    SELECT om.user_id, om.role, u.display_name, u.username, u.email
    FROM organization_members om
    JOIN users u ON u.id = om.user_id
    WHERE om.organization_id = ${organizationId}::uuid
    ORDER BY u.display_name
  `;
  const candidates = (await canManageOrg(context.env, auth, organizationId))
    ? await sql`
        SELECT id, display_name, username FROM users WHERE is_active = true ORDER BY display_name
      `
    : [];
  return json({
    members: (rows as Record<string, unknown>[]).map((r) => ({
      userId: r.user_id,
      role: r.role,
      displayName: r.display_name,
      username: r.username,
      email: r.email,
    })),
    candidates: (candidates as Record<string, unknown>[]).map((r) => ({
      id: r.id, displayName: r.display_name, username: r.username,
    })),
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const organizationId = context.params.id as string;
  if (!(await canManageOrg(context.env, auth, organizationId))) return forbidden('只有組織管理者可以改成員');
  const body = await context.request.json().catch(() => ({})) as { userId?: string; role?: string };
  if (!body.userId) return error('缺少 userId', 400);
  const role = ORG_ROLES.has(body.role ?? '') ? body.role : 'viewer';
  const sql = getSql(context.env);
  await sql`
    INSERT INTO organization_members (organization_id, user_id, role)
    VALUES (${organizationId}::uuid, ${body.userId}::uuid, ${role}::user_role)
    ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role
  `;
  return json({ ok: true });
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const organizationId = context.params.id as string;
  if (!(await canManageOrg(context.env, auth, organizationId))) return forbidden('只有組織管理者可以改成員');
  const userId = new URL(context.request.url).searchParams.get('userId');
  if (!userId) return error('缺少 userId', 400);
  const sql = getSql(context.env);
  await sql`
    DELETE FROM organization_members
    WHERE organization_id = ${organizationId}::uuid AND user_id = ${userId}::uuid
  `;
  return json({ ok: true });
};
