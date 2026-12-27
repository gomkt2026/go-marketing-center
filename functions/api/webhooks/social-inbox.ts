import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { json, error } from '../../_shared/response';
import { getBrandBySlug } from '../../_shared/queries';
import { ingestSocialInboxItem } from '../../_shared/social-inbox';

/** 外部留言／私訊轉入待審（需 ELEVENLABS_TOOL_SECRET 或 ADMIN_TOKEN）。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const secret = context.env.ELEVENLABS_TOOL_SECRET || context.env.ADMIN_TOKEN;
  const auth = context.request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
    ?? context.request.headers.get('x-go-secret')?.trim();
  if (!secret || auth !== secret) return error('未授權', 401);

  const body = await context.request.json().catch(() => ({})) as {
    brandSlug?: string; channel?: string; externalId?: string;
    authorName?: string; text?: string; permalink?: string; isPrivate?: boolean;
  };
  if (!body.brandSlug || !body.channel || !body.externalId) {
    return error('需要 brandSlug、channel、externalId', 400);
  }
  const brand = await getBrandBySlug(context.env, body.brandSlug);
  if (!brand) return error('品牌不存在', 404);
  const result = await ingestSocialInboxItem(context.env, {
    brandId: brand.id,
    organizationId: brand.organizationId,
    channel: body.channel,
    externalId: body.externalId,
    authorName: body.authorName,
    body: body.text,
    permalink: body.permalink,
    isPrivate: body.isPrivate,
  });
  return json(result, result.created ? 201 : 200);
};