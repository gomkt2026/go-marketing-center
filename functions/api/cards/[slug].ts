import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { deleteCardPerson, loadSeed, requireCardGate } from '../../_shared/card-people';
import { error, json } from '../../_shared/response';

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const gate = await requireCardGate(context.request, context.env);
  if (gate) return gate;

  const slug = String(context.params.slug || '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug)) return error('找不到這張名片', 404);
  const seed = await loadSeed(context.request);
  if (seed.some((person) => person.slug === slug)) {
    return error('這張是內建名片，請改 people.json', 400);
  }

  try {
    await deleteCardPerson(context.env, slug);
    return json({ ok: true });
  } catch (err) {
    console.error('[cards-delete]', err);
    return error('沒有刪掉，請再試一次', 500);
  }
};
