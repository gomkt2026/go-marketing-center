import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, isSuperAdmin } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { logActivity } from '../../../_shared/activity';
import { metaOAuthConfigured } from '../../../_shared/meta-oauth';
import { listMetaPages, assignMetaPage } from '../../../_shared/meta-connect';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const connectionId = new URL(context.request.url).searchParams.get('connection');
  const pages = await listMetaPages(context.env, {
    connectionId,
    brandIds: isSuperAdmin(auth) ? null : auth.brandIds,
    userId: auth.id,
  });
  return json({ oauthAvailable: metaOAuthConfigured(context.env), pages });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const body = await context.request.json().catch(() => ({})) as { pageId?: string };
  if (!body.pageId) return error('請選擇一張粉專', 400);

  try {
    const assigned = await assignMetaPage(context.env, brand.id, body.pageId);
    await logActivity(context.env, {
      brandId: brand.id,
      actorType: 'user',
      actorUserId: auth.id,
      action: 'social_account.connected',
      entityType: 'meta_page',
      entityId: body.pageId,
      afterState: { via: 'meta-oauth', pageName: assigned.pageName, igUsername: assigned.igUsername },
    });
    return json({ ok: true, ...assigned });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const status = message.includes('已連到') ? 409 : 400;
    return error(message, status);
  }
};
