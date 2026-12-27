-- Migration 099: Podcast 組織歸屬
ALTER TABLE podcast_episodes
  ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;

UPDATE podcast_episodes e
SET organization_id = b.organization_id
FROM brands b
WHERE e.organization_id IS NULL AND e.brand_id = b.id;
