import type { Env } from './env';
import { getSql } from './db';
import { ensurePendingSchema, mapPending, type PendingItem } from './pending-flow';
import { listPublishEntries } from './publish-log';
import { SOCIAL_PLATFORMS, type SocialPlatformId } from './post-media';
import { assignProduction, orgBotDestination, productionStopped, resolveBrandAi } from './org-ai-settings';

// ============================================================================
// 統一行程：每個品牌一份。
// 一篇貼文從建議、採用、產出到待審都是 pending_confirmations 的同一列：
//   還沒交稿 → status = 'revise'，進度記在 payload.plan.stage
//   交稿之後 → status = 'pending'，走原本的待審；核准才會產生排程
// 所以建議和待審在資料上就不會被發布程式讀到。
// ============================================================================

export type PlanFormat = 'text' | 'image' | 'carousel' | 'video';
export type PlanMode = 'go' | 'external' | 'existing';
export type PlanStage = 'suggested' | 'assigned' | 'working' | 'failed' | 'submitted' | 'dismissed' | 'replaced';
export type PlanOrigin = 'weekly' | 'external' | 'manual';

export interface PlanMeta {
  stage: PlanStage;
  format: PlanFormat;
  origin: PlanOrigin;
  mode?: PlanMode | null;
  reason?: string;
  pillar?: string;
  hook?: string;
  cta?: string;
  note?: string;
  /** 週計畫產生的建議才有，那一週週一的台灣日期 */
  weekKey?: string;
  /** 使用者改過，重新產生建議時不能換掉 */
  edited?: boolean;
  claimedBy?: string | null;
  claimedAt?: string | null;
  attempts?: number;
  error?: string | null;
}

export type PlanItem = PendingItem & { plan: PlanMeta };

export const FORMAT_LABEL: Record<PlanFormat, string> = { text: '文字', image: '圖卡', carousel: '多圖', video: '短影音' };
export const PLAN_FORMATS = Object.keys(FORMAT_LABEL) as PlanFormat[];
export const PLAN_MODES: PlanMode[] = ['go', 'external', 'existing'];

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** 同一個平台兩篇至少隔這麼久 */
export const MIN_GAP_MS = 2 * HOUR;
/** 外部 AI 領走後這麼久沒交稿，別人可以接手 */
export const CLAIM_TTL_HOURS = 24;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function planOf(item: PendingItem): PlanMeta | null {
  const plan = item.payload.plan;
  return plan && typeof plan === 'object' ? plan as PlanMeta : null;
}

function asPlan(row: unknown): PlanItem {
  const item = mapPending(row as Record<string, unknown>);
  return { ...item, plan: planOf(item) as PlanMeta };
}

export function readFormat(value: unknown): PlanFormat | null {
  const raw = String(value ?? '').trim();
  if ((PLAN_FORMATS as string[]).includes(raw)) return raw as PlanFormat;
  return PLAN_FORMATS.find((key) => FORMAT_LABEL[key] === raw) ?? (raw === '輪播' ? 'carousel' : raw === '圖片' ? 'image' : null);
}

export function readPlatforms(value: unknown): SocialPlatformId[] {
  const wanted = (Array.isArray(value) ? value : [value]).map(String);
  return wanted.includes('all') ? [...SOCIAL_PLATFORMS] : SOCIAL_PLATFORMS.filter((p) => wanted.includes(p));
}

/** 台灣時間，給人看的錯誤訊息用 */
export function taipeiLabel(iso: string): string {
  return new Date(iso).toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

// ---- 重複與撞期 -------------------------------------------------------------

export interface Taken { id: string; at: string | null; platforms: string[]; title: string }

function bigrams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const out = new Set<string>();
  for (let i = 0; i < clean.length - 1; i += 1) out.add(clean.slice(i, i + 2));
  return out;
}

export function similarTopic(a: string, b: string): boolean {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.size < 3 || y.size < 3) return a.trim() !== '' && a.trim() === b.trim();
  let same = 0;
  for (const g of x) if (y.has(g)) same += 1;
  return (2 * same) / (x.size + y.size) >= 0.6 || (Math.min(x.size, y.size) >= 5 && same === Math.min(x.size, y.size));
}

