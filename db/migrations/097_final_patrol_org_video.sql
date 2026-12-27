-- Migration 097: 手動任務通知、Podcast 所屬品牌
-- 可安全重複執行。

ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_kind_check;
ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_kind_check
  CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce', 'task'));

ALTER TABLE podcast_episodes
  ADD COLUMN IF NOT EXISTS brand_id UUID REFERENCES brands(id) ON DELETE SET NULL;

UPDATE podcast_episodes e
SET brand_id = b.id
FROM brands b
WHERE e.brand_id IS NULL
  AND b.slug = CASE
    WHEN coalesce(e.show_slug, 'trio') = 'bbbox' THEN 'bbbox'
    ELSE 'homigo'
  END;
