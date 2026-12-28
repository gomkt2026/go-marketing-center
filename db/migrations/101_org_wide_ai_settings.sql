-- Migration 101: 組織統一 AI 設定
-- 可安全重複執行。只建立新結構並記錄現況：不發送通知、不撤銷金鑰、不改變現有行為。
-- 既有組織一律標成 legacy，管理者在「組織 AI 設定」完成轉換後才會切換。

BEGIN;

-- ---- 1. 產稿 bot（結構同 review_bots）---------------------------------------
CREATE TABLE IF NOT EXISTS produce_bots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  webhook_url      TEXT,
  webhook_auth     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_produce_bots_org ON produce_bots (organization_id);

-- ---- 2. 組織 AI 設定，每個組織一列 -------------------------------------------
CREATE TABLE IF NOT EXISTS organization_ai_settings (
  organization_id             UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  production_mode             TEXT NOT NULL DEFAULT 'go',
  -- 準備切換過去、還沒啟用的製作方式
  target_mode                 TEXT,
  review_channel              TEXT NOT NULL DEFAULT 'line',
  review_user_id              UUID REFERENCES users(id) ON DELETE SET NULL,
  review_line_enabled         BOOLEAN NOT NULL DEFAULT true,
  review_test                 JSONB,
  produce_bot_id              UUID REFERENCES produce_bots(id) ON DELETE SET NULL,
  video_bot_id                UUID REFERENCES video_produce_bots(id) ON DELETE SET NULL,
  review_bot_id               UUID REFERENCES review_bots(id) ON DELETE SET NULL,
  patrol_bot_id               UUID REFERENCES patrol_bots(id) ON DELETE SET NULL,
  paused                      BOOLEAN NOT NULL DEFAULT false,
  can_draft                   BOOLEAN NOT NULL DEFAULT true,
  platforms                   TEXT[] NOT NULL DEFAULT ARRAY['facebook', 'instagram', 'threads'],
  weekly_suggestions_enabled  BOOLEAN NOT NULL DEFAULT true,
  auto_produce_weekly         BOOLEAN NOT NULL DEFAULT false,
  notify_publish_success      BOOLEAN NOT NULL DEFAULT false,
  monthly_ai_budget_twd       INTEGER,
  -- 開工前先預留的費用，避免多篇同時製作時超出上限
  budget_reservations         JSONB NOT NULL DEFAULT '[]',
  budget_version              INTEGER NOT NULL DEFAULT 0,
  budget_alerts               JSONB NOT NULL DEFAULT '{}',
  migration_status            TEXT NOT NULL DEFAULT 'active',
  -- 轉換前每個品牌的 AI 設定，不含驗證資料
  migration_snapshot          JSONB,
  switch_state                JSONB,
  switched_at                 TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by                  UUID REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT organization_ai_settings_mode_check CHECK (production_mode IN ('go', 'external')),
  CONSTRAINT organization_ai_settings_target_check CHECK (target_mode IS NULL OR target_mode IN ('go', 'external')),
  CONSTRAINT organization_ai_settings_channel_check CHECK (review_channel IN ('line', 'review_bot')),
  CONSTRAINT organization_ai_settings_status_check CHECK (migration_status IN ('legacy', 'switching', 'active')),
  CONSTRAINT organization_ai_settings_budget_check CHECK (monthly_ai_budget_twd IS NULL OR monthly_ai_budget_twd > 0)
);

