import type { Env } from './env';
import { getSql } from './db';
import { rowsToCamel, rowToCamel } from './case';
import { applyBrandWebsiteMigration, isMissingWebsiteColumn } from './brand-profile';
import { applyWebsiteArticleMigration, isMissingWebsiteArticleSchema, ingestKeyFromEnv, defaultWebsiteDestination } from './website-articles';
import { cacheGet, cacheSet, cacheDelete, cacheKeys } from './cache';

export interface DbBrand {
  id: string;
  slug: string;
  name: string;
  tagline: string | null;
  primaryColor: string | null;
  logoUrl: string | null;
  websiteUrl: string | null;
  websiteNote: string | null;
  blogBaseUrl?: string | null;
  ingestBaseUrl?: string | null;
  hasIngestKey?: boolean;
  currentVersionId: string | null;
  versionNumber?: number | null;
  organizationId?: string | null;
  organizationName?: string | null;
  organizationSlug?: string | null;
  /** 簡易版組織、而且整個組織都沒開海巡時，選單收起海巡 */
  hidePatrol?: boolean;
}

const FALLBACK_LOGOS: Record<string, string> = {
  homigo: '/api/media/brand-assets/homigo/logo.png',
  taskgo: '/api/media/brand-assets/taskgo/logo.png',
  washgo: '/api/media/brand-assets/washgo/logo.png',
  fixercowork: '/brands/fixercowork-logo.png',
};

export function mapBrand(row: Record<string, unknown>, env?: Env): DbBrand & { logoInitial: string; slug: string } {
  const b = rowToCamel<DbBrand>(row);
  const fallback = defaultWebsiteDestination(b.slug);
  return {
    ...b,
    tagline: b.tagline ?? '',
    primaryColor: b.primaryColor ?? '#888',
    websiteUrl: b.websiteUrl ?? null,
    websiteNote: b.websiteNote ?? null,
    blogBaseUrl: b.blogBaseUrl || fallback?.blogBaseUrl || null,
    ingestBaseUrl: b.ingestBaseUrl || fallback?.ingestBaseUrl || null,
    hasIngestKey: Boolean(b.hasIngestKey) || Boolean(env && ingestKeyFromEnv(env, b.slug)),
    logoUrl: b.logoUrl || FALLBACK_LOGOS[b.slug] || null,
    logoInitial: b.name.charAt(0).toUpperCase(),
  };
}

async function selectActiveBrands(env: Env) {
  const sql = getSql(env);
  return sql`
    SELECT b.id, b.slug, b.name, b.tagline, b.primary_color, b.logo_url,
           b.website_url, b.website_note, b.current_version_id, v.version_number,
           b.blog_base_url, b.ingest_base_url,
           (b.ingest_key_enc IS NOT NULL AND b.ingest_key_enc <> '') AS has_ingest_key,
           b.organization_id, o.name AS organization_name, o.slug AS organization_slug,
           coalesce(s.migration_status = 'active' AND s.production_mode = 'go', false)
             AND NOT EXISTS (SELECT 1 FROM brands p WHERE p.organization_id = b.organization_id AND p.is_active AND p.patrol_enabled) AS hide_patrol
    FROM brands b
    LEFT JOIN organization_ai_settings s ON s.organization_id = b.organization_id
    LEFT JOIN brand_versions v ON v.id = b.current_version_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.is_active = true
    ORDER BY b.name
  `;
}

export async function getAllBrands(env: Env) {
  const cached = await cacheGet<Array<ReturnType<typeof mapBrand>>>(env, cacheKeys.brandsAll);
  if (cached?.length) return cached;
  try {
    const brands = ((await selectActiveBrands(env)) as Record<string, unknown>[]).map((row) => mapBrand(row, env));
    await cacheSet(env, cacheKeys.brandsAll, brands, 60);
    return brands;
  } catch (e) {
    if (!isMissingWebsiteColumn(e) && !isMissingWebsiteArticleSchema(e)) throw e;
    if (isMissingWebsiteArticleSchema(e)) await applyWebsiteArticleMigration(env);
    if (isMissingWebsiteColumn(e)) await applyBrandWebsiteMigration(env);
    const brands = ((await selectActiveBrands(env)) as Record<string, unknown>[]).map((row) => mapBrand(row, env));
    await cacheSet(env, cacheKeys.brandsAll, brands, 60);
    return brands;
  }
}

