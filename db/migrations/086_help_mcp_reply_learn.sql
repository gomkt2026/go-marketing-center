-- Migration 086: Homigo MCP 畫面設定、留資回覆與學習標記。可安全重複執行。

CREATE TABLE IF NOT EXISTS homigo_product_mcp_settings (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE product_help_tickets ADD COLUMN IF NOT EXISTS staff_reply TEXT;
ALTER TABLE product_help_tickets ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ;
ALTER TABLE product_help_tickets ADD COLUMN IF NOT EXISTS learned_document_id UUID;
