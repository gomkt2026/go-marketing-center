import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, forbidden, isSuperAdmin, type AuthUser } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { cacheDelete, cacheKeys } from '../../../_shared/cache';
import { json, error, failLoad } from '../../../_shared/response';
import { canManageOrg, canViewOrg } from '../../../_shared/org-access';
import { getOrgAi, listOrgBots, pickDefaultReviewBot, saveOrgBot, type BotKind, type OrgAi, type ProductionMode } from '../../../_shared/org-ai-settings';
import { brandsBefore, cancelSwitch, completeSwitch, openExternalWork, reassignWork, startSwitch, switchChecks, type OpenWork } from '../../../_shared/org-cutover';
import { externalCutoverDigest, listHeldWork, releaseCutoverHolds, ensureCutoverHoldSchema } from '../../../_shared/cutover-holds';
import { createOrgKey, listOrgKeys, revealOrgKey, revokeOrgKey, type OrgKeyRole } from '../../../_shared/mcp-auth';
import { orgAiUsage } from '../../../_shared/ai-budget';
import { lineConfigured, lineQuota, orgLineCount, testLineNotice } from '../../../_shared/line-review';
import { testOrgBot } from '../../../_shared/bot-notify';
import { getPublishConnection } from '../../../_shared/connection-state';
import { WRITE_TOOLS } from '../../../_shared/mcp-tools';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS: BotKind[] = ['produce', 'video', 'review', 'patrol'];
const PLATFORMS = ['facebook', 'instagram', 'threads'];

/** 可以當審核者的人：這個組織的成員，而且有審核權限。集團管理者也能選，選了會自動加入組織。 */
async function reviewers(env: Env, organizationId: string) {
  const rows = await getSql(env)`
    SELECT u.id, u.display_name, u.role::text AS role, m.user_id IS NOT NULL AS member, l.user_id IS NOT NULL AS bound
    FROM users u
    LEFT JOIN organization_members m ON m.user_id = u.id AND m.organization_id = ${organizationId}::uuid
    LEFT JOIN user_line_bindings l ON l.user_id = u.id
    WHERE u.is_active AND u.role IN ('super_admin', 'brand_manager') AND (m.user_id IS NOT NULL OR u.role = 'super_admin')
    ORDER BY member DESC, u.display_name
  `;
  return (rows as Array<{ id: string; display_name: string; role: string; member: boolean; bound: boolean }>)
    .map((row) => ({ id: row.id, name: row.display_name, member: row.member, bound: row.bound }));
}

async function brandReadiness(env: Env, organizationId: string) {
  const rows = await getSql(env)`
    SELECT b.id, b.slug, b.name, b.ai_paused, b.patrol_enabled, b.interview_completed_at IS NOT NULL OR coalesce(v.confidence_score, 0) >= 0.6 AS knowledge
    FROM brands b LEFT JOIN brand_versions v ON v.id = b.current_version_id
    WHERE b.organization_id = ${organizationId}::uuid AND b.is_active ORDER BY b.name
  ` as Array<{ id: string; slug: string; name: string; ai_paused: boolean; patrol_enabled: boolean; knowledge: boolean }>;
  return Promise.all(rows.map(async (row) => {
    const connection = await getPublishConnection(env, row.id).catch(() => null);
    return {
      id: row.id, slug: row.slug, name: row.name, aiPaused: row.ai_paused, patrolEnabled: row.patrol_enabled, knowledgeReady: Boolean(row.knowledge),
      publishReady: Boolean(connection?.ready), publishChannel: connection?.channel ?? null, publishSummary: connection?.summary ?? '暫時讀不到連線狀態',
    };
  }));
}

/** 最近用個人金鑰替這個組織的品牌做過內容的人。製作改用組織連線後，這些金鑰應該撤銷。 */
async function personalKeysInUse(env: Env, organizationId: string, user: AuthUser) {
  const rows = await getSql(env)`
    SELECT k.id, k.name, k.key_prefix, k.user_id, u.display_name, max(c.created_at) AS last_at
    FROM mcp_tool_calls c JOIN mcp_api_keys k ON k.id = c.key_id JOIN users u ON u.id = k.user_id JOIN brands b ON b.slug = c.brand_slug
    WHERE b.organization_id = ${organizationId}::uuid AND k.brand_id IS NULL AND k.organization_id IS NULL AND k.revoked_at IS NULL
      AND c.tool_name = ANY(${[...WRITE_TOOLS]}::text[]) AND c.created_at > now() - interval '60 days'
    GROUP BY 1, 2, 3, 4, 5 ORDER BY 6 DESC LIMIT 20
  `.catch(() => []);
  return (rows as Array<Record<string, unknown>>).map((row) => ({
    id: String(row.id), name: String(row.name), keyPrefix: String(row.key_prefix), owner: String(row.display_name), mine: row.user_id === user.id, lastAt: String(row.last_at),
  }));
}