-- bot 和審核者都必須屬於同一個組織
CREATE OR REPLACE FUNCTION check_organization_ai_settings() RETURNS trigger AS $$
BEGIN
  IF NEW.produce_bot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM produce_bots WHERE id = NEW.produce_bot_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION '產稿 AI 不屬於這個組織';
  END IF;
  IF NEW.video_bot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM video_produce_bots WHERE id = NEW.video_bot_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION '影片製作 AI 不屬於這個組織';
  END IF;
  IF NEW.review_bot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM review_bots WHERE id = NEW.review_bot_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION '審核 bot 不屬於這個組織';
  END IF;
  IF NEW.patrol_bot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM patrol_bots WHERE id = NEW.patrol_bot_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION '海巡 AI 不屬於這個組織';
  END IF;
  IF NEW.review_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.review_user_id IS DISTINCT FROM OLD.review_user_id)
     AND NOT EXISTS (SELECT 1 FROM organization_members WHERE user_id = NEW.review_user_id AND organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'LINE 審核者不是這個組織的成員';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_check_organization_ai_settings ON organization_ai_settings;
CREATE TRIGGER trg_check_organization_ai_settings BEFORE INSERT OR UPDATE ON organization_ai_settings
  FOR EACH ROW EXECUTE FUNCTION check_organization_ai_settings();

-- bot 建好後不能換組織
CREATE OR REPLACE FUNCTION keep_bot_organization() RETURNS trigger AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN
    RAISE EXCEPTION 'bot 不能改到另一個組織';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_keep_bot_org ON produce_bots;
CREATE TRIGGER trg_keep_bot_org BEFORE UPDATE ON produce_bots FOR EACH ROW EXECUTE FUNCTION keep_bot_organization();
DROP TRIGGER IF EXISTS trg_keep_bot_org ON video_produce_bots;
CREATE TRIGGER trg_keep_bot_org BEFORE UPDATE ON video_produce_bots FOR EACH ROW EXECUTE FUNCTION keep_bot_organization();
DROP TRIGGER IF EXISTS trg_keep_bot_org ON review_bots;
CREATE TRIGGER trg_keep_bot_org BEFORE UPDATE ON review_bots FOR EACH ROW EXECUTE FUNCTION keep_bot_organization();
DROP TRIGGER IF EXISTS trg_keep_bot_org ON patrol_bots;
CREATE TRIGGER trg_keep_bot_org BEFORE UPDATE ON patrol_bots FOR EACH ROW EXECUTE FUNCTION keep_bot_organization();

-- 既有組織：沿用舊設定，等管理者轉換
INSERT INTO organization_ai_settings (organization_id, migration_status)
SELECT o.id, 'legacy' FROM organizations o
ON CONFLICT (organization_id) DO NOTHING;

-- 之後新增的組織：直接是簡易版 + LINE
CREATE OR REPLACE FUNCTION add_organization_ai_settings() RETURNS trigger AS $$
BEGIN
  INSERT INTO organization_ai_settings (organization_id) VALUES (NEW.id) ON CONFLICT (organization_id) DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_add_organization_ai_settings ON organizations;
CREATE TRIGGER trg_add_organization_ai_settings AFTER INSERT ON organizations
  FOR EACH ROW EXECUTE FUNCTION add_organization_ai_settings();

-- 各製作 bot 用組織連線確認的結果
CREATE TABLE IF NOT EXISTS organization_ai_bot_checks (
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bot_id           UUID NOT NULL,
  ping_at          TIMESTAMPTZ,
  list_at          TIMESTAMPTZ,
  webhook_at       TIMESTAMPTZ,
  webhook_ok       BOOLEAN,
  webhook_error    TEXT,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, bot_id)
);

-- ---- 3. 品牌：暫停與海巡開關 -------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'brands' AND column_name = 'ai_paused') THEN
    ALTER TABLE brands ADD COLUMN ai_paused BOOLEAN NOT NULL DEFAULT false;
    UPDATE brands b SET ai_paused = true
    WHERE EXISTS (
      SELECT 1 FROM brand_agent_connectors c
      WHERE c.brand_id = b.id AND c.enabled AND c.paused
        AND c.agent = CASE WHEN b.executor_agent = 'muse' THEN 'muse' ELSE 'grokbot' END
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'brands' AND column_name = 'patrol_enabled') THEN
    ALTER TABLE brands ADD COLUMN patrol_enabled BOOLEAN NOT NULL DEFAULT false;
    -- 明確開啟，或最近 30 天真的有在跑的品牌才保留開啟
    UPDATE brands b SET patrol_enabled = true
    WHERE EXISTS (SELECT 1 FROM brand_agent_connectors c WHERE c.brand_id = b.id AND c.enabled AND c.can_patrol)
       OR EXISTS (SELECT 1 FROM threads_reply_targets t WHERE t.brand_id = b.id AND t.created_at > now() - interval '30 days');
  END IF;
