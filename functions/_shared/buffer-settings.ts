import type { Env } from './env';
import { getSql } from './db';
import { decryptToken, encryptToken } from './crypto';
import { fetchBufferChannels, fetchBufferOrganizations, type BufferChannel } from './buffer-client';
import { ensureBufferSchema } from './buffer-schema';

export interface BufferSettingsPublic {
  keySet: boolean;
  keyStatus: string;
  organizationId: string | null;
  channels: BufferChannel[];
  lastCheckedAt: string | null;
  lastError: string | null;
  publishChannel: 'go' | 'buffer';
}

function parseChannels(value: unknown): BufferChannel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const item = row as Record<string, unknown>;
    const platform = String(item.platform ?? '');
    if (platform !== 'facebook' && platform !== 'instagram' && platform !== 'threads') return [];
    if (!item.channelId) return [];
    return [{
      platform,
      channelId: String(item.channelId),
      name: String(item.name ?? platform),
      service: String(item.service ?? platform),
      type: String(item.type ?? ''),
    }];
  });
}

export async function getBufferSettingsPublic(env: Env, brandId: string): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const [brandRows, settingRows] = await Promise.all([
    sql`SELECT publish_channel FROM brands WHERE id = ${brandId}::uuid LIMIT 1`,
    sql`SELECT * FROM brand_buffer_settings WHERE brand_id = ${brandId}::uuid LIMIT 1`,
  ]);
  const setting = settingRows[0] as Record<string, unknown> | undefined;
  return {
    keySet: Boolean(setting?.api_key_enc),
    keyStatus: String(setting?.key_status ?? 'unset'),
    organizationId: setting?.buffer_org_id ? String(setting.buffer_org_id) : null,
    channels: parseChannels(setting?.channels),
    lastCheckedAt: setting?.last_checked_at ? String(setting.last_checked_at) : null,
    lastError: setting?.last_error ? String(setting.last_error) : null,
    publishChannel: (brandRows[0] as { publish_channel?: string } | undefined)?.publish_channel === 'buffer' ? 'buffer' : 'go',
  };
}

export async function loadBufferApiKey(env: Env, brandId: string): Promise<string | null> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`SELECT api_key_enc FROM brand_buffer_settings WHERE brand_id = ${brandId}::uuid LIMIT 1`;
  const enc = (rows[0] as { api_key_enc?: string } | undefined)?.api_key_enc;
  if (!enc) return null;
  return decryptToken(env, enc);
}

/** 保留使用者選過的帳號。整個品牌都還沒選過時，才把只有一個可選的平台自動帶入，其餘留給使用者選。 */
export function keepChosenChannels(available: BufferChannel[], chosen: BufferChannel[]): BufferChannel[] {
  return (['facebook', 'instagram', 'threads'] as const).flatMap((platform) => {
    const options = available.filter((channel) => channel.platform === platform);
    const before = chosen.find((channel) => channel.platform === platform);
    const kept = before && options.find((channel) => channel.channelId === before.channelId);
    if (kept) return [kept];
    return !chosen.length && options.length === 1 ? [options[0]] : [];
  });
}

/** 這把 Key 看得到的所有社群帳號。 */
export async function listAvailableBufferChannels(env: Env, brandId: string): Promise<BufferChannel[]> {
  const apiKey = await loadBufferApiKey(env, brandId);
  if (!apiKey) return [];
  const settings = await getBufferSettingsPublic(env, brandId);
  const organizationId = settings.organizationId || (await fetchBufferOrganizations(apiKey))[0];
  if (!organizationId) throw new Error('找不到 Buffer 組織');
  return fetchBufferChannels(apiKey, organizationId);
}

export async function saveBufferApiKey(
  env: Env,
  brandId: string,
  apiKey: string,
): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error('請貼上 Buffer Personal API Key');
  const orgIds = await fetchBufferOrganizations(trimmed);
  if (!orgIds.length) throw new Error('這把 Key 找不到 Buffer 組織');
  const organizationId = orgIds[0];
  const channels = await fetchBufferChannels(trimmed, organizationId);
  const bound = keepChosenChannels(channels, (await getBufferSettingsPublic(env, brandId)).channels);
  const sql = getSql(env);
  const enc = await encryptToken(env, trimmed);
  await sql`
    INSERT INTO brand_buffer_settings (
      brand_id, api_key_enc, api_key_set_at, buffer_org_id, channels, key_status, last_checked_at, last_error, updated_at
    ) VALUES (
      ${brandId}::uuid, ${enc}, now(), ${organizationId}, ${JSON.stringify(bound)}::jsonb,
      'valid', now(), NULL, now()
    )
    ON CONFLICT (brand_id) DO UPDATE SET
      api_key_enc = EXCLUDED.api_key_enc,
      api_key_set_at = now(),
      buffer_org_id = EXCLUDED.buffer_org_id,
      channels = EXCLUDED.channels,
      key_status = 'valid',
      last_checked_at = now(),
      last_error = NULL,
      updated_at = now()
  `;
  return getBufferSettingsPublic(env, brandId);
}

export async function refreshBufferChannels(env: Env, brandId: string): Promise<BufferSettingsPublic> {
  const apiKey = await loadBufferApiKey(env, brandId);
  if (!apiKey) throw new Error('尚未設定 Buffer API Key');
  try {
    const current = await getBufferSettingsPublic(env, brandId);
    const organizationId = current.organizationId || (await fetchBufferOrganizations(apiKey))[0];
    if (!organizationId) throw new Error('找不到 Buffer 組織');
    const channels = await fetchBufferChannels(apiKey, organizationId);
    const bound = keepChosenChannels(channels, current.channels);
    const sql = getSql(env);
    await sql`
      UPDATE brand_buffer_settings
      SET buffer_org_id = ${organizationId}, channels = ${JSON.stringify(bound)}::jsonb,
          key_status = 'valid', last_checked_at = now(), last_error = NULL, updated_at = now()
      WHERE brand_id = ${brandId}::uuid
    `;
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Buffer 連線失敗';
    await getSql(env)`
      UPDATE brand_buffer_settings
      SET key_status = CASE WHEN ${message.includes('無效')} THEN 'invalid' ELSE key_status END, last_checked_at = now(), last_error = ${message}, updated_at = now()
      WHERE brand_id = ${brandId}::uuid
    `;
    throw e;
  }
  return getBufferSettingsPublic(env, brandId);
}

export async function bindBufferChannels(
  env: Env,
  brandId: string,
  channelIds: string[],
): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
  const available = await listAvailableBufferChannels(env, brandId);
  const channels = [...new Set(channelIds)].map((id) => {
    const found = available.find((channel) => channel.channelId === id);
    if (!found) throw new Error('選到的帳號不在這把 Buffer Key 裡，請重新整理帳號清單');
    return found;
  });
  if (new Set(channels.map((channel) => channel.platform)).size !== channels.length) {
    throw new Error('每個平台只能選一個帳號');
  }
  if (!channels.length) throw new Error('請至少選一個帳號');
  const sql = getSql(env);
  await sql`
    UPDATE brand_buffer_settings
    SET channels = ${JSON.stringify(channels)}::jsonb, updated_at = now()
    WHERE brand_id = ${brandId}::uuid
  `;
  return getBufferSettingsPublic(env, brandId);
}

export async function clearBufferApiKey(env: Env, brandId: string): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  await sql`
    UPDATE brand_buffer_settings
    SET api_key_enc = NULL, api_key_set_at = NULL, key_status = 'unset', last_error = NULL, updated_at = now()
    WHERE brand_id = ${brandId}::uuid
  `;
  return getBufferSettingsPublic(env, brandId);
}
