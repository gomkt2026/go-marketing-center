import type { Env } from './env';
import type { AuthUser } from './auth';
import { canAccessBrandSlug } from './auth';
import { getBrandBySlug, getBrandsForUser } from './queries';
import { toPublicMediaUrl } from './media';
import { decidePending, listPending, type PendingItem, type PendingStatus } from './pending-flow';
import { getSql } from './db';
import { logActivity } from './activity';
import { cacheDelete, cacheKeys } from './cache';

function previewItem(env: Env, brand: { slug: string; organizationSlug?: string | null; organizationName?: string | null }, item: PendingItem) {
  return {
    post_id: item.id,
    brand_slug: brand.slug,
    organization: brand.organizationSlug || brand.organizationName
      ? { slug: brand.organizationSlug ?? null, name: brand.organizationName ?? null }
      : null,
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
    revision: item.revision,
    assignee_id: item.assigneeId,
    assignee_name: item.assigneeName,
    production_mode: item.productionMode,
    dry_run: Boolean(item.payload?.dryRun),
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
      items: pending.filter((row) => row.kind === 'post' && (status !== 'revise' || Boolean(row.decidedAt))).map((item) => previewItem(env, access.brand, item)),
    };
  }
  const brands = await getBrandsForUser(env, user);
  const items = [];
  for (const brand of brands) {
    if (!canAccessBrandSlug(user, brand.slug)) continue;
    const pending = await listPending(env, brand.id, status);
    for (const item of pending.filter((row) => row.kind === 'post' && (status !== 'revise' || Boolean(row.decidedAt)))) {
      items.push(previewItem(env, brand, item));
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
  params: { brandSlug?: string; postId: string; body?: string; scheduledAt?: string; decidedBy: string; revision?: number },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  if (params.revision === undefined) return { ok: false as const, error: '請帶上你看到的 revision，內容改過就不能用舊版本核准' };
  if (params.body || params.scheduledAt) {
    const sql = getSql(env);
    const changed = await sql`
      UPDATE pending_confirmations
      SET body = coalesce(${params.body ?? null}, body),
          payload = CASE WHEN ${params.body ?? null}::text IS NULL THEN payload ELSE payload - 'variants' END,
          scheduled_at = coalesce(${params.scheduledAt ?? null}::timestamptz, scheduled_at),
          revision = CASE WHEN ${params.body ?? null}::text IS NULL THEN revision ELSE revision + 1 END,
          updated_at = now()
      WHERE id = ${params.postId}::uuid AND status = 'pending' AND revision = ${params.revision}
      RETURNING revision
    `;
    if (!changed[0]) return { ok: false as const, error: '這篇內容已經改過，請重新看過再審' };
    params.revision = Number((changed[0] as { revision: number }).revision);
  }
  const result = await decidePending(env, {
    brandId: resolved.brandId,
    pendingId: params.postId,
    decision: 'approve',
    decidedBy: params.decidedBy,
    revision: params.revision,
  });
  await cacheDelete(env, cacheKeys.workspace(resolved.brandSlug));
  if (!result.ok) return { ok: false as const, error: result.error ?? '核准失敗' };
  return { ok: true as const, brandSlug: resolved.brandSlug, scheduledAt: result.scheduledAt, sendLabel: result.sendLabel, item: result.item };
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
    revision?: number;
  },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  if (params.revision === undefined) return { ok: false as const, error: '請帶上你看到的 revision，內容改過就不能用舊版本退件' };
  const result = await decidePending(env, {
    brandId: resolved.brandId,
    pendingId: params.postId,
    decision: params.decision,
    decidedBy: params.decidedBy,
    comment: params.comment,
    revision: params.revision,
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

/** 外部 AI 一次換掉待審稿的文案和全部圖片。仍維持待審，不新增、不核准、不排程。 */
export async function replacePendingPost(
  env: Env,
  user: AuthUser,
  params: { brandSlug?: string; postId: string; revision: number; body: string; media: unknown; title?: string; hashtags?: string[]; decidedBy: string },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  const { readMedia } = await import('./post-submit');
  const { mediaProblems } = await import('./post-media');
  const { brandPublishChannel } = await import('./buffer-schema');
  const media = await readMedia(env, resolved.brandId, { media: params.media });
  if (typeof media === 'string') return { ok: false as const, error: media };
  const sql = getSql(env);
  const rows = await sql`SELECT * FROM pending_confirmations WHERE id = ${params.postId}::uuid AND brand_id = ${resolved.brandId}::uuid`;
  if (!rows[0]) return { ok: false as const, error: '找不到這篇待審貼文' };
  const { mapPending } = await import('./pending-flow');
  const item = mapPending(rows[0] as Record<string, unknown>);
  if (item.status !== 'pending') return { ok: false as const, error: '只有待審中的稿可以替換' };
  if (item.revision !== params.revision) return { ok: false as const, error: '這篇內容已經改過，請重新讀取再替換' };
  const platforms = (item.platforms.length ? item.platforms : ['facebook', 'instagram', 'threads']).filter((p): p is 'facebook' | 'instagram' | 'threads' => p === 'facebook' || p === 'instagram' || p === 'threads');
  const problems = mediaProblems(platforms, media, await brandPublishChannel(env, resolved.brandId));
  if (problems.length) return { ok: false as const, error: problems.join('；') };
  const updated = await sql`
    UPDATE pending_confirmations
    SET body = ${params.body}, title = coalesce(${params.title ?? null}, title),
        hashtags = ${JSON.stringify(params.hashtags ?? item.hashtags)}::jsonb,
        media = ${JSON.stringify(media)}::jsonb,
        payload = payload - 'variants',
        revision = revision + 1, submitted_by_agent = ${params.decidedBy}, updated_at = now()
    WHERE id = ${item.id}::uuid AND status = 'pending' AND revision = ${params.revision}
    RETURNING *
  `;
  if (!updated[0]) return { ok: false as const, error: '這篇內容已經改過，請重新讀取再替換' };
  const next = mapPending(updated[0] as Record<string, unknown>);
  const { notifyReviewDraft } = await import('./bot-notify');
  await notifyReviewDraft(env, next).catch(() => undefined);
  await cacheDelete(env, cacheKeys.workspace(resolved.brandSlug));
  return { ok: true as const, brandSlug: resolved.brandSlug, item: next };
}

/** 審核時改文案或時間，改完仍維持待審，並通知新版本。 */
export async function editPendingPost(
  env: Env,
  user: AuthUser,
  params: { brandSlug?: string; postId: string; revision: number; body?: string; title?: string; scheduledAt?: string; decidedBy: string },
) {
  const resolved = await resolvePendingBrand(env, user, params.brandSlug, params.postId);
  if ('error' in resolved) return { ok: false as const, error: resolved.error, status: resolved.status };
  if (!params.body && !params.title && !params.scheduledAt) return { ok: false as const, error: '請給要改的文案或時間' };
  if (params.scheduledAt && Number.isNaN(Date.parse(params.scheduledAt))) return { ok: false as const, error: 'scheduled_at 不是有效的時間' };
  const sql = getSql(env);
  const updated = await sql`
    UPDATE pending_confirmations
    SET body = coalesce(${params.body ?? null}, body),
        title = coalesce(${params.title ?? null}, title),
        scheduled_at = coalesce(${params.scheduledAt ?? null}::timestamptz, scheduled_at),
        payload = CASE WHEN ${params.body ?? null}::text IS NULL THEN payload ELSE payload - 'variants' END,
        revision = revision + 1, updated_at = now()
    WHERE id = ${params.postId}::uuid AND brand_id = ${resolved.brandId}::uuid AND status = 'pending' AND revision = ${params.revision}
    RETURNING *
  `;
  if (!updated[0]) return { ok: false as const, error: '這篇內容已經改過，或已經不在待審，請重新讀取' };
  const { mapPending } = await import('./pending-flow');
  const next = mapPending(updated[0] as Record<string, unknown>);
  const { notifyReviewDraft } = await import('./bot-notify');
  await notifyReviewDraft(env, next).catch(() => undefined);
  await cacheDelete(env, cacheKeys.workspace(resolved.brandSlug));
  return { ok: true as const, brandSlug: resolved.brandSlug, item: next };
}
