-- Migration 098: Buffer 發布連結、清掉誤存的 Authorization 前綴
-- 可安全重複執行。

ALTER TABLE buffer_publish_queue ADD COLUMN IF NOT EXISTS permalink TEXT;

UPDATE brand_agent_connectors
SET webhook_auth = regexp_replace(regexp_replace(webhook_auth, '^Authorization:\s*', '', 'i'), '^Bearer\s+', '', 'i')
WHERE webhook_auth IS NOT NULL
  AND (webhook_auth ILIKE 'Authorization:%' OR webhook_auth ILIKE 'Bearer %');

UPDATE review_bots
SET webhook_auth = regexp_replace(regexp_replace(webhook_auth, '^Authorization:\s*', '', 'i'), '^Bearer\s+', '', 'i')
WHERE webhook_auth IS NOT NULL
  AND (webhook_auth ILIKE 'Authorization:%' OR webhook_auth ILIKE 'Bearer %');

UPDATE patrol_bots
SET webhook_auth = regexp_replace(regexp_replace(webhook_auth, '^Authorization:\s*', '', 'i'), '^Bearer\s+', '', 'i')
WHERE webhook_auth IS NOT NULL
  AND (webhook_auth ILIKE 'Authorization:%' OR webhook_auth ILIKE 'Bearer %');

UPDATE video_produce_bots
SET webhook_auth = regexp_replace(regexp_replace(webhook_auth, '^Authorization:\s*', '', 'i'), '^Bearer\s+', '', 'i')
WHERE webhook_auth IS NOT NULL
  AND (webhook_auth ILIKE 'Authorization:%' OR webhook_auth ILIKE 'Bearer %');
