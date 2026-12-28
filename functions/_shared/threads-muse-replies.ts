import type { Env } from './env';
import { getSql } from './db';
import {
  getReplyQuotaState,
  replyQuotaIssue,
  replyTextIssue,
  publishReplyTarget,
  getThreadsReplyGuide,
  THREADS_REPLY_KEYWORDS,
  clampReplyDailyCap,
  clampReplyHourlyCap,

} from './threads-replies';
import { getThreadsAccount } from './threads';
import { ensureOrgAiSchema } from './org-ai-schema';

export interface MuseReplyBrief {
  brandSlug: string;
  brandName: string;
  threadsUsername: string | null;
  keywords: string[];
  replyGuide: ReturnType<typeof getThreadsReplyGuide>;
  replied1h: number;
  replied24h: number;
  hourlyCap: number;
  dailyCap: number;
  slotsRemaining24h: number;
  autoReply: boolean;
  patrolTimes: string[];
  patrolDailyCount: number;
  patrolSearchDriver: 'go' | 'agent';
  instructions: string[];
}

let patrolSchemaReady = false;

export async function ensureMusePatrolSchema(env: Env): Promise<void> {
  if (patrolSchemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE brand_agent_connectors ADD COLUMN IF NOT EXISTS can_patrol BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE brand_social_accounts ADD COLUMN IF NOT EXISTS patrol_times TEXT[] NOT NULL DEFAULT ARRAY['10:00', '16:00']`;
  await sql`ALTER TABLE brand_social_accounts ADD COLUMN IF NOT EXISTS patrol_daily_count INT NOT NULL DEFAULT 2`;
  await sql`ALTER TABLE brand_social_accounts ADD COLUMN IF NOT EXISTS patrol_keywords TEXT[]`;
  await ensureOrgAiSchema(env);
  patrolSchemaReady = true;
}

export function normalizePatrolTimes(raw: unknown, dailyCount = 2): string[] {
  const count = Math.max(1, Math.min(6, Math.round(dailyCount) || 2));
  const list = Array.isArray(raw) ? raw : [];
  const times = list
    .map((item) => String(item ?? '').trim())
    .filter((item) => /^([01]\d|2[0-3]):[0-5]\d$/.test(item));
  const unique = [...new Set(times)].slice(0, count);
  while (unique.length < count) {
    const fallback = ['10:00', '16:00', '12:00', '20:00', '09:00', '18:00'][unique.length] ?? '10:00';
    if (!unique.includes(fallback)) unique.push(fallback);
    else unique.push(`${String(8 + unique.length).padStart(2, '0')}:00`);
  }
  return unique.sort();
}

export function normalizePatrolKeywords(raw: unknown, brandSlug: string, brandName: string): string[] {
  const fallback = THREADS_REPLY_KEYWORDS[brandSlug] ?? [brandName];
  const list = Array.isArray(raw) ? raw : [];
  const keywords = list.map((item) => String(item ?? '').trim()).filter(Boolean).slice(0, 20);
  return keywords.length ? keywords : fallback;
}

/** 品牌自己的海巡開關。組織設定了海巡 AI 不代表品牌有開。 */
export async function brandPatrolEnabled(env: Env, brandId: string): Promise<boolean> {
  await ensureMusePatrolSchema(env);
  const rows = await getSql(env)`SELECT patrol_enabled FROM brands WHERE id = ${brandId}::uuid`;
  return Boolean((rows[0] as { patrol_enabled?: boolean } | undefined)?.patrol_enabled);
}

export const PATROL_OFF = '這個品牌的海巡已關閉';

export async function buildMuseReplyBrief(env: Env, brandId: string, brandSlug: string, brandName: string): Promise<MuseReplyBrief> {
  const sql = getSql(env);
  await ensureMusePatrolSchema(env);
  const accRows = await sql`
    SELECT account_name, auto_reply, reply_daily_cap, reply_hourly_cap, patrol_times, patrol_daily_count, patrol_keywords
    FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform = 'threads' AND is_primary
    LIMIT 1
  `;
  const acc = accRows[0] as {
    account_name: string | null; auto_reply: boolean;
    reply_daily_cap: number | null; reply_hourly_cap: number | null;
    patrol_times: string[] | null; patrol_daily_count: number | null; patrol_keywords: string[] | null;
  } | undefined;
  const quota = await getReplyQuotaState(env, brandId);
  const { getBrandReplyDailyLimit, getReplyQuotaToday } = await import('./reply-limits');
  const dailyCap = await getBrandReplyDailyLimit(env, brandId);
  const today = await getReplyQuotaToday(env, brandId);
  const hourlyCap = clampReplyHourlyCap(acc?.reply_hourly_cap);
  const patrolDailyCount = Math.max(1, Math.min(6, Number(acc?.patrol_daily_count ?? 2) || 2));
  const keywords = normalizePatrolKeywords(acc?.patrol_keywords, brandSlug, brandName);
  const guide = getThreadsReplyGuide(brandSlug);
  const slotsRemaining24h = dailyCap === 0 ? 0 : Math.max(0, dailyCap - today.repliedToday);
  const patrolSearchDriver = await getPatrolSearchDriver(env, brandId);
  return {
    brandSlug,
    brandName,
    threadsUsername: acc?.account_name ?? null,
    keywords,
    replyGuide: guide,
    replied1h: quota.replied1h,
    replied24h: quota.replied24h,
    hourlyCap,
    dailyCap,
    slotsRemaining24h,
    autoReply: false,
    patrolTimes: normalizePatrolTimes(acc?.patrol_times, patrolDailyCount),
    patrolDailyCount,
    patrolSearchDriver,
    instructions: [
      patrolSearchDriver === 'go'
        ? '這個品牌由 GO 負責搜尋公開貼文。你不要再自己搜尋，等候選回覆進待審即可。'
        : '這個品牌由海巡專員負責搜尋公開貼文。',
      '用你在 Threads 上的能力搜尋關鍵字相關的公開貼文（GO 官方 keyword_search 沒過審時由你代勞）。',
      '不要回覆 @' + (acc?.account_name ?? '自家帳號') + ' 自己的文、不要回超過 7 天的舊文。',
      '覺得值得互動就 decision=reply 並寫 reply_text（30–90 字、品牌口吻）；不值得就 decision=skip。',
      'submit 之後一律進 GO 待審核，不要自己 publish。',
      `今天（台北時間）還可發 ${slotsRemaining24h} 則海巡回覆（上限 ${dailyCap}，0 表示停止）。若已達上限，GO 會保留內容等你改時間或略過。`,
      '回覆不可有連結、優惠、私訊我、系統測試句。',
      'GO 核准後會通知海巡專員。用這個品牌的 Threads 帳號回覆，再 report_threads_reply 回報連結或失敗原因。',
    ],
  };
}

export interface MuseReplyCandidate {
  postId: string;
  text: string;
  username?: string | null;
  permalink?: string | null;
  keyword?: string | null;
  decision: 'reply' | 'skip';
  replyText?: string | null;
  relevance?: number | null;
  reason?: string | null;
  postedAt?: string | null;
}

export async function ingestMuseReplyCandidates(
  env: Env,
  brandId: string,
  candidates: MuseReplyCandidate[],
): Promise<{ inserted: number; skipped: number; pending: number; errors: string[] }> {
  const sql = getSql(env);
  let inserted = 0;
  let skipped = 0;
  let pending = 0;
  const errors: string[] = [];
  for (const c of candidates.slice(0, 20)) {
    const postId = String(c.postId ?? '').trim();
    if (!postId) {
      errors.push('缺少 post_id');
      continue;
    }
    if (c.decision === 'skip') {
      skipped += 1;
      continue;
    }
    const replyText = (c.replyText ?? '').trim();
    const issue = replyTextIssue(replyText);
    if (issue) {
      errors.push(`${postId}: ${issue}`);
      continue;
    }
    const keyword = (c.keyword ?? 'muse').trim().slice(0, 80) || 'muse';
    const rel = Number(c.relevance);
    const relevanceScore = Number.isFinite(rel) ? Math.max(0, Math.min(1, rel)) : null;
    try {
      const rows = await sql`
        INSERT INTO threads_reply_targets (
          brand_id, target_post_id, target_permalink, target_username, target_text, target_timestamp,
          source_keyword, relevance_score, relevance_reason, reply_text, status
        ) VALUES (
          ${brandId}::uuid, ${postId}, ${c.permalink ?? null}, ${c.username ?? null},
          ${c.text?.slice(0, 2000) ?? null}, ${c.postedAt ?? null},
          ${keyword}, ${relevanceScore}, ${c.reason?.slice(0, 500) ?? null},
          ${replyText}, 'pending'
        )
        ON CONFLICT (brand_id, target_post_id) DO UPDATE SET
          reply_text = EXCLUDED.reply_text,
          target_timestamp = COALESCE(EXCLUDED.target_timestamp, threads_reply_targets.target_timestamp),
          relevance_score = COALESCE(EXCLUDED.relevance_score, threads_reply_targets.relevance_score),
          relevance_reason = COALESCE(EXCLUDED.relevance_reason, threads_reply_targets.relevance_reason),
          revision = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text
            THEN threads_reply_targets.revision + 1
            ELSE threads_reply_targets.revision
          END,
          status = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text
              AND threads_reply_targets.status IN ('pending', 'failed', 'skipped', 'approved')
            THEN 'pending'
            ELSE threads_reply_targets.status
          END,
          approved_at = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text THEN NULL
            ELSE threads_reply_targets.approved_at
          END,
          approved_revision = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text THEN NULL
            ELSE threads_reply_targets.approved_revision
          END,
          patrol_notified_revision = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text THEN NULL
            ELSE threads_reply_targets.patrol_notified_revision
          END,
          claimed_at = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text THEN NULL
            ELSE threads_reply_targets.claimed_at
          END,
          claimed_by_key_id = CASE
            WHEN threads_reply_targets.reply_text IS DISTINCT FROM EXCLUDED.reply_text THEN NULL
            ELSE threads_reply_targets.claimed_by_key_id
          END,
          updated_at = now()
        WHERE threads_reply_targets.status IN ('pending', 'failed', 'skipped', 'approved')
        RETURNING id, status, revision
      `;
      if (rows.length) {
        inserted += 1;
        pending += 1;
        const saved = rows[0] as { id: string; revision?: number };
        const { notifyReplyReview } = await import('./bot-notify');
        await notifyReplyReview(env, brandId, {
          id: saved.id,
          username: c.username ?? null,
          text: c.text ?? null,
          replyText,
          permalink: c.permalink ?? null,
          revision: Number(saved.revision ?? 1),
        }).catch((e) => console.error('[review] 留言通知失敗', e));
      }
    } catch (e) {
      errors.push(`${postId}: ${e instanceof Error ? e.message : '寫入失敗'}`);
    }
  }
  return { inserted, skipped, pending, errors };
}

export async function musePublishReply(
  env: Env,
  brandId: string,
  params: { targetId?: string; postId?: string },
): Promise<{ ok: boolean; error?: string; permalink?: string | null }> {
  const sql = getSql(env);
  const account = await getThreadsAccount(env, brandId);
  if (!account) return { ok: false, error: '品牌尚未連接 Threads' };
  const quota = await getReplyQuotaState(env, brandId);
  const capIssue = replyQuotaIssue({
    replied1h: quota.replied1h,
    replied24h: quota.replied24h,
    hourlyCap: account.replyHourlyCap,
    dailyCap: account.replyDailyCap,
  });
  if (capIssue) return { ok: false, error: capIssue };

  let targetId = params.targetId;
  if (!targetId && params.postId) {
    const rows = await sql`
      SELECT id FROM threads_reply_targets
      WHERE brand_id = ${brandId}::uuid AND target_post_id = ${params.postId}
      ORDER BY created_at DESC LIMIT 1
    `;
    targetId = (rows[0] as { id: string } | undefined)?.id;
  }
  if (!targetId) return { ok: false, error: '找不到這則回覆目標' };

  const statusRows = await sql`
    SELECT status FROM threads_reply_targets
    WHERE id = ${targetId}::uuid AND brand_id = ${brandId}::uuid
    LIMIT 1
  `;
  const status = (statusRows[0] as { status: string } | undefined)?.status;
  if (status === 'replied') return { ok: false, error: '這則已經回覆過了' };
  if (status !== 'approved' && status !== 'failed') return { ok: false, error: '這則還沒經 GO 核准，先不要發' };

  const { handoffApprovedReply } = await import('./reply-handoff');
  const handed = await handoffApprovedReply(env, { brandId, targetId });
  if (!handed.ok) return { ok: false, error: handed.error };
  return { ok: true, permalink: null };
}

export async function getPatrolSearchDriver(env: Env, brandId: string): Promise<'go' | 'agent'> {
  const rows = await getSql(env)`
    SELECT coalesce(patrol_search_driver, 'agent') AS d FROM brands WHERE id = ${brandId}::uuid LIMIT 1
  `;
  const d = (rows[0] as { d?: string } | undefined)?.d;
  return d === 'go' ? 'go' : 'agent';
}

/** 帳號、開關、時段、關鍵字和上限在同一個語句寫入，要嘛全部成功，要嘛全部不動。 */
export async function savePatrolSettings(env: Env, brandId: string, input: {
  canPatrol?: boolean;
  patrolTimes?: string[];
  patrolDailyCount?: number;
  patrolKeywords?: string[];
  replyDailyCap?: number;
  replyHourlyCap?: number;
  patrolSearchDriver?: 'go' | 'agent';
  threadsAccountName?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureMusePatrolSchema(env);
  const sql = getSql(env);
  const clean = (value: string | null | undefined) => value?.trim().replace(/^@/, '') || null;
  const wanted = clean(input.threadsAccountName);
  const accounts = await sql`
    SELECT id, account_name, is_primary, access_token_enc IS NOT NULL AS connected, patrol_keywords
    FROM brand_social_accounts WHERE brand_id = ${brandId}::uuid AND platform = 'threads' ORDER BY is_primary DESC, created_at
  ` as Array<{ id: string; account_name: string | null; is_primary: boolean; connected: boolean; patrol_keywords: string[] | null }>;
  const same = (name: string | null) => Boolean(wanted) && clean(name)?.toLowerCase() === wanted!.toLowerCase();
  const primary = accounts.find((row) => row.is_primary);
  // 沒有主要帳號時，用同名的那個；沒指定名稱而且只有一個時就用它。都沒有才新增。
  const target = primary ?? accounts.find((row) => same(row.account_name)) ?? (!wanted && accounts.length === 1 ? accounts[0] : undefined);
  if (!target && !wanted) return { ok: false, error: '請先填這個品牌的 Threads 帳號' };
  if (primary && wanted && primary.account_name && !same(primary.account_name) && (primary.connected || accounts.some((row) => row.id !== primary.id && same(row.account_name)))) {
    return { ok: false, error: `這個品牌目前使用 @${clean(primary.account_name)}，要換帳號請到「社群帳號」` };
  }
  const count = Math.max(1, Math.min(6, Math.round(input.patrolDailyCount ?? 2) || 2));
  const times = input.patrolTimes ? normalizePatrolTimes(input.patrolTimes, count) : null;
  const keywords = input.patrolKeywords ? input.patrolKeywords.map((k) => k.trim()).filter(Boolean).slice(0, 20) : null;
  const daily = input.replyDailyCap != null ? Math.max(0, Math.min(50, Math.round(input.replyDailyCap) || 0)) : null;
  const hourly = input.replyHourlyCap != null ? Math.max(0, Math.min(999, Math.round(input.replyHourlyCap) || 0)) : null;
  if (input.canPatrol) {
    const brandRows = await sql`SELECT slug FROM brands WHERE id = ${brandId}::uuid`;
    const known = keywords ?? target?.patrol_keywords ?? THREADS_REPLY_KEYWORDS[(brandRows[0] as { slug: string } | undefined)?.slug ?? ''] ?? [];
    if (!known.length) return { ok: false, error: '開啟海巡前，請先填關鍵字' };
    if (!wanted && !target?.account_name) return { ok: false, error: '開啟海巡前，請先填這個品牌的 Threads 帳號' };
  }
  const driver = input.patrolSearchDriver === 'go' || input.patrolSearchDriver === 'agent' ? input.patrolSearchDriver : null;
  const rows = await sql`
    WITH changed AS (
      UPDATE brand_social_accounts SET
        is_primary = true, account_name = coalesce(${wanted}, account_name),
        patrol_daily_count = coalesce(${input.patrolDailyCount != null ? count : null}::int, patrol_daily_count),
        patrol_times = coalesce(${times}::text[], patrol_times), patrol_keywords = coalesce(${keywords}::text[], patrol_keywords),
        reply_daily_cap = coalesce(${daily}::int, reply_daily_cap), reply_hourly_cap = coalesce(${hourly}::int, reply_hourly_cap), updated_at = now()
      WHERE id = ${target?.id ?? null}::uuid
      RETURNING id
    ), added AS (
      INSERT INTO brand_social_accounts (brand_id, platform, account_name, is_primary, patrol_daily_count, patrol_times, patrol_keywords, reply_daily_cap, reply_hourly_cap)
      SELECT ${brandId}::uuid, 'threads', ${wanted}, true, ${count}::int, coalesce(${times}::text[], ARRAY['10:00', '16:00']), ${keywords}::text[],
        coalesce(${daily}::int, (SELECT reply_daily_limit FROM brands WHERE id = ${brandId}::uuid), 3), coalesce(${hourly}::int, 5)
      WHERE ${target?.id ?? null}::uuid IS NULL
      RETURNING id
    )
    UPDATE brands SET
      patrol_enabled = coalesce(${typeof input.canPatrol === 'boolean' ? input.canPatrol : null}::boolean, patrol_enabled),
      patrol_search_driver = coalesce(${driver}, patrol_search_driver), reply_daily_limit = coalesce(${daily}::int, reply_daily_limit), updated_at = now()
    WHERE id = ${brandId}::uuid AND EXISTS (SELECT 1 FROM changed UNION ALL SELECT 1 FROM added)
    RETURNING id
  `;
  return rows.length ? { ok: true } : { ok: false, error: '沒有寫進資料庫，請重新整理後再試' };
}

export async function approveReplyForMuse(env: Env, params: {
  brandId: string; targetId: string; userId?: string | null; replyText?: string; revision?: number;
}): Promise<{ ok: boolean; error?: string }> {
  const sql = getSql(env);
  const text = params.replyText?.trim() || null;
  if (text) {
    const issue = replyTextIssue(text);
    if (issue) return { ok: false, error: issue };
  }
  const cur = await sql`
    SELECT status, reply_text, revision FROM threads_reply_targets
    WHERE id = ${params.targetId}::uuid AND brand_id = ${params.brandId}::uuid LIMIT 1
  `;
  const row = cur[0] as { status: string; reply_text: string | null; revision: number } | undefined;
  if (!row || row.status !== 'pending') return { ok: false, error: '這則目前不能核准' };
  if (params.revision !== undefined && Number(row.revision) !== params.revision) {
    return { ok: false, error: '內容已改過，請重新看過再核准' };
  }
  const textChanged = Boolean(text && text !== (row.reply_text ?? '').trim());
  const lockRevision = params.revision ?? Number(row.revision);
  const rows = await sql`
    UPDATE threads_reply_targets
    SET status = 'approved',
        reply_text = COALESCE(${text}, reply_text),
        revision = CASE WHEN ${textChanged} THEN revision + 1 ELSE revision END,
        approved_revision = CASE WHEN ${textChanged} THEN revision + 1 ELSE revision END,
        reviewed_by_user_id = ${params.userId ?? null}::uuid,
        approved_at = now(),
        patrol_notified_revision = NULL,
        claimed_at = NULL,
        claimed_by_key_id = NULL,
        updated_at = now()
    WHERE id = ${params.targetId}::uuid AND brand_id = ${params.brandId}::uuid
      AND status = 'pending' AND revision = ${lockRevision}
    RETURNING id
  `;
  if (!rows.length) return { ok: false, error: '這則目前不能核准' };
  return { ok: true };
}

export type MuseApprovedReplyRow = {
  id: string;
  target_post_id: string;
  target_permalink: string | null;
  target_username: string | null;
  target_text: string | null;
  reply_text: string | null;
  source_keyword: string;
  updated_at: string;
  status: string;
  approved_at: string | null;
  revision: number;
  approved_revision: number | null;
  patrol_notified_revision: number | null;
  brand_slug: string;
  brand_name: string;
  organization_slug: string | null;
  organization_name: string | null;
  threads_username: string | null;
};

export async function listApprovedMuseReplies(env: Env, brandId: string): Promise<MuseApprovedReplyRow[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT t.id, t.target_post_id, t.target_permalink, t.target_username, t.target_text, t.reply_text,
           t.source_keyword, t.updated_at, t.status, t.approved_at, coalesce(t.revision, 1) AS revision,
           t.approved_revision, t.patrol_notified_revision,
           b.slug AS brand_slug, b.name AS brand_name,
           o.slug AS organization_slug, o.name AS organization_name,
           a.account_name AS threads_username
    FROM threads_reply_targets t
    JOIN brands b ON b.id = t.brand_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    LEFT JOIN brand_social_accounts a ON a.brand_id = b.id AND a.platform = 'threads' AND a.is_primary
    WHERE t.brand_id = ${brandId}::uuid AND t.status IN ('approved', 'sending')
    ORDER BY coalesce(t.approved_at, t.updated_at) ASC
    LIMIT 20
  `;
  return rows as MuseApprovedReplyRow[];
}

export function mapApprovedReplyForAgent(row: MuseApprovedReplyRow) {
  return {
    targetId: row.id,
    postId: row.target_post_id,
    permalink: row.target_permalink,
    username: row.target_username,
    text: row.target_text,
    replyText: row.reply_text,
    keyword: row.source_keyword,
    organization: row.organization_slug,
    organizationName: row.organization_name,
    brandSlug: row.brand_slug,
    brandName: row.brand_name,
    threadsUsername: row.threads_username,
    status: row.status,
    approvedAt: row.approved_at,
    revision: row.revision,
    approvedRevision: row.approved_revision,
    patrolNotifiedRevision: row.patrol_notified_revision,
  };
}

const PATROL_SCAN_INSTRUCTION = `Threads 熱門回覆（海巡專員）：
1. 呼叫 list_patrol_brands，再對這個品牌 get_threads_reply_brief，看關鍵字、品牌口吻、海巡時段與還能發幾則。
2. 到 Threads 搜尋這些關鍵字的公開貼文，挑值得互動的（不要自家帳號、不要太舊）。提交時帶原文發布時間 posted_at。
3. 用 submit_threads_reply_candidates 提交；要回就帶 reply_text。提交後一律等 GO 審核，不要自己 publish。
4. 核准後等 GO 通知。用這個品牌的 Threads 帳號回覆，再 report_threads_reply。
5. 若還沒到發送時間或已達上限，保持已核准，不要重送。`;

/** 海巡 AI 的通知是否接好（跟品牌有沒有開海巡是兩回事） */
export async function brandPatrolBotReady(env: Env, brandId: string): Promise<boolean> {
  const { brandPatrolBot } = await import('./bot-notify');
  return Boolean(await brandPatrolBot(env, brandId));
}

export async function dispatchMuseThreadsScan(
  env: Env,
  params: { brandId: string; brandSlug: string; brandName: string; createdBy?: string | null },
): Promise<{ dispatched: boolean; detail: string }> {
  if (!(await brandPatrolEnabled(env, params.brandId))) {
    return { dispatched: false, detail: `${PATROL_OFF}，請先到海巡設定開啟` };
  }
  if (!(await brandPatrolBotReady(env, params.brandId))) {
    return { dispatched: false, detail: '海巡 AI 的通知還沒接好，請組織管理者到「組織 AI 設定」完成' };
  }
  const sql = getSql(env);
  const active = await sql`
    SELECT id FROM bot_notices
    WHERE brand_id = ${params.brandId}::uuid AND kind = 'patrol'
      AND payload->>'event' = 'patrol_scan'
      AND created_at > now() - interval '10 minutes'
      AND status IN ('pending', 'sent')
    LIMIT 1
  `.catch(() => []);
  if (active.length) {
    return { dispatched: true, detail: '海巡專員剛收到掃描通知，請稍後刷新' };
  }
  const { notifyPatrolScanWork } = await import('./bot-notify');
  const sent = await notifyPatrolScanWork(env, params.brandId, '請海巡專員搜尋公開貼文並提交候選回覆');
  if (!sent) return { dispatched: false, detail: '海巡掃描通知沒有送出，請到「組織 AI 設定」檢查海巡 AI 的通知' };
  return { dispatched: true, detail: '已通知海巡專員去 Threads 搜尋相關貼文，完成後會出現在待審核' };
}

function taipeiParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    day: `${pick('year')}-${pick('month')}-${pick('day')}`,
    minutes: Number(pick('hour')) * 60 + Number(pick('minute')),
  };
}

