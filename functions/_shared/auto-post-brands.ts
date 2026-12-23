import type { Env } from './env';
import { getSql } from './db';

export type AutomationMode = 'off' | 'draft_only' | 'auto';

/** 資料庫讀不到時的後備：三品牌自動發，和居家居只產稿。 */
const FALLBACK_AUTO = ['homigo', 'taskgo', 'washgo'];
const FALLBACK_DRAFT_ONLY = ['bbbox'];

/** 舊程式直接引用的常數，只在還沒讀過資料庫時當預設值。 */
export const AUTO_POST_BRAND_SLUGS = FALLBACK_AUTO as readonly string[];
export const DRAFT_ONLY_BRAND_SLUGS = FALLBACK_DRAFT_ONLY as readonly string[];

const CACHE_MS = 60_000;
let modes: Map<string, AutomationMode> | null = null;
let loadedAt = 0;
let loadFailed = false;

/** 每個 cron tick / API 入口先呼叫一次；60 秒內重複呼叫直接用快取。 */
export async function loadAutomationModes(env: Env, force = false): Promise<void> {
  if (!force && modes && Date.now() - loadedAt < CACHE_MS) return;
  try {
    const sql = getSql(env);
    const rows = await sql`SELECT slug, automation_mode FROM brands WHERE is_active = true`;
    const next = new Map<string, AutomationMode>();
    for (const row of rows as { slug: string; automation_mode: string | null }[]) {
      const mode = row.automation_mode;
      next.set(String(row.slug), mode === 'auto' || mode === 'draft_only' ? mode : 'off');
    }
    modes = next;
    loadedAt = Date.now();
    loadFailed = false;
  } catch (e) {
    loadFailed = true;
    modes = new Map();
    loadedAt = Date.now();
    console.error('[automation] 讀取品牌自動化模式失敗，停止自動對外動作', e);
  }
}

export function automationModeOf(slug: string): AutomationMode {
  if (loadFailed) return 'off';
  if (modes) return modes.get(slug) ?? 'off';
  return 'off';
}

/** 目前設定為自動發文的品牌 slug。 */
export function autoPostSlugs(): string[] {
  if (loadFailed || !modes) return [];
  return [...modes.entries()].filter(([, mode]) => mode === 'auto').map(([slug]) => slug);
}

export function draftOnlySlugs(): string[] {
  if (loadFailed || !modes) return [];
  return [...modes.entries()].filter(([, mode]) => mode === 'draft_only').map(([slug]) => slug);
}

export function isAutoPostBrand(slug: string): boolean {
  return automationModeOf(slug) === 'auto';
}

export function isDraftOnlyBrand(slug: string): boolean {
  return automationModeOf(slug) === 'draft_only';
}

/** 排程會產稿的品牌：auto 會發出去，draft_only 留在工作台。Homigo 已改走執行端待確認，不再自動產稿。 */
export function isScheduledBrand(slug: string): boolean {
  if (slug === 'homigo') return false;
  return automationModeOf(slug) !== 'off';
}

/** 目前會依時段產稿的品牌：只產草稿與全自動都算。Homigo 不走這條。 */
export function scheduledBrandSlugs(): string[] {
  if (loadFailed || !modes) return [];
  return [...modes.entries()].filter(([slug, mode]) => slug !== 'homigo' && mode !== 'off').map(([slug]) => slug);
}
