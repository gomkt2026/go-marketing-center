import type { Env } from './env';
import type { AuthUser } from './auth';
import { getAuthUserById } from './auth';
import { getSql } from './db';
import { decryptToken, encryptToken } from './crypto';
import { ensureOrgAiSchema } from './org-ai-schema';

export interface McpKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface McpPrincipal {
  keyId: string;
  user: AuthUser;
  /** 品牌 Agent 金鑰只綁一個品牌；個人金鑰為 null。 */
  brandId: string | null;
  brandSlug: string | null;
  /** 組織金鑰（製作、審核、海巡）只綁一個組織；其他金鑰為 null。 */
  organizationId: string | null;
  keyRole: OrgKeyRole | null;
  agent: 'muse' | 'grokbot' | null;
  connectorId: string | null;
}

const RATE_LIMIT = 60;
/** 製作金鑰由整個組織的品牌共用，額度放寬 */
const PRODUCE_RATE_LIMIT = 240;
let tablesReady = false;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generateMcpToken(): string {
  return `gmc_${bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export async function ensureMcpTables(env: Env): Promise<void> {
  if (tablesReady) return;
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS mcp_api_keys (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      key_prefix   TEXT NOT NULL,
      last_used_at TIMESTAMPTZ,
      revoked_at   TIMESTAMPTZ,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_user
    ON mcp_api_keys (user_id, created_at DESC)
  `;
  await sql`ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE`;
  await sql`ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS key_role TEXT`;
  await sql`ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS key_enc TEXT`;
  await sql`
    CREATE TABLE IF NOT EXISTS mcp_tool_calls (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      key_id     UUID NOT NULL REFERENCES mcp_api_keys(id) ON DELETE CASCADE,
      tool_name  TEXT NOT NULL,
      brand_slug TEXT,
      ok         BOOLEAN NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS idx_mcp_tool_calls_key_time
    ON mcp_tool_calls (key_id, created_at DESC)
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS mcp_upload_tokens (
      token_hash TEXT PRIMARY KEY,
      key_id     UUID NOT NULL REFERENCES mcp_api_keys(id) ON DELETE CASCADE,
      user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      brand_id   UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      caption    TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at    TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  // 金鑰用途的限制只在這裡建立，不會改回舊的
  await ensureOrgAiSchema(env);
  tablesReady = true;
}

function mapKey(row: Record<string, unknown>): McpKeyRow {
  return {
    id: String(row.id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  };
}

export async function listMcpKeys(env: Env, userId: string): Promise<McpKeyRow[]> {
  await ensureMcpTables(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, name, key_prefix, last_used_at, revoked_at, created_at
    FROM mcp_api_keys
    WHERE user_id = ${userId}::uuid AND brand_id IS NULL AND organization_id IS NULL
    ORDER BY created_at DESC
    LIMIT 30
  `;
  return (rows as Record<string, unknown>[]).map(mapKey);
}

export async function createMcpKey(env: Env, userId: string, name: string): Promise<{ token: string; key: McpKeyRow }> {
  await ensureMcpTables(env);
  const token = generateMcpToken();
  const keyHash = await hashToken(token);
  const keyPrefix = token.slice(0, 12);
  const label = name.trim().slice(0, 40) || '我的連接器';
  const sql = getSql(env);
  const rows = await sql`
    INSERT INTO mcp_api_keys (user_id, name, key_hash, key_prefix)
    VALUES (${userId}::uuid, ${label}, ${keyHash}, ${keyPrefix})
    RETURNING id, name, key_prefix, last_used_at, revoked_at, created_at
  `;
  return { token, key: mapKey(rows[0] as Record<string, unknown>) };
}

export type OrgKeyRole = 'review' | 'patrol' | 'produce';
export interface OrgKeyRow extends McpKeyRow { role: OrgKeyRole; superseded: boolean; pingAt: string | null; listAt: string | null; createdBy: string | null; canReveal: boolean }

/** 換新的製作金鑰後，舊的最多再用幾天 */
const SUPERSEDED_DAYS = 7;

/**
 * 組織金鑰。呼叫前要先確認是這個組織的管理者。
 * 製作金鑰每個組織只有一把有效；replace 時舊的先留著，確認新連線後再撤銷。
 */