export async function getBrandsForUser(env: Env, user: { role: string; brandIds: string[] }) {
  const all = await getAllBrands(env);
  if (user.role === 'super_admin') return all;
  const allowed = new Set(user.brandIds);
  return all.filter((b) => allowed.has(b.id));
}

const BRAND_SLUG_TTL_MS = 60_000;
const brandBySlugCache = new Map<string, { at: number; brand: ReturnType<typeof mapBrand> | null }>();

export function invalidateBrandSlugCache(slug: string, env?: Env) {
  brandBySlugCache.delete(slug);
  if (env) void cacheDelete(env, cacheKeys.brand(slug), cacheKeys.brandsAll);
}

export async function getBrandBySlug(env: Env, slug: string, opts?: { fresh?: boolean }) {
  if (!opts?.fresh) {
    const hit = brandBySlugCache.get(slug);
    if (hit && Date.now() - hit.at < BRAND_SLUG_TTL_MS) return hit.brand;
    const cached = await cacheGet<ReturnType<typeof mapBrand>>(env, cacheKeys.brand(slug));
    if (cached) {
      brandBySlugCache.set(slug, { at: Date.now(), brand: cached });
      return cached;
    }
  }

  const sql = getSql(env);
  const run = () => sql`
    SELECT b.id, b.slug, b.name, b.tagline, b.primary_color, b.logo_url, b.website_url, b.website_note,
           b.blog_base_url, b.ingest_base_url,
           (b.ingest_key_enc IS NOT NULL AND b.ingest_key_enc <> '') AS has_ingest_key,
           b.current_version_id, b.organization_id,
           o.name AS organization_name, o.slug AS organization_slug
    FROM brands b
    LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.slug = ${slug} AND b.is_active = true LIMIT 1
  `;
  let rows;
  try {
    rows = await run();
  } catch (e) {
    if (isMissingWebsiteArticleSchema(e)) {
      await applyWebsiteArticleMigration(env);
      rows = await run();
    } else if (isMissingWebsiteColumn(e)) {
      await applyBrandWebsiteMigration(env);
      try {
        rows = await run();
      } catch (e2) {
        if (!isMissingWebsiteArticleSchema(e2)) throw e2;
        await applyWebsiteArticleMigration(env);
        rows = await run();
      }
    } else {
      throw e;
    }
  }
  const brand = rows.length ? mapBrand(rows[0] as Record<string, unknown>, env) : null;
  brandBySlugCache.set(slug, { at: Date.now(), brand });
  if (brand) await cacheSet(env, cacheKeys.brand(slug), brand, 60);
  return brand;
}

export async function getBrandVersion(env: Env, brandId: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, brand_id, version_number, status, summary_of_changes, confidence_score, published_by, published_at
    FROM brand_versions
    WHERE brand_id = ${brandId}::uuid AND status = 'published'
    ORDER BY version_number DESC LIMIT 1
  `;
  if (!rows.length) return null;
  return rowToCamel(rows[0] as Record<string, unknown>);
}

export async function getUsers(env: Env) {
  const sql = getSql(env);
  const rows = await sql`SELECT id, email, display_name, role, avatar_url FROM users WHERE is_active = true`;
  return rowsToCamel(rows as Record<string, unknown>[]);
}

export async function getAgents(env: Env) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT a.id, a.brand_id, a.display_name, a.avatar_color, r.code AS role_code
    FROM ai_agents a
    JOIN agent_roles r ON r.id = a.role_id
    WHERE a.is_active = true
  `;
  return rowsToCamel(rows as Record<string, unknown>[]);
}
