import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth, isSuperAdmin, canAccessBrandSlug, forbidden, requireReviewRole } from '../../_shared/auth';
import { getSql } from '../../_shared/db';
import { json, error } from '../../_shared/response';
import { getBrandBySlug } from '../../_shared/queries';
import { VOICE_PRESETS } from '../../_shared/brand-onboard';
import { personaEnabled } from '../../_shared/meeting-access';

// 列出啟用中的 AI Agent(含人設),供 AI 人物頁與會議室使用
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const sql = getSql(context.env);
  const all = isSuperAdmin(auth);
  const rows = await sql`
    SELECT a.id, a.display_name, a.persona, a.is_active, a.brand_id,
           r.code AS role_code, b.slug AS brand_slug, b.name AS brand_name,
           o.name AS organization_name, o.slug AS organization_slug
    FROM ai_agents a
    JOIN agent_roles r ON r.id = a.role_id
    LEFT JOIN brands b ON b.id = a.brand_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE a.is_active = true
      AND (b.id IS NULL OR b.is_active = true)
      AND (${all} OR a.brand_id = ANY(${auth.brandIds}::uuid[]))
    ORDER BY o.name NULLS LAST, b.name NULLS LAST, a.display_name
  `;
  const agents = (rows as Record<string, unknown>[]).map((r) => ({
    id: r.id,
    displayName: r.display_name,
    roleCode: r.role_code,
    brandId: r.brand_id,
    brandSlug: r.brand_slug,
    brandName: r.brand_name,
    organizationName: r.organization_name ?? null,
    organizationSlug: r.organization_slug ?? null,
    enabled: personaEnabled(r.persona as Record<string, unknown> | null),
    persona: r.persona ?? {},
  }));

  return json({ agents });
};

/** 舊品牌可能沒有 AI 人物的資料列，按「建立 AI 人物」時補一筆，先不對外開啟。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  const body = await context.request.json().catch(() => ({})) as { brandSlug?: string };
  const slug = String(body.brandSlug ?? '');
  if (!canAccessBrandSlug(auth, slug)) return forbidden();
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('找不到品牌', 404);

  const sql = getSql(context.env);
  const persona = JSON.stringify({ voiceGender: 'female', voiceId: VOICE_PRESETS.female.voiceId, publicPersona: false });
  await sql`
    INSERT INTO ai_agents (brand_id, role_id, display_name, is_active, persona)
    SELECT ${brand.id}::uuid, r.id, ${`${brand.name} AI`}, true, ${persona}::jsonb
    FROM agent_roles r
    WHERE r.code = 'brand_ai'
      AND NOT EXISTS (SELECT 1 FROM ai_agents a WHERE a.brand_id = ${brand.id}::uuid AND a.role_id = r.id AND a.is_active = true)
    LIMIT 1
  `;
  const rows = await sql`
    SELECT a.id FROM ai_agents a JOIN agent_roles r ON r.id = a.role_id
    WHERE a.brand_id = ${brand.id}::uuid AND r.code = 'brand_ai' AND a.is_active = true LIMIT 1
  `;
  return rows.length ? json({ id: (rows[0] as { id: string }).id }, 201) : error('建立失敗，請再試一次', 500);
};
