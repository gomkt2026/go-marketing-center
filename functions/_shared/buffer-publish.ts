import type { Env } from './env';
import { getSql } from './db';
import { getMediaBytes, mediaUrlToKey, toPublicMediaUrl } from './media';
import {
  countScheduledPosts,
  createBufferPost,
  fetchBufferPostStatus,
  uploadBufferAssetBytes,
  uploadBufferAssetFromUrl,
  type BufferPlatform,
} from './buffer-client';
import { getBufferSettingsPublic, loadBufferApiKey } from './buffer-settings';
import { ensureBufferSchema } from './buffer-schema';

const PLATFORMS: BufferPlatform[] = ['facebook', 'instagram', 'threads'];
const FREE_QUEUE_LIMIT = 10;

export interface PlatformVariant {
  platform: BufferPlatform;
  body: string;
  hashtags?: string[];
}

function clipThreads(text: string): string {
  return text.length > 500 ? `${text.slice(0, 497)}…` : text;
}

function composeText(body: string, hashtags: string[], platform: BufferPlatform): string {
  const tags = hashtags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean).map((tag) => `#${tag}`);
  const text = [body.trim(), tags.join(' ')].filter(Boolean).join('\n\n');
  return platform === 'threads' ? clipThreads(text) : text;
}

async function uploadMedia(
  env: Env,
  apiKey: string,
  organizationId: string,
  media: Array<{ url: string; kind?: string }>,
): Promise<Array<{ id: string; kind: 'image' | 'video' }>> {
  const uploaded: Array<{ id: string; kind: 'image' | 'video' }> = [];
  for (const item of media) {
    if (!item.url) continue;
    const kind = item.kind === 'video' ? 'video' : 'image';
    const publicUrl = toPublicMediaUrl(env, item.url);
    try {
      if (publicUrl) {
        const asset = await uploadBufferAssetFromUrl(apiKey, organizationId, publicUrl, kind);
        uploaded.push({ id: asset.id, kind });
        continue;
      }
    } catch {
      // Buffer 抓不到公開網址時，改由 Go 讀檔再上傳。
    }
    const key = mediaUrlToKey(item.url) || mediaUrlToKey(publicUrl);
    if (!key) throw new Error('找不到可上傳到 Buffer 的媒體檔');
    const bytes = await getMediaBytes(env, key);
    if (!bytes) throw new Error('Go 素材庫讀不到這個媒體檔');
    const filename = kind === 'video' ? 'clip.mp4' : 'image.jpg';
    const asset = await uploadBufferAssetBytes(apiKey, organizationId, bytes, filename);
    uploaded.push({ id: asset.id, kind });
  }
  return uploaded;
}

export async function enqueueApprovedPost(
  env: Env,
  params: {
    brandId: string;
    pendingId: string;
    body: string;
    hashtags: string[];
    media: Array<{ url: string; kind?: string }>;
    scheduledAt: string;
    variants?: PlatformVariant[];
    videoKind?: string | null;
  },
): Promise<{ queued: number; scheduledAt: string }> {
  await ensureBufferSchema(env);
  const settings = await getBufferSettingsPublic(env, params.brandId);
  if (!settings.keySet || settings.keyStatus !== 'valid') {
    throw new Error('這個品牌還沒接好 Buffer，請先在品牌設定貼上 Personal API Key');
  }
  const sql = getSql(env);
  let queued = 0;
  for (const platform of PLATFORMS) {
    const channel = settings.channels.find((row) => row.platform === platform);
    if (!channel) continue;
    const variant = params.variants?.find((row) => row.platform === platform);
    const body = variant?.body || params.body;
    const hashtags = variant?.hashtags ?? params.hashtags;
    if (platform === 'instagram' && !params.media.length) {
      throw new Error('Instagram 貼文需要圖片或影片');
    }
    await sql`
      INSERT INTO buffer_publish_queue (
        brand_id, pending_id, platform, channel_id, body, hashtags, media, scheduled_at, status
      ) VALUES (
        ${params.brandId}::uuid, ${params.pendingId}::uuid, ${platform}, ${channel.channelId},
        ${composeText(body, hashtags, platform)}, ${JSON.stringify(hashtags)}::jsonb,
        ${JSON.stringify(params.media)}::jsonb, ${params.scheduledAt}::timestamptz, 'queued'
      )
      ON CONFLICT (pending_id, platform) DO UPDATE SET
        body = EXCLUDED.body,
        hashtags = EXCLUDED.hashtags,
        media = EXCLUDED.media,
        scheduled_at = EXCLUDED.scheduled_at,
        status = 'queued',
        last_error = NULL,
        updated_at = now()
    `;
    queued += 1;
  }
  if (!queued) throw new Error('Buffer 尚未綁定 Facebook、Instagram 或 Threads 頻道');
  await refillBufferQueue(env, params.brandId);
  return { queued, scheduledAt: params.scheduledAt };
}