/** 這段時間已經有的：建議、製作中、待審、已排程和已發布。沒被採用的也算，才不會又建議同一題。 */
export async function loadTaken(env: Env, brandId: string, from: string, to: string): Promise<Taken[]> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const [posts, planned, contents] = await Promise.all([
    listPublishEntries(env, { brandIds: [brandId], from, to, order: 'asc', limit: 400 }),
    sql`
      SELECT id, scheduled_at AS at, platforms, coalesce(title, split_part(body, E'\n', 1)) AS title,
             status = 'rejected' AS dropped
      FROM pending_confirmations
      WHERE brand_id = ${brandId}::uuid AND kind = 'post'
        AND coalesce(payload->'plan'->>'stage', '') <> 'replaced'
        AND coalesce(payload->>'dryRun', 'false') <> 'true'
        AND ((status IN ('pending', 'revise') AND (scheduled_at IS NULL OR (scheduled_at >= ${from}::timestamptz AND scheduled_at < ${to}::timestamptz)))
          OR (status = 'rejected' AND updated_at > now() - interval '30 days'))
      ORDER BY created_at DESC LIMIT 300
    `,
    sql`
      SELECT id, generation_prompt_meta->>'slotAt' AS at, target_platform::text AS platform, title
      FROM contents
      WHERE brand_id = ${brandId}::uuid AND status IN ('pending_review', 'needs_revision')
        AND target_platform::text IN ('facebook', 'instagram', 'threads')
        AND created_at > now() - interval '30 days'
      ORDER BY created_at DESC LIMIT 200
    `,
  ]);
  return [
    ...(posts.items as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id), at: new Date(String(row.at)).toISOString(), platforms: [String(row.platform)],
      title: String(row.title || String(row.body ?? '').split('\n')[0]),
    })),
    ...(planned as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id), at: row.at && !row.dropped ? new Date(String(row.at)).toISOString() : null,
      platforms: row.dropped ? [] : (row.platforms as string[] ?? []), title: String(row.title ?? ''),
    })),
    ...(contents as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id), at: row.at && Number.isFinite(Date.parse(String(row.at))) ? new Date(String(row.at)).toISOString() : null,
      platforms: [String(row.platform)], title: String(row.title ?? ''),
    })),
  ];
}

export function timeClash(taken: Taken[], at: string, platforms: string[]): Taken | null {
  const time = Date.parse(at);
  return taken.find((row) => (
    row.at && Math.abs(Date.parse(row.at) - time) < MIN_GAP_MS && row.platforms.some((p) => platforms.includes(p))
  )) ?? null;
}

/** 從想要的時間往前後找，同一天早上 8 點到晚上 10 點之間最近的空檔。 */
export function nearestFree(taken: Taken[], at: string, platforms: string[]): string | null {
  const base = Date.parse(at);
  const day = Math.floor((base + 8 * HOUR) / DAY);
  for (let step = 0; step <= 14; step += 1) {
    for (const time of step ? [base + step * HOUR, base - step * HOUR] : [base]) {
      const local = time + 8 * HOUR;
      const hour = (local % DAY) / HOUR;
      if (Math.floor(local / DAY) !== day || (step && (hour < 8 || hour > 22)) || time < Date.now() + 10 * 60_000) continue;
      const iso = new Date(time).toISOString();
      if (!timeClash(taken, iso, platforms)) return iso;
    }
  }
  return null;
}

// ---- 新增、修改、刪除 --------------------------------------------------------

export interface PlanInput {
  title?: string;
  at?: string;
  platforms?: SocialPlatformId[];
  format?: PlanFormat;
  reason?: string;
  pillar?: string;
  hook?: string;
  cta?: string;
  note?: string;
}

export interface PlanFailure { ok: false; error: string; conflict?: { kind: 'time' | 'topic'; suggestedAt: string | null } }
export type PlanResult = { ok: true; item: PlanItem } | PlanFailure;

function problemOf(input: Required<Pick<PlanInput, 'title' | 'at' | 'platforms' | 'format'>>): string | null {
  if (!input.title.trim()) return '請填主題';
  if (!input.platforms.length) return '請至少選一個平台';
  const time = Date.parse(input.at);
  if (!Number.isFinite(time)) return '請選日期和時間';
  if (time < Date.now()) return '這個時間已經過了，請改晚一點';
  if (input.format === 'text' && input.platforms.includes('instagram')) return 'Instagram 一定要有圖片或影片，請改成圖卡、多圖或短影音，或取消 Instagram';
  return null;
}

