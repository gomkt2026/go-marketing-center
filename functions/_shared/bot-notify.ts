import type { Env } from './env';
import { getSql } from './db';
import { toPublicMediaUrl } from './media';
import type { PendingItem } from './pending-flow';
import { ensureOrgAiSchema } from './org-ai-schema';
import { orgBotDestination, productionStopped, resolveBrandAi, type BotDestination, type BrandAi } from './org-ai-settings';

// pending-flow 只在型別上用到，執行時不會互相卡住。
// 送給誰一律由 org-ai-settings 決定：轉換完成的組織只看組織設定，還沒轉換的才看原本的品牌設定。

// 產稿通知叫醒做內容的外部 AI；審核通知叫醒審核 bot。兩邊分開設定。
// 同一篇的同一個版本只通知一次。失敗會記下來，排程再送。

export type NoticeKind = 'produce' | 'review' | 'patrol' | 'video_produce' | 'task';

let schemaReady = false;

export async function ensureBotNoticeSchema(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1`;
  await sql`
    CREATE TABLE IF NOT EXISTS review_bots (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name             TEXT NOT NULL,
      webhook_url      TEXT,
      webhook_auth     TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS review_bot_id UUID REFERENCES review_bots(id) ON DELETE SET NULL`;
  await sql`
    CREATE TABLE IF NOT EXISTS patrol_bots (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL, webhook_url TEXT, webhook_auth TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS video_produce_bots (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL, webhook_url TEXT, webhook_auth TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS patrol_bot_id UUID REFERENCES patrol_bots(id) ON DELETE SET NULL`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS video_produce_bot_id UUID REFERENCES video_produce_bots(id) ON DELETE SET NULL`;
  await sql`
    CREATE TABLE IF NOT EXISTS bot_notices (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id       UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce', 'task')),
      entity_id      UUID NOT NULL,
      version_key    TEXT NOT NULL,
      payload        JSONB NOT NULL DEFAULT '{}',
      status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
      attempts       INT NOT NULL DEFAULT 0,
      last_error     TEXT,
      next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      sent_at        TIMESTAMPTZ,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (kind, entity_id, version_key)
    )
  `;
  await sql`ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_kind_check`;
  await sql`ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_kind_check CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce', 'task'))`;
  await sql`ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS acked_at TIMESTAMPTZ`;
  await sql`ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS ack_deadline_at TIMESTAMPTZ`;
  await sql`ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS work_status TEXT`;
  await sql`ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS ack_retry_count INT NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE bot_notices ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`;
  await ensureOrgAiSchema(env);
  schemaReady = true;
}

const taipei = (iso: string | null) => {
  if (!iso) return '還沒排時間';
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16) + '（台灣）';
};

async function brandInfo(env: Env, brandId: string) {
  const rows = await getSql(env)`
    SELECT b.id, b.slug, b.name, b.organization_id, o.name AS org_name, o.slug AS org_slug
    FROM brands b LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.id = ${brandId}::uuid
  `;
  return rows[0] as { id: string; slug: string; name: string; organization_id: string | null; org_name: string | null; org_slug: string | null } | undefined;
}

/** 還沒轉換的組織：照原本每個品牌自己的設定。 */
async function produceDestination(env: Env, brandId: string): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT webhook_url, webhook_auth FROM brand_agent_connectors
    WHERE brand_id = ${brandId}::uuid AND agent = 'grokbot' AND enabled
    LIMIT 1
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null } | undefined;
  if (!row?.webhook_url || !row.webhook_auth) return null;
  return { url: row.webhook_url, auth: row.webhook_auth };
}

async function videoProduceDestination(env: Env, brandId: string): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.webhook_url, v.webhook_auth, v.organization_id, b.organization_id AS brand_org
    FROM brands b
    JOIN video_produce_bots v ON v.id = b.video_produce_bot_id
    WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
  if (row?.webhook_url && row.webhook_auth && row.brand_org && row.organization_id === row.brand_org) {
    return { url: row.webhook_url, auth: row.webhook_auth };
  }
  return produceDestination(env, brandId);
}

async function legacyDestination(env: Env, brandId: string, kind: NoticeKind, producerAgent?: string | null): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  if (kind === 'video_produce') return videoProduceDestination(env, brandId);
  if (kind === 'produce' || kind === 'task') {
    const agent = String(producerAgent ?? '').trim();
    if (agent === 'muse' || agent === 'grokbot') {
      const rows = await sql`
        SELECT webhook_url, webhook_auth FROM brand_agent_connectors
        WHERE brand_id = ${brandId}::uuid AND agent = ${agent} AND enabled
          AND webhook_url IS NOT NULL AND webhook_auth IS NOT NULL
        LIMIT 1
      `;
      const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null } | undefined;
      if (row?.webhook_url && row.webhook_auth) return { url: row.webhook_url, auth: row.webhook_auth };
    }
    return produceDestination(env, brandId);
  }
  if (kind === 'patrol') {
    const rows = await sql`
      SELECT p.webhook_url, p.webhook_auth, p.organization_id, b.organization_id AS brand_org
      FROM brands b
      JOIN patrol_bots p ON p.id = b.patrol_bot_id
      WHERE b.id = ${brandId}::uuid
    `;
    const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
    if (!row?.webhook_url || !row.webhook_auth || !row.brand_org || row.organization_id !== row.brand_org) {
      const fallback = await sql`
        SELECT c.webhook_url, c.webhook_auth FROM brand_agent_connectors c
        WHERE c.brand_id = ${brandId}::uuid AND c.enabled AND c.can_patrol AND c.webhook_url IS NOT NULL AND c.webhook_auth IS NOT NULL
        LIMIT 1
      `;
      const f = fallback[0] as { webhook_url?: string; webhook_auth?: string } | undefined;
      if (f?.webhook_url && f?.webhook_auth) return { url: f.webhook_url, auth: f.webhook_auth };
      return null;
    }
    return { url: row.webhook_url, auth: row.webhook_auth };
  }
  const rows = await sql`
    SELECT r.webhook_url, r.webhook_auth, r.organization_id, b.organization_id AS brand_org
    FROM brands b
    JOIN review_bots r ON r.id = b.review_bot_id
    WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
  // 審核 bot 只能收同一個組織的品牌，避免不同組織的稿混在一起
  if (!row?.webhook_url || !row.webhook_auth || !row.brand_org || row.organization_id !== row.brand_org) return null;
  return { url: row.webhook_url, auth: row.webhook_auth };
}

interface NoticeRow {
  id: string; brand_id: string; kind: NoticeKind; payload: Record<string, unknown>; attempts: number; entity_id: string;
  version_key: string; organization_id: string | null; channel: string; recipient_bot_id: string | null; recipient_user_id: string | null;
  line_retry_key: string | null; created_at: string;
}

type Target = { dest: BotDestination } | { error: string; hold?: boolean; cancel?: boolean };

const PRODUCE_KINDS: NoticeKind[] = ['produce', 'video_produce', 'task'];
/** 開新工的通知。暫停或切換中先留著，恢復後再送。 */
const START_EVENTS = new Set(['plan_work', 'video_plan_work', 'agent_task', 'media_task']);

/** 這件工作交給哪個 bot。行程、待審稿和手動任務都記在自己的那一列。 */
export async function assigneeOf(env: Env, entityId: string): Promise<{ id: string | null; name: string | null; mode: string | null } | null> {
  const rows = await getSql(env)`
    SELECT assignee_id, assignee_name, coalesce(production_mode, payload->'plan'->>'mode') AS mode FROM pending_confirmations WHERE id = ${entityId}::uuid
    UNION ALL SELECT assignee_id, assignee_name, production_mode FROM agent_tasks WHERE id = ${entityId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as { assignee_id: string | null; assignee_name: string | null; mode: string | null } | undefined;
  return row ? { id: row.assignee_id, name: row.assignee_name, mode: row.mode } : null;
}

