-- 匠城出任務：賽季追蹤、心跳次數、邀請必須綁定已完成的一局
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS heartbeat_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS src TEXT;
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS ref_code TEXT;
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS env TEXT;
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS utm_source TEXT;
ALTER TABLE game_runs ADD COLUMN IF NOT EXISTS utm_medium TEXT;

CREATE INDEX IF NOT EXISTS idx_game_runs_ref ON game_runs (ref_code) WHERE ref_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_game_runs_src ON game_runs (src) WHERE src IS NOT NULL;

ALTER TABLE game_referrals ADD COLUMN IF NOT EXISTS run_id UUID REFERENCES game_runs(id) ON DELETE SET NULL;
