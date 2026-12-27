-- Migration 100: 訪談來賓歸屬組織
ALTER TABLE podcast_guests
  ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;

UPDATE podcast_guests g
SET organization_id = b.organization_id
FROM podcast_episodes e
JOIN brands b ON b.id = e.brand_id
WHERE g.organization_id IS NULL
  AND e.guest_id = g.id
  AND b.organization_id IS NOT NULL;
