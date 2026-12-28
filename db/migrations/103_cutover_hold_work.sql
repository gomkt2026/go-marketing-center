-- 103：組織切換外部 AI 版時暫停製作、批次轉移（可安全重跑，只新增結構）
BEGIN;

CREATE TABLE IF NOT EXISTS cutover_work_holds (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  brand_id              UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  entity_source         TEXT NOT NULL CHECK (entity_source IN ('pending_confirmations', 'agent_tasks')),
  entity_id             UUID NOT NULL,
  batch_id              UUID NOT NULL,
  from_assignee_id      UUID,
  from_assignee_name    TEXT,
  to_assignee_id        UUID,
  to_assignee_name      TEXT,
  prior_status          TEXT,
  status                TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'released', 'closed')),
  held_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  held_by               UUID REFERENCES users(id) ON DELETE SET NULL,
  released_at           TIMESTAMPTZ,
  released_by           UUID REFERENCES users(id) ON DELETE SET NULL,
  release_notice_id     UUID REFERENCES bot_notices(id) ON DELETE SET NULL,
  close_reason          TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cutover_work_holds_entity_held
  ON cutover_work_holds (entity_source, entity_id) WHERE status = 'held';

CREATE INDEX IF NOT EXISTS idx_cutover_work_holds_org_held
  ON cutover_work_holds (organization_id, held_at DESC) WHERE status = 'held';

CREATE TABLE IF NOT EXISTS organization_retired_produce_bots (
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  bot_id           UUID NOT NULL,
  bot_kind         TEXT NOT NULL CHECK (bot_kind IN ('produce', 'video')),
  retired_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, bot_id)
);

-- 完成切換到外部 AI：轉移工作、暫停、取消待送通知（單一交易）
CREATE OR REPLACE FUNCTION complete_external_org_cutover(
  p_org_id UUID,
  p_user_id UUID,
  p_digest TEXT,
  p_from_status TEXT,
  p_from_mode TEXT
) RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_produce UUID;
  v_video UUID;
  v_batch UUID := gen_random_uuid();
  v_digest TEXT;
  v_sending INT;
  v_transferred INT := 0;
  v_held INT := 0;
  v_keys INT := 0;
