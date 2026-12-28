import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess, canReviewBrand, canReviewThisBrand, getFreshAuthUser } from '../../../_shared/auth';
import { getBrandBySlug, invalidateBrandSlugCache } from '../../../_shared/queries';
import { getSql } from '../../../_shared/db';
import { json, error, failLoad } from '../../../_shared/response';
import { canManageOrg } from '../../../_shared/org-access';
import { describeProduction, resolveBrandAi } from '../../../_shared/org-ai-settings';
import { cancelSubscriberNotices, lineConfigured, testLineNotice } from '../../../_shared/line-review';
import { getBindingForUser } from '../../../_shared/line-ops';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 看得到這個品牌的人：組織成員、品牌成員、集團管理者 */
async function people(env: Env, brandId: string) {
  const rows = await getSql(env)`
    SELECT u.id, u.display_name, l.user_id IS NOT NULL AS bound FROM users u LEFT JOIN user_line_bindings l ON l.user_id = u.id
    WHERE u.is_active AND (
      u.role = 'super_admin'
      OR EXISTS (SELECT 1 FROM brand_members m WHERE m.user_id = u.id AND m.brand_id = ${brandId}::uuid)
      OR EXISTS (SELECT 1 FROM organization_members o JOIN brands b ON b.organization_id = o.organization_id WHERE o.user_id = u.id AND b.id = ${brandId}::uuid)
    ) ORDER BY u.display_name
  `;
  return (rows as Array<{ id: string; display_name: string; bound: boolean }>).map((row) => ({ id: row.id, name: row.display_name, bound: row.bound }));
}