async function clashOf(env: Env, brandId: string, id: string | null, at: string, platforms: string[], title: string | null): Promise<PlanFailure | null> {
  const time = Date.parse(at);
  const taken = (await loadTaken(env, brandId, new Date(time - 21 * DAY).toISOString(), new Date(time + 21 * DAY).toISOString()))
    .filter((row) => row.id !== id);
  const busy = timeClash(taken, at, platforms);
  if (busy) {
    const free = nearestFree(taken, at, platforms);
    return {
      ok: false, conflict: { kind: 'time', suggestedAt: free },
      error: `${taipeiLabel(busy.at as string)} 已經有「${busy.title.slice(0, 40)}」，同一個平台要隔 2 小時以上${free ? `。最近的空檔是 ${taipeiLabel(free)}` : ''}`,
    };
  }
  const same = title ? taken.find((row) => similarTopic(row.title, title)) : null;
  return same ? {
    ok: false, conflict: { kind: 'topic', suggestedAt: null },
    error: `跟「${same.title.slice(0, 40)}」${same.at ? `（${taipeiLabel(same.at)}）` : ''}的主題太像，請換一個角度`,
  } : null;
}

const clean = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max);

export async function createPlanItem(env: Env, brandId: string, params: PlanInput & {
  origin: PlanOrigin;
  actor: string;
  weekKey?: string;
  /** 使用者看過提醒還是要放 */
  force?: boolean;
  /** 呼叫的人已經自己檢查過 */
  checked?: boolean;
  /** 外部 AI 重送時不會變成兩篇 */
  clientKey?: string;
}): Promise<PlanResult> {
  await ensurePendingSchema(env);
  const input = {
    title: clean(params.title, 120), at: params.at ?? '', platforms: params.platforms ?? [], format: params.format ?? 'image' as PlanFormat,
  };
  const problem = problemOf(input);
  if (problem) return { ok: false, error: problem };
  const at = new Date(input.at).toISOString();
  const sql = getSql(env);
  const clientKey = `plan:${params.clientKey ? clean(params.clientKey, 120) : crypto.randomUUID()}`;
  if (params.clientKey) {
    const old = await sql`SELECT * FROM pending_confirmations WHERE brand_id = ${brandId}::uuid AND client_key = ${clientKey} LIMIT 1`;
    if (old[0]) return { ok: true, item: asPlan(old[0]) };
  }
  if (!params.force && !params.checked) {
    const clash = await clashOf(env, brandId, null, at, input.platforms, input.title);
    if (clash) return clash;
  }
  const plan: PlanMeta = {
    stage: 'suggested', format: input.format, origin: params.origin, mode: null,
    reason: clean(params.reason, 300), pillar: clean(params.pillar, 40), hook: clean(params.hook, 200),
    cta: clean(params.cta, 120), note: clean(params.note, 1000),
    ...(params.weekKey ? { weekKey: params.weekKey } : {}),
  };
  // 兩個 AI 同時加同一格時，檢查和寫入之間也不能重疊
  const rows = await sql`
    INSERT INTO pending_confirmations (brand_id, kind, status, client_key, platform, platforms, title, body, scheduled_at, payload, submitted_by_agent)
    SELECT ${brandId}::uuid, 'post', 'revise', ${clientKey}, ${input.platforms.length === 1 ? input.platforms[0] : 'all'},
           ${JSON.stringify(input.platforms)}::jsonb, ${input.title}, '', ${at}::timestamptz, ${JSON.stringify({ plan })}::jsonb, ${params.actor}
    WHERE ${params.force ?? false}::boolean OR NOT EXISTS (
      SELECT 1 FROM pending_confirmations p
      WHERE p.brand_id = ${brandId}::uuid AND p.kind = 'post' AND p.status IN ('pending', 'revise')
        AND coalesce(p.payload->>'dryRun', 'false') <> 'true'
        AND abs(extract(epoch FROM p.scheduled_at - ${at}::timestamptz)) < ${MIN_GAP_MS / 1000}::int
        AND jsonb_exists_any(p.platforms, ${input.platforms}::text[])
    )
    ON CONFLICT (brand_id, client_key) DO NOTHING
    RETURNING *
  `;
  if (!rows[0]) return { ok: false, error: '這個時間剛剛被另一篇用掉了，請換一個時間', conflict: { kind: 'time', suggestedAt: null } };
  return { ok: true, item: asPlan(rows[0]) };
}

export async function getPlanItem(env: Env, brandId: string, id: string): Promise<PlanItem | null> {
  if (!UUID_RE.test(id)) return null;
  await ensurePendingSchema(env);
  const rows = await getSql(env)`
    SELECT * FROM pending_confirmations
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND payload ? 'plan' LIMIT 1
  `;
  return rows[0] ? asPlan(rows[0]) : null;
}

/** 還在行程上、還沒交稿 */
const isOpen = (item: PlanItem) => item.status === 'revise' || item.status === 'expired';

