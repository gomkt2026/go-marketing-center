-- 104：通知回條、海巡帳號核對、卡住升級紀錄（可安全重跑，只新增結構）
BEGIN;

ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS acked_at TIMESTAMPTZ;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS ack_deadline_at TIMESTAMPTZ;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS work_status TEXT;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS ack_retry_count INT NOT NULL DEFAULT 0;
ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_bot_notices_ack_wait
  ON bot_notices (ack_deadline_at)
  WHERE status = 'sent' AND acked_at IS NULL AND channel <> 'line';

ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS reported_threads_username TEXT;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS account_mismatch BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS work_escalations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  entity_id     UUID NOT NULL,
  level         INT NOT NULL CHECK (level IN (1, 2)),
  reason        TEXT NOT NULL,
  stuck_since   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, entity_id, level)
);

CREATE INDEX IF NOT EXISTS idx_work_escalations_brand
  ON work_escalations (brand_id, created_at DESC);

COMMIT;
