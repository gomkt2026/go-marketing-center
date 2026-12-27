import type { Env } from './env';
import { getSql } from './db';
import { notifyAccountPaused } from './bot-notify';

/** 平台警告、限制或連續失敗：暫停這個品牌受影響的帳號，撤回還沒發出的 Buffer 內容，並通知審核秘書。 */
export async function pauseBrandAccount(env: Env, brandId: string, platform: string, reason: string): Promise<void> {
  const sql = getSql(env);
  await sql`
    UPDATE brand_social_accounts SET paused = true, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
  `.catch(() => undefined);
  await sql`
    UPDATE buffer_publish_queue SET status = 'cancelled', last_error = ${`帳號已暫停：${reason}`.slice(0, 400)}, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND status IN ('queued', 'pushed_to_buffer')
      AND (${platform} = 'buffer' OR platform::text = ${platform})
  `.catch(() => undefined);
  await notifyAccountPaused(env, brandId, { platform, reason }).catch(() => undefined);
}