async function targetFor(env: Env, ai: BrandAi, kind: NoticeKind, notice: { entityId?: string; payload: Record<string, unknown>; botId?: string | null }): Promise<Target> {
  const event = String(notice.payload.event ?? '');
  if (!ai.isActive) return { error: '品牌已停用', cancel: true };
  if (!ai.org) return { error: '這個品牌還沒有組織，請先指定組織' };
  const { org } = ai;
  if (PRODUCE_KINDS.includes(kind) && START_EVENTS.has(event)) {
    const stopped = productionStopped(ai);
    if (stopped) return { error: stopped, hold: true };
  }
  if (kind === 'patrol' && !ai.patrolEnabled && (event === 'patrol_scan' || event === 'reply_send')) {
    return { error: '這個品牌的海巡已關閉', cancel: true };
  }
  if (org.status === 'switching' && PRODUCE_KINDS.includes(kind) && notice.entityId) {
    // 切換中：已領取的工作改用組織連線完成，通知要帶負責的 AI
    const mine = (await assigneeOf(env, notice.entityId))?.id;
    const dest = mine ? await orgBotDestination(env, org.organizationId, ['produce', 'video'], mine) : null;
    if (dest?.url && dest.auth) return { dest };
  }
  if (org.status !== 'active') {
    const found = await legacyDestination(env, ai.brandId, kind, String(notice.payload.producerAgent ?? '') || null);
    if (found) return { dest: { ...found, botId: null, botName: null } };
    return {
      error: kind === 'produce' || kind === 'task' ? '還沒設定產稿通知'
        : kind === 'patrol' ? '還沒設定海巡專員通知'
          : kind === 'video_produce' ? '還沒設定影片製作通知，也沒有產稿通知可沿用' : '還沒設定審核 bot',
    };
  }
  if (PRODUCE_KINDS.includes(kind)) {
    const uploaded = event === 'video_revise' && typeof notice.payload.assigneeId === 'string' ? notice.payload.assigneeId : null;
    const assigned = notice.botId ?? uploaded ?? (notice.entityId ? (await assigneeOf(env, notice.entityId))?.id : null)
      // 影片成品是另外上傳的，沒有派工紀錄；照組織目前的影片設定退回
      ?? (event === 'video_revise' && org.mode === 'external' ? (org.bots.video ?? org.bots.produce)?.id ?? null : null);
    if (!assigned) return { error: '這件工作沒有負責的 AI，請在行程改派' };
    const dest = await orgBotDestination(env, org.organizationId, ['produce', 'video'], assigned);
    if (!dest) return { error: '原本負責的 AI 已停用，請在行程改派' };
    if (!dest.url || !dest.auth) return { error: `「${dest.botName}」還沒設定通知網址` };
    return { dest };
  }
  const role = kind === 'patrol' ? 'patrol' : 'review';
  const wanted = org.bots[role];
  if (!wanted) return { error: role === 'patrol' ? '組織還沒設定海巡 AI' : '組織還沒設定審核 bot' };
  const dest = await orgBotDestination(env, org.organizationId, [role], wanted.id);
  if (!dest?.url || !dest.auth) return { error: `「${wanted.name}」還沒設定通知網址` };
  return { dest };
}

async function postWebhook(url: string, auth: string, payload: Record<string, unknown>): Promise<string | null> {
  try {
    const { webhookAuthorizationHeader } = await import('./webhook-auth');
    const header = webhookAuthorizationHeader(auth);
    if (!header) return '驗證碼是空的';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: header,
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return null;
    const { humanizeError } = await import('./notice-copy');
    return humanizeError(`對方回 ${res.status}`);
  } catch (e) {
    const { humanizeError } = await import('./notice-copy');
    return humanizeError(e instanceof Error ? e.message : '連不上');
  }
}

async function syncPatrolReplyAfterNotice(
  env: Env,
  brandId: string,
  payload: Record<string, unknown>,
  sent: boolean,
): Promise<void> {
  if (payload.event !== 'reply_send' || !payload.replyId) return;
  const replyId = String(payload.replyId);
  const revision = Number(payload.revision ?? 0);
  if (!Number.isInteger(revision) || revision < 1) return;
  const sql = getSql(env);
  if (sent) {
    await sql`
      UPDATE threads_reply_targets
      SET patrol_notified_revision = ${revision},
          handoff_detail = '已通知海巡專員',
          status = CASE WHEN status IN ('approved', 'failed') THEN 'sending' ELSE status END,
          updated_at = now()
      WHERE id = ${replyId}::uuid AND brand_id = ${brandId}::uuid
    `;
    return;
  }
  await sql`
    UPDATE threads_reply_targets
    SET status = 'approved', patrol_notified_revision = NULL,
        handoff_detail = '海巡專員通知傳送失敗，排程會重試'
    WHERE id = ${replyId}::uuid AND brand_id = ${brandId}::uuid
      AND status = 'sending' AND claimed_at IS NULL
  `;
}

