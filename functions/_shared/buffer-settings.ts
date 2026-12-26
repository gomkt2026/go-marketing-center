import type { Env } from './env';
import { getSql } from './db';
import { decryptToken, encryptToken } from './crypto';
import { fetchBufferChannels, fetchBufferOrganizations, type BufferChannel } from './buffer-client';
import { brandPublishChannel, ensureBufferSchema } from './buffer-schema';
import { logActivity } from './activity';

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
  const bound = (['facebook', 'instagram', 'threads'] as const).flatMap((platform) => {
    const match = channels.find((channel) => channel.platform === platform);
    return match ? [match] : [];
  });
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
    const bound = (['facebook', 'instagram', 'threads'] as const).flatMap((platform) => {
      const match = channels.find((channel) => channel.platform === platform);
      return match ? [match] : [];
    });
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
      SET key_status = 'invalid', last_checked_at = now(), last_error = ${message}, updated_at = now()
      WHERE brand_id = ${brandId}::uuid
    `;
    throw e;
  }
  return getBufferSettingsPublic(env, brandId);
}

export async function bindBufferChannels(
  env: Env,
  brandId: string,
  channels: BufferChannel[],
): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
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

export interface PublishChannelSwitchPreview {
  publishChannel: 'go' | 'buffer';
  unpublishedGoJobs: number;
  unpublishedBufferItems: number;
  publishingNow: number;
}

export async function getPublishChannelSwitchPreview(env: Env, brandId: string): Promise<PublishChannelSwitchPreview> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const [goRows, bufferRows, publishingRows] = await Promise.all([
    sql`
      SELECT count(*)::int AS n
      FROM publishing_jobs pj
      JOIN contents c ON c.id = pj.content_id
      WHERE c.brand_id = ${brandId}::uuid
        AND pj.platform::text IN ('facebook', 'instagram', 'threads')
        AND pj.status IN ('queued', 'scheduled')
    `,
    sql`
      SELECT count(*)::int AS n
      FROM buffer_publish_queue
      WHERE brand_id = ${brandId}::uuid
        AND status IN ('queued', 'pushed_to_buffer', 'failed')
    `,
    sql`
      SELECT (
        (SELECT count(*) FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          WHERE c.brand_id = ${brandId}::uuid
            AND pj.platform::text IN ('facebook', 'instagram', 'threads')
            AND pj.status = 'publishing')
        +
        (SELECT count(*) FROM buffer_publish_queue
          WHERE brand_id = ${brandId}::uuid AND status = 'pushed_to_buffer')
      )::int AS n
    `,
  ]);
  return {
    publishChannel: await brandPublishChannel(env, brandId),
    unpublishedGoJobs: Number((goRows[0] as { n?: number } | undefined)?.n ?? 0),
    unpublishedBufferItems: Number((bufferRows[0] as { n?: number } | undefined)?.n ?? 0),
    publishingNow: Number((publishingRows[0] as { n?: number } | undefined)?.n ?? 0),
  };
}

export async function switchPublishChannel(
  env: Env,
  brandId: string,
  nextChannel: 'go' | 'buffer',
  actorUserId: string,
): Promise<BufferSettingsPublic> {
  await ensureBufferSchema(env);
  const current = await brandPublishChannel(env, brandId);
  if (current === nextChannel) return getBufferSettingsPublic(env, brandId);

  const preview = await getPublishChannelSwitchPreview(env, brandId);
  if (preview.publishingNow > 0) {
    throw new Error('目前有貼文正在發送，請等它完成後再切換發文方式');
  }
  if (current === 'go' && preview.unpublishedGoJobs > 0) {
    throw new Error(`還有 ${preview.unpublishedGoJobs} 篇 Go 直發排程尚未發出。請先取消這些排程，再切換發文方式`);
  }
  if (current === 'buffer' && preview.unpublishedBufferItems > 0) {
    throw new Error(`還有 ${preview.unpublishedBufferItems} 篇 Buffer 排程尚未完成。請先取消這些排程，再切換發文方式`);
  }

  if (nextChannel === 'buffer') {
    const settings = await getBufferSettingsPublic(env, brandId);
    if (!settings.keySet || settings.keyStatus !== 'valid') {
      throw new Error('請先儲存並確認 Buffer Key 有效，再切到 Buffer 發文');
    }
    if (!settings.channels.length) {
      throw new Error('請先綁定至少一個 Buffer 頻道，再切到 Buffer 發文');
    }
  }

  const sql = getSql(env);
  await sql`UPDATE brands SET publish_channel = ${nextChannel}, updated_at = now() WHERE id = ${brandId}::uuid`;
  await logActivity(env, {
    brandId,
    actorType: 'user',
    actorUserId,
    action: 'brand.publish_channel_changed',
    entityType: 'brand',
    entityId: brandId,
    beforeState: { publishChannel: current },
    afterState: { publishChannel: nextChannel },
  });
  return getBufferSettingsPublic(env, brandId);
}
