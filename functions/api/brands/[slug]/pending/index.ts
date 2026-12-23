import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth, requireBrandAccess, requireReviewRole } from '../../../../_shared/auth';
import { getBrandBySlug } from '../../../../_shared/queries';
import { json, error } from '../../../../_shared/response';
import { cancelScheduledPost, decidePending, listPending } from '../../../../_shared/pending-flow';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  return json({ items: await listPending(context.env, brand.id) });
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
    jobId?: string;
  };
  if (body.jobId) {
    const cancelled = await cancelScheduledPost(context.env, brand.id, body.jobId);
    if (!cancelled.ok) return error(cancelled.error ?? '取消失敗', 400);
    return json(cancelled);
  }
  if (!body.pendingId || !body.decision) return error('缺少 pendingId 或 decision', 400);
  const result = await decidePending(context.env, {
    brandId: brand.id,
    pendingId: body.pendingId,
    decision: body.decision,
    decidedBy: `user:${auth.id}`,
    comment: body.comment,
  });
  if (!result.ok) return error(result.error ?? '確認失敗', 400);
  return json(result);
};
