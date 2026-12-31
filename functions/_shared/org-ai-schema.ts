import type { Env } from './env';
import { getSql } from './db';

// 跟 db/migrations/101_org_wide_ai_settings.sql 同一套結構。
// 這裡只補結構，不轉換資料：既有組織的轉換紀錄只在 migration 裡做一次。

let ready = false;

const DDL = [
  `CREATE TABLE IF NOT EXISTS review_bots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL, webhook_url TEXT, webhook_auth TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS patrol_bots (LIKE review_bots INCLUDING DEFAULTS INCLUDING INDEXES)`,
  `CREATE TABLE IF NOT EXISTS video_produce_bots (LIKE review_bots INCLUDING DEFAULTS INCLUDING INDEXES)`,
  `CREATE TABLE IF NOT EXISTS produce_bots (LIKE review_bots INCLUDING DEFAULTS INCLUDING INDEXES)`,
  `CREATE TABLE IF NOT EXISTS organization_ai_settings (
    organization_id UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    production_mode TEXT NOT NULL DEFAULT 'go' CHECK (production_mode IN ('go', 'external')),
    target_mode TEXT CHECK (target_mode IS NULL OR target_mode IN ('go', 'external')),
    review_channel TEXT NOT NULL DEFAULT 'line' CHECK (review_channel IN ('line', 'review_bot')),
    review_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    review_line_enabled BOOLEAN NOT NULL DEFAULT true, review_test JSONB,
    produce_bot_id UUID REFERENCES produce_bots(id) ON DELETE SET NULL,
    video_bot_id UUID REFERENCES video_produce_bots(id) ON DELETE SET NULL,
    review_bot_id UUID REFERENCES review_bots(id) ON DELETE SET NULL,
    patrol_bot_id UUID REFERENCES patrol_bots(id) ON DELETE SET NULL,
    paused BOOLEAN NOT NULL DEFAULT false, can_draft BOOLEAN NOT NULL DEFAULT true,
    platforms TEXT[] NOT NULL DEFAULT ARRAY['facebook', 'instagram', 'threads'],
    weekly_suggestions_enabled BOOLEAN NOT NULL DEFAULT true, auto_produce_weekly BOOLEAN NOT NULL DEFAULT false,
    notify_publish_success BOOLEAN NOT NULL DEFAULT false,
    monthly_ai_budget_twd INTEGER CHECK (monthly_ai_budget_twd IS NULL OR monthly_ai_budget_twd > 0),
    budget_reservations JSONB NOT NULL DEFAULT '[]', budget_version INTEGER NOT NULL DEFAULT 0, budget_alerts JSONB NOT NULL DEFAULT '{}',
    migration_status TEXT NOT NULL DEFAULT 'active' CHECK (migration_status IN ('legacy', 'switching', 'active')),
    migration_snapshot JSONB, switch_state JSONB, switched_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL)`,
  // 沒跑過 migration 就遇到的既有組織，一律當成還沒轉換
  `INSERT INTO organization_ai_settings (organization_id, migration_status) SELECT id, 'legacy' FROM organizations ON CONFLICT (organization_id) DO NOTHING`,
  `CREATE TABLE IF NOT EXISTS organization_ai_bot_checks (
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE, bot_id UUID NOT NULL,
    ping_at TIMESTAMPTZ, list_at TIMESTAMPTZ, webhook_at TIMESTAMPTZ, webhook_ok BOOLEAN, webhook_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (organization_id, bot_id))`,
  `ALTER TABLE brands ADD COLUMN IF NOT EXISTS ai_paused BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE brands ADD COLUMN IF NOT EXISTS patrol_enabled BOOLEAN NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS brand_line_subscribers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused')),
    notify_review BOOLEAN NOT NULL DEFAULT true, notify_failed BOOLEAN NOT NULL DEFAULT true, status_reason TEXT,
    last_test_at TIMESTAMPTZ, last_test_ok BOOLEAN, last_test_error TEXT, created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (brand_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS line_revise_drafts (
    line_user_id TEXT PRIMARY KEY, pending_id UUID NOT NULL REFERENCES pending_confirmations(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS line_webhook_events (event_id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ`,
  `ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS key_enc TEXT`,
  `ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS ping_at TIMESTAMPTZ`,
  `ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS list_at TIMESTAMPTZ`,
  `ALTER TABLE mcp_api_keys DROP CONSTRAINT IF EXISTS mcp_api_keys_key_role_check`,
  `ALTER TABLE mcp_api_keys ADD CONSTRAINT mcp_api_keys_key_role_check CHECK (key_role IS NULL OR key_role IN ('review', 'patrol', 'produce'))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_api_keys_org_produce ON mcp_api_keys (organization_id) WHERE key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_mcp_api_keys_org_produce_old ON mcp_api_keys (organization_id) WHERE key_role = 'produce' AND revoked_at IS NULL AND superseded_at IS NOT NULL`,
  `ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS claimed_by_key_id UUID REFERENCES mcp_api_keys(id) ON DELETE SET NULL`,
  ...['agent_tasks', 'pending_confirmations'].flatMap((table) => [
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS production_mode TEXT`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS assignee_id UUID`,
    `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS assignee_name TEXT`,
  ]),
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'bot'`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_bot_id UUID`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_name TEXT`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS recipient_user_id UUID REFERENCES users(id) ON DELETE SET NULL`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS line_retry_key UUID`,
  `ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS sending_at TIMESTAMPTZ`,
  `ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_status_check`,
  `ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_status_check CHECK (status IN ('pending', 'sent', 'failed', 'cancelled'))`,
  `ALTER TABLE llm_usage ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL`,
];

/** 101 已經套用就只查一次，不動任何東西。 */
export async function ensureOrgAiSchema(env: Env): Promise<void> {
  if (ready) return;
  const sql = getSql(env);
  const rows = await sql`
    SELECT to_regclass('organization_ai_settings') IS NOT NULL AND to_regclass('line_webhook_events') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'llm_usage' AND column_name = 'organization_id') AS ok
  `;
  if (!(rows[0] as { ok?: boolean } | undefined)?.ok) {
    for (const statement of DDL) {
      await sql(Object.assign([statement], { raw: [statement] }) as unknown as TemplateStringsArray);
    }
  }
  ready = true;
}
