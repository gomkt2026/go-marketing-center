-- ============================================================================
-- Migration 081: 發文改依來源產稿，品牌設定可選主審與 Grokbot webhook
-- 可安全重複執行。
-- ============================================================================

ALTER TABLE brand_posting_slots DROP CONSTRAINT IF EXISTS brand_posting_slots_kind_check;
ALTER TABLE brand_posting_slots
  ADD CONSTRAINT brand_posting_slots_kind_check CHECK (slot_kind IN (
    'daily_theme', 'threads_hourly', 'threads_offtopic',
    'threads_love', 'threads_weather', 'threads_entertainment',
    'threads_sports', 'threads_emotion',
    'threads_workplace', 'threads_qa', 'threads_image', 'threads_game',
    'source_news', 'source_knowledge', 'source_case', 'source_scene'
  ));

UPDATE brand_posting_slots
SET slot_kind = CASE
      WHEN slot_kind IN ('threads_qa') THEN 'source_knowledge'
      WHEN slot_kind IN ('threads_workplace', 'threads_image') THEN 'source_scene'
      WHEN slot_kind = 'daily_theme' THEN 'source_news'
      ELSE slot_kind
    END,
    enabled = CASE
      WHEN slot_kind IN (
        'threads_hourly', 'threads_offtopic', 'threads_love', 'threads_weather',
        'threads_entertainment', 'threads_sports', 'threads_emotion', 'threads_game'
      ) THEN false
      ELSE enabled
    END,
    updated_at = now()
WHERE slot_kind IN (
  'daily_theme', 'threads_qa', 'threads_workplace', 'threads_image',
  'threads_hourly', 'threads_offtopic', 'threads_love', 'threads_weather',
  'threads_entertainment', 'threads_sports', 'threads_emotion', 'threads_game'
);

UPDATE brands
SET automation_mode = 'draft_only', updated_at = now()
WHERE automation_mode = 'auto';

ALTER TABLE brands
  ADD COLUMN IF NOT EXISTS review_agent TEXT NOT NULL DEFAULT 'grokbot';
ALTER TABLE brands
  ADD COLUMN IF NOT EXISTS muse_review_interval_min INT NOT NULL DEFAULT 5;

ALTER TABLE brand_agent_connectors
  ADD COLUMN IF NOT EXISTS webhook_url TEXT;
ALTER TABLE brand_agent_connectors
  ADD COLUMN IF NOT EXISTS webhook_auth TEXT;

ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_kind_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_kind_check
  CHECK (kind IN ('instruction', 'post', 'draft', 'reply', 'card', 'video', 'review'));
