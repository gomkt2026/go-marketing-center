-- ============================================================================
-- Migration 091: 回覆上限可設 0，0 表示不限制。拿掉每小時最多 20 的硬頂。
-- 可安全重複執行。不改各品牌目前已存的上限數字。
-- ============================================================================

ALTER TABLE brand_social_accounts
  DROP CONSTRAINT IF EXISTS brand_social_accounts_reply_hourly_cap_check;

ALTER TABLE brand_social_accounts
  ADD CONSTRAINT brand_social_accounts_reply_hourly_cap_check
  CHECK (reply_hourly_cap >= 0 AND reply_hourly_cap <= 999);

ALTER TABLE brand_social_accounts
  DROP CONSTRAINT IF EXISTS brand_social_accounts_reply_daily_cap_check;

ALTER TABLE brand_social_accounts
  ADD CONSTRAINT brand_social_accounts_reply_daily_cap_check
  CHECK (reply_daily_cap >= 0 AND reply_daily_cap <= 999);
