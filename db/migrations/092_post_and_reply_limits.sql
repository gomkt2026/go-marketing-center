-- ============================================================================
-- Migration 092: 每週建議篇數、每日發文上限、每日海巡回覆上限。
-- 既有品牌預設每週 14 篇、每天 2 篇、海巡每天 5 則。
-- 之後新建的品牌由程式設成每天 1 篇、海巡每天 3 則。
-- 可安全重複執行。不改現有行程，也不自動補發回覆。
-- ============================================================================

ALTER TABLE brands ADD COLUMN IF NOT EXISTS weekly_plan_count INT NOT NULL DEFAULT 14;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS daily_post_cap INT NOT NULL DEFAULT 2;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS reply_daily_limit INT NOT NULL DEFAULT 5;

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_weekly_plan_count_check;
ALTER TABLE brands ADD CONSTRAINT brands_weekly_plan_count_check
  CHECK (weekly_plan_count >= 1 AND weekly_plan_count <= 35);

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_daily_post_cap_check;
ALTER TABLE brands ADD CONSTRAINT brands_daily_post_cap_check
  CHECK (daily_post_cap >= 1 AND daily_post_cap <= 5);

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_reply_daily_limit_check;
ALTER TABLE brands ADD CONSTRAINT brands_reply_daily_limit_check
  CHECK (reply_daily_limit >= 0 AND reply_daily_limit <= 50);
