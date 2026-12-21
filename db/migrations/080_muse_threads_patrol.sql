-- ============================================================================
-- Migration 080: Muse Threads 海巡與客服回覆拆開
--   1. brand_agent_connectors.can_patrol
--   2. brand_social_accounts 海巡時段、次數、關鍵字
--   3. Homigo 打開 Muse 海巡，關閉自動直發
-- ----------------------------------------------------------------------------
-- 可安全重複執行。
-- ============================================================================

ALTER TABLE brand_agent_connectors
  ADD COLUMN IF NOT EXISTS can_patrol BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE brand_social_accounts
  ADD COLUMN IF NOT EXISTS patrol_times TEXT[] NOT NULL DEFAULT ARRAY['10:00', '16:00'];
ALTER TABLE brand_social_accounts
  ADD COLUMN IF NOT EXISTS patrol_daily_count INT NOT NULL DEFAULT 2;
ALTER TABLE brand_social_accounts
  ADD COLUMN IF NOT EXISTS patrol_keywords TEXT[];

UPDATE brand_agent_connectors c
SET can_patrol = true, updated_at = now()
FROM brands b
WHERE c.brand_id = b.id AND b.slug = 'homigo' AND c.agent = 'muse';

UPDATE brand_social_accounts a
SET auto_reply = false
FROM brands b
WHERE a.brand_id = b.id AND b.slug = 'homigo' AND a.platform = 'threads';
