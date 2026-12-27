-- ============================================================================
-- Migration 090: 審核 bot 金鑰只綁一個組織。
-- 可安全重複執行。既有個人金鑰和品牌金鑰的 organization_id 維持空白，權限不變。
-- ============================================================================

ALTER TABLE mcp_api_keys
  ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_mcp_api_keys_org
  ON mcp_api_keys (organization_id)
  WHERE organization_id IS NOT NULL;
