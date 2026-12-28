-- 102：外部 AI 版預設走審核 bot（不修改 101）
BEGIN;

-- 依品牌上最常用的 review_bot_id 或組織第一筆 review_bots，補齊 review_bot_id
WITH pick AS (
  SELECT o.organization_id AS org_id,
    coalesce(
      (SELECT b.review_bot_id FROM brands b
       WHERE b.organization_id = o.organization_id AND b.is_active AND b.review_bot_id IS NOT NULL
       GROUP BY b.review_bot_id ORDER BY count(*) DESC, b.review_bot_id LIMIT 1),
      (SELECT r.id FROM review_bots r WHERE r.organization_id = o.organization_id ORDER BY r.created_at LIMIT 1)
    ) AS bot_id
  FROM organization_ai_settings o
)
UPDATE organization_ai_settings s
SET review_bot_id = pick.bot_id, updated_at = now()
FROM pick
WHERE s.organization_id = pick.org_id AND s.review_bot_id IS NULL AND pick.bot_id IS NOT NULL;

-- 外部 AI 版（已啟用、已選外部、或僅有審核 bot 的舊組織）→ review_bot
UPDATE organization_ai_settings s
SET review_channel = 'review_bot', updated_at = now()
WHERE (
  s.production_mode = 'external'
  OR s.target_mode = 'external'
  OR (
    s.migration_status IN ('legacy', 'switching') AND s.target_mode IS NULL
    AND (
      EXISTS (SELECT 1 FROM review_bots r WHERE r.organization_id = s.organization_id)
      OR EXISTS (SELECT 1 FROM brands b WHERE b.organization_id = s.organization_id AND b.is_active AND b.review_bot_id IS NOT NULL)
    )
  )
)
AND s.review_channel <> 'review_bot';

-- 簡易版維持 LINE（不含已選外部、尚未完成切換者）
UPDATE organization_ai_settings s
SET review_channel = 'line', updated_at = now()
WHERE (
  (s.migration_status = 'active' AND s.production_mode = 'go' AND coalesce(s.target_mode, 'go') = 'go')
  OR (s.migration_status IN ('legacy', 'switching') AND s.target_mode = 'go')
)
AND s.review_channel <> 'line';

COMMIT;