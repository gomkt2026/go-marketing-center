import type { Env } from './env';
import { getSql } from './db';

let schemaReady = false;

export async function ensureBufferSchema(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish_channel TEXT NOT NULL DEFAULT 'go'`;
  await sql`
    CREATE TABLE IF NOT EXISTS brand_buffer_settings (
      brand_id                 UUID PRIMARY KEY REFERENCES brands(id) ON DELETE CASCADE,
      api_key_enc              TEXT,
      api_key_set_at           TIMESTAMPTZ,
      buffer_org_id            TEXT,
      channels                 JSONB NOT NULL DEFAULT '[]',
      key_status               TEXT NOT NULL DEFAULT 'unset',
      last_checked_at          TIMESTAMPTZ,
      last_error               TEXT,
      updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS buffer_publish_queue (
      id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      pending_id          UUID,
      content_id          UUID,
      platform            TEXT NOT NULL,
      channel_id          TEXT NOT NULL,
      body                TEXT NOT NULL DEFAULT '',
      hashtags            JSONB NOT NULL DEFAULT '[]',
      media               JSONB NOT NULL DEFAULT '[]',
      scheduled_at        TIMESTAMPTZ NOT NULL,
      status              TEXT NOT NULL DEFAULT 'queued',
      buffer_post_id      TEXT,
      buffer_asset_ids    JSONB NOT NULL DEFAULT '[]',
      last_error          TEXT,
      attempt_count       INTEGER NOT NULL DEFAULT 0,
      published_at        TIMESTAMPTZ,
      video_kind          TEXT,
      last_metrics_sync_at TIMESTAMPTZ,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE buffer_publish_queue ADD COLUMN IF NOT EXISTS video_kind TEXT`.catch(() => undefined);
  await sql`ALTER TABLE buffer_publish_queue ADD COLUMN IF NOT EXISTS last_metrics_sync_at TIMESTAMPTZ`.catch(() => undefined);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_buffer_publish_queue_pending_platform
      ON buffer_publish_queue (pending_id, platform)
  `.catch(() => undefined);
  await sql`
    CREATE TABLE IF NOT EXISTS buffer_metric_snapshots (
      id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      queue_id            UUID,
      buffer_post_id      TEXT NOT NULL,
      platform            TEXT NOT NULL,
      captured_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      metrics             JSONB NOT NULL DEFAULT '{}',
      metrics_updated_at  TIMESTAMPTZ,
      snapshot_date       DATE
    )
  `;
  await sql`ALTER TABLE buffer_metric_snapshots ADD COLUMN IF NOT EXISTS snapshot_date DATE`.catch(() => undefined);
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_buffer_metric_snapshots_post_day
      ON buffer_metric_snapshots (buffer_post_id, snapshot_date)
  `.catch(() => undefined);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS video_kind TEXT`.catch(() => undefined);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS platforms JSONB NOT NULL DEFAULT '[]'`.catch(() => undefined);
  schemaReady = true;
}

export async function brandPublishChannel(env: Env, brandId: string): Promise<'go' | 'buffer'> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`SELECT publish_channel FROM brands WHERE id = ${brandId}::uuid LIMIT 1`;
  return (rows[0] as { publish_channel?: string } | undefined)?.publish_channel === 'buffer' ? 'buffer' : 'go';
}

export async function assertGoDirectSocialPublish(env: Env, brandId: string): Promise<string | null> {
  if ((await brandPublishChannel(env, brandId)) === 'buffer') {
    return '這個品牌目前由 Buffer 發文，不能再用 Go 直接發到 Facebook、Instagram 或 Threads';
  }
  return null;
}
