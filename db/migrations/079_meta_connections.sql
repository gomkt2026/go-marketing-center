-- ============================================================================
-- Migration 079: Facebook／Instagram 改成選粉專
--   一次 Facebook 登入（meta_connections）可以看見多張粉專（meta_pages）。
--   品牌只是把其中一張粉專指派過來，Facebook 與 Instagram 共用這張粉專。
--   客戶連結（meta_connect_invites）24 小時、用過即失效，資料庫只存雜湊。
-- ----------------------------------------------------------------------------
-- 可安全重複執行。
-- 執行方式: psql "$DATABASE_URL" -f db/migrations/079_meta_connections.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS meta_connections (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  facebook_user_id       TEXT NOT NULL UNIQUE,
  facebook_user_name     TEXT,
  user_token_enc         TEXT NOT NULL,
  user_token_expires_at  TIMESTAMPTZ,
  status                 TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'error')),
  connected_by_user_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  invite_id              UUID,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS meta_pages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id   UUID NOT NULL REFERENCES meta_connections(id) ON DELETE CASCADE,
  page_id         TEXT NOT NULL,
  page_name       TEXT,
  page_token_enc  TEXT NOT NULL,
  ig_user_id      TEXT,
  ig_username     TEXT,
  status          TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'missing')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (connection_id, page_id)
);

CREATE INDEX IF NOT EXISTS idx_meta_pages_connection ON meta_pages(connection_id);

CREATE TABLE IF NOT EXISTS meta_connect_invites (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  expires_at    TIMESTAMPTZ NOT NULL,
  used_at       TIMESTAMPTZ,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_meta_connect_invites_brand ON meta_connect_invites(brand_id, created_at DESC);

DO $$ BEGIN
  ALTER TABLE meta_connections
    ADD CONSTRAINT meta_connections_invite_id_fkey
    FOREIGN KEY (invite_id) REFERENCES meta_connect_invites(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE brand_social_accounts
  ADD COLUMN IF NOT EXISTS meta_page_id UUID REFERENCES meta_pages(id) ON DELETE SET NULL;

-- 一張粉專同一時間只指派給一個品牌（以 Facebook 那一列為準；Instagram 指向同一張粉專）
CREATE UNIQUE INDEX IF NOT EXISTS uniq_social_accounts_meta_page_facebook
  ON brand_social_accounts(meta_page_id)
  WHERE meta_page_id IS NOT NULL AND platform = 'facebook';
