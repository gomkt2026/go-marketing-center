-- Migration 096: 手機審核播放權杖、社群收件匣、漏送行程補送標記
-- 可安全重複執行。

CREATE TABLE IF NOT EXISTS mobile_review_tokens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  entity_type  TEXT NOT NULL CHECK (entity_type IN ('pending', 'video_output', 'podcast')),
  entity_id    UUID NOT NULL,
  revision     INT NOT NULL DEFAULT 1,
  token        TEXT NOT NULL UNIQUE,
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mobile_review_tokens_entity
  ON mobile_review_tokens (entity_type, entity_id, revision);

CREATE TABLE IF NOT EXISTS social_inbox_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id        UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  channel         TEXT NOT NULL,
  is_private      BOOLEAN NOT NULL DEFAULT false,
  external_id     TEXT NOT NULL,
  author_name     TEXT,
  body            TEXT,
  permalink       TEXT,
  status          TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'skipped', 'replied', 'failed')),
  revision        INT NOT NULL DEFAULT 1,
  reply_text      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, channel, external_id)
);

CREATE INDEX IF NOT EXISTS idx_social_inbox_brand_status
  ON social_inbox_items (brand_id, status, created_at DESC);
