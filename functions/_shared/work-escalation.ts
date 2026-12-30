import type { Env } from './env';
import { getSql } from './db';

let ready = false;

export async function ensureEscalationSchema(env: Env): Promise<void> {
  if (ready) return;
  await getSql(env)`
    CREATE TABLE IF NOT EXISTS work_escalations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      entity_id UUID NOT NULL,
      level INT NOT NULL CHECK (level IN (1, 2)),
      reason TEXT NOT NULL,
      stuck_since TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (kind, entity_id, level)
    )
  `;
  ready = true;
}

async function already(env: Env, kind: string, entityId: string, level: number): Promise<boolean> {
  const rows = await getSql(env)`
    SELECT 1 FROM work_escalations WHERE kind = ${kind} AND entity_id = ${entityId}::uuid AND level = ${level} LIMIT 1
  `;
  return rows.length > 0;
}

async function record(env: Env, brandId: string, kind: string, entityId: string, level: 1 | 2, reason: string, stuckSince: string | null) {
  await getSql(env)`
    INSERT INTO work_escalations (brand_id, kind, entity_id, level, reason, stuck_since)
    VALUES (${brandId}::uuid, ${kind}, ${entityId}::uuid, ${level}, ${reason.slice(0, 300)}, ${stuckSince}::timestamptz)
    ON CONFLICT (kind, entity_id, level) DO NOTHING
  `;
}

async function latestNoticeId(env: Env, brandId: string, entityId: string, kinds: string[]): Promise<string | null> {
  const rows = await getSql(env)`
    SELECT id FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND entity_id = ${entityId}::uuid AND kind = ANY(${kinds})
    ORDER BY created_at DESC LIMIT 1
  `.catch(() => []);
  return (rows[0] as { id?: string } | undefined)?.id ?? null;
}

async function remindBot(env: Env, noticeId: string | null, reason: string): Promise<void> {
  if (!noticeId) return;
  const { redeliverSentNotice } = await import('./bot-notify');
  await getSql(env)`
    UPDATE bot_notices
    SET payload = payload || ${JSON.stringify({ retry: true, stuckReason: reason })}::jsonb,
        last_error = ${reason.slice(0, 300)}, updated_at = now()
    WHERE id = ${noticeId}::uuid
  `.catch(() => undefined);
  await redeliverSentNotice(env, noticeId).catch(() => undefined);
}

async function remindHuman(env: Env, brandId: string, entityId: string, title: string, detail: string): Promise<void> {
  const { queueReviewNotice } = await import('./bot-notify');
  await queueReviewNotice(env, {
    brandId,
    entityId,
    versionKey: `escalate:${entityId}:${title}`.slice(0, 80),
    payload: {
      event: 'work_stuck',
      headline: title,
      instruction: detail,
    },
  }).catch(() => undefined);
}

function hoursStuck(iso: string | null): string {
  if (!iso) return '一段時間';
  const hours = Math.max(1, Math.round((Date.now() - Date.parse(iso)) / 3600_000));
  return hours >= 48 ? `${Math.round(hours / 24)} 天` : `${hours} 小時`;
}

