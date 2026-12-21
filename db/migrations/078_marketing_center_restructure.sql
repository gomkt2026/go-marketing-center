-- ============================================================================
-- Migration 078: 行銷中心架構重整
--   1. 輕量組織層：organizations / organization_members / brands.organization_id
--   2. 品牌自動化模式：brands.automation_mode 取代程式裡寫死的自動發文品牌清單
--   3. 外部代理人（Muse / Grokbot）：connectors、任務、事件、收件匣
--   4. 品牌智慧問答：brand_interviews
--   5. 官網 Website Studio：websites / pages / sections / versions / domains / posts / redirects
-- ----------------------------------------------------------------------------
-- 可安全重複執行。
-- 執行方式: psql "$DATABASE_URL" -f db/migrations/078_marketing_center_restructure.sql
-- ============================================================================

-- 1. 組織 --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug         CITEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL,
  default_cta  TEXT,
  logo_url     TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS organization_members (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role             user_role NOT NULL DEFAULT 'viewer',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_organization_members_user ON organization_members(user_id);

ALTER TABLE brands ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS automation_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE brands ADD COLUMN IF NOT EXISTS interview_completed_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE brands ADD CONSTRAINT brands_automation_mode_check
    CHECK (automation_mode IN ('off', 'draft_only', 'auto'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_brands_organization ON brands(organization_id);

INSERT INTO organizations (slug, name, default_cta)
VALUES
  ('jiangguan', '匠管', '想來信詢問：Service@inforcraft.com.tw，或來電 0972-395-117'),
  ('go-group', 'GO 集團', NULL)
ON CONFLICT (slug) DO NOTHING;

UPDATE brands SET organization_id = (SELECT id FROM organizations WHERE slug = 'jiangguan')
WHERE slug IN ('homigo', 'taskgo', 'washgo') AND organization_id IS NULL;
UPDATE brands SET organization_id = (SELECT id FROM organizations WHERE slug = 'go-group')
WHERE organization_id IS NULL;

UPDATE brands SET automation_mode = 'auto'
WHERE slug IN ('homigo', 'taskgo', 'washgo') AND automation_mode = 'off';
UPDATE brands SET automation_mode = 'draft_only'
WHERE slug = 'bbbox' AND automation_mode = 'off';

-- 2. 外部代理人 ----------------------------------------------------------------
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS brand_id UUID REFERENCES brands(id) ON DELETE CASCADE;
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS agent TEXT;

CREATE TABLE IF NOT EXISTS brand_agent_connectors (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id            UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  agent               TEXT NOT NULL CHECK (agent IN ('muse', 'grokbot')),
  label               TEXT,
  mcp_key_id          UUID REFERENCES mcp_api_keys(id) ON DELETE SET NULL,
  external_agent_id   TEXT,
  persona_id          UUID REFERENCES ai_agents(id) ON DELETE SET NULL,
  can_post            BOOLEAN NOT NULL DEFAULT true,
  can_draft           BOOLEAN NOT NULL DEFAULT false,
  can_reply           BOOLEAN NOT NULL DEFAULT false,
  platforms           TEXT[] NOT NULL DEFAULT ARRAY['threads', 'facebook', 'instagram'],
  monthly_post_quota  INTEGER NOT NULL DEFAULT 0,
  priority            INTEGER NOT NULL DEFAULT 10,
  claim_timeout_min   INTEGER NOT NULL DEFAULT 30,
  reply_policy        TEXT NOT NULL DEFAULT 'review_all'
                      CHECK (reply_policy IN ('review_all', 'review_risky', 'auto')),
  enabled             BOOLEAN NOT NULL DEFAULT true,
  paused              BOOLEAN NOT NULL DEFAULT false,
  last_seen_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, agent)
);

ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'go_direct';
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS connector_id UUID REFERENCES brand_agent_connectors(id) ON DELETE SET NULL;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS external_url TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS provider_error TEXT;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ;
ALTER TABLE publishing_jobs ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_publishing_jobs_provider
  ON publishing_jobs(provider, status, scheduled_at);

ALTER TABLE contents ADD COLUMN IF NOT EXISTS source_agent TEXT;

CREATE TABLE IF NOT EXISTS agent_tasks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  connector_id  UUID REFERENCES brand_agent_connectors(id) ON DELETE SET NULL,
  agent         TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'instruction'
                CHECK (kind IN ('instruction', 'post', 'draft', 'reply')),
  title         TEXT,
  instruction   TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'claimed', 'in_progress', 'needs_review', 'done', 'failed', 'cancelled')),
  step          TEXT,
  result        JSONB NOT NULL DEFAULT '{}',
  content_id    UUID REFERENCES contents(id) ON DELETE SET NULL,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  claimed_at    TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_brand ON agent_tasks(brand_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_queue ON agent_tasks(agent, status, created_at);

CREATE TABLE IF NOT EXISTS agent_task_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id       UUID REFERENCES agent_tasks(id) ON DELETE CASCADE,
  brand_id      UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  connector_id  UUID REFERENCES brand_agent_connectors(id) ON DELETE SET NULL,
  agent         TEXT NOT NULL,
  event_type    TEXT NOT NULL
                CHECK (event_type IN ('progress', 'message', 'asset', 'publish_result', 'metrics', 'reply', 'draft')),
  step          TEXT,
  status        TEXT,
  message       TEXT,
  asset_url     TEXT,
  payload       JSONB NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_task_events_brand ON agent_task_events(brand_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_task_events_task ON agent_task_events(task_id, created_at);

CREATE TABLE IF NOT EXISTS agent_inbox (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id        UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  connector_id    UUID REFERENCES brand_agent_connectors(id) ON DELETE SET NULL,
  agent           TEXT,
  channel         TEXT NOT NULL,
  external_ref    TEXT,
  author          TEXT,
  body            TEXT NOT NULL,
  risk_level      TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
  risk_reason     TEXT,
  status          TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open', 'draft_ready', 'auto_replied', 'approved', 'human', 'resolved')),
  draft_reply     TEXT,
  final_reply     TEXT,
  cs_session_id   UUID REFERENCES product_help_sessions(id) ON DELETE SET NULL,
  ticket_id       UUID REFERENCES product_help_tickets(id) ON DELETE SET NULL,
  handled_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_inbox_brand ON agent_inbox(brand_id, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_inbox_ref
  ON agent_inbox(brand_id, channel, external_ref) WHERE external_ref IS NOT NULL;

-- 3. 品牌智慧問答 ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS brand_interviews (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id      UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  mode          TEXT NOT NULL DEFAULT 'create' CHECK (mode IN ('create', 'backfill', 'tune')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'committed', 'abandoned')),
  messages      JSONB NOT NULL DEFAULT '[]',
  collected     JSONB NOT NULL DEFAULT '{}',
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  committed_version_id UUID REFERENCES brand_versions(id) ON DELETE SET NULL,
  committed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_brand_interviews_brand ON brand_interviews(brand_id, created_at DESC);

-- 4. Website Studio ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS websites (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id              UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  kind                  TEXT NOT NULL DEFAULT 'studio' CHECK (kind IN ('studio', 'external')),
  external_level        TEXT CHECK (external_level IS NULL OR external_level IN ('L0', 'L1', 'L2', 'L3')),
  external_url          TEXT,
  template              TEXT NOT NULL DEFAULT 'service',
  theme                 JSONB NOT NULL DEFAULT '{}',
  status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  published_version_id  UUID,
  created_by            UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_websites_brand ON websites(brand_id);

CREATE TABLE IF NOT EXISTS website_pages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id       UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  path             TEXT NOT NULL DEFAULT '/',
  title            TEXT NOT NULL,
  seo_title        TEXT,
  seo_description  TEXT,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (website_id, path)
);

CREATE TABLE IF NOT EXISTS website_sections (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id  UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  page_id     UUID NOT NULL REFERENCES website_pages(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  props       JSONB NOT NULL DEFAULT '{}',
  hidden      BOOLEAN NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_website_sections_page ON website_sections(page_id, sort_order);

CREATE TABLE IF NOT EXISTS website_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id      UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  version_number  INTEGER NOT NULL,
  snapshot        JSONB NOT NULL,
  note            TEXT,
  published_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (website_id, version_number)
);

CREATE TABLE IF NOT EXISTS website_domains (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id      UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  hostname        CITEXT NOT NULL UNIQUE,
  is_primary      BOOLEAN NOT NULL DEFAULT false,
  cf_hostname_id  TEXT,
  verify_status   TEXT NOT NULL DEFAULT 'pending',
  ssl_status      TEXT NOT NULL DEFAULT 'pending',
  dns_records     JSONB NOT NULL DEFAULT '[]',
  last_error      TEXT,
  last_synced_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_website_domains_website ON website_domains(website_id);

CREATE TABLE IF NOT EXISTS website_posts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id       UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  slug             TEXT NOT NULL,
  title            TEXT NOT NULL,
  excerpt          TEXT,
  body_markdown    TEXT NOT NULL,
  seo_title        TEXT,
  seo_description  TEXT,
  cover_url        TEXT,
  content_id       UUID REFERENCES contents(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'unpublished')),
  published_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (website_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_website_posts_site ON website_posts(website_id, status, published_at DESC);

CREATE TABLE IF NOT EXISTS website_redirects (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id   UUID NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
  from_path    TEXT NOT NULL,
  to_path      TEXT NOT NULL,
  status_code  INTEGER NOT NULL DEFAULT 301,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (website_id, from_path)
);

-- 既有外部官網（ingest）轉成 kind = external 的網站紀錄，舊欄位保留讀取
INSERT INTO websites (brand_id, name, kind, external_level, external_url, status)
SELECT b.id, b.name || ' 官網', 'external',
       CASE WHEN b.ingest_base_url IS NOT NULL THEN 'L2' ELSE 'L0' END,
       coalesce(b.blog_base_url, b.website_url), 'published'
FROM brands b
WHERE (b.blog_base_url IS NOT NULL OR b.website_url IS NOT NULL OR b.ingest_base_url IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM websites w WHERE w.brand_id = b.id AND w.kind = 'external');
