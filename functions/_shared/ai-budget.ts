import type { Env } from './env';
import { getSql } from './db';
import { IMAGE_USD, twdRate } from './llm-pricing';
import type { PlanFormat } from './plan-items';

// 組織每月 Go AI 費用上限。只算 Go 自己產的週建議、文案、圖片和退回重做，月份用台北時間。
// 開工前先預留，做完再放掉；同時開工時靠 budget_version 只讓一個寫入成功，不會一起超過。

const FEATURES = ['weekly_plan', 'generate_post', 'plan_carousel', 'image', 'image_prompt', 'generate_from_image'];
const HOLD_MINUTES = 30;

interface Hold { key: string; twd: number; until: string }

export interface OrgUsage {
  month: string; usedTwd: number; reservedTwd: number; limitTwd: number | null;
  brands: Array<{ brandId: string; name: string; twd: number }>;
}

export const BUDGET_REACHED = '已達組織本月的 Go AI 費用上限，請組織管理者提高上限後再按一次製作';

/** 寧可估高一點。圖片含提示詞改寫的費用。 */
export function estimateTwd(env: Env, work: { kind: 'weekly' | 'copy' } | { kind: 'post'; format: PlanFormat; platforms: number }): number {
  const rate = twdRate(env);
  if (work.kind !== 'post') return work.kind === 'weekly' ? 3 : 1;
  const images = work.format === 'carousel' ? 4 : work.format === 'image' ? 1 : 0;
  return Math.ceil(Math.max(1, work.platforms) + images * (IMAGE_USD * 1.75) * rate);
}

export async function orgAiUsage(env: Env, organizationId: string): Promise<OrgUsage> {
  const sql = getSql(env);
  const [rows, settings] = await Promise.all([
    sql`
      SELECT u.brand_id, coalesce(b.name, '其他') AS name, sum(u.cost_usd)::float AS usd
      FROM llm_usage u LEFT JOIN brands b ON b.id = u.brand_id
      WHERE u.organization_id = ${organizationId}::uuid AND u.feature = ANY(${FEATURES}::text[])
        AND timezone('Asia/Taipei', u.occurred_at) >= date_trunc('month', timezone('Asia/Taipei', now()))
      GROUP BY 1, 2 ORDER BY 3 DESC
    `,
    sql`
      SELECT monthly_ai_budget_twd, budget_reservations, to_char(timezone('Asia/Taipei', now()), 'YYYY-MM') AS month
      FROM organization_ai_settings WHERE organization_id = ${organizationId}::uuid
    `,
  ]);
  const rate = twdRate(env);
  const brands = (rows as Array<{ brand_id: string; name: string; usd: number }>).map((r) => ({ brandId: r.brand_id, name: r.name, twd: Number(r.usd) * rate }));
  const s = settings[0] as { monthly_ai_budget_twd: number | null; budget_reservations: Hold[]; month: string } | undefined;
  return {
    month: s?.month ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7),
    usedTwd: brands.reduce((sum, b) => sum + b.twd, 0),
    reservedTwd: live(s?.budget_reservations).reduce((sum, h) => sum + h.twd, 0),
    limitTwd: s?.monthly_ai_budget_twd ?? null, brands,
  };
}

const live = (holds: unknown): Hold[] => (Array.isArray(holds) ? holds as Hold[] : []).filter((h) => Date.parse(h.until) > Date.now());

/** 沒設上限就直接放行。超過上限回錯誤，不開工。 */
export async function reserveBudget(env: Env, organizationId: string, key: string, twd: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const sql = getSql(env);
  for (let i = 0; i < 6; i += 1) {
    // 先讀版本再讀用量：中間有人做完放掉預留，版本就會不同，這次寫入失敗後重算
    const rows = await sql`SELECT monthly_ai_budget_twd, budget_reservations, budget_version FROM organization_ai_settings WHERE organization_id = ${organizationId}::uuid`;
    const row = rows[0] as { monthly_ai_budget_twd: number | null; budget_reservations: Hold[]; budget_version: number } | undefined;
    if (!row || row.monthly_ai_budget_twd === null) return { ok: true };
    const holds = live(row.budget_reservations).filter((h) => h.key !== key);
    const usage = await orgAiUsage(env, organizationId);
    const committed = usage.usedTwd + holds.reduce((sum, h) => sum + h.twd, 0);
    if (committed + twd > row.monthly_ai_budget_twd) {
      // 只是被同時製作的預留擋住時，不算用完
      if (usage.usedTwd + twd > row.monthly_ai_budget_twd) await budgetAlert(env, organizationId, usage, 100);
      return { ok: false, error: BUDGET_REACHED };
    }
    const next = [...holds, { key, twd, until: new Date(Date.now() + HOLD_MINUTES * 60_000).toISOString() }];
    const saved = await sql`
      UPDATE organization_ai_settings SET budget_reservations = ${JSON.stringify(next)}::jsonb, budget_version = budget_version + 1
      WHERE organization_id = ${organizationId}::uuid AND budget_version = ${row.budget_version}::int
      RETURNING organization_id
    `;
    if (saved[0]) return { ok: true };
  }
  return { ok: false, error: '同時有很多篇正在製作，請稍後再試' };
}

export async function releaseBudget(env: Env, organizationId: string, key: string): Promise<void> {
  try {
    await getSql(env)`
      UPDATE organization_ai_settings SET budget_version = budget_version + 1,
        budget_reservations = coalesce((SELECT jsonb_agg(h) FROM jsonb_array_elements(budget_reservations) h WHERE h->>'key' <> ${key}), '[]'::jsonb)
      WHERE organization_id = ${organizationId}::uuid AND budget_reservations <> '[]'::jsonb
    `;
    const usage = await orgAiUsage(env, organizationId);
    if (usage.limitTwd !== null) {
      const percent = (usage.usedTwd / usage.limitTwd) * 100;
      if (percent >= 100) await budgetAlert(env, organizationId, usage, 100);
      else if (percent >= 80) await budgetAlert(env, organizationId, usage, 80);
    }
  } catch (e) {
    // 放不掉的預留 30 分鐘後自動失效
    console.error('[budget] 結算失敗', e);
  }
}

/** 同一個月、同一個上限，80% 和 100% 各只通知一次。 */
async function budgetAlert(env: Env, organizationId: string, usage: OrgUsage, percent: 80 | 100): Promise<void> {
  const mark = `${usage.month}:${usage.limitTwd}:${percent}`;
  const rows = await getSql(env)`
    UPDATE organization_ai_settings SET budget_alerts = budget_alerts || ${JSON.stringify({ [mark]: new Date().toISOString() })}::jsonb
    WHERE organization_id = ${organizationId}::uuid AND NOT (budget_alerts ? ${mark})
    RETURNING organization_id
  `;
  if (!rows[0]) return;
  const { notifyBudgetAlert } = await import('./bot-notify');
  await notifyBudgetAlert(env, organizationId, { percent, usedTwd: usage.usedTwd, limitTwd: usage.limitTwd as number, mark })
    .catch((e) => console.error('[budget] 用量通知失敗', e));
}
