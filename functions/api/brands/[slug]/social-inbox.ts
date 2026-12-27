import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { decideSocialInbox, ingestSocialInboxItem, listSocialInbox } from '../../../_shared/social-inbox';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const status = new URL(context.request.url).searchParams.get('status') ?? 'pending';
  const items = await listSocialInbox(context.env, brand.id, status);
  return json({ items });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const body = await context.request.json() as {
    action?: string; id?: string; revision?: number; replyText?: string;
    channel?: string; externalId?: string; authorName?: string; text?: string; permalink?: string; isPrivate?: boolean;
  };
  if (body.action === 'ingest' && body.channel && body.externalId) {
    if (auth.role !== 'super_admin') return error('只有管理員可手動匯入', 403);
    const r = await ingestSocialInboxItem(context.env, {
      brandId: brand.id,
      organizationId: brand.organizationId,
      channel: body.channel,
      externalId: body.externalId,
      authorName: body.authorName,
      body: body.text,
      permalink: body.permalink,
      isPrivate: body.isPrivate,
    });
    return json(r);
  }
  if (!body.id || !body.action || body.revision === undefined) return error('需要 id、action、revision', 400);
  const decision = body.action === 'approve' ? 'approve' : body.action === 'skip' ? 'skip' : body.action === 'revise' ? 'revise' : null;
  if (!decision) return error('action 只能是 approve / skip / revise', 400);
  const result = await decideSocialInbox(context.env, brand.id, body.id, decision, body.revision, body.replyText);
  if (!result.ok) return error(result.error ?? '操作失敗', 409);
  return json({ ok: true });
};