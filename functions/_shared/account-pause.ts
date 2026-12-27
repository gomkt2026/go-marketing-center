import type { Env } from './env';
import { getSql } from './db';
import { notifyAccountPaused } from './bot-notify';
import { cancelBufferQueueItem } from './buffer-publish';

const PLATFORMS = ['facebook', 'instagram', 'threads'] as const;

/** 只有平台警告、限流、驗證要求才自動暫停。 */
export function shouldAutoPauseAccount(reason: string): boolean {
  return /平台警告|帳號限制|遭到限制|驗證要求|challenge|restricted|suspended|rate limit|429|captcha|checkpoint/i.test(reason);
}

async function ensurePausedRow(env: Env, brandId: string, platform: string, paused: boolean): Promise<void> {
  const sql = getSql(env);
  const updated = await sql`
    UPDATE brand_social_accounts SET paused = ${paused}, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
    RETURNING id
  `;
  if (updated.length) return;
  if (!paused) return;
  const inserted = await sql`
    INSERT INTO brand_social_accounts (brand_id, platform, status, paused, is_primary)
    VALUES (${brandId}::uuid, ${platform}::publishing_platform, 'disconnected', true, true)
    RETURNING id
  `;
  if (!inserted.length) throw new Error(`${platform} 暫停狀態沒有寫入`);
}

async function assertPaused(env: Env, brandId: string, platforms: string[]): Promise<void> {
  for (const platform of platforms) {
    const rows = await getSql(env)`
      SELECT paused FROM brand_social_accounts
      WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
      LIMIT 1
    `;
    if (!rows.length || !(rows[0] as { paused?: boolean }).paused) {
      throw new Error(`${platform} 暫停狀態沒有寫入，已停止後續發布`);
    }
  }
}

/** 暫停這個品牌受影響的帳號。寫入失敗會丟錯，不會通知「已暫停」。 */
export async function pauseBrandAccount(env: Env, brandId: string, platform: string, reason: string): Promise<void> {
  const sql = getSql(env);
  const targets = platform === 'buffer' || !PLATFORMS.includes(platform as typeof PLATFORMS[number])
    ? [...PLATFORMS]
    : [platform];
  for (const p of targets) await ensurePausedRow(env, brandId, p, true);
  await assertPaused(env, brandId, targets);
  const queueRows = await sql`
    SELECT id FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid AND status IN ('queued', 'pushed_to_buffer')
      AND (${platform} = 'buffer' OR platform::text = ${platform})
  `.catch(() => []) as Array<{ id: string }>;
  const withdrawErrors: string[] = [];
  for (const row of queueRows) {
    const cancelled = await cancelBufferQueueItem(env, brandId, row.id).catch((e) => ({
      ok: false as const,
      error: e instanceof Error ? e.message : '取消失敗',
    }));
    if (!cancelled.ok) withdrawErrors.push(cancelled.error ?? '取消失敗');
  }
  const detail = withdrawErrors.length
    ? `${reason}（Buffer 撤回失敗：${withdrawErrors.slice(0, 2).join('；')}）`
    : reason;
  await notifyAccountPaused(env, brandId, { platform, reason: detail }).catch(() => undefined);
}

export async function resumeBrandAccount(env: Env, brandId: string, platform: string): Promise<void> {
  if (!PLATFORMS.includes(platform as typeof PLATFORMS[number])) {
    throw new Error('只能恢復 Facebook、Instagram 或 Threads');
  }
  await ensurePausedRow(env, brandId, platform, false);
}