END $$;

-- 新品牌預設每天 3 則；既有品牌的上限不動
ALTER TABLE brands ALTER COLUMN reply_daily_limit SET DEFAULT 3;

-- ---- 4. LINE 接收者 ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS brand_line_subscribers (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id         UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status           TEXT NOT NULL DEFAULT 'pending',
  notify_review    BOOLEAN NOT NULL DEFAULT true,
  notify_failed    BOOLEAN NOT NULL DEFAULT true,
  status_reason    TEXT,
  last_test_at     TIMESTAMPTZ,
  last_test_ok     BOOLEAN,
  last_test_error  TEXT,
  created_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, user_id),
  CONSTRAINT brand_line_subscribers_status_check CHECK (status IN ('pending', 'active', 'paused'))
);

-- 按「退回修改」後等使用者回覆的意見。一個人同時只有一筆，避免套到別篇。
CREATE TABLE IF NOT EXISTS line_revise_drafts (
  line_user_id  TEXT PRIMARY KEY,
  pending_id    UUID NOT NULL REFERENCES pending_confirmations(id) ON DELETE CASCADE,
  revision      INTEGER NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- LINE 會重送同一個事件，處理過的不再處理
CREATE TABLE IF NOT EXISTS line_webhook_events (
  event_id    TEXT PRIMARY KEY,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---- 5. 組織金鑰 -------------------------------------------------------------
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ;
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS ping_at TIMESTAMPTZ;
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS list_at TIMESTAMPTZ;
-- 早期的組織金鑰沒寫用途，一直都當審核金鑰用
UPDATE mcp_api_keys SET key_role = 'review' WHERE organization_id IS NOT NULL AND key_role IS NULL;
ALTER TABLE mcp_api_keys DROP CONSTRAINT IF EXISTS mcp_api_keys_key_role_check;
ALTER TABLE mcp_api_keys ADD CONSTRAINT mcp_api_keys_key_role_check
  CHECK (key_role IS NULL OR key_role IN ('review', 'patrol', 'produce'));
ALTER TABLE mcp_api_keys DROP CONSTRAINT IF EXISTS mcp_api_keys_produce_scope_check;
ALTER TABLE mcp_api_keys ADD CONSTRAINT mcp_api_keys_produce_scope_check
  CHECK (key_role IS DISTINCT FROM 'produce' OR (organization_id IS NOT NULL AND brand_id IS NULL));
-- 每個組織只有一把有效的製作金鑰；更換時最多再留一把等待撤銷的舊金鑰
CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_api_keys_org_produce
  ON mcp_api_keys (organization_id) WHERE key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_api_keys_org_produce_old
  ON mcp_api_keys (organization_id) WHERE key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NOT NULL;

-- ---- 6. 任務、待審、通知、費用 -----------------------------------------------
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS claimed_by_key_id UUID REFERENCES mcp_api_keys(id) ON DELETE SET NULL;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS production_mode TEXT;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS assignee_id UUID;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS assignee_name TEXT;

ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS production_mode TEXT;
ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS assignee_id UUID;
ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS assignee_name TEXT;

ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'bot';
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_bot_id UUID;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_name TEXT;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS line_retry_key UUID;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS sending_at TIMESTAMPTZ;
ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_status_check;
ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_status_check CHECK (status IN ('pending', 'sent', 'failed', 'cancelled'));
-- (kind, entity_id, version_key) 的唯一限制保留：
-- LINE 每位接收者的 version_key 會加上 @line:<使用者>，同一篇同一版每人只會有一筆。
CREATE INDEX IF NOT EXISTS idx_bot_notices_org_line ON bot_notices (organization_id, sent_at) WHERE channel = 'line';

ALTER TABLE llm_usage ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;
UPDATE llm_usage u SET organization_id = b.organization_id
FROM brands b WHERE b.id = u.brand_id AND u.organization_id IS NULL AND b.organization_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_llm_usage_org_time ON llm_usage (organization_id, occurred_at DESC);

-- ---- 7. 記錄轉換前的現況，每個既有組織只做一次 --------------------------------
-- 7a. 品牌各自的產稿通知 → 同組織的 produce_bots；同組織內網址和驗證完全相同的合併
INSERT INTO produce_bots (organization_id, name, webhook_url, webhook_auth)
SELECT DISTINCT ON (b.organization_id, c.webhook_url, c.webhook_auth)
  b.organization_id, left(coalesce(nullif(trim(c.label), ''), b.name || ' 原本的產稿 AI'), 40), c.webhook_url, c.webhook_auth
FROM brand_agent_connectors c
JOIN brands b ON b.id = c.brand_id
JOIN organization_ai_settings s ON s.organization_id = b.organization_id
WHERE s.migration_status = 'legacy' AND s.migration_snapshot IS NULL
  AND c.enabled AND c.webhook_url IS NOT NULL AND c.webhook_auth IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM produce_bots p
    WHERE p.organization_id = b.organization_id AND p.webhook_url = c.webhook_url AND p.webhook_auth = c.webhook_auth
  )
ORDER BY b.organization_id, c.webhook_url, c.webhook_auth, c.created_at;

-- 7b. 用品牌執行端收海巡通知、沒有另設海巡 bot 的品牌 → 同組織的海巡 bot
INSERT INTO patrol_bots (organization_id, name, webhook_url, webhook_auth)
SELECT DISTINCT ON (b.organization_id, c.webhook_url, c.webhook_auth)
  b.organization_id, left(b.name || ' 原本的海巡 AI', 40), c.webhook_url, c.webhook_auth
FROM brand_agent_connectors c
JOIN brands b ON b.id = c.brand_id
JOIN organization_ai_settings s ON s.organization_id = b.organization_id
WHERE s.migration_status = 'legacy' AND s.migration_snapshot IS NULL
  AND c.enabled AND c.can_patrol AND b.patrol_bot_id IS NULL
  AND c.webhook_url IS NOT NULL AND c.webhook_auth IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM patrol_bots p
    WHERE p.organization_id = b.organization_id AND p.webhook_url = c.webhook_url AND p.webhook_auth = c.webhook_auth
  )
