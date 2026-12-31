-- 組織 MCP 金鑰加密保存，管理者之後可以再顯示，不必每次重新產生。
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS key_enc TEXT;