export async function createOrgKey(
  env: Env, userId: string, organizationId: string, role: OrgKeyRole, name: string, replace = false,
): Promise<{ ok: true; token: string; key: McpKeyRow } | { ok: false; error: string }> {
  await ensureMcpTables(env);
  const token = generateMcpToken();
  const keyHash = await hashToken(token);
  const keyEnc = await encryptToken(env, token);
  const sql = getSql(env);
  const label = name.trim().slice(0, 40) || '組織連線';
  try {
    // 換新金鑰時，上一把還沒撤銷的舊金鑰先撤掉，最多只會有一新一舊
    if (role === 'produce' && replace) {
      await sql`UPDATE mcp_api_keys SET revoked_at = now() WHERE organization_id = ${organizationId}::uuid AND key_role = 'produce' AND superseded_at IS NOT NULL AND revoked_at IS NULL`;
      await sql`UPDATE mcp_api_keys SET superseded_at = now() WHERE organization_id = ${organizationId}::uuid AND key_role = 'produce' AND superseded_at IS NULL AND revoked_at IS NULL`;
    }
    const rows = await sql`
      INSERT INTO mcp_api_keys (user_id, name, key_hash, key_enc, key_prefix, organization_id, key_role)
      VALUES (${userId}::uuid, ${label}, ${keyHash}, ${keyEnc}, ${token.slice(0, 12)}, ${organizationId}::uuid, ${role})
      RETURNING id, name, key_prefix, last_used_at, revoked_at, created_at
    `;
    return { ok: true, token, key: mapKey(rows[0] as Record<string, unknown>) };
  } catch (e) {
    if (String((e as { message?: string }).message ?? e).includes('uq_mcp_api_keys_org_produce')) {
      return { ok: false, error: '這個組織已經有一把有效的共用製作金鑰，要更換請按「重新產生」' };
    }
    throw e;
  }
}

/** 同一個組織的管理者都看得到，不限建立的人。 */
export async function listOrgKeys(env: Env, organizationId: string): Promise<OrgKeyRow[]> {
  await ensureMcpTables(env);
  const rows = await getSql(env)`
    SELECT k.id, k.name, k.key_prefix, k.last_used_at, k.revoked_at, k.created_at, k.key_role, k.superseded_at, k.ping_at, k.list_at, k.key_enc IS NOT NULL AS can_reveal, u.display_name
    FROM mcp_api_keys k LEFT JOIN users u ON u.id = k.user_id
    WHERE k.organization_id = ${organizationId}::uuid AND k.revoked_at IS NULL AND k.key_role IN ('review', 'patrol', 'produce')
      AND (k.superseded_at IS NULL OR k.superseded_at > now() - make_interval(days => ${SUPERSEDED_DAYS}::int))
    ORDER BY k.key_role, k.created_at DESC LIMIT 50
  `;
  return (rows as Record<string, unknown>[]).map((row) => ({
    ...mapKey(row), role: row.key_role as OrgKeyRole, superseded: Boolean(row.superseded_at),
    pingAt: row.ping_at ? String(row.ping_at) : null, listAt: row.list_at ? String(row.list_at) : null, createdBy: (row.display_name as string | null) ?? null,
    canReveal: Boolean(row.can_reveal),
  }));
}

/** 組織管理者之後還能再取出同一把金鑰。舊資料若當初沒加密保存，就取不回來。 */
export async function revealOrgKey(env: Env, organizationId: string, keyId: string): Promise<{ ok: true; token: string; role: OrgKeyRole } | { ok: false; error: string }> {
  await ensureMcpTables(env);
  const rows = await getSql(env)`
    SELECT key_enc, key_role FROM mcp_api_keys
    WHERE id = ${keyId}::uuid AND organization_id = ${organizationId}::uuid AND revoked_at IS NULL
      AND key_role IN ('review', 'patrol', 'produce')
    LIMIT 1
  `;
  const row = rows[0] as { key_enc: string | null; key_role: OrgKeyRole } | undefined;
  if (!row) return { ok: false, error: '找不到這把金鑰，或已經撤銷' };
  if (!row.key_enc) return { ok: false, error: '這把金鑰建立時還沒保存，無法再顯示。請重新產生一次，之後就能重複複製' };
  try {
    return { ok: true, token: await decryptToken(env, row.key_enc), role: row.key_role };
  } catch {
    return { ok: false, error: '金鑰讀取失敗，請重新產生一次' };
  }
}

