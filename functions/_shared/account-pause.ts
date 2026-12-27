import type { Env } from './env';
import { getSql } from './db';
import { notifyAccountPaused } from './bot-notify';
import { cancelBufferQueueItem } from './buffer-publish';

/** 平台警告、限制或連續失敗：暫停這個品牌受影響的帳號，撤回還沒發出的 Buffer 內容，並通知審核秘書。 */
export async function pauseBrandAccount(env: Env, brandId: string, platform: string, reason: string): Promise<void> {
  const sql = getSql(env);
  await sql`
    UPDATE brand_social_accounts SET paused = true, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
  `.catch(() => undefined);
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
