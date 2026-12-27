import type { Env } from './env';
import { getSql } from './db';
import { notifyAccountPaused } from './bot-notify';
import { cancelBufferQueueItem } from './buffer-publish';

const PLATFORMS = ['facebook', 'instagram', 'threads'] as const;

/** 只有平台警告、限流、驗證要求才自動暫停。 */
export function shouldAutoPauseAccount(reason: string): boolean {
  return /警告|限制|驗證|challenge|restricted|suspended|rate limit|429|captcha|checkpoint/i.test(reason);
}

async function ensurePausedRow(env: Env, brandId: string, platform: string): Promise<void> {
  const sql = getSql(env);
  const updated = await sql`
    UPDATE brand_social_accounts SET paused = true, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
    RETURNING id
  `.catch(() => []);
  if (updated.length) return;
  await sql`
    INSERT INTO brand_social_accounts (brand_id, platform, status, paused, is_primary)
    VALUES (${brandId}::uuid, ${platform}::publishing_platform, 'disconnected', true, true)
  `.catch(() => undefined);
}

/** 暫停這個品牌受影響的帳號。Buffer-only 品牌沒有社群列時也會寫入暫停狀態。 */
export async function pauseBrandAccount(env: Env, brandId: string, platform: string, reason: string): Promise<void> {
  const sql = getSql(env);
  const targets = platform === 'buffer' || !PLATFORMS.includes(platform as typeof PLATFORMS[number])
    ? [...PLATFORMS]
    : [platform];
  for (const p of targets) await ensurePausedRow(env, brandId, p);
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
