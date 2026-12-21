-- 圖卡與影片交給外部 Agent（Grokbot / Muse）做：任務多兩種類型
ALTER TABLE agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_kind_check;
ALTER TABLE agent_tasks ADD CONSTRAINT agent_tasks_kind_check
  CHECK (kind IN ('instruction', 'post', 'draft', 'reply', 'card', 'video'));

CREATE INDEX IF NOT EXISTS idx_agent_tasks_brand_kind ON agent_tasks(brand_id, kind, created_at DESC);
