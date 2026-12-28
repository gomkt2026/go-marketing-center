import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { canManageOrg } from '../../../_shared/org-access';
import { getBrandBySlug } from '../../../_shared/queries';
import { logActivity } from '../../../_shared/activity';
import { json, error } from '../../../_shared/response';
import { submitPostForReview } from '../../../_shared/post-submit';
import { writePlanCopy } from '../../../_shared/plan-produce';
import { readWeekStart, runWeeklyPlan, weekStartOf } from '../../../_shared/weekly-plan';
import {
  adoptPlanItems, createPlanItem, getPlanItem, notifyAssigned, PLAN_MODES, readFormat, readPlatforms, reassignPlanItem, releasePlanItem, removePlanItem,
  settlePlanItem, startPlanItem, updatePlanItem, type PlanFailure, type PlanInput, type PlanMode,
} from '../../../_shared/plan-items';

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const failed = (result: PlanFailure) => json({ error: result.error, conflict: result.conflict ?? null }, 409);

function readInput(body: Record<string, unknown>): PlanInput {
  return {
    title: text(body.title), at: text(body.at), note: text(body.note),
    platforms: body.platforms === undefined ? undefined : readPlatforms(body.platforms),
    format: body.format === undefined ? undefined : readFormat(body.format) ?? undefined,
  };
}

