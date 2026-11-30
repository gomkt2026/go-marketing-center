import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { cardPath, listCardPeople, parseCardPerson, requireCardGate, upsertCardPerson } from '../../_shared/card-people';
import { error, json } from '../../_shared/response';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const gate = await requireCardGate(context.request, context.env);
  if (gate) return gate;

  let body: Record<string, unknown>;
  try {
    body = await context.request.json() as Record<string, unknown>;
  } catch {
    return error('請重新填寫後再送出', 400);
  }
  const parsed = parseCardPerson(body);
  if (!parsed.ok) return error(parsed.error, 400);

  try {
    if (!parsed.value.photo) {
      const { people } = await listCardPeople(context.request, context.env);
      const existing = people.find((person) => person.slug === parsed.value.slug);
      if (existing?.photo) parsed.value.photo = existing.photo;
    }
    await upsertCardPerson(context.env, parsed.value);
    const origin = new URL(context.request.url).origin;
    return json({ ok: true, person: parsed.value, url: origin + cardPath(parsed.value) }, 201);
  } catch (err) {
    console.error('[cards]', err);
    return error('沒有存進去，請再試一次', 500);
  }
};
