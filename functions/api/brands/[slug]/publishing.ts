import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, canAccessBrand } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { getBrandBySlug } from '../../../_shared/queries';
import { rowToCamel } from '../../../_shared/case';
import { json, error, failLoad } from '../../../_shared/response';
import { listPublishEntries } from '../../../_shared/publish-log';

const PAGE_SIZE = 50;
const text = (value: string | null, max = 100) => value?.trim().slice(0, max) || null;
const time = (value: string | null) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);

/** 發布紀錄：Go、Buffer、代發回報、人工標記、官網文章合在一起。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const p = new URL(context.request.url).searchParams;
  try {
    let brandIds = [brand.id];
    if (p.get('scope') === 'org') {
      // 只含同一組織、而且這個帳號本來就看得到的品牌
      const rows = await getSql(context.env)`
        SELECT id FROM brands
        WHERE organization_id IS NOT NULL
          AND organization_id = (SELECT organization_id FROM brands WHERE id = ${brand.id}::uuid)
      ` as Array<{ id: string }>;
      brandIds = [...new Set([brand.id, ...rows.map((row) => row.id).filter((id) => canAccessBrand(auth, id))])];
    }
    const offset = Math.max(0, Math.floor(Number(p.get('offset')) || 0));
    const result = await listPublishEntries(context.env, {
      brandIds,
      search: text(p.get('q')),
      method: text(p.get('method'), 20),
      platform: text(p.get('platform'), 20),
      status: text(p.get('status'), 20),
      from: time(p.get('from')),
      to: time(p.get('to')),
      order: 'desc',
      limit: PAGE_SIZE,
      offset,
    });
    return json({ ...result, hasMore: result.items.length === PAGE_SIZE });
  } catch (e) {
    return failLoad('publishing', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const body = await context.request.json() as {
    contentId?: string;
    contentVersionId?: string;
    platform?: string;
    scheduledAt?: string;
  };

  if (!body.contentId || !body.contentVersionId || !body.platform) {
    return error('contentId, contentVersionId, platform are required', 400);
  }
  if (body.platform === 'facebook' || body.platform === 'instagram' || body.platform === 'threads') {
    const { assertGoDirectSocialPublish } = await import('../../../_shared/buffer-schema');
    const blocked = await assertGoDirectSocialPublish(context.env, brand.id);
    if (blocked) return error(blocked, 409);
  }

  const sql = getSql(context.env);
  const inserted = await sql`
    INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
    VALUES (
      ${body.contentId}::uuid,
      ${body.contentVersionId}::uuid,
      ${body.platform},
      ${body.scheduledAt ? 'scheduled' : 'queued'},
      ${body.scheduledAt ?? null}
    )
    RETURNING *
  `;

  const { logActivity } = await import('../../../_shared/activity');
  await logActivity(context.env, {
    brandId: brand.id,
    actorType: 'user',
    actorUserId: auth.id,
    action: 'publishing.published',
    entityType: 'publishing_job',
    entityId: (inserted[0] as { id: string }).id,
    afterState: inserted[0],
  });

  return json({ job: rowToCamel(inserted[0] as Record<string, unknown>) }, 201);
};