ORDER BY b.organization_id, c.webhook_url, c.webhook_auth, c.created_at;

-- 7c. 每個品牌原本由誰負責
UPDATE organization_ai_settings s
SET migration_snapshot = jsonb_build_object(
  'recordedAt', now(),
  'brands', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'brandId', b.id, 'slug', b.slug, 'name', b.name,
      'reviewBotId', b.review_bot_id, 'patrolBotId', b.patrol_bot_id, 'videoBotId', b.video_produce_bot_id,
      'patrolEnabled', b.patrol_enabled, 'aiPaused', b.ai_paused, 'executorAgent', b.executor_agent,
      'connectors', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'agent', c.agent, 'connectorId', c.id, 'enabled', c.enabled, 'paused', c.paused, 'canPatrol', c.can_patrol,
          'hasWebhook', c.webhook_url IS NOT NULL AND c.webhook_auth IS NOT NULL, 'keyId', c.mcp_key_id,
          'produceBotId', (SELECT p.id FROM produce_bots p WHERE p.organization_id = b.organization_id
             AND p.webhook_url = c.webhook_url AND p.webhook_auth = c.webhook_auth LIMIT 1)
        ) ORDER BY c.agent) FROM brand_agent_connectors c WHERE c.brand_id = b.id
      ), '[]'::jsonb)
    ) ORDER BY b.name) FROM brands b WHERE b.organization_id = s.organization_id
  ), '[]'::jsonb)
)
WHERE s.migration_status = 'legacy' AND s.migration_snapshot IS NULL;

COMMIT;
