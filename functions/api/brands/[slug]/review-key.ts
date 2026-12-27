import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { createOrgReviewKey, listOrgReviewKeys } from '../../../_shared/mcp-auth';

async function brandOrg(context: { request: Request; env: Env; params: { slug?: string } }) {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以管理審核金鑰', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  if (!brand.organizationId) return error('這個品牌還沒有組織', 400);
  return { auth, brand, organizationId: brand.organizationId };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const ready = await brandOrg(context);
  if (ready instanceof Response) return ready;
  return json({ keys: await listOrgReviewKeys(context.env, ready.auth.id, ready.organizationId) });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const ready = await brandOrg(context);
  if (ready instanceof Response) return ready;
  const body = await context.request.json().catch(() => ({})) as { name?: string };
  const created = await createOrgReviewKey(context.env, ready.auth.id, ready.organizationId, body.name || `${ready.brand.organizationName ?? '組織'}審核`);
  return json({ ...created, organization: { slug: ready.brand.organizationSlug ?? null, name: ready.brand.organizationName ?? null } }, 201);
};
