-- Migration 094: bot_notices 支援影片製作通知（video_produce）
-- 可安全重複執行。093 若已跑，video_produce_bots 欄位已存在。

ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_kind_check;
ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_kind_check
  CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce'));