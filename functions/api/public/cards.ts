import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { listCardPeople } from '../../_shared/card-people';
import { error, json } from '../../_shared/response';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const { people, builtin } = await listCardPeople(context.request, context.env);
    return json({ people, builtin }, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('[public-cards]', err);
    return error('名片名冊暫時讀不到', 500);
  }
};