async function view(env: Env, user: AuthUser, org: OrgAi) {
  const id = org.organizationId;
  const sql = getSql(env);
  const target: ProductionMode = org.targetMode ?? org.mode;
  const [bots, checks, settings, people, keys, usage, lineCount, quota, brands, work, before, personalKeys, oldKeys] = await Promise.all([
    listOrgBots(env, id),
    sql`SELECT bot_id, ping_at, list_at, webhook_at, webhook_ok, webhook_error FROM organization_ai_bot_checks WHERE organization_id = ${id}::uuid`,
    sql`SELECT review_test, switched_at FROM organization_ai_settings WHERE organization_id = ${id}::uuid`,
    reviewers(env, id), listOrgKeys(env, id), orgAiUsage(env, id), orgLineCount(env, id), lineQuota(env),
    brandReadiness(env, id), openExternalWork(env, id), brandsBefore(env, id), personalKeysInUse(env, id, user),
    sql`SELECT count(*)::int AS n FROM mcp_api_keys k JOIN brands b ON b.id = k.brand_id WHERE b.organization_id = ${id}::uuid AND k.revoked_at IS NULL`,
  ]);
  const state = new Map((checks as Array<Record<string, unknown>>).map((row) => [String(row.bot_id), row]));
  const row = settings[0] as { review_test: Record<string, unknown> | null; switched_at: string | null } | undefined;
  const pending = org.status !== 'active' || (org.targetMode !== null && org.targetMode !== org.mode);
  const holdSchema = await ensureCutoverHoldSchema(env);
  const cutover = holdSchema && target === 'external' && pending ? await externalCutoverDigest(env, id) : null;
  const heldWork = holdSchema ? await listHeldWork(env, id) : [];
  const pendingReviewRows = holdSchema
    ? await sql`
      SELECT count(*)::int AS n FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id
      WHERE b.organization_id = ${id}::uuid AND p.status = 'pending'
    `
    : [];
  const pendingReview = holdSchema
    ? Number((pendingReviewRows[0] as { n: number } | undefined)?.n ?? 0)
    : 0;
  return {
    canManage: true as const,
    organization: { id, slug: org.organizationSlug, name: org.organizationName },
    status: org.status, mode: org.mode, targetMode: org.targetMode, switchedAt: row?.switched_at ?? null,
    settings: {
      reviewChannel: org.savedReviewChannel, reviewUserId: org.reviewUserId, reviewLineEnabled: org.reviewLineEnabled,
      paused: org.paused, canDraft: org.canDraft, platforms: org.platforms, weeklySuggestions: org.weeklySuggestions, autoProduceWeekly: org.autoProduceWeekly,
      notifyPublishSuccess: org.notifyPublishSuccess, monthlyBudgetTwd: org.monthlyBudgetTwd,
      botIds: { produce: org.bots.produce?.id ?? null, video: org.bots.video?.id ?? null, review: org.bots.review?.id ?? null, patrol: org.bots.patrol?.id ?? null },
    },
    bots: bots.map((bot) => {
      const check = state.get(bot.id);
      return {
        ...bot, pingAt: check?.ping_at ?? null, listAt: check?.list_at ?? null,
        testAt: check?.webhook_at ?? null, testOk: check?.webhook_ok ?? null, testError: check?.webhook_error ?? null,
      };
    }),
    reviewers: people, reviewTest: row?.review_test ?? null, me: user.id,
    line: { configured: lineConfigured(env), sentThisMonth: lineCount, quota },
    keys, usage, brands, work,
    // 還沒完成切換時才需要的東西
    switching: pending ? {
      target, before,
      checks: await switchChecks(env, org, target, target === 'external' ? [] : work),
      oldBrandKeys: Number((oldKeys[0] as { n: number }).n), personalKeys,
      cutoverDigest: cutover?.digest ?? null,
      cutoverPreview: cutover?.preview ?? [],
    } : null,
    heldWork, pendingReviewCount: pendingReview, personalKeys,
    /** 日常狀態還缺什麼。沒設定不算錯誤，只是列出來 */
    todo: org.status === 'active' ? (await switchChecks(env, org, org.mode, [])).filter((check) => !check.done) : [],
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const id = context.params.id as string;
  if (!UUID.test(id)) return error('找不到這個組織', 404);
  try {
    // 只管理單一品牌的人也能看自己品牌所屬組織的唯讀摘要
    if (!(await canViewOrg(context.env, auth, id))) {
      const own = await getSql(context.env)`SELECT 1 FROM brands WHERE organization_id = ${id}::uuid AND is_active AND id = ANY(${auth.brandIds}::uuid[]) LIMIT 1`;
      if (!own.length) return forbidden();
    }
    const org = await getOrgAi(context.env, id);
    if (!org) return error('找不到這個組織', 404);
    if (await canManageOrg(context.env, auth, id)) return json(await view(context.env, auth, org));
    return json({
      canManage: false, organization: { id, slug: org.organizationSlug, name: org.organizationName }, status: org.status, mode: org.mode,
      reviewChannel: org.reviewChannel, paused: org.paused,
      makers: { post: org.mode === 'go' ? 'Go' : org.bots.produce?.name ?? null, video: org.mode === 'go' ? null : (org.bots.video ?? org.bots.produce)?.name ?? null },
    });
  } catch (e) {
    return failLoad('org-ai', e);
  }
};

interface Body {
  action?: string;
  settings?: {
    reviewChannel?: string; reviewUserId?: string | null; reviewLineEnabled?: boolean; paused?: boolean; canDraft?: boolean; platforms?: string[];
    weeklySuggestions?: boolean; autoProduceWeekly?: boolean; notifyPublishSuccess?: boolean; monthlyBudgetTwd?: number | null;
    botIds?: Partial<Record<BotKind, string | null>>; targetMode?: ProductionMode | null;
  };
  bot?: { kind?: BotKind; id?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string };
  key?: { role?: OrgKeyRole; name?: string; replace?: boolean; id?: string };
  target?: ProductionMode; unfinished?: 'keep' | 'reassign';
  work?: { kind?: OpenWork['kind']; id?: string; to?: string };
}

async function saveSettings(env: Env, user: AuthUser, org: OrgAi, patch: NonNullable<Body['settings']>): Promise<string | null> {
  const sql = getSql(env);
  const id = org.organizationId;
  const reviewUserId = patch.reviewUserId === undefined ? org.reviewUserId : patch.reviewUserId || null;
  const changedReviewer = reviewUserId !== org.reviewUserId;
  if (changedReviewer && reviewUserId) {
    const person = UUID.test(reviewUserId) ? (await reviewers(env, id)).find((row) => row.id === reviewUserId) : null;
    if (!person) return '審核者要是這個組織的成員，而且有審核權限';
    if (!person.member) {
      if (!isSuperAdmin(user)) return '請集團管理者先把這位審核者加入組織';
      await sql`
        INSERT INTO organization_members (organization_id, user_id, role) VALUES (${id}::uuid, ${reviewUserId}::uuid, 'super_admin'::user_role)
        ON CONFLICT (organization_id, user_id) DO NOTHING
      `;
    }
  }
  const targetMode = patch.targetMode === undefined ? org.targetMode : patch.targetMode;
  if (targetMode !== null && targetMode !== 'go' && targetMode !== 'external') return '製作方式不正確';
  if (org.status === 'switching' && patch.targetMode !== undefined && patch.targetMode !== org.targetMode) return '切換中不能改製作方式，請先取消切換';

  let channel = patch.reviewChannel === 'line' || patch.reviewChannel === 'review_bot' ? patch.reviewChannel : org.savedReviewChannel;
  const botIds = Object.fromEntries(KINDS.map((kind) => [kind, patch.botIds?.[kind] === undefined ? org.bots[kind]?.id ?? null : patch.botIds[kind] || null])) as Record<BotKind, string | null>;

  const effectiveTarget =
    targetMode ?? org.targetMode ?? (org.status === 'active' ? org.mode : org.status === 'switching' ? org.targetMode : null);
  const externalPlan = effectiveTarget === 'external';
  if (patch.targetMode === 'external') {
    channel = 'review_bot';
    if (!botIds.review) {
      const picked = await pickDefaultReviewBot(env, id);
      if (picked) botIds.review = picked;
    }
  }
  if (patch.targetMode === 'go') channel = 'line';
  if (externalPlan && channel === 'line') return '外部 AI 版用組織的審核 bot。若這個品牌要另外用 LINE，請到品牌頁下方設定';
  if (externalPlan && patch.reviewChannel === 'line') return '外部 AI 版用組織的審核 bot。若這個品牌要另外用 LINE，請到品牌頁下方設定';

  const mine = await listOrgBots(env, id);
  for (const kind of KINDS) {
    const picked = botIds[kind];
    if (picked && !mine.some((bot) => bot.id === picked && bot.kind === kind)) return '選到的 AI 不屬於這個組織';
  }
  if (org.status === 'active' && org.mode === 'go' && patch.reviewChannel === 'review_bot' && patch.targetMode !== 'external') return '簡易版用 LINE 審核。要用審核 bot 請改用外部 AI 版';
  if (org.status === 'active' && org.mode === 'external') {
    if (!botIds.produce) return '外部 AI 版一定要有產稿 AI。要由 Go 製作請改用簡易版';
    if (!botIds.review) return '請先選審核 bot';
  }
  // 改成 LINE 審核前要先接好，避免稿件送不到任何人
  if (org.status === 'active' && channel === 'line' && org.reviewChannel !== 'line') {
    const rows = await sql`SELECT 1 FROM user_line_bindings WHERE user_id = ${reviewUserId}::uuid`;
    if (!rows.length) return '請先選好 LINE 審核者並完成綁定，再改成 LINE 審核';
  }
  const budget = patch.monthlyBudgetTwd === undefined ? org.monthlyBudgetTwd : patch.monthlyBudgetTwd;
  if (budget !== null && !(Number.isFinite(budget) && budget >= 0 && budget <= 1_000_000)) return '每月費用上限請填 0 到 1,000,000 元，不限制就留空';
  if ((patch.autoProduceWeekly ?? org.autoProduceWeekly) && budget === null) {
    return patch.autoProduceWeekly ? '開啟自動製作前，請先填每月費用上限' : '自動製作開著時一定要有上限。要取消上限，請先改成「我先確認主題」';
  }
  const platforms = patch.platforms === undefined ? org.platforms : PLATFORMS.filter((p) => patch.platforms!.includes(p));
  if (!platforms.length) return '至少要選一個平台';
  const rows = await sql`
    UPDATE organization_ai_settings SET
      review_channel = ${channel}, review_user_id = ${reviewUserId}::uuid, review_test = CASE WHEN ${changedReviewer}::boolean THEN NULL ELSE review_test END,
      review_line_enabled = ${patch.reviewLineEnabled ?? (changedReviewer ? true : org.reviewLineEnabled)},
      paused = ${patch.paused ?? org.paused}, can_draft = ${patch.canDraft ?? org.canDraft}, platforms = ${platforms}::text[],
      weekly_suggestions_enabled = ${patch.weeklySuggestions ?? org.weeklySuggestions}, auto_produce_weekly = ${patch.autoProduceWeekly ?? org.autoProduceWeekly},
      notify_publish_success = ${patch.notifyPublishSuccess ?? org.notifyPublishSuccess}, monthly_ai_budget_twd = ${budget === null ? null : Math.round(budget)}::int,
      produce_bot_id = ${botIds.produce}::uuid, video_bot_id = ${botIds.video}::uuid, review_bot_id = ${botIds.review}::uuid, patrol_bot_id = ${botIds.patrol}::uuid,
      target_mode = ${targetMode}, updated_at = now(), updated_by = ${user.id}::uuid
    WHERE organization_id = ${id}::uuid RETURNING organization_id
  `;
  return rows.length ? null : '設定沒有存進去，請重新整理後再試';
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const env = context.env;
  const auth = await requireAuth(context.request, env);
  if (auth instanceof Response) return auth;
  const id = context.params.id as string;
  if (!UUID.test(id)) return error('找不到這個組織', 404);
  if (!(await canManageOrg(env, auth, id))) return forbidden('只有組織管理者可以修改組織 AI 設定');
  const body = await context.request.json().catch(() => ({})) as Body;
  const org = await getOrgAi(env, id);
  if (!org) return error('找不到這個組織', 404);
  const sql = getSql(env);
  const done = async (note?: string | null, extra: Record<string, unknown> = {}) => json({ ...await view(env, auth, (await getOrgAi(env, id))!), note: note ?? null, ...extra });
  try {
    switch (body.action) {
      case 'save': {
        const problem = await saveSettings(env, auth, org, body.settings ?? {});
        if (problem) return error(problem, 400);
        if (org.paused && body.settings?.paused === false) {
          await sql`UPDATE bot_notices n SET next_retry_at = now() FROM brands b WHERE b.id = n.brand_id AND b.organization_id = ${id}::uuid AND n.status = 'pending'`;
        }
        return done('已儲存');
      }
      case 'save_bot': {
        const kind = body.bot?.kind;
        if (!kind || !KINDS.includes(kind)) return error('不知道要設定哪一種 AI', 400);
        const saved = await saveOrgBot(env, id, { ...body.bot, kind });
        if (!saved.ok) return error(saved.error, 400);
        const problem = await saveSettings(env, auth, org, { botIds: { [kind]: saved.id } });
        return problem ? error(problem, 400) : done('已儲存，請按「傳送測試通知」確認收得到');
      }
      case 'test_bot': {
        if (!body.bot?.kind || !KINDS.includes(body.bot.kind) || !UUID.test(body.bot.id ?? '')) return error('請先選一個 AI', 400);
        const sent = await testOrgBot(env, { id, slug: org.organizationSlug, name: org.organizationName }, body.bot.kind, body.bot.id!);
        return sent.ok ? done('測試通知已送出') : error(`測試失敗：${sent.error}`, 502);
      }
      case 'test_line': {
        if (!org.reviewUserId) return error('請先選一位 LINE 審核者', 400);
        const sent = await testLineNotice(env, org.reviewUserId, `${org.organizationName}｜組織審核通知`);
        await sql`
          UPDATE organization_ai_settings SET review_test = ${JSON.stringify({ userId: org.reviewUserId, ok: sent.ok, error: sent.error ?? null, at: new Date().toISOString() })}::jsonb
          WHERE organization_id = ${id}::uuid
        `;
        return sent.ok ? done('測試通知已送出，請到 LINE 查看') : error(sent.error ?? '測試失敗', 502);
      }
      case 'create_key': {
        const role = body.key?.role;
        if (role !== 'produce' && role !== 'review' && role !== 'patrol') return error('不知道要建立哪一種連線', 400);
        const label = { produce: '共用製作連線', review: '審核連線', patrol: '海巡連線' }[role];
        const made = await createOrgKey(env, auth.id, id, role, `${org.organizationName}｜${label}`, body.key?.replace === true);
        return made.ok ? done(null, { token: made.token, tokenRole: role }) : error(made.error, 409);
      }
      case 'reveal_key': {
        if (!UUID.test(body.key?.id ?? '')) return error('找不到這把金鑰', 404);
        const revealed = await revealOrgKey(env, id, body.key!.id!);
        return revealed.ok ? done(null, { token: revealed.token, tokenRole: revealed.role }) : error(revealed.error, 409);
      }
      case 'revoke_key': {
        if (!UUID.test(body.key?.id ?? '')) return error('找不到這把金鑰', 404);
        return await revokeOrgKey(env, id, body.key!.id!) ? done('金鑰已撤銷，立即失效') : error('找不到這把金鑰，或已經撤銷', 404);
      }
      case 'start_switch': case 'complete_switch': {
        const target = body.target;
        if (target !== 'go' && target !== 'external') return error('請先選製作方式', 400);
        const result = body.action === 'start_switch' ? await startSwitch(env, id, target, auth.id)
          : await completeSwitch(env, id, target, auth.id, body.unfinished === 'reassign' ? 'reassign' : 'keep', body.cutoverDigest ?? null);
        if (result.ok) await cacheDelete(env, cacheKeys.brandsAll);
        return result.ok ? done(result.note ?? (body.action === 'start_switch' ? '已暫停派出新工作。已領取的工作可以繼續完成' : '切換完成，新工作會照組織設定派出')) : error(result.error, 409);
      }
      case 'cancel_switch': {
        const result = await cancelSwitch(env, id, auth.id);
        return result.ok ? done('已取消切換，恢復原本的運作') : error(result.error, 409);
      }
      case 'release_holds': {
        const ids = Array.isArray(body.holdIds) ? body.holdIds.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : [];
        const result = await releaseCutoverHolds(env, id, auth.id, ids);
        if (result.ok) await cacheDelete(env, cacheKeys.brandsAll);
        return result.ok
          ? done(result.skipped.length ? `已開始 ${result.started} 件。${result.skipped[0]}` : `已開始 ${result.started} 件製作`)
          : error(result.error, 409);
      }
      case 'reassign': {
        const { kind, id: workId, to } = body.work ?? {};
        if (!kind || !['plan', 'draft', 'task'].includes(kind) || !UUID.test(workId ?? '') || !(to === 'go' || UUID.test(to ?? ''))) return error('請選擇要改派給誰', 400);
        const result = await reassignWork(env, id, { kind, id: workId!, to: to!, userId: auth.id });
        return result.ok ? done('已改派。原本的 AI 不能再交這件工作') : error(result.error, 409);
      }
      default: return error('不支援的操作', 400);
    }
  } catch (e) {
    console.error('[org-ai]', e);
    return error('處理失敗，設定沒有變更，請稍後再試', 500);
  }
};