function slotMinutes(slot: string): number {
  const [h, m] = slot.split(':').map((n) => Number(n));
  return h * 60 + m;
}

export async function dispatchDueMusePatrols(env: Env): Promise<number> {
  await ensureMusePatrolSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT b.id, b.slug, b.name, a.patrol_times, a.patrol_daily_count
    FROM brands b
    LEFT JOIN brand_social_accounts a ON a.brand_id = b.id AND a.platform = 'threads' AND a.is_primary
    LEFT JOIN organization_ai_settings s ON s.organization_id = b.organization_id
    WHERE b.is_active = true AND b.patrol_enabled AND coalesce(b.patrol_search_driver, 'agent') = 'agent'
      AND NOT coalesce(a.paused, false)
      AND NOT (coalesce(s.migration_status, 'legacy') = 'active' AND coalesce(s.production_mode, 'go') = 'go')
  ` as Array<{ id: string; slug: string; name: string; patrol_times: string[] | null; patrol_daily_count: number | null }>;
  const now = taipeiParts();
  let dispatched = 0;
  for (const brand of rows) {
    const count = Math.max(1, Math.min(6, Number(brand.patrol_daily_count ?? 2) || 2));
    const times = normalizePatrolTimes(brand.patrol_times, count);
    const due = times.find((slot) => {
      const start = slotMinutes(slot);
      return now.minutes >= start && now.minutes < start + 30;
    });
    if (!due) continue;
    const existing = await sql`
      SELECT id FROM bot_notices
      WHERE brand_id = ${brand.id}::uuid AND kind = 'patrol'
        AND payload->>'event' = 'patrol_scan'
        AND created_at >= (${now.day}::date + ${due}::time) AT TIME ZONE 'Asia/Taipei'
      LIMIT 1
    `.catch(() => []);
    if (existing.length) continue;
    const result = await dispatchMuseThreadsScan(env, {
      brandId: brand.id, brandSlug: brand.slug, brandName: brand.name,
    });
    if (result.dispatched) dispatched += 1;
  }
  return dispatched;
}
