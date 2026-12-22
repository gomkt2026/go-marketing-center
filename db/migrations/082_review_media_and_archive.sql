-- ============================================================================
-- Migration 082: 只產草稿也產稿、審核固定 Grokbot、圖影可選製作者、時段可標媒體
-- 可安全重複執行。
-- ============================================================================

ALTER TABLE brands ADD COLUMN IF NOT EXISTS media_agent TEXT NOT NULL DEFAULT 'grokbot';
ALTER TABLE brands DROP CONSTRAINT IF EXISTS brands_media_agent_check;
ALTER TABLE brands
  ADD CONSTRAINT brands_media_agent_check CHECK (media_agent IN ('grokbot', 'muse'));

UPDATE brands
SET review_agent = 'grokbot', updated_at = now()
WHERE review_agent IS DISTINCT FROM 'grokbot';

ALTER TABLE brand_posting_slots ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'image';
ALTER TABLE brand_posting_slots DROP CONSTRAINT IF EXISTS brand_posting_slots_media_kind_check;
ALTER TABLE brand_posting_slots
  ADD CONSTRAINT brand_posting_slots_media_kind_check CHECK (media_kind IN ('text', 'image', 'video'));

UPDATE brand_posting_slots
SET media_kind = 'text'
WHERE platform = 'threads'
  AND media_kind = 'image'
  AND NOT EXISTS (
    SELECT 1 FROM brand_posting_slots x
    WHERE x.platform = 'threads' AND x.media_kind <> 'image'
  );

UPDATE brand_agent_connectors
SET can_post = false, updated_at = now()
WHERE can_post = true;
