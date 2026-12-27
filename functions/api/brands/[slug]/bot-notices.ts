import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { listBotNoticesForBrand, resendBotNotice, notifyProduceWork } from '../../../_shared/bot-notify';
import { getSql } from '../../../_shared/db';
import { rowsToCamel } from '../../../_shared/case';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const notices = rowsToCamel(await listBotNoticesForBrand(context.env, brand.id) as Record<string, unknown>[]);
  const sql = getSql(context.env);
  const missedPlan = rowsToCamel(await sql`
    SELECT p.id, p.title, p.scheduled_at, p.status, p.revision, n.id AS notice_id, n.status AS notice_status, n.last_error
    FROM pending_confirmations p
    LEFT JOIN bot_notices n ON n.entity_id = p.id AND n.brand_id = p.brand_id
      AND n.kind IN ('produce', 'video_produce')
    WHERE p.brand_id = ${brand.id}::uuid AND p.payload ? 'plan'
      AND p.status IN ('revise', 'pending')
      AND coalesce(p.payload->'plan'->>'stage', '') IN ('assigned', 'working', '')
      AND (p.expires_at IS NULL OR p.expires_at > now())
      AND (n.id IS NULL OR n.status <> 'sent')
    ORDER BY p.scheduled_at ASC NULLS LAST
    LIMIT 20
  `.catch(() => []) as Record<string, unknown>[]);
  return json({ notices, missedPlan });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('沒有權限', 403);
  const body = await context.request.json().catch(() => ({})) as { noticeId?: string; planItemId?: string };
  if (body.planItemId) {
    const sql = getSql(context.env);
    const rows = await sql`
      SELECT id, title, scheduled_at, platforms, payload, revision, updated_at
      FROM pending_confirmations
      WHERE id = ${body.planItemId}::uuid AND brand_id = ${brand.id}::uuid
      LIMIT 1
    `;
    const item = rows[0] as {
      id: string; title: string | null; scheduled_at: string | null; platforms: string[] | null;
      payload: { plan?: { format?: string } }; revision: number; updated_at: string;
    } | undefined;
    if (!item) return error('找不到這筆行程', 404);
    await notifyProduceWork(context.env, brand.id, {
      id: item.id, title: item.title, scheduledAt: item.scheduled_at, platforms: item.platforms ?? [],
      format: item.payload?.plan?.format ?? null, reason: '漏送重送', feedback: null,
      updatedAt: `${item.updated_at}:resend:${Date.now()}`,
    });
    const latest = await sql`
      SELECT status, last_error FROM bot_notices
      WHERE brand_id = ${brand.id}::uuid AND entity_id = ${item.id}::uuid
        AND kind IN ('produce', 'video_produce')
      ORDER BY created_at DESC LIMIT 1
    `;
    const notice = latest[0] as { status?: string; last_error?: string | null } | undefined;
    if (notice?.status !== 'sent') return error(notice?.last_error ?? '重送失敗', 502);
    return json({ ok: true });
  }
  if (!body.noticeId) return error('需要 noticeId 或 planItemId', 400);
  const ok = await resendBotNotice(context.env, body.noticeId, brand.id);
  if (!ok) return error('重送失敗，請看通知紀錄的失敗原因', 502);
  return json({ ok: true });
};