import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { cardGateCookieHeader, cardStaffCodeOk, hasCardGate } from '../../_shared/card-people';
import { error, json } from '../../_shared/response';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const ok = await hasCardGate(context.request, context.env);
  return json({ ok }, 200, { 'Cache-Control': 'no-store' });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let body: { code?: unknown };
  try {
    body = await context.request.json() as { code?: unknown };
  } catch {
    return error('認證碼不對', 401);
  }
  if (!cardStaffCodeOk(body.code)) return error('認證碼不對', 401);
  return json({ ok: true }, 200, {
    'Cache-Control': 'no-store',
    'Set-Cookie': await cardGateCookieHeader(context.env),
  });
};
