import type { Env } from './env';
import type { AuthUser } from './auth';
import { canAccessBrandSlug } from './auth';
import { getBrandBySlug, getBrandsForUser } from './queries';
import { toPublicMediaUrl } from './media';
import { decidePending, listPending, type PendingItem, type PendingStatus } from './pending-flow';
import { getSql } from './db';
import { logActivity } from './activity';
import { cacheDelete, cacheKeys } from './cache';

function previewItem(env: Env, brandSlug: string, item: PendingItem) {
  return {
    post_id: item.id,
    brand_slug: brandSlug,
    kind: item.kind,
    platforms: item.platforms.length ? item.platforms : ['facebook', 'instagram', 'threads'],
    status: item.status,
    client_key: item.clientKey,
    comment: item.decisionComment,
    title: item.title,
    body: item.body,
    hashtags: item.hashtags,
    video_kind: item.videoKind,
    scheduled_at: item.scheduledAt,
    media: item.media.map((media) => ({
      kind: media.kind ?? 'image',
      url: toPublicMediaUrl(env, media.url),
    })),
  };
}

async function assertBrandAccess(env: Env, user: AuthUser, brandSlug: string) {
  const brand = await getBrandBySlug(env, brandSlug);
  if (!brand) return { error: '找不到這個品牌', status: 404 as const };
  if (!canAccessBrandSlug(user, brand.slug)) return { error: '沒有這個品牌的權限', status: 403 as const };
  return { brand };
}

export async function listPendingPosts(
  env: Env,
  user: AuthUser,
  brandSlug?: string,
  status: PendingStatus = 'pending',
) {
  if (brandSlug) {
    const access = await assertBrandAccess(env, user, brandSlug);
    if ('error' in access) return access;
    const pending = await listPending(env, access.brand.id, status);
    return {
      items: pending.filter((row) => row.kind === 'post').map((item) => previewItem(env, access.brand.slug, item)),
    };
  }
  const brands = await getBrandsForUser(env, user);
  const items = [];
  for (const brand of brands) {
    if (!canAccessBrandSlug(user, brand.slug)) continue;
    const pending = await listPending(env, brand.id, status);
    for (const item of pending.filter((row) => row.kind === 'post')) {
      items.push(previewItem(env, brand.slug, item));
    }
  }
  return { items };
}

async function resolvePendingBrand(env: Env, user: AuthUser, brandSlug: string | undefined, postId: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT p.id, p.brand_id, b.slug
    FROM pending_confirmations p
    JOIN brands b ON b.id = p.brand_id
    WHERE p.id = ${postId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as { id: string; brand_id: string; slug: string } | undefined;
  if (!row) return { error: '找不到這篇待審貼文', status: 404 as const };
  if (brandSlug && brandSlug !== row.slug) return { error: '品牌與貼文不一致', status: 403 as const };
  if (!canAccessBrandSlug(user, row.slug)) return { error: '沒有這個品牌的權限', status: 403 as const };
  return { brandId: row.brand_id, brandSlug: row.slug };
}

export async function approveAndSchedulePost(
  env: Env,
  user: AuthUser,
  params: { brandSlug?: string; postId: string; body?: string; scheduledAt?: string; decidedBy: string },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  if (params.body || params.scheduledAt) {
    const sql = getSql(env);
    await sql`
      UPDATE pending_confirmations
      SET body = coalesce(${params.body ?? null}, body),
          payload = CASE WHEN ${params.body ?? null}::text IS NULL THEN payload ELSE payload - 'variants' END,
          scheduled_at = coalesce(${params.scheduledAt ?? null}::timestamptz, scheduled_at),
          updated_at = now()
      WHERE id = ${params.postId}::uuid AND status = 'pending'
    `;
  }
  const result = await decidePending(env, {
    brandId: resolved.brandId,
    pendingId: params.postId,
    decision: 'approve',
    decidedBy: params.decidedBy,
  });
  await cacheDelete(env, cacheKeys.workspace(resolved.brandSlug));
  if (!result.ok) return { ok: false as const, error: result.error ?? '核准失敗' };
  return { ok: true as const, brandSlug: resolved.brandSlug, scheduledAt: result.scheduledAt, item: result.item };
}

export async function rejectOrRevisePost(
  env: Env,
  user: AuthUser,
  params: {
    brandSlug?: string;
    postId: string;
    decision: 'reject' | 'revise';
    comment?: string;
    asRule?: boolean;
    decidedBy: string;
  },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  const result = await decidePending(env, {
    brandId: resolved.brandId,
    pendingId: params.postId,
    decision: params.decision,
    decidedBy: params.decidedBy,
    comment: params.comment,
  });
  await cacheDelete(env, cacheKeys.workspace(resolved.brandSlug));
  if (!result.ok) return { ok: false as const, error: result.error ?? '退件失敗' };
  if (params.asRule && params.comment) {
    await logActivity(env, {
      brandId: resolved.brandId,
      actorType: 'ai_agent',
      action: 'brand.feedback',
      entityType: 'pending_confirmation',
      entityId: params.postId,
      afterState: { comment: params.comment, provenance: 'owner_verified' },
    });
  }
  return { ok: true as const, brandSlug: resolved.brandSlug, item: result.item };
}
