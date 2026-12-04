import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { newInviteToken, hashInviteToken } from '../../../_shared/meta-connect';

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const slug = context.params.slug as string;
  const brand = await getBrandBySlug(context.env, slug);
  if (!brand) return error('Brand not found', 404);

  const token = newInviteToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();
  const sql = getSql(context.env);
  await sql`
    INSERT INTO meta_connect_invites (brand_id, token_hash, expires_at, created_by)
    VALUES (${brand.id}::uuid, ${await hashInviteToken(token)}, ${expiresAt}, ${auth.id}::uuid)
  `;
  const url = new URL(`/connect/${token}`, context.request.url);
  return json({ url: url.toString(), expiresAt });
};
