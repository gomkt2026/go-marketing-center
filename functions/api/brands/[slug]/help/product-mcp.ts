import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../_shared/env';
import { requireAuth, requireBrandAccess, requireSuperAdmin } from '../../../../_shared/auth';
import { getBrandBySlug } from '../../../../_shared/queries';
import { json, error } from '../../../../_shared/response';
import {
  listHomigoSyncedDocs,
  loadHomigoMcpStatus,
  saveHomigoMcpSettings,
  syncHomigoProductDocs,
  withHomigoMcpCreds,
} from '../../../../_shared/homigo-product-mcp';

async function payload(env: Env) {
  const status = await loadHomigoMcpStatus(env);
  const resolved = await withHomigoMcpCreds(env);
  return {
    ...status,
    url: resolved.HOMIGO_PRODUCT_MCP_URL ?? '',
    keySet: Boolean(resolved.HOMIGO_PRODUCT_MCP_KEY),
    source: env.HOMIGO_PRODUCT_MCP_URL && env.HOMIGO_PRODUCT_MCP_KEY ? 'env' : (status.configured ? 'database' : 'none'),
    docs: await listHomigoSyncedDocs(env),
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const slug = context.params.slug as string;
  if (slug !== 'homigo') return error('只有 Homigo 使用產品說明 MCP', 400);
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  return json(await payload(context.env));
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  const slug = context.params.slug as string;
  if (slug !== 'homigo') return error('只有 Homigo 使用產品說明 MCP', 400);
  const body = await context.request.json().catch(() => ({})) as {
    url?: string;
    key?: string;
    sync?: boolean;
    test?: boolean;
  };
  if (body.url || body.key) {
    const url = (body.url ?? '').trim();
    const key = (body.key ?? '').trim();
    if (!url) return error('請填寫 MCP URL', 400);
    const current = await withHomigoMcpCreds(context.env);
    const nextKey = key || current.HOMIGO_PRODUCT_MCP_KEY || '';
    if (!nextKey) return error('請填寫 MCP 金鑰', 400);
    await saveHomigoMcpSettings(context.env, url, nextKey);
  }
  if (body.sync || body.test || body.url || body.key) {
    await syncHomigoProductDocs(context.env, { force: true });
  }
  return json(await payload(context.env));
};