async function view(env: Env, user: { id: string; role: string } & Parameters<typeof canManageOrg>[1], brandId: string) {
  const sql = getSql(env);
  const ai = await resolveBrandAi(env, brandId);
  if (!ai) return null;
  const org = ai.org;
  const [subs, reviewer, checks, key] = await Promise.all([
    sql`
      SELECT s.id, s.user_id, s.status, s.notify_review, s.notify_failed, s.status_reason, s.last_test_at, s.last_test_ok, s.last_test_error, u.display_name, l.user_id IS NOT NULL AS bound
      FROM brand_line_subscribers s JOIN users u ON u.id = s.user_id LEFT JOIN user_line_bindings l ON l.user_id = s.user_id
      WHERE s.brand_id = ${brandId}::uuid ORDER BY s.created_at
    `,
    org?.reviewUserId ? sql`SELECT u.display_name, EXISTS (SELECT 1 FROM user_line_bindings l WHERE l.user_id = u.id) AS bound FROM users u WHERE u.id = ${org.reviewUserId}::uuid` : [],
    org ? sql`SELECT bot_id, ping_at, webhook_ok FROM organization_ai_bot_checks WHERE organization_id = ${org.organizationId}::uuid` : [],
    org ? sql`SELECT ping_at, last_used_at FROM mcp_api_keys WHERE organization_id = ${org.organizationId}::uuid AND key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NULL` : [],
  ]);
  const active = org?.status === 'active';
  const production = describeProduction(ai);
  const person = reviewer[0] as { display_name: string; bound: boolean } | undefined;
  const reviewBot = org?.bots.review ?? null;
  const missing: string[] = [];
  if (!org) missing.push('這個品牌還沒有組織，請先指定組織');
  if (production.post.problem) missing.push(production.post.problem);
  if (active && org.reviewChannel === 'line' && !(person?.bound && org.reviewLineEnabled)) missing.push('組織還沒接好 LINE 審核者，稿件只會留在待審');
  if (active && org.reviewChannel === 'review_bot' && !(reviewBot?.hasUrl && reviewBot.hasAuth)) missing.push('組織還沒設定審核 bot，稿件只會留在待審');
  const connection = key[0] as { ping_at: string | null; last_used_at: string | null } | undefined;
  if (active && org.mode === 'external' && !connection) missing.push('組織還沒建立共用製作連線');
  const manage = canReviewThisBrand(user, brandId);
  return {
    organization: org ? { id: org.organizationId, name: org.organizationName } : null,
    canManageOrg: org ? await canManageOrg(env, user, org.organizationId) : false,
    canManage: manage,
    production,
    review: org && active ? {
      channel: org.reviewChannel, name: org.reviewChannel === 'line' ? person?.display_name ?? null : reviewBot?.name ?? null,
      ready: org.reviewChannel === 'line' ? Boolean(person?.bound && org.reviewLineEnabled) : Boolean(reviewBot?.hasUrl && reviewBot.hasAuth),
    } : null,
    connection: active && org.mode === 'external' ? { connected: Boolean(connection?.ping_at), lastAt: connection?.last_used_at ?? connection?.ping_at ?? null,
      noticeOk: (checks as Array<{ bot_id: string; webhook_ok: boolean | null }>).find((row) => row.bot_id === org.bots.produce?.id)?.webhook_ok ?? null } : null,
    paused: { brand: ai.aiPaused, organization: Boolean(active && org.paused), reason: production.stopped },
    patrolEnabled: ai.patrolEnabled, patrolName: active ? org.bots.patrol?.name ?? null : null,
    missing,
    line: { configured: lineConfigured(env), me: { id: user.id, ...await getBindingForUser(env, user.id) } },
    subscribers: (subs as Array<Record<string, unknown>>).filter((row) => manage || row.user_id === user.id).map((row) => ({
      id: String(row.id), userId: String(row.user_id), name: String(row.display_name), status: String(row.status), statusReason: row.status_reason ?? null, bound: Boolean(row.bound),
      notifyReview: Boolean(row.notify_review), notifyFailed: Boolean(row.notify_failed),
      lastTestAt: row.last_test_at ?? null, lastTestOk: row.last_test_ok ?? null, lastTestError: row.last_test_error ?? null,
    })),
    people: manage ? await people(env, brandId) : [],
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  try {
    return json(await view(context.env, auth, brand.id));
  } catch (e) {
    return failLoad('brand-ai', e);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const env = context.env;
  const auth = await requireAuth(context.request, env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  if (!canReviewBrand(auth)) return error('只有品牌負責人可以修改', 403);
  const ai = await resolveBrandAi(env, brand.id);
  if (!ai?.org) return error('這個品牌還沒有組織，請先指定組織', 409);
  const orgId = ai.org.organizationId;
  const body = await context.request.json().catch(() => ({})) as {
    action?: string; paused?: boolean; userId?: string; subscriberId?: string; notifyReview?: boolean; notifyFailed?: boolean;
  };
  const sql = getSql(env);
  const done = async (note: string) => json({ ...await view(env, auth, brand.id), note });
  try {
    if (body.action === 'pause') {
      // 品牌換組織後的暫停要由新組織的管理者確認，所以恢復只開放組織管理者
      if (body.paused === false && !(await canManageOrg(env, auth, orgId))) return error('恢復製作要由組織管理者確認', 403);
      const changed = await sql`UPDATE brands SET ai_paused = ${body.paused !== false}, updated_at = now() WHERE id = ${brand.id}::uuid RETURNING id`;
      if (!changed.length) return error('沒有存進去，請再試一次', 500);
      invalidateBrandSlugCache(brand.slug, env);
      // 暫停期間留著的通知，下一輪排程就送
      if (body.paused === false) await sql`UPDATE bot_notices SET next_retry_at = now() WHERE brand_id = ${brand.id}::uuid AND status = 'pending'`;
      return done(body.paused === false ? '已恢復製作' : '已暫停製作。待審和已核准的稿件照常處理');
    }
    if (body.action === 'add') {
      if (!UUID.test(body.userId ?? '') || !(await people(env, brand.id)).some((row) => row.id === body.userId)) return error('只能加入看得到這個品牌的人', 400);
      const bound = await sql`SELECT 1 FROM user_line_bindings WHERE user_id = ${body.userId!}::uuid`;
      await sql`
        INSERT INTO brand_line_subscribers (organization_id, brand_id, user_id, status, created_by)
        VALUES (${orgId}::uuid, ${brand.id}::uuid, ${body.userId!}::uuid, ${bound.length ? 'active' : 'pending'}, ${auth.id}::uuid)
        ON CONFLICT (brand_id, user_id) DO UPDATE SET status = EXCLUDED.status, organization_id = EXCLUDED.organization_id, status_reason = NULL, updated_at = now()
      `;
      return done(bound.length ? '已加入，請傳一次測試通知' : '已加入。完成 LINE 綁定後就會開始收到');
    }
    if (!UUID.test(body.subscriberId ?? '')) return error('找不到這位接收者', 404);
    const found = await sql`SELECT id, user_id, status FROM brand_line_subscribers WHERE id = ${body.subscriberId!}::uuid AND brand_id = ${brand.id}::uuid`;
    const sub = found[0] as { id: string; user_id: string; status: string } | undefined;
    if (!sub) return error('找不到這位接收者', 404);
    if (body.action === 'update') {
      await sql`
        UPDATE brand_line_subscribers SET notify_review = coalesce(${body.notifyReview ?? null}::boolean, notify_review), notify_failed = coalesce(${body.notifyFailed ?? null}::boolean, notify_failed), updated_at = now()
        WHERE id = ${sub.id}::uuid
      `;
      return done('已儲存');
    }
    if (body.action === 'test') {
      const person = await getFreshAuthUser(env, sub.user_id);
      const sent = person && requireBrandAccess(person, brand.id) === true
        ? await testLineNotice(env, sub.user_id, `${brand.name}｜品牌額外通知`) : { ok: false, error: '這個人已經看不到這個品牌' };
      await sql`UPDATE brand_line_subscribers SET last_test_at = now(), last_test_ok = ${sent.ok}, last_test_error = ${sent.error ?? null}, updated_at = now() WHERE id = ${sub.id}::uuid`;
      return sent.ok ? done('測試通知已送出，請到 LINE 查看') : error(sent.error ?? '測試失敗', 502);
    }
    if (body.action === 'disable' || body.action === 'remove') {
      if (body.action === 'remove') await sql`DELETE FROM brand_line_subscribers WHERE id = ${sub.id}::uuid`;
      else await sql`UPDATE brand_line_subscribers SET status = 'paused', status_reason = NULL, updated_at = now() WHERE id = ${sub.id}::uuid`;
      await cancelSubscriberNotices(env, brand.id, sub.user_id, body.action === 'remove' ? '接收者已移除' : '接收者已停用');
      return done(body.action === 'remove' ? '已移除' : '已停用');
    }
    if (body.action === 'enable') {
      const bound = await sql`SELECT 1 FROM user_line_bindings WHERE user_id = ${sub.user_id}::uuid`;
      await sql`UPDATE brand_line_subscribers SET status = ${bound.length ? 'active' : 'pending'}, status_reason = NULL, updated_at = now() WHERE id = ${sub.id}::uuid`;
      return done(bound.length ? '已啟用' : '這個人還沒綁定 LINE，綁定後就會開始收到');
    }
    return error('不支援的操作', 400);
  } catch (e) {
    console.error('[brand-ai]', e);
    return error('處理失敗，請稍後再試', 500);
  }
};
