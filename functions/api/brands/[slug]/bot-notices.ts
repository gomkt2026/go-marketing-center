import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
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
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const { humanizeError } = await import('../../../_shared/notice-copy');
  const notices = rowsToCamel(await listBotNoticesForBrand(context.env, brand.id) as Record<string, unknown>[]).map((row) => ({
    ...row,
    lastError: row.lastError ? humanizeError(String(row.lastError)) : row.lastError,
  }));
  const sql = getSql(context.env);
  const missedPlan = rowsToCamel(await sql`
    SELECT p.id, p.title, p.scheduled_at, p.status, p.revision,
           n.id AS notice_id, n.status AS notice_status, n.last_error
    FROM pending_confirmations p
    LEFT JOIN LATERAL (
      SELECT id, status, last_error FROM bot_notices
      WHERE entity_id = p.id AND brand_id = p.brand_id AND kind IN ('produce', 'video_produce')
      ORDER BY created_at DESC LIMIT 1
    ) n ON true
    WHERE p.brand_id = ${brand.id}::uuid AND p.payload ? 'plan' AND p.payload->'plan'->>'mode' = 'external'
      AND p.status = 'revise'
      AND coalesce(p.payload->'plan'->>'stage', '') IN ('assigned', 'working', '')
      AND (p.expires_at IS NULL OR p.expires_at > now())
      AND NOT EXISTS (
        SELECT 1 FROM bot_notices sent
        WHERE sent.entity_id = p.id AND sent.brand_id = p.brand_id
          AND sent.kind IN ('produce', 'video_produce') AND sent.status = 'sent'
      )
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
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以重送通知', 403);
  const body = await context.request.json().catch(() => ({})) as { noticeId?: string; planItemId?: string };
  if (body.planItemId) {
    const sql = getSql(context.env);
    const rows = await sql`
      SELECT id, title, scheduled_at, platforms, payload, revision, updated_at, status
      FROM pending_confirmations
      WHERE id = ${body.planItemId}::uuid AND brand_id = ${brand.id}::uuid
      LIMIT 1
    `;
    const item = rows[0] as {
      id: string; title: string | null; scheduled_at: string | null; platforms: string[] | null;
      payload: { plan?: { format?: string; stage?: string; mode?: string | null } }; revision: number; updated_at: string;
      status?: string;
    } | undefined;
    if (!item) return error('找不到這筆行程', 404);
    const stage = item.payload?.plan?.stage ?? '';
    if (item.status && item.status !== 'revise') return error('這筆行程已送審、核准或取消，不用再重送', 409);
    if (stage === 'submitted' || stage === 'dismissed' || stage === 'replaced') {
      return error('這筆行程已送審或取消，不用再重送', 409);
    }
    if (item.payload?.plan?.mode === 'go' || item.payload?.plan?.mode === 'existing') return error('這篇不是外部 AI 製作的，不用通知', 409);
    const already = await sql`
      SELECT 1 FROM bot_notices
      WHERE brand_id = ${brand.id}::uuid AND entity_id = ${item.id}::uuid
        AND kind IN ('produce', 'video_produce') AND status = 'sent'
      LIMIT 1
    `;
    if (already.length) return json({ ok: true, skipped: true });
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
  const sent = await resendBotNotice(context.env, body.noticeId, brand.id);
  if (!sent.ok) return error(`沒有送出：${sent.error ?? '原因不明'}`, 502);
  return json({ ok: true });
};