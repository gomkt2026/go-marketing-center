import type { Env } from './env';
import { getSql } from './db';
import { decryptToken, encryptToken } from './crypto';

export type HomigoHelpSurface = 'liff' | 'cc';

export interface HomigoGuideDoc {
  title: string;
  extractedText: string;
  pagePaths: string[];
}

export interface HomigoMcpStatus {
  configured: boolean;
  connected: boolean;
  usingCache: boolean;
  version: string | null;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  executorAgent: string | null;
}

interface HomigoFeature {
  id?: string;
  title?: string;
  path?: string;
  paths?: string[];
  status?: string;
}

const SYNC_TTL_MS = 10 * 60 * 1000;
const ROLES = ['landlord', 'tenant', 'manager'] as const;
const SURFACES: HomigoHelpSurface[] = ['liff', 'cc'];

export function resolveHomigoSurface(role: string, source?: string | null): HomigoHelpSurface {
  const raw = (source ?? '').trim().toLowerCase();
  if (raw === 'liff') return 'liff';
  if (raw === 'cc' || raw === 'web' || raw === 'admin') return 'cc';
  return role === 'manager' ? 'cc' : 'liff';
}

async function ensureHomigoDocs(env: Env): Promise<void> {
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS homigo_product_docs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      version TEXT NOT NULL,
      role TEXT NOT NULL,
      surface TEXT NOT NULL DEFAULT 'liff',
      feature_id TEXT NOT NULL,
      title TEXT NOT NULL,
      guide TEXT NOT NULL,
      page_path TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (role, surface, feature_id)
    )
  `;
  await sql`ALTER TABLE homigo_product_docs ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'liff'`;
  await sql`ALTER TABLE homigo_product_docs DROP CONSTRAINT IF EXISTS homigo_product_docs_role_feature_id_key`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS homigo_product_docs_role_surface_feature
    ON homigo_product_docs (role, surface, feature_id)
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS homigo_product_sync (
      id TEXT PRIMARY KEY,
      version TEXT,
      last_checked_at TIMESTAMPTZ,
      last_ok_at TIMESTAMPTZ,
      last_error TEXT,
      connected BOOLEAN NOT NULL DEFAULT false
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS homigo_product_mcp_settings (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL,
      key_enc TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
}

export async function withHomigoMcpCreds(env: Env): Promise<Env> {
  if (env.HOMIGO_PRODUCT_MCP_URL && env.HOMIGO_PRODUCT_MCP_KEY) return env;
  await ensureHomigoDocs(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT url, key_enc FROM homigo_product_mcp_settings WHERE id = 'homigo' LIMIT 1
  `.catch(() => []);
  const row = rows[0] as { url?: string; key_enc?: string } | undefined;
  if (!row?.url || !row.key_enc) return env;
  try {
    const key = await decryptToken(env, row.key_enc);
    return { ...env, HOMIGO_PRODUCT_MCP_URL: row.url, HOMIGO_PRODUCT_MCP_KEY: key };
  } catch {
    return env;
  }
}

export async function saveHomigoMcpSettings(env: Env, url: string, key: string): Promise<void> {
  await ensureHomigoDocs(env);
  const sql = getSql(env);
  const keyEnc = await encryptToken(env, key);
  await sql`
    INSERT INTO homigo_product_mcp_settings (id, url, key_enc, updated_at)
    VALUES ('homigo', ${url}, ${keyEnc}, now())
    ON CONFLICT (id) DO UPDATE SET url = EXCLUDED.url, key_enc = EXCLUDED.key_enc, updated_at = now()
  `;
}

export async function listHomigoSyncedDocs(env: Env): Promise<Array<{
  role: string;
  surface: string;
  featureId: string;
  title: string;
  pagePath: string | null;
  version: string;
  updatedAt: string;
}>> {
  await ensureHomigoDocs(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT role, surface, feature_id, title, page_path, version, updated_at
    FROM homigo_product_docs
    ORDER BY role, surface, title
  `;
  return (rows as Array<Record<string, unknown>>).map((row) => ({
    role: String(row.role),
    surface: String(row.surface ?? 'liff'),
    featureId: String(row.feature_id),
    title: String(row.title),
    pagePath: row.page_path ? String(row.page_path) : null,
    version: String(row.version),
    updatedAt: String(row.updated_at),
  }));
}

function mapCached(rows: Array<{ title: string; guide: string; page_path: string | null }>): HomigoGuideDoc[] {
  return rows.map((row) => ({
    title: row.title,
    extractedText: row.guide,
    pagePaths: row.page_path ? [row.page_path] : [],
  }));
}

async function readCached(env: Env, role: string, surface: HomigoHelpSurface): Promise<HomigoGuideDoc[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT title, guide, page_path FROM homigo_product_docs
    WHERE role = ${role} AND surface = ${surface}
    ORDER BY title
  `;
  if ((rows as unknown[]).length) return mapCached(rows as Array<{ title: string; guide: string; page_path: string | null }>);
  const fallbackSurface = surface === 'cc' ? 'liff' : 'cc';
  const fallback = await sql`
    SELECT title, guide, page_path FROM homigo_product_docs
    WHERE role = ${role} AND surface = ${fallbackSurface}
    ORDER BY title
  `;
  if ((fallback as unknown[]).length) {
    return mapCached(fallback as Array<{ title: string; guide: string; page_path: string | null }>);
  }
  const legacy = await sql`
    SELECT title, guide, page_path FROM homigo_product_docs
    WHERE role = ${role}
    ORDER BY title
  `;
  return mapCached(legacy as Array<{ title: string; guide: string; page_path: string | null }>);
}

function parseToolPayload(rpc: {
  error?: { message?: string };
  result?: { content?: Array<{ text?: string }>; isError?: boolean; features?: HomigoFeature[]; guide?: string; version?: string };
}): Record<string, unknown> {
  if (rpc.error?.message) throw new Error(rpc.error.message);
  if (rpc.result?.isError) throw new Error(rpc.result.content?.[0]?.text || 'Homigo MCP 工具失敗');
  const text = rpc.result?.content?.[0]?.text;
  if (typeof text === 'string' && text.trim()) {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && parsed.error) throw new Error(String(parsed.error));
    return parsed;
  }
  return (rpc.result ?? {}) as Record<string, unknown>;
}