export async function updatePlanItem(env: Env, brandId: string, id: string, patch: PlanInput & { force?: boolean }): Promise<PlanResult> {
  const item = await getPlanItem(env, brandId, id);
  if (!item || !isOpen(item)) return { ok: false, error: '這篇已經交稿或刪除，請重新整理' };
  const working = item.plan.stage === 'working';
  const contentChanged = [patch.title, patch.platforms, patch.format, patch.note].some((value) => value !== undefined);
  if (working && contentChanged) return { ok: false, error: '這篇正在製作，只能改時間' };
  const next = {
    title: patch.title === undefined ? item.title ?? '' : clean(patch.title, 120),
    at: patch.at ?? item.scheduledAt ?? '',
    platforms: patch.platforms ?? readPlatforms(item.platforms),
    format: patch.format ?? item.plan.format,
  };
  const problem = problemOf(next);
  if (problem) return { ok: false, error: problem };
  const at = new Date(next.at).toISOString();
  if (!patch.force) {
    const topicChanged = next.title !== item.title;
    const clash = await clashOf(env, brandId, id, at, next.platforms, topicChanged ? next.title : null);
    if (clash) return clash;
  }
  const plan = { format: next.format, edited: true, ...(patch.note === undefined ? {} : { note: clean(patch.note, 1000) }) };
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET title = ${next.title}, scheduled_at = ${at}::timestamptz, platforms = ${JSON.stringify(next.platforms)}::jsonb,
        platform = ${next.platforms.length === 1 ? next.platforms[0] : 'all'},
        payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(plan)}::jsonb), updated_at = now()
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND status IN ('revise', 'expired')
      AND payload->'plan'->>'stage' = ${item.plan.stage}
    RETURNING *
  `;
  return rows[0] ? { ok: true, item: asPlan(rows[0]) } : { ok: false, error: '這篇剛剛被更新了，請重新整理' };
}

/** 從行程拿掉。資料留著，下次才不會又建議同一題。 */
export async function removePlanItem(env: Env, brandId: string, id: string, actor: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET status = 'rejected', decided_by = ${actor}, decided_at = now(), updated_at = now(),
        payload = CASE WHEN payload ? 'plan' THEN jsonb_set(payload, '{plan,stage}', '"dismissed"') ELSE payload END
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND kind = 'post' AND status IN ('revise', 'expired')
    RETURNING id
  `;
  return rows.length > 0;
}

// ---- 採用、領取、釋回 --------------------------------------------------------

const ADOPTABLE = ['suggested', 'assigned', 'failed', 'submitted'];

export interface AdoptResult { adopted: string[]; skipped: Array<{ id: string; title: string; reason: string }>; mode: PlanMode | null; assigneeName: string | null }

/**
 * 採用後交給誰做：
 *   已轉換的組織一律照組織設定，mode 不看
 *   還沒轉換的組織沿用每篇自己選
 *   切換中只記下來，完成切換後才派
 */
