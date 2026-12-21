import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_shared/env';
import { requireAuth } from '../_shared/auth';
import { json, failLoad } from '../_shared/response';
import { listOrganizations } from '../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    return json({ organizations: await listOrganizations(context.env) });
  } catch (e) {
    return failLoad('organizations', e);
  }
};
