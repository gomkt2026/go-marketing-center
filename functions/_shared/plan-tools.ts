import type { Env } from './env';
import {
  claimPlanItem, CLAIM_TTL_HOURS, createPlanItem, FORMAT_LABEL, listPlanEntries, PLAN_FORMATS, readFormat, readPlatforms,
  releasePlanItem, type PlanEntry,
} from './plan-items';
import { listPublishEntries } from './publish-log';
import { cacheDelete, cacheKeys } from './cache';
import { getSql } from './db';

// 外部 AI 讀寫行程的工具。個人金鑰和品牌金鑰共用，差別只在要不要指定品牌。

const ID = { schedule_item_id: { type: 'string', description: 'get_schedule 給的 id' } };

const TOOLS = [
  {
    name: 'get_schedule',
    description: '讀這個品牌的統一行程：建議、等產出、製作中、待審、已排程和已發布都在同一份。加建議或排時間之前先讀，避免重複和撞期。canClaim=true 的是使用者已採用、等外部 AI 產內容的工作。',
    properties: {
      from: { type: 'string', description: '開始的 ISO 時間，沒填就是現在' },
      to: { type: 'string', description: '結束的 ISO 時間，沒填就是 14 天後，最長 60 天' },
      only_claimable: { type: 'boolean', description: '只看可以領取的工作' },
    },
    required: [] as string[],
  },
  {
    name: 'suggest_schedule_item',
    description: '在行程上新增一篇建議。只是建議，不會產內容也不會發布，要等使用者採用。同一個平台要隔 2 小時以上，主題不能和已有的重複；撞期時會回最近的空檔。',
    properties: {
      scheduled_at: { type: 'string', description: '建議發布的 ISO 時間，例如 2027-01-05T20:00:00+08:00' },
      platforms: { type: 'array', items: { type: 'string', enum: ['facebook', 'instagram', 'threads'] } },
      topic: { type: 'string', description: '主題，120 字內' },
      format: { type: 'string', enum: PLAN_FORMATS, description: 'text 文字、image 圖卡、carousel 多圖、video 短影音。Instagram 不能只有文字。' },
      reason: { type: 'string', description: '為什麼建議這篇，給使用者看' },
      hook: { type: 'string', description: '第一句' },
      cta: { type: 'string', description: '行動呼籲' },
      client_key: { type: 'string', description: '自己取的固定編號，重送時不會變成兩篇' },
    },
    required: ['scheduled_at', 'platforms', 'topic', 'format', 'reason'],
  },
  {
    name: 'claim_schedule_item',
    description: `領取行程上的一篇工作，領到後別的 AI 就不能領。${CLAIM_TTL_HOURS} 小時內做好，用 submit_pending_post 帶 schedule_item_id 交稿；做不了就用 release_schedule_item 還回去。只能領取交給你的工作。`,
    properties: ID,
    required: ['schedule_item_id'],
  },
  {
    name: 'release_schedule_item',
    description: '把領到但做不了的工作還回行程，讓別人領。',
    properties: ID,
    required: ['schedule_item_id'],
  },
];

export const PLAN_TOOL_NAMES = new Set(TOOLS.map((tool) => tool.name));
export const PLAN_WRITE_TOOLS = TOOLS.map((tool) => tool.name).filter((name) => name !== 'get_schedule');

const build = (brand: boolean) => TOOLS.map(({ name, description, properties, required }) => ({
  name,
  description,
  inputSchema: {
    type: 'object',
    properties: { ...(brand ? { brand: { type: 'string', description: '品牌 slug，例如 fixercowork' } } : {}), ...properties },
    required: [...(brand ? ['brand'] : []), ...required],
    additionalProperties: false,
  },
}));

export const PLAN_TOOLS = build(false);
export const PLAN_TOOLS_WITH_BRAND = build(true);

const STAGE: Record<PlanEntry['stage'], string> = {
  suggested: '建議，等使用者採用', assigned: '已採用，等產出', working: '製作中', failed: '產出失敗',
  review: '待審', revise: '退回修改', expired: '過期沒審',
};

function toolItem(entry: PlanEntry, assigneeId: string | null) {
  const stale = entry.stage === 'working' && entry.claimedAt !== null && Date.parse(entry.claimedAt) < Date.now() - CLAIM_TTL_HOURS * 3600_000;
  const full = {
    id: entry.id, status: entry.stage, statusText: STAGE[entry.stage], scheduledAt: entry.at, platforms: entry.platforms, topic: entry.title,
    format: entry.format, formatText: entry.format ? FORMAT_LABEL[entry.format] : null,
    canClaim: entry.source === 'plan' && entry.mode === 'external' && (entry.stage === 'assigned' || stale) && (!assigneeId || entry.assigneeId === assigneeId),
    // 換了連線也能接著做，不用重新領取給別人
    inProgress: assigneeId && entry.stage === 'working' && entry.assigneeId === assigneeId ? true : null,
    assigneeId: entry.assigneeId, assigneeName: entry.assigneeName,
    reason: entry.reason, hook: entry.hook, cta: entry.cta, note: entry.note,
    feedback: entry.feedback, previousBody: entry.body?.slice(0, 400) ?? null,
    revision: entry.revision,
  };
  // 空的欄位不回，回應太長會被截斷
  return Object.fromEntries(Object.entries(full).filter(([, value]) => value !== null)) as Pick<typeof full, 'canClaim'> & Partial<typeof full>;
}

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