export async function revokeOrgKey(env: Env, organizationId: string, keyId: string): Promise<boolean> {
  await ensureMcpTables(env);
  const rows = await getSql(env)`
    UPDATE mcp_api_keys SET revoked_at = now()
    WHERE id = ${keyId}::uuid AND organization_id = ${organizationId}::uuid AND revoked_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

export async function revokeMcpKey(env: Env, userId: string, keyId: string): Promise<boolean> {
  await ensureMcpTables(env);
  const sql = getSql(env);
  const rows = await sql`
    UPDATE mcp_api_keys
    SET revoked_at = now()
    WHERE id = ${keyId}::uuid AND user_id = ${userId}::uuid AND revoked_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

export function readMcpToken(request: Request): string | null {
  const header = request.headers.get('x-api-key')?.trim();
  if (header) return header;
  const auth = request.headers.get('authorization') ?? '';
  const match = auth.match(/^Bearer\s+(\S+)/i);
  if (match?.[1]?.trim()) return match[1].trim();
  const raw = auth.trim();
  if (raw.startsWith('gmc_')) return raw;
  return null;
}

export async function authenticateMcp(env: Env, token: string | null): Promise<McpPrincipal | null> {
  if (!token?.startsWith('gmc_')) return null;
  await ensureMcpTables(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT k.id, k.user_id, k.brand_id, k.agent, k.organization_id, k.key_role, b.slug AS brand_slug, c.id AS connector_id
    FROM mcp_api_keys k
    LEFT JOIN brands b ON b.id = k.brand_id
    LEFT JOIN brand_agent_connectors c ON c.mcp_key_id = k.id
    WHERE k.key_hash = ${await hashToken(token)} AND k.revoked_at IS NULL
      AND (k.superseded_at IS NULL OR k.superseded_at > now() - make_interval(days => ${SUPERSEDED_DAYS}::int))
    LIMIT 1
  `;
  const row = rows[0] as {
    id: string; user_id: string; brand_id: string | null; agent: string | null;
    organization_id: string | null; key_role: string | null; brand_slug: string | null; connector_id: string | null;
  } | undefined;
  if (!row) return null;
  // 沒見過的用途一律拒絕，不能退回成個人金鑰
  if (row.key_role !== null && !['review', 'patrol', 'produce'].includes(row.key_role)) return null;
  if (Boolean(row.organization_id) !== Boolean(row.key_role) || (row.organization_id && row.brand_id)) return null;
  const keyRole = row.key_role as OrgKeyRole | null;
  const user = await getAuthUserById(env, row.user_id);
  if (!user) return null;
  const agent = row.agent === 'muse' || row.agent === 'grokbot' ? row.agent : null;
  if (row.brand_id && row.brand_slug) {
    const scoped: AuthUser = {
      ...user,
      role: user.role === 'viewer' ? 'viewer' : 'brand_manager',
      brandIds: [row.brand_id],
      brandSlugs: [row.brand_slug],
    };
    return { keyId: row.id, user: scoped, brandId: row.brand_id, brandSlug: row.brand_slug, organizationId: null, keyRole, agent, connectorId: row.connector_id };
  }
  if (row.organization_id) {
    // 組織金鑰不當成集團管理者，否則會看到其他組織。每次都重新查，新增或移出的品牌立即生效
    const brands = await sql`
      SELECT id, slug FROM brands
      WHERE organization_id = ${row.organization_id}::uuid AND is_active = true
    `;
    const scoped: AuthUser = {
      ...user,
      role: user.role === 'viewer' ? 'viewer' : 'brand_manager',
      brandIds: (brands as Array<{ id: string }>).map((brand) => brand.id),
      brandSlugs: (brands as Array<{ slug: string }>).map((brand) => brand.slug),
    };
    return { keyId: row.id, user: scoped, brandId: null, brandSlug: null, organizationId: row.organization_id, keyRole, agent: null, connectorId: null };
  }
  return { keyId: row.id, user, brandId: null, brandSlug: null, organizationId: null, keyRole, agent, connectorId: null };
}

export async function touchMcpKey(env: Env, keyId: string): Promise<void> {
  const sql = getSql(env);
  await sql`UPDATE mcp_api_keys SET last_used_at = now() WHERE id = ${keyId}::uuid`;
}

export async function allowMcpCall(env: Env, keyId: string, keyRole: OrgKeyRole | null = null): Promise<boolean> {
  const limit = keyRole === 'produce' ? PRODUCE_RATE_LIMIT : RATE_LIMIT;
  const bucket = Math.floor(Date.now() / 60_000);
  if (env.CACHE) {
    const kvKey = `mcp:rl:${keyId}:${bucket}`;
    const current = Number(await env.CACHE.get(kvKey) ?? '0');
    if (current >= limit) return false;
    await env.CACHE.put(kvKey, String(current + 1), { expirationTtl: 120 });
    return true;
  }
  const sql = getSql(env);
  const rows = await sql`
    SELECT count(*)::int AS n FROM mcp_tool_calls
    WHERE key_id = ${keyId}::uuid AND created_at > now() - interval '1 minute'
  `;
  return Number((rows[0] as { n?: number } | undefined)?.n ?? 0) < limit;
}

export async function logMcpCall(
  env: Env,
  keyId: string,
  toolName: string,
  brandSlug: string | null,
  ok: boolean,
): Promise<void> {
  try {
    const sql = getSql(env);
    await sql`
      INSERT INTO mcp_tool_calls (key_id, tool_name, brand_slug, ok)
      VALUES (${keyId}::uuid, ${toolName.slice(0, 80)}, ${brandSlug}, ${ok})
    `;
  } catch (e) {
    console.error('[mcp] 呼叫紀錄寫入失敗', e);
  }
}
