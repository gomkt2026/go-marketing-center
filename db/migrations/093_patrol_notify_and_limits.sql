-- ============================================================================
-- Migration 093: 海巡專員通知、組織海巡金鑰、回覆生命週期、上限統一、上線切點。
-- 可安全重複執行。
-- ============================================================================

CREATE TABLE IF NOT EXISTS patrol_bots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  webhook_url      TEXT,
  webhook_auth     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_patrol_bots_org ON patrol_bots (organization_id);

CREATE TABLE IF NOT EXISTS video_produce_bots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  webhook_url      TEXT,
  webhook_auth     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_video_produce_bots_org ON video_produce_bots (organization_id);

ALTER TABLE brands ADD COLUMN IF NOT EXISTS patrol_bot_id UUID REFERENCES patrol_bots(id) ON DELETE SET NULL;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS video_produce_bot_id UUID REFERENCES video_produce_bots(id) ON DELETE SET NULL;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS patrol_search_driver TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_patrol_search_driver_check;
ALTER TABLE brands ADD CONSTRAINT brands_patrol_search_driver_check
  CHECK (patrol_search_driver IN ('go', 'agent'));

CREATE TABLE IF NOT EXISTS system_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO system_settings (key, value)
VALUES ('reply_handoff_since', (now() AT TIME ZONE 'utc')::text)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS key_role TEXT;
ALTER TABLE mcp_api_keys DROP CONSTRAINT IF EXISTS mcp_api_keys_key_role_check;
ALTER TABLE mcp_api_keys ADD CONSTRAINT mcp_api_keys_key_role_check
  CHECK (key_role IS NULL OR key_role IN ('review', 'patrol'));

ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS claimed_by_key_id UUID REFERENCES mcp_api_keys(id) ON DELETE SET NULL;
ALTER TABLE threads_reply_targets ADD COLUMN IF NOT EXISTS handoff_detail TEXT;

ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_reply_daily_limit_check;
ALTER TABLE brands ADD CONSTRAINT brands_reply_daily_limit_check
  CHECK (reply_daily_limit >= 0 AND reply_daily_limit <= 50);

UPDATE brands SET reply_daily_limit = CASE
  WHEN reply_daily_limit = 0 THEN 0
  WHEN reply_daily_limit BETWEEN 1 AND 4 THEN reply_daily_limit
  ELSE LEAST(GREATEST(reply_daily_limit, 1), 5)
END
WHERE reply_daily_limit IS NOT NULL;

UPDATE brand_social_accounts a
SET reply_daily_cap = b.reply_daily_limit
FROM brands b
WHERE a.brand_id = b.id AND a.platform = 'threads' AND b.reply_daily_limit > 0;

-- Homigo 2026-12-23 起卡住的海巡掃描任務
UPDATE agent_tasks t
SET status = 'failed', completed_at = now(), updated_at = now(),
    step = coalesce(step, '') || ' [海巡掃描逾時釋放]'
FROM brands b
WHERE t.brand_id = b.id AND b.slug = 'homigo'
  AND t.kind = 'reply' AND t.status IN ('queued', 'claimed', 'in_progress')
  AND (t.instruction LIKE '%Threads 熱門回覆%' OR t.instruction LIKE '%海巡%')
  AND t.created_at < '2026-12-24'::timestamptz;

UPDATE threads_reply_targets
SET status = 'failed',
    error_message = '海巡專員逾時未回報，請在 Go 再按一次才會通知',
    handoff_detail = '海巡專員逾時未回報',
    updated_at = now()
WHERE status = 'sending' AND updated_at < now() - interval '2 hours';

ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_kind_check;
ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_kind_check
  CHECK (kind IN ('produce', 'review', 'patrol'));