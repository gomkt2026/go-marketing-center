import type { Env } from './env';
import { getSql } from './db';

export async function ensureSocialInboxSchema(env: Env): Promise<void> {
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS social_inbox_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      is_private BOOLEAN NOT NULL DEFAULT false,
      external_id TEXT NOT NULL,
      author_name TEXT,
      body TEXT,
      permalink TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      revision INT NOT NULL DEFAULT 1,
      reply_text TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (brand_id, channel, external_id)
    )
  `;
}

export async function ingestSocialInboxItem(env: Env, params: {
  brandId: string;
  organizationId?: string | null;
  channel: string;
  isPrivate?: boolean;
  externalId: string;
  authorName?: string | null;
  body?: string | null;
  permalink?: string | null;
}): Promise<{ id: string; revision: number; created: boolean }> {
  await ensureSocialInboxSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    INSERT INTO social_inbox_items (
      brand_id, organization_id, channel, is_private, external_id,
      author_name, body, permalink
    ) VALUES (
      ${params.brandId}::uuid, ${params.organizationId ?? null}::uuid,
      ${params.channel}, ${Boolean(params.isPrivate)},
      ${params.externalId}, ${params.authorName ?? null}, ${params.body ?? null}, ${params.permalink ?? null}
    )
    ON CONFLICT (brand_id, channel, external_id) DO UPDATE SET
      body = coalesce(EXCLUDED.body, social_inbox_items.body),
      updated_at = now()
    RETURNING id, revision, (xmax = 0) AS created
  `;
  const row = rows[0] as { id: string; revision: number; created: boolean };
  if (row.created) {
    const { notifySocialInboxReview } = await import('./bot-notify');
    await notifySocialInboxReview(env, params.brandId, {
      id: row.id, channel: params.channel, isPrivate: Boolean(params.isPrivate),
      authorName: params.authorName ?? null, body: params.body ?? null,
      permalink: params.permalink ?? null, revision: row.revision,
    }).catch(() => undefined);
  }
  return { id: row.id, revision: row.revision, created: row.created };
}

export async function listSocialInbox(env: Env, brandId: string, status = 'pending') {
  await ensureSocialInboxSchema(env);
  const rows = await getSql(env)`
    SELECT * FROM social_inbox_items
    WHERE brand_id = ${brandId}::uuid AND status = ${status}
    ORDER BY created_at DESC LIMIT 50
  `;
  return rows;
}

export async function decideSocialInbox(
  env: Env,
  brandId: string,
  itemId: string,
  decision: 'approve' | 'skip' | 'revise',
  revision: number,
  replyText?: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureSocialInboxSchema(env);
  const sql = getSql(env);
  if (decision === 'skip') {
    const rows = await sql`
      UPDATE social_inbox_items SET status = 'skipped', updated_at = now()
      WHERE id = ${itemId}::uuid AND brand_id = ${brandId}::uuid AND revision = ${revision}
      RETURNING id
    `;
    return rows.length ? { ok: true } : { ok: false, error: '版本已變更或找不到' };
  }
  if (decision === 'revise') {
    const rows = await sql`
      UPDATE social_inbox_items
      SET revision = revision + 1, reply_text = ${replyText ?? null}, updated_at = now()
      WHERE id = ${itemId}::uuid AND brand_id = ${brandId}::uuid AND revision = ${revision}
      RETURNING id, revision
    `;
    return rows.length ? { ok: true } : { ok: false, error: '版本已變更或找不到' };
  }
  const rows = await sql`
    UPDATE social_inbox_items
    SET status = 'approved', reply_text = coalesce(${replyText ?? null}, reply_text), updated_at = now()
    WHERE id = ${itemId}::uuid AND brand_id = ${brandId}::uuid AND revision = ${revision} AND status = 'pending'
    RETURNING id, channel, is_private, reply_text
  `;
  const item = rows[0] as { id: string; channel: string; is_private: boolean; reply_text: string | null } | undefined;
  if (!item) return { ok: false, error: '版本已變更或找不到' };
  if (item.is_private || item.channel.includes('dm') || item.channel.includes('message')) {
    await sql`UPDATE social_inbox_items SET status = 'replied', updated_at = now() WHERE id = ${item.id}::uuid`;
    const { notifyPublishResult } = await import('./bot-notify');
    await notifyPublishResult(env, brandId, {
      id: item.id, ok: true, kind: 'inbox', contentType: '私訊回覆',
      permalink: null, error: null,
    }).catch(() => undefined);
    return { ok: true };
  }
  return { ok: true };
}