/** 派工未交稿、待審未核准、海巡核准未發：第一次提醒 bot，第二次通知人。 */
export async function escalateStuckWork(env: Env): Promise<number> {
  const { ensureBotNoticeSchema } = await import('./bot-notify');
  await ensureBotNoticeSchema(env);
  await ensureEscalationSchema(env);
  const sql = getSql(env);
  let n = 0;

  const producing = await sql`
    SELECT p.id, p.brand_id, p.title, p.updated_at, p.payload->'plan'->>'claimedAt' AS claimed_at,
           b.name AS brand_name, b.slug
    FROM pending_confirmations p
    JOIN brands b ON b.id = p.brand_id AND b.is_active = true
    WHERE p.status = 'revise'
      AND p.payload->'plan'->>'stage' IN ('assigned', 'working')
      AND coalesce(p.payload->'plan'->>'mode', '') = 'external'
      AND coalesce((p.payload->'plan'->>'claimedAt')::timestamptz, p.updated_at) < now() - interval '24 hours'
    LIMIT 20
  `.catch(() => []);

  for (const row of producing as Array<{ id: string; brand_id: string; title: string | null; claimed_at: string | null; updated_at: string; brand_name: string; slug: string }>) {
    const since = row.claimed_at ?? row.updated_at;
    const noticeId = await latestNoticeId(env, row.brand_id, row.id, ['produce', 'video_produce']);
    if (!(await already(env, 'produce', row.id, 1))) {
      await remindBot(env, noticeId, '這件派工已超過 24 小時還沒交稿');
      await record(env, row.brand_id, 'produce', row.id, 1, '派工超過 24 小時未交稿，已提醒製作 AI', since);
      n += 1;
    } else if (!(await already(env, 'produce', row.id, 2))) {
      await remindHuman(env, row.brand_id, row.id, `${row.brand_name}｜派工卡住`,
        `${row.brand_name} 的「${row.title ?? '未命名'}」已卡 ${hoursStuck(since)} 還沒交稿。建議：到行程表查看，必要時重送通知或改派。`);
      await record(env, row.brand_id, 'produce', row.id, 2, '派工仍未交稿，已通知人', since);
      n += 1;
    }
  }

  const reviewing = await sql`
    SELECT p.id, p.brand_id, p.title, p.created_at, b.name AS brand_name
    FROM pending_confirmations p
    JOIN brands b ON b.id = p.brand_id AND b.is_active = true
    WHERE p.status = 'pending' AND p.created_at < now() - interval '24 hours'
      AND (p.expires_at IS NULL OR p.expires_at > now())
    LIMIT 20
  `.catch(() => []);

  for (const row of reviewing as Array<{ id: string; brand_id: string; title: string | null; created_at: string; brand_name: string }>) {
    const noticeId = await latestNoticeId(env, row.brand_id, row.id, ['review']);
    if (!(await already(env, 'review', row.id, 1))) {
      await remindBot(env, noticeId, '這篇待審已超過 24 小時還沒核准');
      await record(env, row.brand_id, 'review', row.id, 1, '待審超過 24 小時未核准，已提醒審核 bot', row.created_at);
      n += 1;
    } else if (!(await already(env, 'review', row.id, 2))) {
      await remindHuman(env, row.brand_id, row.id, `${row.brand_name}｜待審卡住`,
        `${row.brand_name} 的「${row.title ?? '未命名'}」已待審 ${hoursStuck(row.created_at)}。建議：到待審頁核准或退回。`);
      await record(env, row.brand_id, 'review', row.id, 2, '待審仍未核准，已通知人', row.created_at);
      n += 1;
    }
  }

  const patrol = await sql`
    SELECT t.id, t.brand_id, t.approved_at, b.name AS brand_name
    FROM threads_reply_targets t
    JOIN brands b ON b.id = t.brand_id AND b.is_active = true
    WHERE t.status IN ('approved', 'sending')
      AND t.approved_at IS NOT NULL
      AND t.approved_at < now() - interval '48 hours'
    LIMIT 20
  `.catch(() => []);

  for (const row of patrol as Array<{ id: string; brand_id: string; approved_at: string; brand_name: string }>) {
    const noticeId = await latestNoticeId(env, row.brand_id, row.id, ['patrol']);
    if (!(await already(env, 'patrol', row.id, 1))) {
      await remindBot(env, noticeId, '這則海巡回覆核准後已超過發送時段，仍未發出');
      await record(env, row.brand_id, 'patrol', row.id, 1, '海巡核准後連續未發，已提醒海巡 AI', row.approved_at);
      n += 1;
    } else if (!(await already(env, 'patrol', row.id, 2))) {
      await remindHuman(env, row.brand_id, row.id, `${row.brand_name}｜海巡未發送`,
        `${row.brand_name} 有一則已核准回覆超過 2 天還沒發出。建議：到海巡待審查看，確認帳號與發送時段後再通知海巡。`);
      await record(env, row.brand_id, 'patrol', row.id, 2, '海巡仍未發送，已通知人', row.approved_at);
      n += 1;
    }
  }

  return n;
}
