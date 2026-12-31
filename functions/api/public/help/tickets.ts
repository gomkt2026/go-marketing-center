import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { json, error } from '../../../_shared/response';
import { getBrandBySlug } from '../../../_shared/queries';
import { ensureProductHelp } from '../../../_shared/product-help-migrate';
import { logActivity } from '../../../_shared/activity';
import { normalizePhone } from '../../../_shared/token';
import {
  assertTicketRate, clientHash, clientIp, corsHeaders, createTicket, ensureSettings,
  getOrCreateSession, isValidContactPhone, isValidHelpRole, originAllowed, requestHostOrigin, requestOrigin,
  type HelpSource,
} from '../../../_shared/product-help';
import { notifyWebsiteLead, websiteOrigins, WEBSITE_PAGE_PREFIX } from '../../../_shared/website-leads';

function withCors(res: Response, origin: string | null): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(corsHeaders(origin))) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const origin = requestOrigin(context.request);
  let body: {
    brand?: string;
    key?: string;
    role?: string;
    sessionId?: string;
    pagePath?: string;
    source?: HelpSource;
    name?: string;
    phone?: string;
    email?: string;
    lineId?: string;
    requestNote?: string;
    /** 'website' = 官網聯絡表單 */
    form?: string;
    consent?: boolean;
    /** 隱藏欄位，真人不會填 */
    trap?: string;
  };
  try {
    body = await context.request.json() as typeof body;
  } catch {
    return withCors(error('Invalid JSON body', 400), origin);
  }

  const fromWebsite = body.form === 'website';
  const slug = (body.brand ?? '').trim();
  const key = (body.key ?? context.request.headers.get('X-Help-Key') ?? '').trim();
  const role = fromWebsite ? 'user' : (body.role ?? '').trim();
  const name = (body.name ?? '').trim().slice(0, 80);
  const phone = normalizePhone(body.phone ?? '');
  const requestNote = (body.requestNote ?? '').trim().slice(0, 2000);
  const source: HelpSource = body.source === 'liff' ? 'liff' : 'web';
  const path = (body.pagePath ?? '').slice(0, 200);
  const pagePath = fromWebsite ? `${WEBSITE_PAGE_PREFIX}${path || '/'}` : path || null;
  if (fromWebsite && body.trap) return withCors(json({ ok: true, message: '已收到，我們會盡快聯絡你。' }), origin);
  if (!slug) return withCors(error('缺少 brand', 400), origin);
  if (!fromWebsite && !isValidHelpRole(slug, role)) return withCors(error('角色無效', 400), origin);
  if (fromWebsite && body.consent !== true) return withCors(error('請勾選同意個資使用說明', 400), origin);
  if (!name) return withCors(error('請填寫姓名', 400), origin);
  if (!isValidContactPhone(phone)) return withCors(error('請填寫有效電話', 400), origin);
  if (!requestNote) return withCors(error('請填寫諮詢問題', 400), origin);

  await ensureProductHelp(context.env);

  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return withCors(error('品牌不存在', 404), origin);
  const settings = await ensureSettings(context.env, brand.id);
  if (key !== settings.widgetKey) return withCors(error('widget key 無效', 401), origin);
  const allowed = [
    ...requestHostOrigin(context.request, context.env),
    ...await websiteOrigins(context.env, brand.id),
  ];
  if (!originAllowed(settings, origin, allowed)) {
    return withCors(error('此網域尚未開放嵌入', 403), origin);
  }

  const hash = await clientHash(clientIp(context.request), key);
  const rate = await assertTicketRate(context.env, hash);
  if (rate) return withCors(error(rate, 429), origin);

  const sessionId = body.sessionId
    ? await getOrCreateSession(context.env, {
      sessionId: body.sessionId,
      brandId: brand.id,
      role,
      pagePath,
      source,
      widgetKey: key,
      clientHash: hash,
    })
    : null;

  const ticket = await createTicket(context.env, {
    brandId: brand.id,
    sessionId,
    role,
    pagePath,
    source,
    name,
    phone,
    email: body.email?.trim().slice(0, 200) || null,
    lineId: body.lineId?.trim().slice(0, 80) || null,
    requestNote,
    clientHash: hash,
  });

  await logActivity(context.env, {
    brandId: brand.id,
    actorType: 'user',
    action: 'help.ticket.created',
    entityType: 'product_help_ticket',
    entityId: ticket.id,
    afterState: fromWebsite ? { role, source, form: 'website', consent: true } : { role, source },
  });

  if (fromWebsite) {
    // 通知失敗不影響客人送出；留言已經存好
    context.waitUntil(notifyWebsiteLead(context.env, brand.id, ticket.id)
      .catch((e) => console.error('[website-lead] 通知失敗', e)));
  }

  return withCors(json({
    ok: true,
    ticketId: ticket.id,
    message: `已交給 ${brand.name} 客服，我們會用你留的方式聯繫。`,
  }), origin);
};
