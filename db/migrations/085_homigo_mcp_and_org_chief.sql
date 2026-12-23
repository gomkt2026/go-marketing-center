-- Migration 085: Homigo 產品說明 surface 快取、同步狀態、匠管品牌。可安全重複執行。

ALTER TABLE homigo_product_docs ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'liff';
ALTER TABLE homigo_product_docs DROP CONSTRAINT IF EXISTS homigo_product_docs_role_feature_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS homigo_product_docs_role_surface_feature
  ON homigo_product_docs (role, surface, feature_id);

CREATE TABLE IF NOT EXISTS homigo_product_sync (
  id TEXT PRIMARY KEY,
  version TEXT,
  last_checked_at TIMESTAMPTZ,
  last_ok_at TIMESTAMPTZ,
  last_error TEXT,
  connected BOOLEAN NOT NULL DEFAULT false
);

INSERT INTO brands (slug, name, tagline, primary_color, is_active, organization_id, automation_mode)
SELECT
  'jiangguan',
  '匠管',
  '工班與租屋系統的營運窗口',
  '#1B3A4B',
  true,
  (SELECT id FROM organizations WHERE slug = 'jiangguan' LIMIT 1),
  'off'
WHERE NOT EXISTS (SELECT 1 FROM brands WHERE slug = 'jiangguan');