async function noticeStillNeeded(env: Env, notice: { brand_id: string; kind: NoticeKind; payload: Record<string, unknown> }): Promise<boolean> {
  const sql = getSql(env);
  const event = String(notice.payload.event ?? '');
  const entityId = String(notice.payload.scheduleItemId ?? notice.payload.contentId ?? notice.payload.postId ?? notice.payload.videoId ?? notice.payload.replyId ?? '');
  if (event === 'agent_task') {
    const tasks = await sql`SELECT status FROM agent_tasks WHERE id = ${String(notice.payload.taskId ?? '')}::uuid LIMIT 1`.catch(() => []);
    const st = (tasks[0] as { status?: string } | undefined)?.status;
    return !st || st === 'queued';
  }
  if (!entityId) return true;
  if (notice.kind === 'produce' || notice.kind === 'video_produce' || event === 'plan_work' || event === 'video_plan_work' || event === 'content_revise') {
    const pending = await sql`
      SELECT status, payload FROM pending_confirmations WHERE id = ${entityId}::uuid AND brand_id = ${notice.brand_id}::uuid LIMIT 1
    `.catch(() => []);
    const row = pending[0] as { status?: string; payload?: { plan?: { stage?: string } } } | undefined;
    if (row) {
      if (['approved', 'rejected', 'expired'].includes(String(row.status))) return false;
      const stage = row.payload?.plan?.stage;
      if (stage === 'submitted' || stage === 'dismissed' || stage === 'replaced' || row.status === 'pending') {
        return event === 'content_revise' ? row.status === 'revise' : false;
      }
    }
    const content = await sql`SELECT status FROM contents WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const st = (content[0] as { status?: string } | undefined)?.status;
    if (st && ['pending_review', 'approved', 'scheduled', 'published', 'rejected', 'cancelled'].includes(st) && event !== 'content_revise') return false;
    const video = await sql`SELECT status FROM video_jobs WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const vs = (video[0] as { status?: string } | undefined)?.status;
    if (vs && ['ready', 'declined', 'cancelled'].includes(vs) && event !== 'content_revise' && event !== 'video_revise') return false;
  }
  if (event === 'review_draft') {
    const pending = await sql`SELECT status, revision FROM pending_confirmations WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const row = pending[0] as { status?: string; revision?: number } | undefined;
    if (row && (row.status !== 'pending' || Number(row.revision) !== Number(notice.payload.revision))) return false;
  }
  if (event === 'video_review') {
    const jobs = await sql`SELECT status, edit_pack->>'revision' AS revision FROM video_jobs WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const row = jobs[0] as { status?: string; revision?: string | null } | undefined;
    if (row && (row.status !== 'preview_review' || (row.revision && Number(row.revision) !== Number(notice.payload.revision)))) return false;
  }
  if (event === 'reply_review') {
    const replies = await sql`SELECT status, revision FROM threads_reply_targets WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const row = replies[0] as { status?: string; revision?: number } | undefined;
    if (row && (row.status !== 'pending' || Number(row.revision ?? 1) !== Number(notice.payload.revision ?? 1))) return false;
  }
  return true;
}

/** 通知都帶上目前的組織和品牌；舊的待重送通知也在這裡補齊。 */
function fullPayload(ai: BrandAi, notice: NoticeRow, dest?: BotDestination): Record<string, unknown> {
  const making = PRODUCE_KINDS.includes(notice.kind);
  return {
    ...notice.payload,
    organization: ai.org?.organizationSlug ?? null,
    organizationId: ai.org?.organizationId ?? null,
    organizationName: ai.org?.organizationName ?? null,
    brand: ai.brandSlug,
    brand_slug: ai.brandSlug,
    brandId: ai.brandId,
    brandName: ai.brandName,
    noticeId: notice.id,
    ...(making && dest?.botId ? { assigneeId: dest.botId, assigneeName: dest.botName } : {}),
    ackHint: '收到後請立刻呼叫 ack_notice，帶這則 noticeId，表示已接手。',
  };
}

export async function deliver(env: Env, noticeId: string): Promise<void> {
  const sql = getSql(env);
  // sending_at 是短時間的鎖，排程重送和手動重送撞在一起時只送一次
  const rows = await sql`
    UPDATE bot_notices
    SET attempts = attempts + 1, sending_at = now(), updated_at = now()
    WHERE id = ${noticeId}::uuid AND status IN ('pending', 'failed')
      AND (sending_at IS NULL OR sending_at < now() - interval '2 minutes')
    RETURNING *
  `;
  const notice = rows[0] as NoticeRow | undefined;
  if (!notice) return;
  const cancel = async (reason: string) => {
    await sql`UPDATE bot_notices SET status = 'cancelled', last_error = ${reason.slice(0, 300)}, sending_at = NULL, updated_at = now() WHERE id = ${notice.id}::uuid`;
    if (notice.kind === 'patrol') await syncPatrolReplyAfterNotice(env, notice.brand_id, notice.payload, false);
  };
  if (notice.entity_id && ['produce', 'video_produce', 'task'].includes(notice.kind)) {
    const { isEntityHeld } = await import('./cutover-holds');
    const source = notice.kind === 'task' ? 'agent_tasks' : 'pending_confirmations';
    if (await isEntityHeld(env, source, notice.entity_id)) {
      return cancel('這件工作暫停製作，等待管理者開始');
    }
  }
  if (!(await noticeStillNeeded(env, notice))) {
    await sql`UPDATE bot_notices SET status = 'sent', last_error = '內容已送審、核准、發布或取消，略過重送', sending_at = NULL, updated_at = now() WHERE id = ${notice.id}::uuid`;
    return;
  }
  const ai = await resolveBrandAi(env, notice.brand_id);
  if (!ai) return cancel('找不到品牌');
  const oldOrg = notice.payload.organization;
  if ((notice.organization_id && notice.organization_id !== ai.org?.organizationId)
    || (!notice.organization_id && typeof oldOrg === 'string' && oldOrg && oldOrg !== ai.org?.organizationSlug)) {
    return cancel('品牌已換到另一個組織，這則通知不再送出');
  }

  let error: string | null = null;
  let dest: BotDestination | undefined;
  if (notice.channel === 'line') {
    const { deliverLineNotice } = await import('./line-review');
    const result = await deliverLineNotice(env, ai, { ...notice, payload: fullPayload(ai, notice) });
    if (result.cancel) return cancel(result.cancel);
    error = result.error ?? null;
    if (error && result.giveUp) {
      await sql`UPDATE bot_notices SET attempts = 8 WHERE id = ${notice.id}::uuid`;
    }
  } else {
    const target = await targetFor(env, ai, notice.kind, { entityId: notice.entity_id, payload: notice.payload, botId: notice.recipient_bot_id });
    if ('error' in target) {
      if (target.cancel) return cancel(target.error);
      if (target.hold) {
        await sql`
          UPDATE bot_notices SET status = 'pending', attempts = greatest(attempts - 1, 0), last_error = ${target.error}, sending_at = NULL,
            next_retry_at = now() + interval '10 minutes', updated_at = now()
          WHERE id = ${notice.id}::uuid
        `;
        return;
      }
      error = target.error;
    } else {
      dest = target.dest;
      error = await postWebhook(dest.url, dest.auth, fullPayload(ai, notice, dest));
    }
  }
  if (!error) {
    await sql`
      UPDATE bot_notices
      SET status = 'sent', sent_at = now(), last_error = NULL, sending_at = NULL, updated_at = now(),
          organization_id = coalesce(organization_id, ${ai.org?.organizationId ?? null}::uuid),
          recipient_bot_id = coalesce(${dest?.botId ?? null}::uuid, recipient_bot_id), recipient_name = coalesce(${dest?.botName ?? null}, recipient_name)
      WHERE id = ${notice.id}::uuid
    `;
    const { markNoticeAckDeadline } = await import('./notice-ack');
    await markNoticeAckDeadline(env, notice.id, notice.channel, notice.payload.event);
    if (notice.entity_id && notice.channel !== 'line') {
      await sql`
        UPDATE bot_notices
        SET status = 'sent', last_error = '同一內容已成功通知，略過舊失敗紀錄', updated_at = now()
        WHERE brand_id = ${notice.brand_id}::uuid AND kind = ${notice.kind} AND entity_id = ${notice.entity_id}::uuid AND channel <> 'line'
          AND id <> ${notice.id}::uuid AND status IN ('pending', 'failed') AND created_at <= ${notice.created_at}::timestamptz
      `.catch(() => undefined);
    }
    if (notice.kind === 'patrol') {
      await syncPatrolReplyAfterNotice(env, notice.brand_id, notice.payload, true);
    }
    return;
  }
  const waitMin = Math.min(60, 2 ** Math.min(notice.attempts, 5));
  const { humanizeError } = await import('./notice-copy');
  const shown = humanizeError(error).slice(0, 300);
  await sql`
    UPDATE bot_notices
    SET status = 'failed', last_error = ${shown}, sending_at = NULL,
        next_retry_at = now() + make_interval(mins => ${waitMin}::int), updated_at = now()
    WHERE id = ${notice.id}::uuid AND status <> 'sent'
  `;
  if (notice.kind === 'patrol' && notice.attempts >= 8) {
    await syncPatrolReplyAfterNotice(env, notice.brand_id, notice.payload, false);
  }
}

/** 同一個版本、同一個接收者已經通知過就不再送。 */
export async function queueNotice(
  env: Env,
  params: {
    brandId: string; kind: NoticeKind; entityId: string; versionKey: string; payload: Record<string, unknown>;
    line?: { userId: string | null; name?: string | null };
  },
): Promise<void> {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    INSERT INTO bot_notices (brand_id, organization_id, kind, entity_id, version_key, payload, channel, recipient_user_id, recipient_name, line_retry_key)
    SELECT b.id, b.organization_id, ${params.kind}, ${params.entityId}::uuid, ${params.versionKey}, ${JSON.stringify(params.payload)}::jsonb,
      ${params.line ? 'line' : 'bot'}, ${params.line?.userId ?? null}::uuid, ${params.line?.name ?? null}, CASE WHEN ${Boolean(params.line)} THEN gen_random_uuid() END
    FROM brands b WHERE b.id = ${params.brandId}::uuid
    ON CONFLICT (kind, entity_id, version_key) DO NOTHING
    RETURNING id
  `;
  if (rows[0]) await deliver(env, (rows[0] as { id: string }).id);
}

/**
 * 審核和狀態通知。先送組織設定的管道，再送這個品牌的 LINE 額外接收者。
 * retry 有值代表管理者要求重新通知，同一版可以再送一次。
 */
export async function queueReviewNotice(
  env: Env,
  params: { brandId: string; entityId: string; versionKey: string; payload: Record<string, unknown>; retry?: string; orgOnly?: boolean },
): Promise<void> {
  await ensureBotNoticeSchema(env);
  const ai = await resolveBrandAi(env, params.brandId);
  if (!ai) return;
  const event = String(params.payload.event ?? '');
  const success = event === 'publish_result' && params.payload.ok !== false;
  const key = params.retry ? `${params.versionKey}:re${params.retry}` : params.versionKey;
  const base = { brandId: params.brandId, kind: 'review' as const, entityId: params.entityId, payload: params.payload };
  const org = ai.org;
  const useLine = org?.status === 'active' && org.reviewChannel === 'line';
  if (!useLine) await queueNotice(env, { ...base, versionKey: key });
  else if (org && (!success || org.notifyPublishSuccess)) {
    await queueNotice(env, { ...base, versionKey: `${key}@line:primary`, line: { userId: org.reviewLineEnabled ? org.reviewUserId : null, name: '組織審核者' } });
  }
  if (params.orgOnly || !org) return;
  const wants = ['review_draft', 'video_review', 'reply_review'].includes(event) ? 'review' : event === 'publish_result' && !success ? 'failed' : null;
  if (!wants) return;
  const people = await getSql(env)`
    SELECT s.user_id, u.display_name FROM brand_line_subscribers s JOIN users u ON u.id = s.user_id
    WHERE s.brand_id = ${params.brandId}::uuid AND s.organization_id = ${org.organizationId}::uuid AND s.status = 'active'
      AND CASE WHEN ${wants} = 'review' THEN s.notify_review ELSE s.notify_failed END
  `;
  for (const row of people as Array<{ user_id: string; display_name: string | null }>) {
    // 同一個人已經是組織審核者，同一版只送一次
    if (useLine && org.reviewLineEnabled && row.user_id === org.reviewUserId) continue;
    await queueNotice(env, { ...base, versionKey: `${key}@line:${row.user_id}`, line: { userId: row.user_id, name: row.display_name } });
  }
}

function isVideoPlanFormat(format: string | null | undefined): boolean {
  return format === 'video';
}

export async function notifyVideoProduceWork(env: Env, brandId: string, item: {
  id: string; title: string | null; scheduledAt: string | null; platforms: string[]; reason: string | null; feedback: string | null; updatedAt: string;
  producerAgent?: string | null; revision?: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片製作');
  await queueNotice(env, {
    brandId,
    kind: 'video_produce',
    entityId: item.id,
    versionKey: item.updatedAt,
    payload: {
      event: 'video_plan_work',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentId: item.id,
      scheduleItemId: item.id,
      topic: item.title,
      format: 'video',
      platforms: item.platforms,
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      reason: item.reason,
      feedback: item.feedback,
      revision: item.revision ?? null,
      producerAgent: item.producerAgent ?? null,
      instruction: `${title}。請用 get_schedule 讀這篇影片行程，claim_schedule_item 接單，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇。每次呼叫都帶這則通知的 brand 和 assigneeId。不要自己核准或發布。`,
    },
  });
}

export async function notifyVideoProduceRevise(env: Env, brandId: string, item: {
  id: string; title: string | null; revision: number; reason: string; originalBody?: string | null; assigneeId?: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片製作');
  await queueNotice(env, {
    brandId,
    kind: 'video_produce',
    entityId: item.id,
    versionKey: `revise:${item.revision}`,
    payload: {
      ...(item.assigneeId ? { assigneeId: item.assigneeId } : {}),
      event: 'video_revise',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: '影片製作',
      contentId: item.id,
      videoId: item.id,
      revision: item.revision,
      reason: item.reason,
      originalTitle: item.title,
      originalBody: item.originalBody ?? null,
      instruction: `${title}。修改原因：${item.reason}。請改好後交回同一支影片（video_id=${item.id}）重新送審，不要另開新稿。`,
    },
  });
}

export async function notifyProduceWork(env: Env, brandId: string, item: {
  id: string; title: string | null; scheduledAt: string | null; platforms: string[]; format: string | null; reason: string | null; feedback: string | null; updatedAt: string;
  producerAgent?: string | null; revision?: number;
}): Promise<void> {
  if (isVideoPlanFormat(item.format)) {
    await notifyVideoProduceWork(env, brandId, item);
    return;
  }
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  await queueNotice(env, {
    brandId,
    kind: 'produce',
    entityId: item.id,
    versionKey: item.updatedAt,
    payload: {
      event: 'plan_work',
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      scheduleItemId: item.id,
      topic: item.title,
      format: item.format,
      platforms: item.platforms,
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      reason: item.reason,
      feedback: item.feedback,
      revision: item.revision ?? null,
      producerAgent: item.producerAgent ?? null,
      instruction: '請用 get_schedule 讀這篇，claim_schedule_item 接單，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇。每次呼叫都帶這則通知的 brand 和 assigneeId。不要自己核准或發布。',
    },
  });
}

const headline = (brandName: string, kind: string) => `${brandName}｜${kind}`;

export async function notifyReviewDraft(env: Env, item: PendingItem, baseUrl?: string): Promise<void> {
  if (item.status !== 'pending' || (item.kind !== 'post' && item.kind !== 'seo_article')) return;
  const brand = await brandInfo(env, item.brandId);
  if (!brand) return;
  const hasVideo = Boolean(item.videoKind) || (item.media ?? []).some((m) => m.kind === 'video');
  const kind = hasVideo ? '影片審核' : (item.kind === 'seo_article' ? '文章審核' : '文章審核');
  let mobileReviewUrl: string | null = null;
  const publicBase = baseUrl ?? (await import('./mobile-review')).resolvePublicBase(env);
  if (hasVideo) {
    const { mobileReviewUrl: issueMobileReviewUrl } = await import('./mobile-review');
    mobileReviewUrl = await issueMobileReviewUrl(env, {
      brandId: item.brandId, entityType: 'pending', entityId: item.id, revision: item.revision, baseUrl: publicBase,
    });
  }
  const media = item.media.map((row, index) => ({
    order: index + 1,
    kind: row.kind === 'video' ? 'video' : 'image',
    url: toPublicMediaUrl(env, row.url),
  }));
  await queueReviewNotice(env, {
    brandId: item.brandId,
    entityId: item.id,
    versionKey: String(item.revision),
    payload: {
      event: 'review_draft',
      headline: headline(brand.name, kind),
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      postId: item.id,
      revision: item.revision,
      title: item.title,
      body: item.body,
      hashtags: item.hashtags,
      platforms: item.platforms.length ? item.platforms : (item.platform && item.platform !== 'all' ? [item.platform] : ['facebook', 'instagram', 'threads']),
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      contentType: kind,
      media,
      mobileReviewUrl,
      dryRun: Boolean(item.payload?.dryRun),
      instruction: `${headline(brand.name, kind)}。請把品牌、文案、圖片或影片、平台和預定時間拿給使用者看。${mobileReviewUrl ? `手機預覽：${mobileReviewUrl}` : ''} 使用者決定後，帶這個 revision 呼叫核准、修改或退件。回覆使用者也要標示品牌。內容若已改過，舊 revision 不能核准。`,
    },
  });
}

export async function notifyPodcastReadyForReview(env: Env, params: {
  episodeId: string; title: string | null; listenUrl: string | null;
}): Promise<void> {
  const sql = getSql(env);
  const epRows = await sql`
    SELECT e.brand_id, e.show_slug, e.organization_id, e.source_signal_ids, b.organization_id AS brand_org
    FROM podcast_episodes e
    LEFT JOIN brands b ON b.id = e.brand_id
    WHERE e.id = ${params.episodeId}::uuid
    LIMIT 1
  `;
  const ep = epRows[0] as {
    brand_id: string | null; show_slug: string | null; organization_id: string | null;
    source_signal_ids: unknown; brand_org: string | null;
  } | undefined;
  if (!ep) return;
  let orgId = ep.organization_id ?? ep.brand_org;
  if (!orgId && ep.show_slug === 'meeting') {
    const tags = Array.isArray(ep.source_signal_ids) ? ep.source_signal_ids as string[] : [];
    const meetingTag = tags.find((t) => String(t).startsWith('meeting:'));
    const meetingId = meetingTag ? String(meetingTag).slice('meeting:'.length) : '';
    if (meetingId) {
      const meetingBrands = await sql`
        SELECT DISTINCT b.organization_id
        FROM meeting_participants mp
        JOIN ai_agents a ON a.id = mp.agent_id
        JOIN brands b ON b.id = a.brand_id
        WHERE mp.meeting_id = ${meetingId}::uuid AND b.organization_id IS NOT NULL
      `.catch(() => []);
      const orgIds = [...new Set((meetingBrands as Array<{ organization_id: string }>).map((row) => row.organization_id))];
      orgId = orgIds.length === 1 ? orgIds[0] : null;
    }
  }
  if (!orgId) return;
  const singleBrand = ep.show_slug === 'bbbox' && ep.brand_id;
  let brandId = singleBrand ? ep.brand_id : null;
  if (brandId) {
    const sameOrg = await sql`SELECT 1 FROM brands WHERE id = ${brandId}::uuid AND organization_id = ${orgId}::uuid`;
    if (!sameOrg.length) brandId = null;
  }
  if (!brandId) {
    // 組織層級的節目沒有單一品牌，掛在這個組織的其中一個品牌底下通知
    const orgBrand = await sql`
      SELECT b.id FROM brands b LEFT JOIN organization_ai_settings s ON s.organization_id = b.organization_id
      WHERE b.organization_id = ${orgId}::uuid AND b.is_active = true AND (s.migration_status = 'active' OR b.review_bot_id IS NOT NULL)
      ORDER BY b.name LIMIT 1
    `;
    brandId = (orgBrand[0] as { id: string } | undefined)?.id ?? null;
  }
  if (!brandId) return;
  const brandInfoRows = await sql`
    SELECT b.id AS brand_id, b.slug, b.name, o.slug AS org_slug
    FROM brands b LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.id = ${brandId}::uuid LIMIT 1
  `;
  const brand = brandInfoRows[0] as { brand_id: string; slug: string; name: string; org_slug: string | null } | undefined;
  if (!brand) return;
  const title = headline(brand!.name, 'Podcast 試聽');
  await queueReviewNotice(env, {
    brandId,
    entityId: params.episodeId,
    versionKey: 'ready',
    payload: {
      event: 'podcast_listen',
      headline: title,
      brand: brand!.slug,
      brandName: brand!.name,
      organization: brand!.org_slug,
      contentType: 'Podcast 試聽',
      episodeId: params.episodeId,
      episodeTitle: params.title,
      listenUrl: params.listenUrl,
      instruction: `${title}。請讓使用者試聽。核准後只會保存，不會自動對外上架。listenUrl：${params.listenUrl ?? '到 GO Podcast 頁播放'}`,
    },
  });
}

export async function notifySocialInboxReview(env: Env, brandId: string, item: {
  id: string; channel: string; isPrivate: boolean; authorName: string | null; body: string | null;
  permalink: string | null; revision: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const label = item.isPrivate ? '私訊審核' : '社群互動';
  const title = headline(brand.name, label);
  await queueReviewNotice(env, {
    brandId,
    entityId: item.id,
    versionKey: String(item.revision),
    payload: {
      event: 'social_inbox',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: label,
      inboxId: item.id,
      channel: item.channel,
      isPrivate: item.isPrivate,
      revision: item.revision,
      authorName: item.authorName,
      body: item.body,
      permalink: item.permalink,
      instruction: `${title}。請使用者決定回覆內容。私訊核准後由 Go 記錄已回覆，不會公開。`,
    },
  });
}

export async function notifyPatrolScanWork(env: Env, brandId: string, detail: string): Promise<boolean> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return false;
  const { getPatrolSearchDriver } = await import('./threads-muse-replies');
  const patrolSearchDriver = await getPatrolSearchDriver(env, brandId);
  const title = headline(brand.name, '海巡掃描');
  const versionKey = `scan:${Date.now()}`;
  await queueNotice(env, {
    brandId,
    kind: 'patrol',
    entityId: brandId,
    versionKey,
    payload: {
      event: 'patrol_scan',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      patrolSearchDriver,
      patrol_search_driver: patrolSearchDriver,
      detail,
      instruction: patrolSearchDriver === 'go'
        ? `${title}。這個品牌由 GO 搜尋，你不必再搜尋。`
        : `${title}。${detail}。請先 list_patrol_brands，再對這個品牌 get_threads_reply_brief，搜尋後 submit_threads_reply_candidates。不要自己核准或發布。`,
    },
  });
  const rows = await getSql(env)`
    SELECT status FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = 'patrol' AND entity_id = ${brandId}::uuid AND version_key = ${versionKey}
    LIMIT 1
  `;
  return (rows[0] as { status?: string } | undefined)?.status === 'sent';
}

export async function notifyAgentTask(env: Env, brandId: string, item: {
  taskId: string; title: string | null; instruction: string; kind: string; versionKey?: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const video = item.kind === 'video';
  const title = headline(brand.name, video ? '影片製作' : '手動任務');
  await queueNotice(env, {
    brandId,
    kind: video ? 'video_produce' : 'task',
    entityId: item.taskId,
    versionKey: item.versionKey ?? 'created',
    payload: {
      event: 'agent_task',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      taskId: item.taskId,
      taskKind: item.kind,
      title: item.title,
      instruction: `${title}。任務編號 ${item.taskId}。請 list_tasks 找到這筆，claim_task 後依說明完成，再用 report_progress 回報，每次都帶這則通知的 brand 和 assigneeId。不要當成行程 plan_work，也不要自己核准或發布。說明：${item.instruction.slice(0, 500)}`,
    },
  });
}

export interface ReviewNoticeState { id: string; status: string; channel: string; to: string | null; error: string | null; at: string | null }

/** 每篇待審稿最近一次給組織審核者的通知：送到哪裡、有沒有送到。 */
export async function reviewNoticeStates(env: Env, brandId: string, ids: string[]): Promise<Record<string, ReviewNoticeState>> {
  if (!ids.length) return {};
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT DISTINCT ON (n.entity_id) n.id, n.entity_id, n.status, n.channel, coalesce(n.recipient_name, CASE WHEN n.channel = 'line' THEN u.display_name END) AS name, n.last_error, coalesce(n.sent_at, n.updated_at) AS at, n.acked_at, n.work_status
    FROM bot_notices n LEFT JOIN users u ON u.id = n.recipient_user_id
    WHERE n.brand_id = ${brandId}::uuid AND n.entity_id = ANY(${ids}::uuid[]) AND n.kind = 'review' AND n.payload->>'event' IN ('review_draft', 'video_review')
      AND (n.channel <> 'line' OR n.version_key LIKE '%@line:primary')
    ORDER BY n.entity_id, n.created_at DESC
  `;
  return Object.fromEntries((rows as Array<Record<string, unknown>>).map((row) => [String(row.entity_id), {
    id: String(row.id), status: String(row.work_status === 'unanswered' ? 'unanswered' : row.acked_at && row.status === 'sent' ? 'acknowledged' : row.status),
    channel: String(row.channel ?? 'bot'), to: (row.name as string | null) ?? null,
    error: row.status === 'sent' && row.work_status !== 'unanswered' ? null : (row.last_error as string | null) ?? null, at: row.at ? String(row.at) : null,
  }]));
}

export async function listBotNoticesForBrand(env: Env, brandId: string, limit = 40) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, kind, entity_id, version_key, status, last_error, attempts, sent_at, created_at, updated_at, payload, channel, recipient_name,
           acked_at, ack_deadline_at, work_status, ack_retry_count, completed_at
    FROM bot_notices
    WHERE brand_id = ${brandId}::uuid
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows as Array<Record<string, unknown>>;
}

/** 回條逾時或卡住升級：已送出的通知用原 noticeId 再叫醒一次。 */
export async function redeliverSentNotice(env: Env, noticeId: string): Promise<void> {
  await ensureBotNoticeSchema(env);
  const sql = getSql(env);
  const rows = await sql`SELECT * FROM bot_notices WHERE id = ${noticeId}::uuid AND status = 'sent' AND channel <> 'line' LIMIT 1`;
  const notice = rows[0] as NoticeRow | undefined;
  if (!notice) return;
  const ai = await resolveBrandAi(env, notice.brand_id);
  if (!ai) return;
  const target = await targetFor(env, ai, notice.kind, { entityId: notice.entity_id, payload: notice.payload, botId: notice.recipient_bot_id });
  if ('error' in target) return;
  await postWebhook(target.dest.url, target.dest.auth, { ...fullPayload(ai, notice, target.dest), retry: true });
}

export async function notifyReplyReview(env: Env, brandId: string, reply: {
  id: string; username: string | null; text: string | null; replyText: string; permalink: string | null; revision?: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const { threadsUsernameForBrand } = await import('./reply-limits');
  const threadsUsername = await threadsUsernameForBrand(env, brandId);
  const revision = reply.revision ?? 1;
  const title = headline(brand.name, '留言審核');
  await queueReviewNotice(env, {
    brandId,
    entityId: reply.id,
    versionKey: String(revision),
    payload: {
      event: 'reply_review',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      threadsUsername,
      replyId: reply.id,
      revision,
      username: reply.username,
      text: reply.text,
      replyText: reply.replyText,
      permalink: reply.permalink,
      instruction: `${title}。請把原文和回覆拿給使用者看。使用者同意後呼叫 approve_threads_reply。Go 會通知海巡專員用這個品牌的 Threads 帳號回覆，再回報連結或失敗原因。同一則只發一次。回覆使用者也要標示品牌。`,
    },
  });
}

export async function notifyPatrolReplySend(env: Env, brandId: string, reply: {
  id: string; replyText: string; permalink: string | null; revision: number; approvedAt?: string | null;
  forceNew?: boolean;
}): Promise<boolean> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return false;
  const { threadsUsernameForBrand } = await import('./reply-limits');
  const threadsUsername = await threadsUsernameForBrand(env, brandId);
  const title = headline(brand.name, '留言審核');
  await ensureBotNoticeSchema(env);
  const versionKey = reply.forceNew ? `send:${reply.revision}:retry:${Date.now()}` : `send:${reply.revision}`;
  const rows = await getSql(env)`
    INSERT INTO bot_notices (brand_id, organization_id, kind, entity_id, version_key, payload)
    VALUES (${brandId}::uuid, ${brand.organization_id}::uuid, 'patrol', ${reply.id}::uuid, ${versionKey},
      ${JSON.stringify({
        event: 'reply_send',
        headline: title,
        brand: brand.slug,
        brandName: brand.name,
        organization: brand.org_slug,
        threadsUsername,
        replyId: reply.id,
        revision: reply.revision,
        approvedAt: reply.approvedAt ?? null,
        permalink: reply.permalink,
        replyText: reply.replyText,
        retry: Boolean(reply.forceNew),
        noticeKey: versionKey,
        instruction: `${title}。${reply.forceNew ? '這是重試通知。' : ''}請用這個品牌的 Threads 帳號${threadsUsername ? ` @${threadsUsername.replace(/^@/, '')}` : ''} 回覆原文，不要改內容。完成後 report_threads_reply，帶 reply_id、連結、時間，以及實際發送的 threads_username；失敗寫原因。同一則只發一次。`,
      })}::jsonb)
    ON CONFLICT (kind, entity_id, version_key) DO NOTHING
    RETURNING id
  `;
  let noticeId = (rows[0] as { id: string } | undefined)?.id;
  if (!noticeId) {
    const existing = await getSql(env)`
      SELECT id, status FROM bot_notices
      WHERE kind = 'patrol' AND entity_id = ${reply.id}::uuid AND version_key = ${versionKey}
      LIMIT 1
    `;
    const ex = existing[0] as { id: string; status: string } | undefined;
    if (!ex) return false;
    if (ex.status === 'sent') return true;
    noticeId = ex.id;
  }
  await getSql(env)`
    UPDATE bot_notices SET payload = payload || ${JSON.stringify({ noticeId })}::jsonb
    WHERE id = ${noticeId}::uuid
  `.catch(() => undefined);
  await deliver(env, noticeId);
  const check = await getSql(env)`SELECT status FROM bot_notices WHERE id = ${noticeId}::uuid`;
  const st = check[0] as { status?: string } | undefined;
  return st?.status === 'sent';
}

export async function notifyReplyExpired(env: Env, brandId: string, reply: {
  id: string; replyText: string | null; permalink: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '留言審核');
  await queueReviewNotice(env, {
    brandId,
    entityId: reply.id,
    versionKey: 'expired',
    payload: {
      event: 'reply_expired',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      replyId: reply.id,
      replyText: reply.replyText,
      permalink: reply.permalink,
      instruction: `${title}。這則回覆已過期，不會再自動通知海巡。若要發送請在 Go 重新核准。`,
    },
  });
}

export async function notifyContentRevise(env: Env, brandId: string, item: {
  id: string; title: string | null; revision: number; reason: string; kind: string;
  originalBody?: string | null; producerAgent?: string | null;
}): Promise<void> {
  const contentType = item.kind === 'video' ? '影片製作' : item.kind === 'seo_article' ? '文章審核' : '文章審核';
  if (item.kind === 'video') {
    await notifyVideoProduceRevise(env, brandId, {
      id: item.id, title: item.title, revision: item.revision, reason: item.reason, originalBody: item.originalBody,
    });
    return;
  }
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, contentType);
  await queueNotice(env, {
    brandId,
    kind: 'produce',
    entityId: item.id,
    versionKey: `revise:${item.revision}`,
    payload: {
      event: 'content_revise',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType,
      contentId: item.id,
      revision: item.revision,
      reason: item.reason,
      originalTitle: item.title,
      originalBody: item.originalBody ?? null,
      producerAgent: item.producerAgent ?? null,
      instruction: `${title}。修改原因：${item.reason}。請原本製作的 AI${item.producerAgent ? `（${item.producerAgent}）` : ''} 用 list_pending_posts 且 status=revise 看意見，改好後用同一個 client_key 帶 revision 和 assigneeId 再 submit_pending_post，不要另開新稿。`,
    },
  });
}

export async function siblingPublishPermalinks(env: Env, params: {
  brandId: string; jobId?: string | null; contentId?: string | null; pendingId?: string | null;
}): Promise<{ entityId: string; permalinks: Array<{ platform: string; url: string | null }> }> {
  const sql = getSql(env);
  let pendingId = params.pendingId ?? null;
  if (!pendingId && params.contentId) {
    const meta = await sql`
      SELECT generation_prompt_meta->>'pendingId' AS pending_id
      FROM contents WHERE id = ${params.contentId}::uuid LIMIT 1
    `.catch(() => []);
    pendingId = (meta[0] as { pending_id?: string | null } | undefined)?.pending_id ?? null;
  }
  if (!pendingId && params.jobId) {
    const meta = await sql`
      SELECT c.generation_prompt_meta->>'pendingId' AS pending_id, pj.content_id
      FROM publishing_jobs pj JOIN contents c ON c.id = pj.content_id
      WHERE pj.id = ${params.jobId}::uuid LIMIT 1
    `.catch(() => []);
    pendingId = (meta[0] as { pending_id?: string | null } | undefined)?.pending_id ?? null;
  }
  const rows = pendingId
    ? await sql`
        SELECT pj.platform::text AS platform, coalesce(pj.external_url, CASE WHEN pj.external_post_id LIKE 'http%' THEN pj.external_post_id END) AS url
        FROM publishing_jobs pj
        JOIN contents c ON c.id = pj.content_id
        WHERE c.brand_id = ${params.brandId}::uuid AND c.generation_prompt_meta->>'pendingId' = ${pendingId}
        ORDER BY pj.platform
      `.catch(() => [])
    : params.jobId
      ? await sql`
          SELECT platform::text AS platform, coalesce(external_url, CASE WHEN external_post_id LIKE 'http%' THEN external_post_id END) AS url
          FROM publishing_jobs WHERE id = ${params.jobId}::uuid
        `.catch(() => [])
      : [];
  return {
    entityId: pendingId ?? params.contentId ?? params.jobId ?? params.brandId,
    permalinks: (rows as Array<{ platform: string; url: string | null }>).map((row) => ({ platform: row.platform, url: row.url })),
  };
}

export async function notifyPublishResult(env: Env, brandId: string, item: {
  id: string; ok: boolean; kind: string; permalink?: string | null; error?: string | null;
  contentType?: string | null; permalinks?: Array<{ platform: string; url: string | null }>;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const label = item.contentType
    ?? (item.kind === 'video' ? '影片審核' : item.kind === 'reply' ? '留言審核' : item.kind === 'inbox' ? '社群互動' : '文章審核');
  const title = headline(brand.name, label);
  await queueReviewNotice(env, {
    brandId,
    entityId: item.id,
      versionKey: item.ok
        ? `published:${(item.permalinks ?? []).map((p) => `${p.platform}:${p.url ?? ''}`).join('|') || (item.permalink ?? 'ok')}`
        : `fail:${(item.error ?? '').slice(0, 40)}`,
    payload: {
      event: 'publish_result',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: label,
      ok: item.ok,
      permalink: item.permalink ?? item.permalinks?.find((p) => p.url)?.url ?? null,
      permalinks: item.permalinks ?? null,
      error: item.error ?? null,
      instruction: item.ok
        ? `${title}。已發布成功。${(item.permalinks ?? []).filter((p) => p.url).map((p) => `${p.platform}：${p.url}`).join('；') || (item.permalink ? `連結：${item.permalink}` : '')}`
        : `${title}。發布失敗：${item.error ?? '未知錯誤'}`,
    },
  });
}

/** 審完告訴製作端結果。只是知會，不重送也不留紀錄；Go 製作和使用者自己做的不會呼叫。 */
export async function notifyDecided(env: Env, brandId: string, item: {
  pendingId: string; decision: 'approve' | 'reject' | 'revise'; scheduledAt?: string;
}): Promise<boolean> {
  const ai = await resolveBrandAi(env, brandId);
  if (!ai) return false;
  // 退回時已經送過「請修改」的通知
  if (ai.org?.status === 'active' && item.decision === 'revise') return true;
  const payload = { event: 'pending_decided', ...item };
  const target = await targetFor(env, ai, 'produce', { entityId: item.pendingId, payload });
  if ('error' in target) return false;
  return !(await postWebhook(target.dest.url, target.dest.auth, fullPayload(ai, {
    id: crypto.randomUUID(), brand_id: brandId, kind: 'produce', payload, attempts: 0, entity_id: item.pendingId, version_key: '',
    organization_id: ai.org?.organizationId ?? null, channel: 'bot', recipient_bot_id: null, recipient_user_id: null, line_retry_key: null, created_at: '',
  }, target.dest)));
}

/** 本月 Go AI 費用到 80%、100%。有綁 LINE 的組織管理者各收一則，沒人綁就走審核管道。 */
export async function notifyBudgetAlert(env: Env, organizationId: string, usage: { percent: 80 | 100; usedTwd: number; limitTwd: number; mark: string }): Promise<void> {
  const sql = getSql(env);
  const [brands, managers] = await Promise.all([
    sql`SELECT id, name FROM brands WHERE organization_id = ${organizationId}::uuid AND is_active = true ORDER BY name LIMIT 1`,
    sql`
      SELECT u.id, u.display_name FROM organization_members m
      JOIN users u ON u.id = m.user_id AND u.is_active = true
      JOIN user_line_bindings l ON l.user_id = u.id
      WHERE m.organization_id = ${organizationId}::uuid AND m.role IN ('brand_manager', 'super_admin') LIMIT 5
    `.catch(() => []),
  ]);
  const brand = brands[0] as { id: string } | undefined;
  if (!brand) return;
  const text = usage.percent === 100
    ? `本月 Go AI 費用已達上限（約 ${Math.round(usage.usedTwd)}／${usage.limitTwd} 元），新的 Go 製作先停下來，稿件留在行程。要繼續請到組織 AI 設定提高上限。`
    : `本月 Go AI 費用已用到 80%（約 ${Math.round(usage.usedTwd)}／${usage.limitTwd} 元）。`;
  const base = {
    brandId: brand.id, entityId: organizationId,
    payload: { event: 'budget_alert', headline: 'Go AI 費用提醒', percent: usage.percent, usedTwd: Math.round(usage.usedTwd), limitTwd: usage.limitTwd, message: text, instruction: text },
  };
  if (!managers.length) return queueReviewNotice(env, { ...base, versionKey: `budget:${usage.mark}`, orgOnly: true });
  for (const row of managers as Array<{ id: string; display_name: string | null }>) {
    await queueNotice(env, { ...base, kind: 'review', versionKey: `budget:${usage.mark}@line:${row.id}`, line: { userId: row.id, name: row.display_name } });
  }
}

/** 測試通知：不寫 bot_notices、不觸發製作或發送。 */
export async function testOrgBot(env: Env, org: { id: string; slug: string; name: string }, kind: 'produce' | 'video' | 'review' | 'patrol', botId: string): Promise<{ ok: boolean; error?: string }> {
  const dest = await orgBotDestination(env, org.id, [kind], botId);
  if (!dest) return { ok: false, error: '找不到這個 AI，或它屬於另一個組織' };
  if (!dest.url || !dest.auth) return { ok: false, error: '還沒設定通知網址和驗證資料' };
  const error = await postWebhook(dest.url, dest.auth, {
    event: 'test',
    headline: `${org.name}｜測試通知`,
    organization: org.slug, organizationId: org.id, organizationName: org.name,
    noticeId: crypto.randomUUID(),
    ...(kind === 'produce' || kind === 'video' ? { assigneeId: dest.botId, assigneeName: dest.botName } : {}),
    test: true,
    instruction: kind === 'produce' || kind === 'video'
      ? `這是測試通知，請不要製作任何內容。請用這個組織的共用製作連線呼叫 ping_go 和 list_brands，兩個都帶 assignee_id=${dest.botId}，讓 Go 確認你已接上。`
      : '這是測試通知，請忽略，不要執行任何工具。',
  });
  const { noteBotCheck } = await import('./org-ai-settings');
  await noteBotCheck(env, org.id, botId, { ok: !error, error });
  return error ? { ok: false, error } : { ok: true };
}

export async function listFailedProduceNotices(env: Env, brandId: string, limit = 20) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, entity_id, version_key, last_error, attempts, updated_at
    FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = 'produce' AND status IN ('pending', 'failed')
    ORDER BY updated_at DESC
    LIMIT ${limit}
  `;
  return rows as Array<{ id: string; entity_id: string; version_key: string; last_error: string | null; attempts: number; updated_at: string }>;
}

export async function resendBotNotice(env: Env, noticeId: string, brandId: string): Promise<{ ok: boolean; error?: string }> {
  await ensureBotNoticeSchema(env);
  const sql = getSql(env);
  const current = await sql`
    SELECT id, kind, entity_id, created_at, channel, recipient_user_id, status FROM bot_notices
    WHERE id = ${noticeId}::uuid AND brand_id = ${brandId}::uuid
    LIMIT 1
  `;
  const notice = current[0] as { id: string; kind: string; entity_id: string; created_at: string; channel: string; status: string } | undefined;
  if (!notice) return { ok: false, error: '找不到這則通知' };
  if (notice.status === 'cancelled') return { ok: false, error: '這則通知已取消，不能重送' };
  const laterSent = notice.channel === 'line' ? [] : await sql`
    SELECT 1 FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = ${notice.kind} AND entity_id = ${notice.entity_id}::uuid AND channel <> 'line'
      AND status = 'sent' AND created_at > ${notice.created_at}::timestamptz
    LIMIT 1
  `;
  if (laterSent.length) {
    await sql`
      UPDATE bot_notices
      SET status = 'sent', last_error = '同一內容已成功通知，略過舊失敗紀錄', updated_at = now()
      WHERE id = ${notice.id}::uuid AND status IN ('pending', 'failed')
    `;
    return { ok: true };
  }
  // 重送只給原本負責的 AI；沒記錄到的，補上這件工作目前的負責人
  const rows = await sql`
    UPDATE bot_notices SET status = 'pending', next_retry_at = now(), updated_at = now(), attempts = least(attempts, 6)
    WHERE id = ${noticeId}::uuid AND brand_id = ${brandId}::uuid AND status IN ('pending', 'failed')
    RETURNING id
  `;
  if (!rows.length) {
    if (notice.status === 'sent') {
      await getSql(env)`
        UPDATE bot_notices SET acked_at = NULL, work_status = 'waiting', ack_retry_count = 0,
          ack_deadline_at = now() + interval '10 minutes', last_error = NULL, updated_at = now()
        WHERE id = ${noticeId}::uuid
      `;
      await redeliverSentNotice(env, noticeId);
      return { ok: true };
    }
    return { ok: true };
  }
  await deliver(env, noticeId);
  const check = await getSql(env)`SELECT status, last_error FROM bot_notices WHERE id = ${noticeId}::uuid`;
  const after = check[0] as { status?: string; last_error?: string | null } | undefined;
  return after?.status === 'sent' ? { ok: true } : { ok: false, error: after?.last_error ?? '沒有送出' };
}

export async function notifyPatrolHandoff(env: Env, brandId: string, reply: {
  id: string; replyText: string; permalink: string | null; reason: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '留言審核');
  await queueReviewNotice(env, {
    brandId,
    entityId: reply.id,
    versionKey: 'patrol-missing',
    payload: {
      event: 'reply_handoff_missing',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      replyId: reply.id,
      replyText: reply.replyText,
      permalink: reply.permalink,
      reason: reply.reason,
      instruction: `${title}。${reply.reason}。原文：${reply.permalink ?? ''}。已核准回覆：${reply.replyText}。請告訴使用者，同一則不要重發。`,
    },
  });
}

export async function notifyAccountPaused(env: Env, brandId: string, pause: {
  platform: string; reason: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '帳號已暫停');
  await queueReviewNotice(env, {
    brandId,
    entityId: brandId,
    versionKey: `${pause.platform}:${pause.reason}`.slice(0, 80),
    payload: {
      event: 'account_paused',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      platform: pause.platform,
      reason: pause.reason.slice(0, 300),
      instruction: `${title}。平台：${pause.platform}。原因：${pause.reason.slice(0, 200)}。不要改用其他帳號或方式繼續發送。`,
    },
  });
}

export async function notifyVideoReview(env: Env, brandId: string, video: {
  id: string; title: string; caption: string | null; videoUrl: string | null; revision: number;
  mobileReviewUrl?: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片審核');
  await queueReviewNotice(env, {
    brandId,
    entityId: video.id,
    versionKey: String(video.revision),
    payload: {
      event: 'video_review',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: '影片審核',
      videoId: video.id,
      revision: video.revision,
      title: video.title,
      caption: video.caption,
      videoUrl: video.videoUrl,
      mobileReviewUrl: video.mobileReviewUrl ?? null,
      instruction: `${title}。請把影片拿給使用者看。${video.mobileReviewUrl ? `手機預覽：${video.mobileReviewUrl}` : ''} 使用者決定後呼叫 approve_video_output 或 return_video_output，並帶 revision。回覆使用者也要標示品牌。`,
    },
  });
}

/** 排程重送還沒成功的通知。同一個版本已送出的不會再送。 */
export async function retryBotNotices(env: Env): Promise<number> {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT n.id FROM bot_notices n
    WHERE n.status IN ('pending', 'failed') AND n.next_retry_at <= now() AND n.attempts < 8
      AND (n.channel = 'line' OR NOT EXISTS (
        SELECT 1 FROM bot_notices s
        WHERE s.brand_id = n.brand_id AND s.kind = n.kind AND s.entity_id = n.entity_id
          AND s.channel <> 'line' AND s.status = 'sent' AND s.created_at > n.created_at
      ))
    ORDER BY n.next_retry_at
    LIMIT 20
  `;
  for (const row of rows as Array<{ id: string }>) await deliver(env, row.id);
  return rows.length;
}

/** 這個品牌的海巡通知會送給誰。沒設好就回 null。 */
export async function brandPatrolBot(env: Env, brandId: string): Promise<{ name: string | null } | null> {
  const ai = await resolveBrandAi(env, brandId);
  if (!ai?.org || !ai.isActive) return null;
  if (ai.org.status === 'active') {
    const bot = ai.org.bots.patrol;
    return bot?.hasUrl && bot.hasAuth ? { name: bot.name } : null;
  }
  return await legacyDestination(env, brandId, 'patrol') ? { name: null } : null;
}
