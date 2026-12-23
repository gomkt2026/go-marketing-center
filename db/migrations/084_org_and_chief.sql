-- Migration 084: 組織成員權限與 Chief 模型用途。可安全重複執行。

CREATE TABLE IF NOT EXISTS organization_members (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role             user_role NOT NULL DEFAULT 'viewer',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, user_id)
);

INSERT INTO ai_model_settings (purpose, provider, model) VALUES
  ('chief', 'anthropic', 'claude-opus-5-6')
ON CONFLICT (purpose) DO NOTHING;

CREATE TABLE IF NOT EXISTS chief_briefs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id        UUID REFERENCES brands(id) ON DELETE CASCADE,
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  model           TEXT NOT NULL,
  metrics         JSONB NOT NULL DEFAULT '{}',
  gaps            JSONB NOT NULL DEFAULT '[]',
  advice          JSONB NOT NULL DEFAULT '[]',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
