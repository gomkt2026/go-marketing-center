import type { Env } from './env';
import { getSql } from './db';

export type SocialPlatform = 'facebook' | 'instagram' | 'threads';

/** Buffer 或 Go 發文前：該平台帳號是否已暫停。 */
export async function isBrandPlatformPaused(env: Env, brandId: string, platform: string): Promise<boolean> {
  const rows = await getSql(env)`
    SELECT paused FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform} AND is_primary
    LIMIT 1
  `.catch(() => []);
  if (!rows.length) {
    const fallback = await getSql(env)`
      SELECT paused FROM brand_social_accounts
      WHERE brand_id = ${brandId}::uuid AND platform::text = ${platform}
      LIMIT 1
    `.catch(() => []);
    if (fallback.length) return Boolean((fallback[0] as { paused?: boolean }).paused);
    const anyPaused = await getSql(env)`
      SELECT 1 FROM brand_social_accounts
      WHERE brand_id = ${brandId}::uuid AND paused = true
      LIMIT 1
    `.catch(() => []);
    return anyPaused.length > 0;
  }
  return Boolean((rows[0] as { paused?: boolean }).paused);
}

export async function assertBrandPlatformsActive(
  env: Env,
  brandId: string,
  platforms: string[],
): Promise<string | null> {
  for (const p of platforms) {
    if (await isBrandPlatformPaused(env, brandId, p)) {
      return `${p} 帳號已暫停，無法排程或發送`;
    }
  }
  return null;
}