// 品牌行程：產生建議、新增、修改、刪除、採用、用現有素材做一篇。
// 這裡做出來的內容最多只會到「待審」，不會排程也不會發布。
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { env } = context;
  const auth = await requireAuth(context.request, env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能修改行程', 403);
  const brand = await getBrandBySlug(env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const body = await context.request.json().catch(() => ({})) as Record<string, unknown>;
  const actor = `user:${auth.id}`;
  const id = text(body.id) ?? '';
  const note = (action: string, afterState: Record<string, unknown>, entityId?: string) => logActivity(env, {
    brandId: brand.id, actorType: 'user', actorUserId: auth.id, action, entityType: 'schedule', entityId, afterState,
  }).catch((e) => console.error('[plan] 紀錄沒有寫入', e));

  try {
    switch (body.action) {
      case 'generate': {
        const weekKey = readWeekStart(body.weekStart);
        if (!weekKey) return error('只能產生下一週到四週後的建議', 400);
        return json(await runWeeklyPlan(env, brand, weekKey, { userId: auth.id }));
      }
      case 'fill': {
        const weekKey = readWeekStart(body.weekStart) ?? weekStartOf(Date.now());
        return json(await runWeeklyPlan(env, brand, weekKey, { userId: auth.id }, { fill: true }));
      }
      case 'save_limits': {
        const weekly = Math.round(Number(body.weeklyPlanCount));
        const daily = Math.round(Number(body.dailyPostCap));
        const replies = Math.round(Number(body.replyDailyLimit));
        if (!(weekly >= 1 && weekly <= 35)) return error('每週建議篇數要在 1 到 35 之間', 400);
        if (!(daily >= 1 && daily <= 5)) return error('每天最多 5 篇', 400);
        if (!(replies >= 0 && replies <= 50)) return error('每天海巡回覆要在 0 到 50 之間', 400);
        await getSql(env)`
          UPDATE brands SET weekly_plan_count = ${weekly}, daily_post_cap = ${daily}, reply_daily_limit = ${replies}, updated_at = now()
          WHERE id = ${brand.id}::uuid
        `;
        await note('plan.limits_saved', { weekly, daily, replies });
        return json({ ok: true, weeklyPlanCount: weekly, dailyPostCap: daily, replyDailyLimit: replies });
      }
      case 'create': {
        const result = await createPlanItem(env, brand.id, { ...readInput(body), origin: 'manual', actor, force: body.force === true });
        if (!result.ok) return failed(result);
        await note('plan.item_created', { title: result.item.title }, result.item.id);
        return json({ ok: true, id: result.item.id });
      }
      case 'update': {
        const result = await updatePlanItem(env, brand.id, id, { ...readInput(body), force: body.force === true });
        if (!result.ok) return failed(result);
        await note('plan.item_updated', { title: result.item.title, at: result.item.scheduledAt }, id);
        return json({ ok: true, id });
      }
      case 'remove': {
        if (!(await removePlanItem(env, brand.id, id, actor))) return error('這篇已經交稿或刪除，請重新整理', 409);
        await note('plan.item_removed', {}, id);
        return json({ ok: true });
      }
      case 'adopt': {
        // 已轉換的組織由組織設定決定，前端不用帶 mode
        const mode = PLAN_MODES.includes(body.mode as PlanMode) ? body.mode as PlanMode : undefined;
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : undefined;
        const from = text(body.from);
        const to = text(body.to);
        if (!ids && !(from && to && Date.parse(from) < Date.parse(to))) return error('請指定要採用哪幾篇或哪一週', 400);
        const result = await adoptPlanItems(env, brand.id, { mode, ids, from, to });
        if (result.adopted.length) await note('plan.adopted', { mode: result.mode, count: result.adopted.length });
        if (result.mode === 'external') await notifyAssigned(env, brand.id, result.adopted, mode ? 'assigned' : `assigned:${Date.now()}`);
        return json(result);
      }
      case 'take_back': {
        const item = await getPlanItem(env, brand.id, id);
        const by = item?.plan.claimedBy;
        if (!by || by === 'go' || !(await releasePlanItem(env, brand.id, id, by))) return error('這篇現在不能收回，請重新整理', 409);
        await note('plan.item_updated', { takenBackFrom: by }, id);
        return json({ ok: true });
      }
      case 'reassign': {
        const org = brand.organizationId ? await canManageOrg(env, auth, brand.organizationId) : false;
        if (!org) return error('只有組織管理者可以改派', 403);
        const to = body.to === 'go' ? { mode: 'go' as const } : text(body.to) && /^[0-9a-f-]{36}$/i.test(text(body.to) as string)
          ? { mode: 'external' as const, botId: text(body.to) as string } : null;
        if (!to) return error('請選要改派給誰', 400);
        const result = await reassignPlanItem(env, brand.id, id, to);
        if (!result.ok) return failed(result);
        await note('plan.item_updated', { reassignedTo: result.item.assigneeName ?? 'go' }, id);
        return json({ ok: true, id });
      }
      case 'write_copy': {
        const topic = (text(body.title) ?? '').trim();
        if (!topic) return error('請先填主題', 400);
        const platform = readPlatforms(body.platforms)[0] ?? 'threads';
        return json(await writePlanCopy(env, brand.id, { topic, note: text(body.note), platform, media: text(body.mediaNames) }));
      }
      case 'compose': {
        // 使用現有素材：沒有行程就先放一篇，做不成再還原，不留半成品
        const input = readInput(body);
        const before = id ? await getPlanItem(env, brand.id, id) : null;
        if (id && !before) return error('找不到這篇行程，請重新整理', 404);
        let itemId = id;
        if (!before) {
          const made = await createPlanItem(env, brand.id, { ...input, origin: 'manual', actor, force: body.force === true });
          if (!made.ok) return failed(made);
          itemId = made.item.id;
        } else if (!before.scheduledAt || Date.parse(before.scheduledAt) < Date.now()) {
          return error('時間已過，請先改時間', 409);
        }
        const undo = async () => {
          if (before) await settlePlanItem(env, itemId, actor, { stage: before.plan.stage, mode: before.plan.mode ?? null, error: before.plan.error ?? null }, { id: before.assigneeId, name: before.assigneeName });
          else await getSql(env)`DELETE FROM pending_confirmations WHERE id = ${itemId}::uuid AND status = 'revise'`;
        };
        const item = await startPlanItem(env, brand.id, itemId, actor, 'existing');
        if (!item) return error('這篇正在製作或已經交稿，請重新整理', 409);
        let result: Awaited<ReturnType<typeof submitPostForReview>>;
        try {
          result = await submitPostForReview(env, {
            brand, agent: actor, planItem: item,
            args: {
              title: item.title, body: body.body, hashtags: body.hashtags, video_kind: body.videoKind || undefined,
              // 退回後修改時，沿用這篇原本的圖片或影片；不是這篇原有的網址不收
              media: (Array.isArray(body.assetIds) ? body.assetIds : []).map((ref) => {
                const kept = before?.media.find((m) => `kept:${m.url}` === ref);
                return kept ? { url: kept.url, kind: kept.kind === 'video' ? 'video' : 'image' } : { asset_id: ref };
              }),
            },
          });
        } catch (e) {
          await undo();
          throw e;
        }
        if (!result.ok) {
          await undo();
          return error(String(result.payload.error), 400);
        }
        await note('plan.submitted', { title: item.title, mode: 'existing' }, itemId);
        return json({ ok: true, id: itemId, notes: result.payload.notes });
      }
      default:
        return error('不支援的操作', 400);
    }
  } catch (e) {
    console.error('[plan]', e);
    const message = e instanceof Error ? e.message : '';
    // 中文訊息是我們自己擋下來的（例如組織暫停、費用用完），不是系統錯誤
    return /[\u4e00-\u9fff]/.test(message) ? error(message.slice(0, 200), 409) : error('這次沒有成功，請再試一次', 500);
  }
};