export async function adoptPlanItems(env: Env, brandId: string, params: {
  mode?: PlanMode;
  /** 指定哪幾篇；不給就是這段時間裡所有還沒採用的建議 */
  ids?: string[];
  from?: string;
  to?: string;
}): Promise<AdoptResult> {
  await ensurePendingSchema(env);
  const ai = await resolveBrandAi(env, brandId);
  const status = ai?.org?.status ?? null;
  const stopped = productionStopped(ai);
  if (!ai || (stopped && status !== 'switching')) throw new Error(stopped ?? '找不到品牌');
  if (status === 'legacy' && !params.mode) throw new Error('請選產內容的方式');
  const sql = getSql(env);
  const ids = (params.ids ?? []).filter((id) => UUID_RE.test(id));
  const rows = params.ids
    ? await sql`SELECT * FROM pending_confirmations WHERE brand_id = ${brandId}::uuid AND id = ANY(${ids}::uuid[]) AND payload ? 'plan'`
    : await sql`
        SELECT * FROM pending_confirmations
        WHERE brand_id = ${brandId}::uuid AND status = 'revise' AND payload->'plan'->>'stage' = 'suggested'
          AND scheduled_at >= ${params.from ?? null}::timestamptz AND scheduled_at < ${params.to ?? null}::timestamptz
        ORDER BY scheduled_at LIMIT 60
      `;
  const adopted: string[] = [];
  const skipped: AdoptResult['skipped'] = [];
  for (const item of rows.map(asPlan)) {
    const skip = (reason: string) => skipped.push({ id: item.id, title: item.title ?? '', reason });
    if (!isOpen(item)) { skip('已經交稿或刪除'); continue; }
    if (item.plan.stage === 'working') { skip('正在製作'); continue; }
    if (!item.scheduledAt || Date.parse(item.scheduledAt) < Date.now()) { skip('時間已過，請先改時間'); continue; }
    let mode: PlanMode | null = params.mode ?? null;
    let assignee: { id: string; name: string } | null = null;
    if (status === 'active') {
      const to = assignProduction(ai, item.plan.format);
      if (!to.ok) { skip(to.error); continue; }
      mode = to.mode;
      assignee = to.mode === 'external' ? { id: to.botId, name: to.botName } : null;
      if (item.plan.stage === 'assigned' && item.plan.mode === mode && item.assigneeId === (assignee?.id ?? null)) {
        skip(mode === 'go' ? '已經在等 Go 製作' : `已經派給「${assignee?.name}」，沒收到通知時請按重送`);
        continue;
      }
    } else if (status === 'switching') mode = null;
    else if (mode === 'go' && item.plan.format === 'video') { skip('Go 不產短影音，請選外部 AI 或上傳現成影片'); continue; }
    const plan: Partial<PlanMeta> = { stage: 'assigned', mode, claimedBy: null, claimedAt: null, attempts: 0, error: null };
    const updated = await sql`
      UPDATE pending_confirmations
      SET status = 'revise', payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(plan)}::jsonb), updated_at = now(),
          production_mode = ${mode}, assignee_id = ${assignee?.id ?? null}::uuid, assignee_name = ${assignee?.name ?? null}
      WHERE id = ${item.id}::uuid AND status IN ('revise', 'expired') AND payload->'plan'->>'stage' = ANY(${ADOPTABLE}::text[])
      RETURNING id
    `;
    if (updated[0]) adopted.push(item.id);
    else skip('剛剛被更新了');
  }
  const first = status === 'active' ? assignProduction(ai, null) : null;
  return {
    adopted, skipped, mode: status === 'active' ? ai.org!.mode : status === 'switching' ? null : params.mode ?? null,
    assigneeName: first?.ok && first.mode === 'external' ? first.botName : null,
  };
}

/** 採用後通知負責的外部 AI。Go 做的不通知任何人。同一次派工只通知一次。 */
export async function notifyAssigned(env: Env, brandId: string, ids: string[], versionKey = 'assigned'): Promise<void> {
  const { notifyProduceWork } = await import('./bot-notify');
  for (const id of ids) {
    const item = await getPlanItem(env, brandId, id);
    if (!item || item.plan.mode !== 'external' || item.plan.stage !== 'assigned') continue;
    await notifyProduceWork(env, brandId, {
      id: item.id, title: item.title, scheduledAt: item.scheduledAt, platforms: item.platforms,
      format: item.plan.format, reason: item.plan.reason ?? null, feedback: item.decisionComment, updatedAt: versionKey, revision: item.revision,
    }).catch((e) => console.error('[plan] 產稿通知失敗', e));
  }
}