export async function refillBufferQueue(env: Env, brandId?: string): Promise<number> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = brandId
    ? await sql`
        SELECT * FROM buffer_publish_queue
        WHERE brand_id = ${brandId}::uuid AND status = 'queued'
        ORDER BY scheduled_at ASC
        LIMIT 30
      `
    : await sql`
        SELECT * FROM buffer_publish_queue
        WHERE status = 'queued'
        ORDER BY scheduled_at ASC
        LIMIT 30
      `;
  let pushed = 0;
  for (const row of rows as Array<Record<string, unknown>>) {
    const currentBrandId = String(row.brand_id);
    const apiKey = await loadBufferApiKey(env, currentBrandId);
    const settings = await getBufferSettingsPublic(env, currentBrandId);
    if (!apiKey || !settings.organizationId) continue;
    const channelId = String(row.channel_id);
    try {
      const scheduledCount = await countScheduledPosts(apiKey, settings.organizationId, channelId);
      if (scheduledCount >= FREE_QUEUE_LIMIT) continue;
      const media = Array.isArray(row.media) ? row.media as Array<{ url: string; kind?: string }> : [];
      const assets = media.length ? await uploadMedia(env, apiKey, settings.organizationId, media) : [];
      const dueAt = new Date(Math.max(Date.parse(String(row.scheduled_at)), Date.now() + 2 * 60 * 1000)).toISOString();
      const created = await createBufferPost(apiKey, {
        channelId,
        platform: String(row.platform) as BufferPlatform,
        text: String(row.body ?? ''),
        dueAt,
        assets,
      });
      await sql`
        UPDATE buffer_publish_queue
        SET status = 'pushed_to_buffer', buffer_post_id = ${created.id},
            buffer_asset_ids = ${JSON.stringify(assets.map((asset) => asset.id))}::jsonb,
            attempt_count = attempt_count + 1, last_error = NULL, updated_at = now()
        WHERE id = ${String(row.id)}::uuid
      `;
      pushed += 1;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Buffer 排程失敗';
      await sql`
        UPDATE buffer_publish_queue
        SET attempt_count = attempt_count + 1, last_error = ${message.slice(0, 400)}, updated_at = now()
        WHERE id = ${String(row.id)}::uuid
      `;
    }
  }
  return pushed;
}

export async function syncBufferMetrics(env: Env): Promise<number> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, brand_id, platform, buffer_post_id, status
    FROM buffer_publish_queue
    WHERE buffer_post_id IS NOT NULL
      AND status IN ('pushed_to_buffer', 'published')
      AND scheduled_at >= now() - interval '31 days'
    ORDER BY updated_at ASC
    LIMIT 40
  `;
  let saved = 0;
  for (const row of rows as Array<Record<string, unknown>>) {
    const apiKey = await loadBufferApiKey(env, String(row.brand_id));
    if (!apiKey || !row.buffer_post_id) continue;
    try {
      const post = await fetchBufferPostStatus(apiKey, String(row.buffer_post_id));
      if (post.status === 'sent' || post.status === 'published') {
        await sql`
          UPDATE buffer_publish_queue
          SET status = 'published', published_at = coalesce(published_at, now()), updated_at = now()
          WHERE id = ${String(row.id)}::uuid
        `;
      }
      await sql`
        INSERT INTO buffer_metric_snapshots (brand_id, queue_id, buffer_post_id, platform, metrics, metrics_updated_at)
        VALUES (
          ${String(row.brand_id)}::uuid, ${String(row.id)}::uuid, ${String(row.buffer_post_id)},
          ${String(row.platform)}, ${JSON.stringify(post.metrics)}::jsonb, ${post.metricsUpdatedAt}
        )
      `;
      saved += 1;
    } catch {
      // 單篇失敗不中斷整批。
    }
  }
  return saved;
}

export async function listBufferQueue(env: Env, brandId: string) {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  return sql`
    SELECT id, platform, status, scheduled_at, buffer_post_id, last_error, published_at
    FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid
    ORDER BY scheduled_at DESC
    LIMIT 60
  `;
}
