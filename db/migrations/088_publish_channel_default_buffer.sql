-- ============================================================================
-- Migration 088: 新品牌預設走 Buffer。既有品牌的 publish_channel 一律不改。
-- 可安全重複執行。
-- ============================================================================

ALTER TABLE brands ADD COLUMN IF NOT EXISTS publish_channel TEXT NOT NULL DEFAULT 'go';
ALTER TABLE brands ALTER COLUMN publish_channel SET DEFAULT 'buffer';
