import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { logActivity } from '../../../_shared/activity';

const OLD_SOURCES = [
  'daily_theme', 'threads_hourly', 'threads_offtopic', 'threads_love', 'threads_weather',
  'threads_entertainment', 'threads_sports', 'threads_emotion', 'threads_game',
];

async function cleanupPreview(env: Env, brandId: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT count(*)::int AS n
    FROM contents
    WHERE brand_id = ${brandId}::uuid
      AND status IN ('pending_review', 'needs_revision')
      AND (
        created_at < now() - interval '7 days'
        OR coalesce(generation_prompt_meta->>'source', '') = ANY(${OLD_SOURCES}::text[])
      )
  `;
  return Number((rows[0] as { n: number } | undefined)?.n ?? 0);
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  return json({ cleanupCount: await cleanupPreview(context.env, brand.id) });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以整理待審稿', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;

  const body = await context.request.json().catch(() => ({})) as {
    action?: 'archive' | 'restore' | 'cleanup';
    ids?: string[];
  };
  const sql = getSql(context.env);

  if (body.action === 'cleanup') {
    const count = await cleanupPreview(context.env, brand.id);
    const rows = await sql`
      UPDATE contents
      SET status = 'archived', updated_at = now()
      WHERE brand_id = ${brand.id}::uuid
        AND status IN ('pending_review', 'needs_revision')
        AND (
          created_at < now() - interval '7 days'
          OR coalesce(generation_prompt_meta->>'source', '') = ANY(${OLD_SOURCES}::text[])
        )
      RETURNING id
    `;
    await logActivity(context.env, {
      brandId: brand.id, actorType: 'user', actorUserId: auth.id,
      action: 'content.archived_cleanup', entityType: 'content',
      afterState: { count: rows.length, preview: count },
    });
    return json({ ok: true, archived: rows.length });
  }

  const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string' && id) : [];
  if (!ids.length) return error('請選擇要處理的稿', 400);

  if (body.action === 'restore') {
    const rows = await sql`
      UPDATE contents
      SET status = 'pending_review', updated_at = now()
      WHERE brand_id = ${brand.id}::uuid
        AND id = ANY(${ids}::uuid[])
        AND status = 'archived'
      RETURNING id
    `;
    return json({ ok: true, restored: rows.length });
  }

  if (body.action !== 'archive') return error('不支援的動作', 400);

  const blocked = await sql`
    SELECT id, status FROM contents
    WHERE brand_id = ${brand.id}::uuid AND id = ANY(${ids}::uuid[])
      AND status IN ('published', 'scheduled')
  `;
  if (blocked.length) return error('已發布或排程中的稿不能刪。排程中的請先拉回待審。', 400);

  const rows = await sql`
    UPDATE contents
    SET status = 'archived', updated_at = now()
    WHERE brand_id = ${brand.id}::uuid
      AND id = ANY(${ids}::uuid[])
      AND status NOT IN ('published', 'scheduled', 'archived')
    RETURNING id
  `;
  await logActivity(context.env, {
    brandId: brand.id, actorType: 'user', actorUserId: auth.id,
    action: 'content.archived', entityType: 'content',
    afterState: { ids: rows.map((r) => (r as { id: string }).id) },
  });
  return json({ ok: true, archived: rows.length });
};
