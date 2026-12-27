-- ============================================================================
-- Migration 089: 手機審核。待審稿加版本，產稿通知和審核通知分開，通知失敗可重試。
-- 可安全重複執行。不改任何品牌目前的發文方式，也不改既有稿件內容。
-- ============================================================================

ALTER TABLE pending_confirmations
  ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS review_bots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  webhook_url      TEXT,
  webhook_auth     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_review_bots_org ON review_bots (organization_id);

ALTER TABLE brands
  ADD COLUMN IF NOT EXISTS review_bot_id UUID REFERENCES review_bots(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS bot_notices (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id       UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('produce', 'review')),
  entity_id      UUID NOT NULL,
  version_key    TEXT NOT NULL,
  payload        JSONB NOT NULL DEFAULT '{}',
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts       INT NOT NULL DEFAULT 0,
  last_error     TEXT,
  next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at        TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, entity_id, version_key)
);

CREATE INDEX IF NOT EXISTS idx_bot_notices_retry
  ON bot_notices (status, next_retry_at)
  WHERE status <> 'sent';
