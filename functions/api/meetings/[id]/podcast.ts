import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireSuperAdmin } from '../../../_shared/auth';
import { json, error } from '../../../_shared/response';
import { createEpisodeFromMeeting } from '../../../_shared/podcast';

/** 把這場討論的逐字稿做成 Podcast 草稿。這一步不會合成聲音。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    return json(await createEpisodeFromMeeting(context.env, context.params.id as string), 201);
  } catch (e) {
    return error(e instanceof Error ? e.message : '做成 Podcast 失敗', 400);
  }
};
