-- ============================================================================
-- Migration 087: Buffer 發布通道、補位佇列、成效快照。可安全重複執行。
-- ============================================================================

ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish_channel TEXT NOT NULL DEFAULT 'go';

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
);

CREATE TABLE IF NOT EXISTS buffer_publish_queue (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  pending_id          UUID REFERENCES pending_confirmations(id) ON DELETE SET NULL,
  content_id          UUID,
  platform            TEXT NOT NULL CHECK (platform IN ('facebook', 'instagram', 'threads')),
  channel_id          TEXT NOT NULL,
  body                TEXT NOT NULL DEFAULT '',
  hashtags            JSONB NOT NULL DEFAULT '[]',
  media               JSONB NOT NULL DEFAULT '[]',
  scheduled_at        TIMESTAMPTZ NOT NULL,
  status              TEXT NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'pushed_to_buffer', 'published', 'failed', 'cancelled')),
  buffer_post_id      TEXT,
  buffer_asset_ids    JSONB NOT NULL DEFAULT '[]',
  last_error          TEXT,
  attempt_count       INTEGER NOT NULL DEFAULT 0,
  published_at        TIMESTAMPTZ,
  video_kind          TEXT,
  last_metrics_sync_at TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pending_id, platform)
);

CREATE INDEX IF NOT EXISTS idx_buffer_publish_queue_status
  ON buffer_publish_queue (status, scheduled_at);

CREATE INDEX IF NOT EXISTS idx_buffer_publish_queue_brand
  ON buffer_publish_queue (brand_id, status, scheduled_at);

CREATE TABLE IF NOT EXISTS buffer_metric_snapshots (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  queue_id            UUID REFERENCES buffer_publish_queue(id) ON DELETE SET NULL,
  buffer_post_id      TEXT NOT NULL,
  platform            TEXT NOT NULL,
  captured_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  metrics             JSONB NOT NULL DEFAULT '{}',
  metrics_updated_at  TIMESTAMPTZ,
  snapshot_date       DATE NOT NULL DEFAULT CURRENT_DATE
);

CREATE INDEX IF NOT EXISTS idx_buffer_metric_snapshots_post
  ON buffer_metric_snapshots (brand_id, buffer_post_id, captured_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_buffer_metric_snapshots_post_day
  ON buffer_metric_snapshots (buffer_post_id, snapshot_date);

ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS video_kind TEXT;
ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS platforms JSONB NOT NULL DEFAULT '[]';
