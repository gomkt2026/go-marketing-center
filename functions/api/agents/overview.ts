import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { json, failLoad } from '../../_shared/response';
import { agentOverview, listRecentEvents } from '../../_shared/agent-hub';
import { visibleBrandIds } from '../../_shared/brand-settings';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    const brandIds = await visibleBrandIds(context.env, auth);
    const [overview, events] = await Promise.all([
      agentOverview(context.env, brandIds),
      listRecentEvents(context.env, brandIds, 40),
    ]);
    return json({ ...overview, events });
  } catch (e) {
    return failLoad('agents-overview', e);
  }
};
