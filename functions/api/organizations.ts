import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../_shared/env';
import { requireAuth } from '../_shared/auth';
import { json, failLoad } from '../_shared/response';
import { listOrganizations } from '../_shared/brand-settings';
import { orgIdsForUser } from '../_shared/org-access';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    const organizations = await listOrganizations(context.env);
    if (auth.role === 'super_admin') return json({ organizations });
    const allowed = new Set(await orgIdsForUser(context.env, auth));
    return json({ organizations: organizations.filter((org) => allowed.has(org.id)) });
  } catch (e) {
    return failLoad('organizations', e);
  }
};