export async function callPlanTool(
  env: Env,
  brand: { id: string; slug: string },
  agent: string,
  name: string,
  args: Record<string, unknown>,
  /** 用組織共用連線時，負責的 AI */
  assigneeId: string | null = null,
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const fail = (error: string, extra: Record<string, unknown> = {}) => ({ ok: false, payload: { error, ...extra } });
  const id = str(args.schedule_item_id, 40);

  if (name === 'get_schedule') {
    const from = str(args.from, 40) ? Date.parse(str(args.from, 40)) : Date.now();
    const to = str(args.to, 40) ? Date.parse(str(args.to, 40)) : from + 14 * 86_400_000;
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return fail('from 和 to 要是有效的 ISO 時間，to 要比 from 晚');
    const range = [new Date(from).toISOString(), new Date(Math.min(to, from + 60 * 86_400_000)).toISOString()] as const;
    const onlyClaimable = args.only_claimable === true;
    const [planned, posts] = await Promise.all([
      listPlanEntries(env, brand.id, ...range),
      onlyClaimable ? null : listPublishEntries(env, { brandIds: [brand.id], from: range[0], to: range[1], order: 'asc', limit: 60 }),
    ]);
    const all = planned.items.map((entry) => toolItem(entry, assigneeId)).filter((item) => !onlyClaimable || item.canClaim);
    const items = all.slice(0, 20);
    const published = ((posts?.items ?? []) as Array<Record<string, unknown>>);
    const waiting = all.filter((item) => item.canClaim).length;
    const cut = all.length > items.length || published.length > 30;
    const orgRows = await getSql(env)`
      SELECT o.slug, o.name FROM brands b
      LEFT JOIN organizations o ON o.id = b.organization_id
      WHERE b.id = ${brand.id}::uuid LIMIT 1
    `.catch(() => []);
    const org = orgRows[0] as { slug?: string | null; name?: string | null } | undefined;
    return {
      ok: true,
      payload: {
        summary: `行程上有 ${all.length} 篇還沒核准${waiting ? `，其中 ${waiting} 篇可以領取` : ''}；已排程或已發布 ${published.length} 篇。${cut ? '太多了，這裡只列前面的，請縮短 from 到 to 再讀。' : ''}`,
        organization: org?.slug || org?.name ? { slug: org.slug ?? null, name: org.name ?? null } : null,
        items,
        posts: published.slice(0, 30).map((row) => `${new Date(String(row.at)).toISOString()}｜${row.platform}｜${row.status}｜${String(row.title || row.body || '').slice(0, 50)}`),
      },
    };
  }

  if (name === 'suggest_schedule_item') {
    const format = readFormat(args.format);
    if (!format) return fail(`format 只能是 ${PLAN_FORMATS.join('、')}`);
    const reason = str(args.reason, 300);
    if (!reason) return fail('請填 reason，使用者才知道為什麼要發這篇');
    const result = await createPlanItem(env, brand.id, {
      origin: 'external', actor: agent, title: str(args.topic, 120), at: str(args.scheduled_at, 40),
      platforms: readPlatforms(args.platforms), format, reason, hook: str(args.hook, 200), cta: str(args.cta, 120),
      clientKey: str(args.client_key, 80) ? `${agent}:${str(args.client_key, 80)}` : undefined,
    });
    if (!result.ok) return fail(result.error, result.conflict ? { conflict: result.conflict } : {});
    await cacheDelete(env, cacheKeys.workspace(brand.slug));
    return { ok: true, payload: { summary: '已加到行程，標示為建議。使用者採用之前不會產內容，也不會發布', schedule_item_id: result.item.id } };
  }

  if (name === 'claim_schedule_item') {
    const result = await claimPlanItem(env, brand.id, id, agent, assigneeId, Boolean(assigneeId));
    if (!result.ok) return fail(result.error);
    const { item } = result;
    return {
      ok: true,
      payload: {
        summary: `已領取。做好後用 submit_pending_post 帶 schedule_item_id 交稿，圖片和影片依序放進 media${item.decidedAt ? '。這是退回修改的稿，交稿要帶 revision' : ''}`,
        item: {
          schedule_item_id: item.id, scheduledAt: item.scheduledAt, platforms: item.platforms, topic: item.title,
          format: item.plan.format, formatText: FORMAT_LABEL[item.plan.format], reason: item.plan.reason, hook: item.plan.hook,
          cta: item.plan.cta, note: item.plan.note, feedback: item.decisionComment, previousBody: item.body || null, revision: item.revision,
        },
      },
    };
  }

  if (await releasePlanItem(env, brand.id, id, agent, assigneeId)) return { ok: true, payload: { summary: assigneeId ? '已還回行程，仍由你負責。做不了請告訴管理者改派' : '已還回行程，其他 AI 可以領取' } };
  return fail('這篇不是你領的，或已經交稿');
}
