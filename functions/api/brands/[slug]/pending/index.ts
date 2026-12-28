import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth, requireBrandAccess, requireReviewRole } from '../../../../_shared/auth';
import { getBrandBySlug } from '../../../../_shared/queries';
import { json, error } from '../../../../_shared/response';
import { cacheDelete, cacheKeys } from '../../../../_shared/cache';
import { listReturnedOwn } from '../../../../_shared/plan-items';
import { reviewNoticeStates } from '../../../../_shared/bot-notify';
import { producedBy } from '../../../../_shared/org-ai-settings';
import { cancelScheduledPost, decidePending, listPending, submitPending } from '../../../../_shared/pending-flow';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const { getPublishOptions } = await import('../../../../_shared/publish-channel');
  const [items, publish, returned] = await Promise.all([
    listPending(context.env, brand.id),
    getPublishOptions(context.env, brand.id),
    listReturnedOwn(context.env, brand.id),
  ]);
  const notices = await reviewNoticeStates(context.env, brand.id, items.map((item) => item.id)).catch(() => ({} as Awaited<ReturnType<typeof reviewNoticeStates>>));
  return json({
    items: items.map((item) => ({
      ...item, notice: notices[item.id] ?? null,
      source: producedBy({ productionMode: item.productionMode, planMode: (item.payload.plan as { mode?: string } | undefined)?.mode, submittedBy: item.submittedByAgent }),
    })),
    /** 使用者自己做的稿被退回，可以直接改 */
    returned,
    publish,
    organization: brand.organizationSlug || brand.organizationName
      ? { slug: brand.organizationSlug ?? null, name: brand.organizationName ?? null }
      : null,
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const roleCheck = requireReviewRole(auth);
  if (roleCheck !== true) return roleCheck;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const body = await context.request.json().catch(() => ({})) as {
    pendingId?: string;
    decision?: 'approve' | 'reject' | 'revise';
    comment?: string;
    scheduledAt?: string;
    revision?: number;
    jobId?: string;
    create?: boolean;
    title?: string;
    body?: string;
    platform?: string;
  };
  if (body.create) {
    const item = await submitPending(context.env, {
      brandId: brand.id,
      kind: 'post',
      clientKey: `manual:${Date.now()}`,
      platform: body.platform || 'threads',
      title: body.title || '測試待確認',
      body: body.body || '這是一篇測試待確認稿，確認流程用，不會自動對外發布。',
      submittedByAgent: 'go',
      payload: { dryRun: true, source: 'go_test' },
    });
    await cacheDelete(context.env, cacheKeys.workspace(brand.slug));
    return json({ item });
  }
  if (body.jobId) {
    const cancelled = await cancelScheduledPost(context.env, brand.id, body.jobId);
    if (!cancelled.ok) return error(cancelled.error ?? '取消失敗', 400);
    await cacheDelete(context.env, cacheKeys.workspace(brand.slug));
    return json(cancelled);
  }
  if (!body.pendingId || !body.decision) return error('缺少 pendingId 或 decision', 400);
  if (typeof body.revision !== 'number') return error('請重新整理後再審，內容可能已經改過', 409);
  const result = await decidePending(context.env, {
    brandId: brand.id,
    pendingId: body.pendingId,
    decision: body.decision,
    decidedBy: `user:${auth.id}`,
    comment: body.comment,
    scheduledAt: body.scheduledAt,
    revision: typeof body.revision === 'number' ? body.revision : undefined,
  });
  await cacheDelete(context.env, cacheKeys.workspace(brand.slug));
  if (!result.ok) return error(result.error ?? '確認失敗', 400);
  return json(result);
};
