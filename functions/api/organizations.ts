import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_shared/env';
import { requireAuth } from '../_shared/auth';
import { json, error, failLoad } from '../_shared/response';
import { listOrganizations } from '../_shared/brand-settings';
import { orgIdsForUser } from '../_shared/org-access';
import { getSql } from '../_shared/db';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    const organizations = await listOrganizations(context.env);
    if (auth.role === 'super_admin') return json({ organizations });
    const allowed = new Set(await orgIdsForUser(context.env, auth));
    return json({ organizations: organizations.filter((org) => allowed.has(org.id)) });
  } catch (e) {
    return failLoad('organizations', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有管理者可以新增組織', 403);
  const body = await context.request.json().catch(() => ({})) as { name?: string; slug?: string };
  const name = (body.name ?? '').trim();
  const slug = (body.slug ?? name).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!name) return error('請填組織名稱', 400);
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(slug)) return error('組織代碼需為英文小寫、數字或連字號', 400);
  const sql = getSql(context.env);
  try {
    const rows = await sql`
      INSERT INTO organizations (slug, name) VALUES (${slug}, ${name})
      RETURNING id, slug, name
    `;
    const org = rows[0] as { id: string; slug: string; name: string };
    await sql`
      INSERT INTO organization_members (organization_id, user_id, role)
      VALUES (${org.id}::uuid, ${auth.id}::uuid, ${auth.role === 'super_admin' ? 'super_admin' : 'brand_manager'}::user_role)
      ON CONFLICT (organization_id, user_id) DO NOTHING
    `;
    return json({ organization: org }, 201);
  } catch (e) {
    return error(e instanceof Error ? e.message : '新增組織失敗', 400);
  }
};
