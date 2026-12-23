import type { Env } from './env';
import { getSql } from './db';
import type { AuthUser } from './auth';
import { isSuperAdmin } from './auth';

export async function orgIdsForUser(env: Env, user: AuthUser): Promise<string[]> {
  if (isSuperAdmin(user)) {
    const sql = getSql(env);
    const rows = await sql`SELECT id FROM organizations ORDER BY name`;
    return (rows as { id: string }[]).map((r) => r.id);
  }
  const sql = getSql(env);
  const rows = await sql`
    SELECT organization_id FROM organization_members WHERE user_id = ${user.id}::uuid
  `;
  return (rows as { organization_id: string }[]).map((r) => r.organization_id);
}

export async function canViewOrg(env: Env, user: AuthUser, organizationId: string): Promise<boolean> {
  if (isSuperAdmin(user)) return true;
  const ids = await orgIdsForUser(env, user);
  return ids.includes(organizationId);
}

export async function canManageOrg(env: Env, user: AuthUser, organizationId: string): Promise<boolean> {
  if (isSuperAdmin(user)) return true;
  const sql = getSql(env);
  const rows = await sql`
    SELECT role FROM organization_members
    WHERE organization_id = ${organizationId}::uuid AND user_id = ${user.id}::uuid
    LIMIT 1
  `;
  const role = (rows[0] as { role?: string } | undefined)?.role;
  return role === 'brand_manager' || role === 'super_admin';
}
