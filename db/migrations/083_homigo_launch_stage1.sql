-- ============================================================================
-- Migration 083: Homigo 上線第一階段
-- 待確認暫存、執行端切換、模型設定、發布待對帳。可安全重複執行。
-- ============================================================================

ALTER TYPE publishing_job_status ADD VALUE IF NOT EXISTS 'pending_reconcile';

ALTER TABLE brands ADD COLUMN IF NOT EXISTS executor_agent TEXT NOT NULL DEFAULT 'grokbot';
ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish_channel TEXT NOT NULL DEFAULT 'go';
ALTER TABLE brands ADD COLUMN IF NOT EXISTS seo_article_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS approved_flow BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_executor_agent_check;
ALTER TABLE brands
  ADD CONSTRAINT brands_executor_agent_check CHECK (executor_agent IN ('grokbot', 'muse'));

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_publish_channel_check;
ALTER TABLE brands
  ADD CONSTRAINT brands_publish_channel_check CHECK (publish_channel IN ('go', 'buffer'));

UPDATE brands
SET automation_mode = 'off',
    approved_flow = true,
    executor_agent = 'grokbot',
    publish_channel = 'go',
    seo_article_enabled = true,
    review_agent = 'grokbot',
    updated_at = now()
WHERE slug = 'homigo';

CREATE TABLE IF NOT EXISTS pending_confirmations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL CHECK (kind IN ('post', 'seo_article', 'reply')),
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'approved', 'rejected', 'revise', 'expired')),
  client_key          TEXT NOT NULL,
  platform            TEXT,
  title               TEXT,
  body                TEXT NOT NULL DEFAULT '',
  hashtags            JSONB NOT NULL DEFAULT '[]',
  media               JSONB NOT NULL DEFAULT '[]',
  scheduled_at        TIMESTAMPTZ,
  source_urls         JSONB NOT NULL DEFAULT '[]',
  payload             JSONB NOT NULL DEFAULT '{}',
  submitted_by_agent  TEXT,
  decided_by          TEXT,
  decided_at          TIMESTAMPTZ,
  decision_comment    TEXT,
  content_id          UUID,
  expires_at          TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days'),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, client_key)
);

CREATE INDEX IF NOT EXISTS idx_pending_confirmations_brand_status
  ON pending_confirmations (brand_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_model_settings (
  purpose       TEXT PRIMARY KEY,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by    UUID
);

INSERT INTO ai_model_settings (purpose, provider, model) VALUES
  ('support', 'anthropic', 'claude-sonnet-5-6'),
  ('seo_article', 'anthropic', 'claude-sonnet-5-6'),
  ('seo_topic', 'anthropic', 'claude-sonnet-5-6'),
  ('market_filter', 'anthropic', 'claude-sonnet-5-6')
ON CONFLICT (purpose) DO NOTHING;

CREATE TABLE IF NOT EXISTS homigo_product_docs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version         TEXT NOT NULL,
  role            TEXT NOT NULL,
  feature_id      TEXT NOT NULL,
  title           TEXT NOT NULL,
  guide           TEXT NOT NULL,
  page_path       TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (role, feature_id)
);