async function mcpRpc(env: Env, method: string, params?: Record<string, unknown>, id?: number): Promise<unknown> {
  const payload = id == null
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id, method, params };
  const res = await fetch(env.HOMIGO_PRODUCT_MCP_URL as string, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${env.HOMIGO_PRODUCT_MCP_KEY}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Homigo MCP ${res.status}`);
  if (id == null) return null;
  return res.json();
}

async function mcpTool(env: Env, name: string, args: Record<string, unknown>, id: number): Promise<Record<string, unknown>> {
  const rpc = await mcpRpc(env, 'tools/call', { name, arguments: args }, id) as {
    error?: { message?: string };
    result?: { content?: Array<{ text?: string }>; isError?: boolean };
  };
  return parseToolPayload(rpc);
}

async function writeSyncState(env: Env, patch: {
  version?: string | null;
  connected: boolean;
  error?: string | null;
}): Promise<void> {
  const sql = getSql(env);
  await sql`
    INSERT INTO homigo_product_sync (id, version, last_checked_at, last_ok_at, last_error, connected)
    VALUES (
      'homigo',
      ${patch.version ?? null},
      now(),
      ${patch.connected ? new Date().toISOString() : null},
      ${patch.error ?? null},
      ${patch.connected}
    )
    ON CONFLICT (id) DO UPDATE SET
      version = COALESCE(EXCLUDED.version, homigo_product_sync.version),
      last_checked_at = now(),
      last_ok_at = CASE WHEN EXCLUDED.connected THEN now() ELSE homigo_product_sync.last_ok_at END,
      last_error = EXCLUDED.last_error,
      connected = EXCLUDED.connected
  `;
}

async function pullRoleSurface(env: Env, role: string, surface: HomigoHelpSurface, versionHint?: string): Promise<string> {
  const listed = await mcpTool(env, 'list_features', { role, surface }, 2);
  const features = Array.isArray(listed.features) ? listed.features as HomigoFeature[] : [];
  const version = String(listed.version ?? versionHint ?? 'unknown');
  const sql = getSql(env);
  const keepIds: string[] = [];
  let reqId = 10;
  for (const feature of features.slice(0, 40)) {
    if (!feature.id || !feature.title || feature.status === 'deprecated') continue;
    const guideData = await mcpTool(env, 'get_feature_guide', { feature_id: feature.id, role, surface }, reqId++);
    const guide = String(guideData.guide ?? '').trim();
    if (!guide) continue;
    const path = String(guideData.path ?? feature.path ?? '') || null;
    await sql`
      INSERT INTO homigo_product_docs (version, role, surface, feature_id, title, guide, page_path, updated_at)
      VALUES (${String(guideData.version ?? version)}, ${role}, ${surface}, ${feature.id}, ${feature.title}, ${guide}, ${path}, now())
      ON CONFLICT (role, surface, feature_id) DO UPDATE SET
        version = EXCLUDED.version,
        title = EXCLUDED.title,
        guide = EXCLUDED.guide,
        page_path = EXCLUDED.page_path,
        updated_at = now()
    `;
    keepIds.push(feature.id);
  }
  if (keepIds.length) {
    await sql`
      DELETE FROM homigo_product_docs
      WHERE role = ${role} AND surface = ${surface} AND feature_id <> ALL(${keepIds}::text[])
    `;
  }
  return version;
}

async function initializeMcp(env: Env): Promise<void> {
  await mcpRpc(env, 'initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'go-marketing-center', version: '1.0.0' },
  }, 1);
  await mcpRpc(env, 'notifications/initialized', {}).catch(() => null);
}

export async function syncHomigoProductDocs(env: Env, opts?: { role?: string; surface?: HomigoHelpSurface; force?: boolean }): Promise<HomigoMcpStatus> {
  env = await withHomigoMcpCreds(env);
  await ensureHomigoDocs(env);
  if (!env.HOMIGO_PRODUCT_MCP_URL || !env.HOMIGO_PRODUCT_MCP_KEY) {
    return loadHomigoMcpStatus(env);
  }
  const sql = getSql(env);
  const stateRows = await sql`SELECT version, last_checked_at FROM homigo_product_sync WHERE id = 'homigo' LIMIT 1`.catch(() => []);
  const state = stateRows[0] as { version?: string | null; last_checked_at?: string | null } | undefined;
  const lastChecked = state?.last_checked_at ? Date.parse(state.last_checked_at) : 0;
  if (!opts?.force && lastChecked && Date.now() - lastChecked < SYNC_TTL_MS && state?.version) {
    if (!opts?.role || !opts.surface) return loadHomigoMcpStatus(env);
    const existing = await readCached(env, opts.role, opts.surface);
    if (existing.length) return loadHomigoMcpStatus(env);
  }
  try {
    await initializeMcp(env);
    const versionData = await mcpTool(env, 'get_product_version', {}, 3);
    const version = String(versionData.version ?? '');
    const versionChanged = !state?.version || state.version !== version;
    if (opts?.role && opts.surface) {
      const existing = await readCached(env, opts.role, opts.surface);
      if (!opts.force && !versionChanged && existing.length) {
        await writeSyncState(env, { version, connected: true, error: null });
        return loadHomigoMcpStatus(env);
      }
      await pullRoleSurface(env, opts.role, opts.surface, version);
      if (versionChanged || opts.force) {
        for (const role of ROLES) {
          for (const surface of SURFACES) {
            if (role !== 'manager' && surface === 'cc') continue;
            if (role === opts.role && surface === opts.surface) continue;
            await pullRoleSurface(env, role, surface, version);
          }
        }
      }
    } else {
      const cachedCount = await sql`SELECT count(*)::int AS n FROM homigo_product_docs`;
      const hasCache = Number((cachedCount[0] as { n?: number } | undefined)?.n ?? 0) > 0;
      if (!opts?.force && !versionChanged && hasCache) {
        await writeSyncState(env, { version, connected: true, error: null });
        return loadHomigoMcpStatus(env);
      }
      for (const role of ROLES) {
        for (const surface of SURFACES) {
          if (role !== 'manager' && surface === 'cc') continue;
          await pullRoleSurface(env, role, surface, version);
        }
      }
    }
    await writeSyncState(env, { version, connected: true, error: null });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error('[homigo-mcp] 讀取失敗，改用最後一版說明', message);
    await writeSyncState(env, { connected: false, error: message }).catch(() => undefined);
  }
  return loadHomigoMcpStatus(env);
}

export async function loadHomigoGuideDocs(env: Env, role: string, source?: string | null): Promise<HomigoGuideDoc[]> {
  env = await withHomigoMcpCreds(env);
  await ensureHomigoDocs(env);
  const surface = resolveHomigoSurface(role, source);
  if (env.HOMIGO_PRODUCT_MCP_URL && env.HOMIGO_PRODUCT_MCP_KEY) {
    await syncHomigoProductDocs(env, { role, surface });
  }
  return readCached(env, role, surface);
}

export async function loadHomigoMcpStatus(env: Env): Promise<HomigoMcpStatus> {
  env = await withHomigoMcpCreds(env);
  await ensureHomigoDocs(env);
  const sql = getSql(env);
  const configured = Boolean(env.HOMIGO_PRODUCT_MCP_URL && env.HOMIGO_PRODUCT_MCP_KEY);
  const rows = await sql`
    SELECT version, last_checked_at, last_ok_at, last_error, connected
    FROM homigo_product_sync WHERE id = 'homigo' LIMIT 1
  `.catch(() => []);
  const row = rows[0] as {
    version?: string | null;
    last_checked_at?: string | null;
    last_ok_at?: string | null;
    last_error?: string | null;
    connected?: boolean;
  } | undefined;
  const cacheRows = await sql`SELECT count(*)::int AS n FROM homigo_product_docs`.catch(() => [{ n: 0 }]);
  const cacheCount = Number((cacheRows[0] as { n?: number } | undefined)?.n ?? 0);
  let executorAgent: string | null = null;
  try {
    const brandRows = await sql`SELECT executor_agent FROM brands WHERE slug = 'homigo' LIMIT 1`;
    executorAgent = ((brandRows[0] as { executor_agent?: string } | undefined)?.executor_agent === 'muse') ? 'muse' : 'grokbot';
  } catch {
    executorAgent = 'grokbot';
  }
  return {
    configured,
    connected: Boolean(row?.connected) && configured,
    usingCache: cacheCount > 0 && (!configured || !row?.connected),
    version: row?.version ?? null,
    lastCheckedAt: row?.last_checked_at ?? null,
    lastOkAt: row?.last_ok_at ?? null,
    lastError: row?.last_error ?? (configured ? null : '尚未設定 Homigo 產品說明 MCP'),
    executorAgent,
  };
}