BEGIN
  IF to_regclass('cutover_work_holds') IS NULL THEN
    RAISE EXCEPTION '需要更新資料庫（103_cutover_hold_work）';
  END IF;

  PERFORM 1 FROM organization_ai_settings WHERE organization_id = p_org_id FOR UPDATE;

  SELECT produce_bot_id, coalesce(video_bot_id, produce_bot_id)
  INTO v_produce, v_video
  FROM organization_ai_settings WHERE organization_id = p_org_id;

  IF v_produce IS NULL THEN
    RAISE EXCEPTION '還沒選好產稿 AI';
  END IF;

  WITH work AS (
    SELECT w.entity_source, w.entity_id, w.brand_id, w.video, w.stage, w.assignee_id, w.assignee_name, w.prior_status,
      CASE WHEN w.video THEN v_video ELSE v_produce END AS target_bot_id
    FROM (
      SELECT 'pending_confirmations'::TEXT AS entity_source, p.id AS entity_id, p.brand_id,
        coalesce(p.payload->'plan'->>'format' = 'video', false) OR p.video_kind IS NOT NULL AS video,
        CASE WHEN p.payload->'plan'->>'stage' = 'working' THEN 'working'
          WHEN p.payload->'plan'->>'stage' = 'failed' THEN 'failed' ELSE 'waiting' END AS stage,
        p.assignee_id, p.assignee_name,
        coalesce(p.payload->'plan'->>'stage', 'draft') AS prior_status
      FROM pending_confirmations p
      JOIN brands b ON b.id = p.brand_id
      WHERE b.organization_id = p_org_id AND p.kind = 'post' AND p.status = 'revise'
        AND (
          (p.payload ? 'plan' AND p.payload->'plan'->>'mode' = 'external'
            AND p.payload->'plan'->>'stage' IN ('assigned', 'working', 'failed'))
          OR (NOT p.payload ? 'plan' AND p.decided_at IS NOT NULL
            AND coalesce(p.production_mode, 'external') = 'external')
        )
      UNION ALL
      SELECT 'agent_tasks', t.id, t.brand_id, t.kind = 'video',
        CASE WHEN t.status IN ('claimed', 'in_progress') THEN 'working' WHEN t.status = 'failed' THEN 'failed' ELSE 'waiting' END,
        t.assignee_id, t.assignee_name, t.status::TEXT
      FROM agent_tasks t
      JOIN brands b ON b.id = t.brand_id
      WHERE b.organization_id = p_org_id AND t.kind NOT IN ('review', 'reply')
        AND t.status IN ('queued', 'claimed', 'in_progress', 'failed')
        AND coalesce(t.production_mode, 'external') = 'external'
    ) w
  ),
  snap AS (
    SELECT md5(string_agg(
      entity_source || ':' || entity_id::TEXT || ':' || stage || ':' || coalesce(assignee_id::TEXT, '') || ':' || target_bot_id::TEXT,
      '|' ORDER BY entity_source, entity_id
    )) AS d FROM work
  )
  SELECT coalesce((SELECT d FROM snap), md5('')) INTO v_digest;

  IF v_digest IS DISTINCT FROM p_digest THEN
    RAISE EXCEPTION '工作清單剛剛有變動，請確認新的清單';
  END IF;

  SELECT count(*)::INT INTO v_sending
  FROM bot_notices n
  JOIN (
    SELECT entity_id FROM (
      SELECT p.id AS entity_id FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
      WHERE b.organization_id = p_org_id AND p.kind = 'post' AND p.status = 'revise'
      UNION ALL
      SELECT t.id FROM agent_tasks t JOIN brands b ON b.id = t.brand_id
      WHERE b.organization_id = p_org_id AND t.kind NOT IN ('review', 'reply')
        AND t.status IN ('queued', 'claimed', 'in_progress', 'failed')
    ) x
  ) e ON e.entity_id = n.entity_id
  WHERE n.status = 'pending' AND n.sending_at IS NOT NULL AND n.sending_at > now() - interval '2 minutes'
    AND n.kind IN ('produce', 'video_produce', 'task');

  IF v_sending > 0 THEN
    RAISE EXCEPTION '有製作通知正在送出，請稍後再試';
  END IF;

  UPDATE organization_ai_settings SET
    migration_status = 'active', production_mode = 'external', target_mode = NULL,
    review_channel = 'review_bot', switched_at = coalesce(switched_at, now()),
    switch_state = coalesce(switch_state, '{}'::jsonb) || jsonb_build_object('completedAt', now(), 'completedBy', p_user_id::TEXT, 'cutoverBatch', v_batch::TEXT),
    updated_at = now(), updated_by = p_user_id
  WHERE organization_id = p_org_id AND migration_status = p_from_status AND production_mode = p_from_mode;

  IF NOT FOUND THEN
    RAISE EXCEPTION '狀態剛剛有變動，請重新整理';
  END IF;

  WITH work AS (
    SELECT w.entity_source, w.entity_id, w.brand_id, w.video, w.stage, w.assignee_id, w.assignee_name, w.prior_status,
      CASE WHEN w.video THEN v_video ELSE v_produce END AS target_bot_id,
      CASE WHEN w.video THEN (SELECT name FROM video_produce_bots WHERE id = v_video)
        ELSE (SELECT name FROM produce_bots WHERE id = v_produce) END AS target_bot_name
    FROM (
      SELECT 'pending_confirmations'::TEXT AS entity_source, p.id AS entity_id, p.brand_id,
        coalesce(p.payload->'plan'->>'format' = 'video', false) OR p.video_kind IS NOT NULL AS video,
        CASE WHEN p.payload->'plan'->>'stage' = 'working' THEN 'working'
          WHEN p.payload->'plan'->>'stage' = 'failed' THEN 'failed' ELSE 'waiting' END AS stage,
        p.assignee_id, p.assignee_name,
        coalesce(p.payload->'plan'->>'stage', 'draft') AS prior_status
      FROM pending_confirmations p
      JOIN brands b ON b.id = p.brand_id
      WHERE b.organization_id = p_org_id AND p.kind = 'post' AND p.status = 'revise'
        AND (
          (p.payload ? 'plan' AND p.payload->'plan'->>'mode' = 'external'
            AND p.payload->'plan'->>'stage' IN ('assigned', 'working', 'failed'))
          OR (NOT p.payload ? 'plan' AND p.decided_at IS NOT NULL
            AND coalesce(p.production_mode, 'external') = 'external')
        )
      UNION ALL
      SELECT 'agent_tasks', t.id, t.brand_id, t.kind = 'video',
        CASE WHEN t.status IN ('claimed', 'in_progress') THEN 'working' WHEN t.status = 'failed' THEN 'failed' ELSE 'waiting' END,
        t.assignee_id, t.assignee_name, t.status::TEXT
      FROM agent_tasks t
      JOIN brands b ON b.id = t.brand_id
      WHERE b.organization_id = p_org_id AND t.kind NOT IN ('review', 'reply')
        AND t.status IN ('queued', 'claimed', 'in_progress', 'failed')
        AND coalesce(t.production_mode, 'external') = 'external'
    ) w
  ),
  upd_p AS (
    UPDATE pending_confirmations p SET
      assignee_id = w.target_bot_id,
      assignee_name = w.target_bot_name,
      production_mode = 'external',
      payload = CASE
        WHEN p.payload ? 'plan' AND w.stage <> 'working' THEN
          jsonb_set(jsonb_set(p.payload, '{plan,claimedBy}', 'null'::jsonb), '{plan,claimedAt}', 'null'::jsonb)
        WHEN p.payload ? 'plan' AND w.stage = 'working' AND p.assignee_id IS DISTINCT FROM w.target_bot_id THEN
          jsonb_set(jsonb_set(p.payload, '{plan,stage}', '"assigned"'::jsonb), '{plan,claimedAt}', 'null'::jsonb)
        ELSE p.payload
      END,
      updated_at = now()
    FROM work w
    WHERE w.entity_source = 'pending_confirmations' AND p.id = w.entity_id
      AND NOT (w.stage = 'working' AND w.assignee_id = w.target_bot_id)
    RETURNING p.id
  ),
  upd_t AS (
    UPDATE agent_tasks t SET
      assignee_id = w.target_bot_id,
      assignee_name = w.target_bot_name,
      production_mode = 'external',
      status = CASE WHEN w.stage = 'working' AND t.assignee_id = w.target_bot_id THEN t.status ELSE 'queued' END,
      claimed_at = CASE WHEN w.stage = 'working' AND t.assignee_id = w.target_bot_id THEN t.claimed_at ELSE NULL END,
      claimed_by_key_id = CASE WHEN w.stage = 'working' AND t.assignee_id = w.target_bot_id THEN t.claimed_by_key_id ELSE NULL END,
      connector_id = CASE WHEN w.stage = 'working' AND t.assignee_id = w.target_bot_id THEN t.connector_id ELSE NULL END,
      updated_at = now()
    FROM work w
    WHERE w.entity_source = 'agent_tasks' AND t.id = w.entity_id
      AND NOT (w.stage = 'working' AND w.assignee_id = w.target_bot_id)
    RETURNING t.id
  ),
  ins AS (
    INSERT INTO cutover_work_holds (
      organization_id, brand_id, entity_source, entity_id, batch_id,
      from_assignee_id, from_assignee_name, to_assignee_id, to_assignee_name, prior_status, held_by
    )
    SELECT p_org_id, w.brand_id, w.entity_source, w.entity_id, v_batch,
      w.assignee_id, w.assignee_name, w.target_bot_id, w.target_bot_name, w.prior_status, p_user_id
    FROM work w
    WHERE NOT (w.stage = 'working' AND w.assignee_id = w.target_bot_id)
      AND NOT EXISTS (
        SELECT 1 FROM cutover_work_holds h
        WHERE h.entity_source = w.entity_source AND h.entity_id = w.entity_id AND h.status = 'held'
      )
    RETURNING id
  )
  SELECT (SELECT count(*) FROM upd_p) + (SELECT count(*) FROM upd_t),
         (SELECT count(*) FROM ins)
  INTO v_transferred, v_held;

  UPDATE bot_notices SET status = 'cancelled', last_error = '切換時暫停製作', updated_at = now()
  WHERE organization_id = p_org_id AND status IN ('pending', 'failed')
    AND kind IN ('produce', 'video_produce', 'task')
    AND entity_id IN (
      SELECT entity_id FROM cutover_work_holds WHERE batch_id = v_batch
    );

  UPDATE bot_notices SET status = 'cancelled', last_error = '切換時暫停製作', updated_at = now()
  WHERE brand_id IN (SELECT id FROM brands WHERE organization_id = p_org_id)
    AND status IN ('pending', 'failed') AND kind IN ('produce', 'video_produce', 'task')
    AND entity_id IN (SELECT entity_id FROM cutover_work_holds WHERE batch_id = v_batch);

  INSERT INTO organization_retired_produce_bots (organization_id, bot_id, bot_kind)
  SELECT p_org_id, pb.id, 'produce' FROM produce_bots pb
  WHERE pb.organization_id = p_org_id AND pb.id IS DISTINCT FROM v_produce
  ON CONFLICT DO NOTHING;

  INSERT INTO organization_retired_produce_bots (organization_id, bot_id, bot_kind)
  SELECT p_org_id, vb.id, 'video' FROM video_produce_bots vb
  WHERE vb.organization_id = p_org_id AND vb.id IS DISTINCT FROM v_video
  ON CONFLICT DO NOTHING;

  UPDATE mcp_api_keys SET revoked_at = now()
  WHERE revoked_at IS NULL AND brand_id IN (SELECT id FROM brands WHERE organization_id = p_org_id);
  GET DIAGNOSTICS v_keys = ROW_COUNT;

  UPDATE mcp_upload_tokens SET expires_at = now()
  WHERE used_at IS NULL AND key_id IN (
    SELECT id FROM mcp_api_keys WHERE brand_id IN (SELECT id FROM brands WHERE organization_id = p_org_id)
  );

  UPDATE agent_tasks t SET status = 'cancelled', completed_at = now(), updated_at = now()
  FROM brands b
  WHERE b.id = t.brand_id AND b.organization_id = p_org_id
    AND t.kind IN ('review', 'reply') AND t.status IN ('queued', 'claimed', 'in_progress');

  RETURN jsonb_build_object(
    'batchId', v_batch,
    'transferred', v_transferred,
    'held', v_held,
    'keysRevoked', v_keys
  );
END;
$$;

COMMIT;