/** 管理者明確改派：原本的領取作廢，再只交給新的一方。交過稿的不能改派。 */
export async function reassignPlanItem(env: Env, brandId: string, id: string, to: { mode: 'go' } | { mode: 'external'; botId: string }, fresh = false, silent = false): Promise<PlanResult> {
  const item = await getPlanItem(env, brandId, id);
  const ai = await resolveBrandAi(env, brandId);
  if (!item || !ai?.org) return { ok: false, error: '找不到這篇行程' };
  if (item.status !== 'revise' || !(['assigned', 'working', 'failed'].includes(item.plan.stage) || (fresh && item.plan.stage === 'suggested'))) return { ok: false, error: '這篇已經交稿、刪除，或還沒採用，不能改派' };
  if (item.plan.mode === 'go' && item.plan.stage === 'working') return { ok: false, error: 'Go 正在製作這篇，完成後會送審' };
  if (to.mode === 'go' && item.plan.format === 'video') return { ok: false, error: 'Go 不產短影音，請上傳現成影片' };
  const dest = to.mode === 'external' ? await orgBotDestination(env, ai.org.organizationId, ['produce', 'video'], to.botId) : null;
  if (to.mode === 'external' && !dest) return { ok: false, error: '這個 AI 不屬於品牌目前的組織' };
  const plan: Partial<PlanMeta> = { stage: 'assigned', mode: to.mode, claimedBy: null, claimedAt: null, attempts: 0, error: null };
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(plan)}::jsonb), updated_at = now(),
        production_mode = ${to.mode}, assignee_id = ${dest?.botId ?? null}::uuid, assignee_name = ${dest?.botName ?? null}
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND status = 'revise' AND payload->'plan'->>'stage' = ${item.plan.stage}
    RETURNING *
  `;
  if (!rows[0]) return { ok: false, error: '這篇剛剛被更新了，請重新整理' };
  // 舊的待重送通知不能再送給原本的 AI
  await getSql(env)`
    UPDATE bot_notices SET status = 'cancelled', last_error = '已改派', updated_at = now()
    WHERE entity_id = ${id}::uuid AND kind IN ('produce', 'video_produce') AND status IN ('pending', 'failed')
  `.catch(() => undefined);
  if (to.mode === 'external' && !silent) await notifyAssigned(env, brandId, [id], `reassign:${Date.now()}`);
  return { ok: true, item: asPlan(rows[0]) };
}

/**
 * 外部 AI 領工作。同時有兩個 AI 來領，只有一個會成功。
 * assigneeId 有值代表用組織共用連線：只有這件工作記錄的負責 AI 能領。
 * 切換前已領取的工作換了連線也認得同一個負責 AI，不用重做。
 */
export async function claimPlanItem(
  env: Env, brandId: string, id: string, by: string, assigneeId: string | null = null,
  /** 明確領取時用：已經有人領走就失敗，同一個通知送兩次也只有一次能開工 */
  fresh = false,
): Promise<PlanResult> {
  const { isEntityHeld } = await import('./cutover-holds');
  if (await isEntityHeld(env, 'pending_confirmations', id)) {
    return { ok: false, error: '這件工作暫停製作，等待管理者開始' };
  }
  const item = await getPlanItem(env, brandId, id);
  if (!item) return { ok: false, error: '這個品牌的行程沒有這一篇' };
  if (assigneeId && item.plan.mode === 'external' && item.assigneeId !== assigneeId) {
    return { ok: false, error: item.assigneeId ? `這篇由「${item.assigneeName ?? '另一個 AI'}」負責，請停止製作` : '這篇還沒指定負責的 AI，請管理者在行程改派' };
  }
  const plan = { stage: 'working', claimedBy: by, claimedAt: new Date().toISOString(), error: null };
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(plan)}::jsonb), updated_at = now()
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND status = 'revise' AND payload->'plan'->>'mode' = 'external'
      AND (${assigneeId}::uuid IS NULL OR assignee_id = ${assigneeId}::uuid)
      AND (payload->'plan'->>'stage' = 'assigned' OR (payload->'plan'->>'stage' = 'working' AND (
        (NOT ${fresh}::boolean AND (payload->'plan'->>'claimedBy' = ${by} OR assignee_id = ${assigneeId}::uuid))
        OR (payload->'plan'->>'claimedAt')::timestamptz < now() - make_interval(hours => ${CLAIM_TTL_HOURS}::int)
      )))
    RETURNING *
  `;
  if (rows[0]) return { ok: true, item: asPlan(rows[0]) };
  const { stage, mode } = item.plan;
  return {
    ok: false,
    error: item.status === 'pending' ? '這篇已經交稿，正在待審'
      : item.status === 'approved' ? '這篇已經核准，不用再交'
        : !isOpen(item) ? '這篇已經從行程刪除'
          : stage === 'suggested' ? '這篇還是建議，要等使用者採用'
            : mode !== 'external' ? `這篇由${mode === 'go' ? ' Go 製作' : mode === 'existing' ? '使用者自己做' : '組織重新分派中'}，不開放外部 AI 領取`
              : fresh && assigneeId && item.assigneeId === assigneeId ? '這篇已被領取，請停止。如果是你自己先前領取、做到一半，直接做完交稿，不用再領取'
                : '另一個 AI 已經領走這篇',
  };
}

