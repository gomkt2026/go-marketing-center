import type { Env } from './env';
import { getSql } from './db';
import { isSuperAdmin, type AuthUser } from './auth';

export interface MeetingBrand {
  agentId: string;
  brandId: string;
  brandSlug: string;
  brandName: string;
  orgId: string | null;
}

/** 對外人物有沒有開啟。舊資料沒有這個欄位，視為開啟。 */
export function personaEnabled(persona: Record<string, unknown> | null | undefined): boolean {
  return persona?.publicPersona !== false;
}

export async function meetingBrands(env: Env, meetingId: string): Promise<MeetingBrand[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT a.id AS agent_id, b.id AS brand_id, b.slug, b.name, b.organization_id
    FROM meeting_participants mp
    JOIN ai_agents a ON a.id = mp.agent_id
    JOIN brands b ON b.id = a.brand_id
    WHERE mp.meeting_id = ${meetingId}::uuid
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    agentId: String(r.agent_id),
    brandId: String(r.brand_id),
    brandSlug: String(r.slug),
    brandName: String(r.name),
    orgId: (r.organization_id as string | null) ?? null,
  }));
}

/** 沒有組織的品牌各自算一個組織，不會被當成同一家。 */
export function orgCount(brands: Array<{ orgId: string | null; brandId: string }>): number {
  return new Set(brands.map((b) => b.orgId ?? `brand:${b.brandId}`)).size;
}

/** 會議裡只要有一個品牌看不到，就不能看這場會議。 */
export function canSeeMeeting(user: AuthUser, hostBrandId: string | null, brandIds: string[]): boolean {
  if (isSuperAdmin(user)) return true;
  if (!hostBrandId || !user.brandIds.includes(hostBrandId)) return false;
  return brandIds.every((id) => user.brandIds.includes(id));
}
