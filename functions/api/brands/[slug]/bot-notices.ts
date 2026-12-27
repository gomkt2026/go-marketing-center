import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { listBotNoticesForBrand, listFailedProduceNotices, resendBotNotice } from '../../../_shared/bot-notify';
import { getSql } from '../../../_shared/db';
import { rowsToCamel } from '../../../_shared/case';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const notices = rowsToCamel(await listBotNoticesForBrand(context.env, brand.id) as Record<string, unknown>[]);
  const failedProduce = rowsToCamel(await listFailedProduceNotices(context.env, brand.id) as Record<string, unknown>[]);
  const sql = getSql(context.env);
  const missedPlan = rowsToCamel(await sql`
    SELECT id, title, scheduled_at, status, revision
    FROM pending_confirmations
    WHERE brand_id = ${brand.id}::uuid AND payload ? 'plan'
      AND status IN ('revise', 'pending', 'approved')
      AND scheduled_at IS NOT NULL AND scheduled_at < now() + interval '7 days'
      AND scheduled_at > now() - interval '14 days'
    ORDER BY scheduled_at ASC
    LIMIT 20
  `.catch(() => []) as Record<string, unknown>[]);
  return json({ notices, failedProduce, missedPlan });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('沒有權限', 403);
  const body = await context.request.json().catch(() => ({})) as { noticeId?: string };
  if (!body.noticeId) return error('需要 noticeId', 400);
  const ok = await resendBotNotice(context.env, body.noticeId, brand.id);
  if (!ok) return error('找不到通知或已送出', 404);
  return json({ ok: true });
};