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
  instructions: string[];
}

export async function getMuseReplyConnector(env: Env, brandId: string): Promise<{
  id: string; mcpKeyId: string | null;
} | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, mcp_key_id FROM brand_agent_connectors
    WHERE brand_id = ${brandId}::uuid AND agent = 'muse' AND enabled AND NOT paused AND can_reply
    LIMIT 1
  `;
  const row = rows[0] as { id: string; mcp_key_id: string | null } | undefined;
  return row ? { id: row.id, mcpKeyId: row.mcp_key_id } : null;
}

export async function buildMuseReplyBrief(env: Env, brandId: string, brandSlug: string, brandName: string): Promise<MuseReplyBrief> {
  const sql = getSql(env);
  const accRows = await sql`
    SELECT account_name, auto_reply, reply_daily_cap, reply_hourly_cap
    FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform = 'threads' AND is_primary
    LIMIT 1
  `;
  const acc = accRows[0] as {
    account_name: string | null; auto_reply: boolean;
    reply_daily_cap: number | null; reply_hourly_cap: number | null;
  } | undefined;
  const quota = await getReplyQuotaState(env, brandId);
  const dailyCap = clampReplyDailyCap(acc?.reply_daily_cap);
  const hourlyCap = clampReplyHourlyCap(acc?.reply_hourly_cap);
  const keywords = THREADS_REPLY_KEYWORDS[brandSlug] ?? [brandName];
  const guide = getThreadsReplyGuide(brandSlug);
  const slotsRemaining24h = Math.max(0, dailyCap - quota.replied24h);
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
    autoReply: !!acc?.auto_reply,
    instructions: [
      '用你在 Threads 上的能力搜尋關鍵字相關的公開貼文（GO 官方 keyword_search 沒過審時由你代勞）。',
      '不要回覆 @' + (acc?.account_name ?? '自家帳號') + ' 自己的文、不要回超過 7 天的舊文。',
      '覺得值得互動就 decision=reply 並寫 reply_text（30–90 字、品牌口吻）；不值得就 decision=skip。',
      `近 24 小時最多再發 ${slotsRemaining24h} 則（上限 ${dailyCap}），超過就只 submit 成 pending 不要 publish。`,
      '回覆不可有連結、優惠、私訊我、系統測試句。',
      'submit 完若要立刻發出且品牌已開自動回覆，再呼叫 publish_threads_reply（每次一則）。',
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
          brand_id, target_post_id, target_permalink, target_username, target_text,
          source_keyword, relevance_score, relevance_reason, reply_text, status
        ) VALUES (
          ${brandId}::uuid, ${postId}, ${c.permalink ?? null}, ${c.username ?? null},
          ${c.text?.slice(0, 2000) ?? null}, ${keyword}, ${relevanceScore}, ${c.reason?.slice(0, 500) ?? null},
          ${replyText}, 'pending'
        )
        ON CONFLICT (brand_id, target_post_id) DO UPDATE SET
          reply_text = EXCLUDED.reply_text,
          relevance_score = COALESCE(EXCLUDED.relevance_score, threads_reply_targets.relevance_score),
          relevance_reason = COALESCE(EXCLUDED.relevance_reason, threads_reply_targets.relevance_reason),
          updated_at = now()
        WHERE threads_reply_targets.status IN ('pending', 'failed', 'skipped')
        RETURNING id, status
      `;
      if (rows.length) {
        inserted += 1;
        pending += 1;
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

  const result = await publishReplyTarget(env, { targetId, account });
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, permalink: result.replyPermalink ?? null };
}

const MUSE_SCAN_INSTRUCTION = `Threads 熱門回覆（Muse 海巡）：
1. 呼叫 get_threads_reply_brief 看關鍵字、品牌口吻、24h 還能發幾則。
2. 到 Threads 搜尋這些關鍵字的公開貼文，挑值得互動的（不要自家帳號、不要太舊）。
3. 用 submit_threads_reply_candidates 提交；要回就帶 reply_text。
4. 若 brief 寫 autoReply=true 且還有額度，對要發的候選再呼叫 publish_threads_reply（一則一則）。
5. 完成後 report_progress status=done。`;

export async function dispatchMuseThreadsScan(
  env: Env,
  params: { brandId: string; brandSlug: string; brandName: string; createdBy?: string | null },
): Promise<{ dispatched: boolean; detail: string }> {
  const muse = await getMuseReplyConnector(env, params.brandId);
  if (!muse) {
    return { dispatched: false, detail: '這個品牌還沒接 Muse，或 Muse 未開啟回覆權限' };
  }
  if (!muse.mcpKeyId) {
    return { dispatched: false, detail: '請到品牌設定中心替 Muse 產生金鑰' };
  }
  const sql = getSql(env);
  const active = await sql`
    SELECT id FROM agent_tasks
    WHERE brand_id = ${params.brandId}::uuid AND agent = 'muse'
      AND kind = 'reply' AND status IN ('queued', 'claimed', 'in_progress')
      AND instruction LIKE '%Threads 熱門回覆%'
    LIMIT 1
  `;
  if (active.length) {
    return { dispatched: true, detail: 'Muse 已在海巡中，請稍後刷新' };
  }
  const creator = params.createdBy && /^[0-9a-f-]{36}$/i.test(params.createdBy) ? params.createdBy : null;
  await sql`
    INSERT INTO agent_tasks (brand_id, connector_id, agent, kind, title, instruction, created_by)
    VALUES (${params.brandId}::uuid, ${muse.id}::uuid, 'muse', 'reply', 'Threads 海巡回覆',
            ${MUSE_SCAN_INSTRUCTION}, ${creator}::uuid)
  `;
  return { dispatched: true, detail: '已請 Muse 去 Threads 搜尋相關貼文，完成後會出現在待審核' };
}
