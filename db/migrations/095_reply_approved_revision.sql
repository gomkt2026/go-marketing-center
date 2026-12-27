-- Migration 095: 海巡回覆核准版本與通知版本追蹤（領取時三方比對）
-- 可安全重複執行。

ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS approved_revision INT;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS patrol_notified_revision INT;

UPDATE threads_reply_targets
SET approved_revision = coalesce(revision, 1)
WHERE approved_revision IS NULL AND status IN ('approved', 'sending', 'pending_confirm', 'replied');