export async function releasePlanItem(env: Env, brandId: string, id: string, by: string, assigneeId: string | null = null): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || '{"stage":"assigned","claimedBy":null,"claimedAt":null}'::jsonb), updated_at = now()
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND status = 'revise'
      AND payload->'plan'->>'stage' = 'working' AND (payload->'plan'->>'claimedBy' = ${by} OR assignee_id = ${assigneeId}::uuid)
    RETURNING id
  `;
  return rows.length > 0;
}

/** Go 自己或使用者開始做這篇。做不成時用 settlePlanItem 還原。 */
export async function startPlanItem(env: Env, brandId: string, id: string, by: string, mode: 'go' | 'existing'): Promise<PlanItem | null> {
  if (!UUID_RE.test(id)) return null;
  const plan = { stage: 'working', mode, claimedBy: by, claimedAt: new Date().toISOString(), error: null };
  const rows = await getSql(env)`
    UPDATE pending_confirmations
    SET status = 'revise', updated_at = now(), production_mode = ${mode},
        assignee_id = NULL, assignee_name = NULL,
        payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify(plan)}::jsonb
          || jsonb_build_object('attempts', coalesce((payload->'plan'->>'attempts')::int, 0) + 1))
    WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid AND payload ? 'plan'
      AND CASE WHEN ${mode}::text = 'go'
        THEN status = 'revise' AND payload->'plan'->>'stage' = 'assigned' AND payload->'plan'->>'mode' = 'go'
        ELSE status IN ('revise', 'expired') AND payload->'plan'->>'stage' = ANY(${ADOPTABLE}::text[]) END
    RETURNING *
  `;
  return rows[0] ? asPlan(rows[0]) : null;
}

/** 還沒開工就被擋下（例如費用到上限）：留在行程上並顯示原因，由使用者決定要不要再做 */
export async function blockPlanItem(env: Env, id: string, error: string): Promise<void> {
  await getSql(env)`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify({ stage: 'failed', error })}::jsonb), updated_at = now()
    WHERE id = ${id}::uuid AND status = 'revise' AND payload->'plan'->>'stage' = 'assigned' AND payload->'plan'->>'mode' = 'go'
  `;
}

export async function settlePlanItem(
  env: Env, id: string, by: string, patch: Partial<PlanMeta>,
  /** 還原成交給外部 AI 時，負責的 AI 也要還原 */
  assignee?: { id: string | null; name: string | null },
): Promise<void> {
  await getSql(env)`
    UPDATE pending_confirmations
    SET payload = jsonb_set(payload, '{plan}', payload->'plan' || ${JSON.stringify({ claimedBy: null, claimedAt: null, ...patch })}::jsonb), updated_at = now(),
        production_mode = CASE WHEN ${patch.mode === undefined} THEN production_mode ELSE ${patch.mode ?? null} END,
        assignee_id = coalesce(${assignee?.id ?? null}::uuid, assignee_id), assignee_name = coalesce(${assignee?.name ?? null}, assignee_name)
    WHERE id = ${id}::uuid AND status = 'revise'
      AND payload->'plan'->>'stage' = 'working' AND payload->'plan'->>'claimedBy' = ${by}
  `;
}

// ---- 列出 -------------------------------------------------------------------

export interface PlanEntry {
  id: string;
  /** plan：行程上的項目；submitted：外部 AI 臨時送審；content：Go 以前產的稿 */
  source: 'plan' | 'submitted' | 'content';
  stage: 'suggested' | 'assigned' | 'working' | 'failed' | 'review' | 'revise' | 'expired';
  mode: PlanMode | null;
  origin: PlanOrigin | null;
  format: PlanFormat | null;
  title: string;
  platforms: string[];
  at: string;
  reason: string | null;
  pillar: string | null;
  hook: string | null;
  cta: string | null;
  note: string | null;
  edited: boolean;
  /** go、user、external */
  by: 'go' | 'user' | 'external' | null;
  claimedAt: string | null;
  error: string | null;
  /** 審核退回時寫的意見 */
  feedback: string | null;
  /** 退回修改的稿才有，方便接著改 */
  body: string | null;
  media: Array<{ url: string; kind?: string }>;
  revision: number | null;
  /** 外部 AI 製作時，負責的那個 AI */
  assigneeId: string | null;
  assigneeName: string | null;
}

function entryOf(item: PendingItem): PlanEntry {
  const plan = planOf(item);
  const by = plan?.claimedBy ?? (plan ? null : item.submittedByAgent);
  return {
    id: item.id,
    source: plan ? 'plan' : 'submitted',
    stage: item.status === 'pending' ? 'review' : item.status === 'expired' ? 'expired'
      : !plan ? 'revise' : plan.stage as 'suggested' | 'assigned' | 'working' | 'failed',
    mode: plan?.mode ?? null,
    origin: plan?.origin ?? null,
    format: plan?.format ?? null,
    title: item.title || item.body.split('\n')[0].slice(0, 60) || '(無標題)',
    platforms: item.platforms.length ? item.platforms : item.platform && item.platform !== 'all' ? [item.platform] : [...SOCIAL_PLATFORMS],
    at: new Date(item.scheduledAt as string).toISOString(),
    reason: plan?.reason || null,
    pillar: plan?.pillar || null,
    hook: plan?.hook || null,
    cta: plan?.cta || null,
    note: plan?.note || null,
    edited: Boolean(plan?.edited),
    by: !by ? null : by === 'go' ? 'go' : by.startsWith('user:') ? 'user' : 'external',
    claimedAt: plan?.claimedAt ?? null,
    error: plan?.error ?? null,
    feedback: item.status === 'revise' ? item.decisionComment : null,
    body: item.status === 'revise' && item.body ? item.body : null,
    media: item.status === 'revise' ? item.media : [],
    revision: item.revision,
    assigneeId: item.assigneeId,
    assigneeName: item.assigneeName,
  };
}

/** 使用者自己做的稿被退回，等他修改再送。待審頁直接列出來。 */
export async function listReturnedOwn(env: Env, brandId: string): Promise<PlanEntry[]> {
  await ensurePendingSchema(env);
  const rows = await getSql(env)`
    SELECT * FROM pending_confirmations
    WHERE brand_id = ${brandId}::uuid AND kind = 'post' AND status = 'revise' AND decided_at IS NOT NULL AND scheduled_at IS NOT NULL
      AND payload->'plan'->>'mode' = 'existing' AND payload->'plan'->>'stage' = 'assigned'
    ORDER BY decided_at DESC LIMIT 30
  `;
  return (rows as Record<string, unknown>[]).map((row) => entryOf(mapPending(row)));
}

/** 還沒變成排程的都在這裡。沒有時間的放不進行程表，只回篇數。 */
export async function listPlanEntries(env: Env, brandId: string, from: string, to: string): Promise<{ items: PlanEntry[]; unscheduled: number }> {
  await ensurePendingSchema(env);
  const sql = getSql(env);
  const [planned, contents, loose] = await Promise.all([
    sql`
      SELECT * FROM pending_confirmations
      WHERE brand_id = ${brandId}::uuid AND kind = 'post'
        AND (status = 'revise' OR (status = 'pending' AND expires_at > now()) OR (status IN ('pending', 'expired') AND payload ? 'plan'))
        AND coalesce(payload->>'dryRun', 'false') <> 'true'
        AND scheduled_at >= ${from}::timestamptz AND scheduled_at < ${to}::timestamptz
      ORDER BY scheduled_at LIMIT 300
    `,
    sql`
      SELECT id, title, target_platform::text AS platform, status::text AS status, (generation_prompt_meta->>'slotAt')::timestamptz AS at
      FROM contents
      WHERE brand_id = ${brandId}::uuid AND status IN ('pending_review', 'needs_revision')
        AND target_platform::text IN ('facebook', 'instagram', 'threads')
        AND coalesce(generation_prompt_meta->>'slotAt', '') <> '' AND coalesce(generation_prompt_meta->>'skipped', 'false') <> 'true'
        AND (generation_prompt_meta->>'slotAt')::timestamptz >= ${from}::timestamptz
        AND (generation_prompt_meta->>'slotAt')::timestamptz < ${to}::timestamptz
      ORDER BY 5 LIMIT 300
    `,
    sql`
      SELECT (SELECT count(*) FROM pending_confirmations
              WHERE brand_id = ${brandId}::uuid AND kind = 'post' AND status = 'pending' AND expires_at > now() AND scheduled_at IS NULL
                AND coalesce(payload->>'dryRun', 'false') <> 'true')::int
           + (SELECT count(*) FROM contents
              WHERE brand_id = ${brandId}::uuid AND status IN ('pending_review', 'needs_revision')
                AND target_platform::text IN ('facebook', 'instagram', 'threads')
                AND coalesce(generation_prompt_meta->>'slotAt', '') = '')::int AS n
    `,
  ]);
  const items = [
    ...(planned as Record<string, unknown>[]).map((row) => entryOf(mapPending(row))),
    ...(contents as Array<{ id: string; title: string | null; platform: string; status: string; at: string }>).map((row): PlanEntry => ({
      id: row.id, source: 'content', stage: row.status === 'needs_revision' ? 'revise' : 'review', mode: null, origin: null, format: null,
      title: row.title || '(無標題)', platforms: [row.platform], at: new Date(row.at).toISOString(),
      reason: null, pillar: null, hook: null, cta: null, note: null, edited: false, by: null, claimedAt: null, error: null, feedback: null, body: null, media: [],
      revision: null, assigneeId: null, assigneeName: null,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return { items, unscheduled: Number((loose[0] as { n: number }).n) };
}
