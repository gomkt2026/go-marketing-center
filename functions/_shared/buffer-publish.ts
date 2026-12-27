import type { Env } from './env';
import { getSql } from './db';
import { getMediaBytes, mediaUrlToKey, toPublicMediaUrl } from './media';
import {
  countScheduledPosts,
  createBufferPost,
  deleteBufferPost,
  fetchBufferPostStatus,
  uploadBufferAssetBytes,
  uploadBufferAssetFromUrl,
  type BufferPlatform,
} from './buffer-client';
import { getBufferSettingsPublic, loadBufferApiKey } from './buffer-settings';
import { ensureBufferSchema } from './buffer-schema';
import { cleanMedia, mediaForPlatform, mediaProblems, type PostMedia } from './post-media';

const PLATFORMS: BufferPlatform[] = ['facebook', 'instagram', 'threads'];
const FREE_QUEUE_LIMIT = 10;
/** 超過這個數量，上傳時間可能比網頁等得久，改由排程程式送進 Buffer。 */
const INLINE_MEDIA_LIMIT = 3;
const UPLOAD_BATCH = 4;

export interface PlatformVariant {
  platform: BufferPlatform;
  body: string;
  hashtags?: string[];
}

function clipThreads(text: string): string {
  return text.length > 500 ? `${text.slice(0, 497)}…` : text;
}

export function composeText(body: string, hashtags: string[], platform: BufferPlatform): string {
  const tags = hashtags.map((tag) => tag.replace(/^#/, '').trim()).filter(Boolean).map((tag) => `#${tag}`);
  const text = [body.trim(), tags.join(' ')].filter(Boolean).join('\n\n');
  return platform === 'threads' ? clipThreads(text) : text;
}

type UploadedAsset = { id: string; kind: 'image' | 'video' };

async function uploadOne(env: Env, apiKey: string, organizationId: string, item: PostMedia): Promise<UploadedAsset> {
  const { kind } = item;
  const publicUrl = toPublicMediaUrl(env, item.url);
  let reason = '找不到可上傳到 Buffer 的媒體檔';
  try {
    if (publicUrl) return { id: (await uploadBufferAssetFromUrl(apiKey, organizationId, publicUrl, kind)).id, kind };
  } catch (e) {
    // Buffer 抓不到公開網址時，改由 Go 讀檔再上傳。
    if (e instanceof Error) reason = e.message;
  }
  const key = mediaUrlToKey(item.url) || mediaUrlToKey(publicUrl);
  if (!key) throw new Error(reason);
  const bytes = await getMediaBytes(env, key);
  if (!bytes) throw new Error('Go 素材庫讀不到這個媒體檔');
  const filename = kind === 'video' ? 'clip.mp4' : 'image.jpg';
  return { id: (await uploadBufferAssetBytes(apiKey, organizationId, bytes, filename)).id, kind };
}

/** 回傳順序跟送審時一樣。同一輪裡三個平台共用同一份上傳，不重傳。 */
async function uploadMedia(
  env: Env,
  apiKey: string,
  organizationId: string,
  media: PostMedia[],
  uploads: Map<string, UploadedAsset>,
): Promise<UploadedAsset[]> {
  const keyOf = (item: PostMedia) => `${organizationId}|${item.kind}|${item.url}`;
  const missing = [...new Map(media.filter((item) => !uploads.has(keyOf(item))).map((item) => [keyOf(item), item])).entries()];
  for (let i = 0; i < missing.length; i += UPLOAD_BATCH) {
    await Promise.all(missing.slice(i, i + UPLOAD_BATCH).map(async ([key, item]) => {
      uploads.set(key, await uploadOne(env, apiKey, organizationId, item));
    }));
  }
  return media.map((item) => uploads.get(keyOf(item))!);
}

function resolvePlatforms(platforms?: string[] | null): BufferPlatform[] {
  const requested = (platforms ?? []).filter((platform): platform is BufferPlatform => (
    platform === 'facebook' || platform === 'instagram' || platform === 'threads'
  ));
  return requested.length ? [...new Set(requested)] : [...PLATFORMS];
}

async function rollbackQueuedPending(env: Env, pendingId: string): Promise<void> {
  const sql = getSql(env);
  await sql`
    UPDATE buffer_publish_queue
    SET status = 'cancelled', updated_at = now()
    WHERE pending_id = ${pendingId}::uuid AND status = 'queued'
  `;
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
    platforms?: string[] | null;
  },
): Promise<{ queued: number; scheduledAt: string }> {
  await ensureBufferSchema(env);
  const settings = await getBufferSettingsPublic(env, params.brandId);
  if (!settings.keySet || settings.keyStatus !== 'valid') {
    throw new Error('這個品牌還沒接好 Buffer，請先到「社群發文設定」貼上 Personal API Key');
  }
  const platforms = resolvePlatforms(params.platforms);
  const { assertBrandPlatformsActive } = await import('./platform-pause');
  const pauseIssue = await assertBrandPlatformsActive(env, params.brandId, platforms);
  if (pauseIssue) throw new Error(pauseIssue);
  const media = cleanMedia(params.media);
  const problems = mediaProblems(platforms, media, 'buffer');
  if (problems.length) throw new Error(problems.join('；'));
  const prepared: Array<{
    platform: BufferPlatform;
    channelId: string;
    body: string;
    hashtags: string[];
  }> = [];
  for (const platform of platforms) {
    const channel = settings.channels.find((row) => row.platform === platform);
    if (!channel) throw new Error(`Buffer 尚未綁定 ${platform} 頻道`);
    const variant = params.variants?.find((row) => row.platform === platform);
    prepared.push({
      platform,
      channelId: channel.channelId,
      body: variant?.body || params.body,
      hashtags: variant?.hashtags ?? params.hashtags,
    });
  }
  const sql = getSql(env);
  try {
    for (const row of prepared) {
      await sql`
        INSERT INTO buffer_publish_queue (
          brand_id, pending_id, platform, channel_id, body, hashtags, media, scheduled_at, status, video_kind
        ) VALUES (
          ${params.brandId}::uuid, ${params.pendingId}::uuid, ${row.platform}, ${row.channelId},
          ${composeText(row.body, row.hashtags, row.platform)}, ${JSON.stringify(row.hashtags)}::jsonb,
          ${JSON.stringify(mediaForPlatform(row.platform, media))}::jsonb, ${params.scheduledAt}::timestamptz, 'queued',
          ${params.videoKind ?? null}
        )
        ON CONFLICT (pending_id, platform) DO UPDATE SET
          body = EXCLUDED.body,
          hashtags = EXCLUDED.hashtags,
          media = EXCLUDED.media,
          scheduled_at = EXCLUDED.scheduled_at,
          video_kind = EXCLUDED.video_kind,
          status = 'queued',
          buffer_post_id = NULL,
          attempt_count = 0,
          last_error = NULL,
          updated_at = now()
        WHERE buffer_publish_queue.status IN ('queued', 'failed', 'cancelled')
      `;
    }
  } catch (e) {
    await rollbackQueuedPending(env, params.pendingId);
    throw e;
  }
  if (media.length <= INLINE_MEDIA_LIMIT) await refillBufferQueue(env, params.brandId);
  return { queued: prepared.length, scheduledAt: params.scheduledAt };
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
  const uploads = new Map<string, UploadedAsset>();
  for (const row of rows as Array<Record<string, unknown>>) {
    const currentBrandId = String(row.brand_id);
    const platform = String(row.platform);
    const { isBrandPlatformPaused } = await import('./platform-pause');
    if (await isBrandPlatformPaused(env, currentBrandId, platform)) {
      await sql`
        UPDATE buffer_publish_queue
        SET last_error = '平台帳號已暫停', updated_at = now()
        WHERE id = ${String(row.id)}::uuid AND status = 'queued'
      `;
      continue;
    }
    const apiKey = await loadBufferApiKey(env, currentBrandId);
    const settings = await getBufferSettingsPublic(env, currentBrandId);
    if (!apiKey || !settings.organizationId) continue;
    const channelId = String(row.channel_id);
    try {
      const claimed = await sql`
        UPDATE buffer_publish_queue
        SET attempt_count = attempt_count + 1, last_error = NULL, updated_at = now()
        WHERE id = ${String(row.id)}::uuid AND status = 'queued'
          AND (attempt_count = 0 OR updated_at < now() - interval '4 minutes')
        RETURNING id
      `;
      if (!claimed[0]) continue; // 另一個程序正在送這篇
      let scheduledCount = 0;
      try {
        scheduledCount = await countScheduledPosts(apiKey, settings.organizationId, channelId);
      } catch (e) {
        const message = e instanceof Error ? e.message : '無法讀取 Buffer 排程數';
        await sql`
          UPDATE buffer_publish_queue
          SET last_error = ${message.slice(0, 300)}, status = 'failed', updated_at = now()
          WHERE id = ${String(row.id)}::uuid AND status = 'queued'
        `;
        const { notifyPublishResult } = await import('./bot-notify');
        await notifyPublishResult(env, currentBrandId, {
          id: String(row.pending_id ?? row.id),
          ok: false,
          kind: 'post',
          contentType: row.video_kind ? '影片審核' : '文章審核',
          error: message,
        }).catch(() => undefined);
        continue;
      }
      if (scheduledCount >= FREE_QUEUE_LIMIT) {
        await sql`
          UPDATE buffer_publish_queue
          SET attempt_count = 0, last_error = ${`Buffer 已排滿 ${FREE_QUEUE_LIMIT} 篇，前面的發出後會自動送進去`}, updated_at = now()
          WHERE id = ${String(row.id)}::uuid AND status = 'queued'
        `;
        continue;
      }
      const assets = await uploadMedia(env, apiKey, settings.organizationId, cleanMedia(row.media), uploads);
      const dueAt = new Date(Math.max(new Date(row.scheduled_at as string).getTime(), Date.now() + 2 * 60 * 1000)).toISOString();
      const created = await createBufferPost(apiKey, {
        channelId,
        platform: String(row.platform) as BufferPlatform,
        text: String(row.body ?? ''),
        dueAt,
        assets,
        videoKind: row.video_kind ? String(row.video_kind) : null,
      });
      const saved = await sql`
        UPDATE buffer_publish_queue
        SET status = 'pushed_to_buffer', buffer_post_id = ${created.id},
            scheduled_at = ${dueAt}::timestamptz,
            buffer_asset_ids = ${JSON.stringify(assets.map((asset) => asset.id))}::jsonb,
            last_error = NULL, updated_at = now()
        WHERE id = ${String(row.id)}::uuid AND status = 'queued'
        RETURNING id
      `;
      if (!saved[0]) {
        // 上傳途中被取消，剛建立的 Buffer 貼文要收回，不然取消了還是會發出去。
        await deleteBufferPost(apiKey, created.id);
        continue;
      }
      pushed += 1;
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Buffer 排程失敗';
      await sql`
        UPDATE buffer_publish_queue
        SET attempt_count = attempt_count + 1, last_error = ${message.slice(0, 400)}, updated_at = now(),
            status = CASE WHEN scheduled_at < now() - interval '6 hours' THEN 'failed' ELSE status END
        WHERE id = ${String(row.id)}::uuid AND status = 'queued'
      `;
      const { pauseBrandAccount, shouldAutoPauseAccount } = await import('./account-pause');
      if (shouldAutoPauseAccount(message)) {
        try {
          await pauseBrandAccount(env, String(row.brand_id), String(row.platform ?? 'buffer'), message);
        } catch (pauseError) {
          const pauseMessage = pauseError instanceof Error ? pauseError.message : '自動暫停寫入失敗';
          await sql`
            UPDATE buffer_publish_queue
            SET last_error = ${`${message}；${pauseMessage}`.slice(0, 400)}, updated_at = now()
            WHERE id = ${String(row.id)}::uuid
          `.catch(() => undefined);
          throw pauseError;
        }
      }
    }
  }
  return pushed;
}

export async function syncBufferMetrics(env: Env): Promise<number> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, brand_id, content_id, platform, buffer_post_id, status
    FROM buffer_publish_queue
    WHERE buffer_post_id IS NOT NULL
      AND status IN ('pushed_to_buffer', 'published')
      AND scheduled_at >= now() - interval '31 days'
    ORDER BY last_metrics_sync_at ASC NULLS FIRST, scheduled_at ASC
    LIMIT 40
  `;
  let saved = 0;
  for (const row of rows as Array<Record<string, unknown>>) {
    const apiKey = await loadBufferApiKey(env, String(row.brand_id));
    if (!apiKey || !row.buffer_post_id) continue;
    try {
      const post = await fetchBufferPostStatus(apiKey, String(row.buffer_post_id));
      const { applyBufferStatus } = await import('./publish-channel');
      await applyBufferStatus(env, { id: String(row.id), content_id: row.content_id ? String(row.content_id) : null }, post.status);
      await sql`
        INSERT INTO buffer_metric_snapshots (
          brand_id, queue_id, buffer_post_id, platform, metrics, metrics_updated_at, snapshot_date
        ) VALUES (
          ${String(row.brand_id)}::uuid, ${String(row.id)}::uuid, ${String(row.buffer_post_id)},
          ${String(row.platform)}, ${JSON.stringify(post.metrics)}::jsonb, ${post.metricsUpdatedAt},
          (now() AT TIME ZONE 'Asia/Taipei')::date
        )
        ON CONFLICT (buffer_post_id, snapshot_date) DO UPDATE SET
          metrics = EXCLUDED.metrics,
          metrics_updated_at = EXCLUDED.metrics_updated_at,
          captured_at = now()
      `;
      await sql`
        UPDATE buffer_publish_queue
        SET last_metrics_sync_at = now()
        WHERE id = ${String(row.id)}::uuid
      `;
      saved += 1;
    } catch {
      // 單篇失敗不中斷整批。
    }
  }
  return saved;
}

export async function cancelBufferQueueItem(
  env: Env,
  brandId: string,
  queueId: string,
): Promise<{ ok: boolean; error?: string }> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, status, buffer_post_id
    FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid
      AND (id = ${queueId}::uuid OR pending_id = ${queueId}::uuid)
  `;
  if (!rows.length) return { ok: false, error: '找不到這則 Buffer 排程' };
  const apiKey = await loadBufferApiKey(env, brandId);
  const items = rows as Array<{ id: string; status: string; buffer_post_id: string | null }>;
  for (const row of items) {
    if (row.status === 'published') {
      return { ok: false, error: '這篇已有平台發布，不能只取消一部分' };
    }
    if (!['queued', 'pushed_to_buffer', 'failed', 'cancelled'].includes(row.status)) {
      return { ok: false, error: '這則已不能取消' };
    }
    if (row.buffer_post_id) {
      if (!apiKey) return { ok: false, error: 'Buffer Key 已清除，無法取消已送出的 Buffer 排程' };
      const post = await fetchBufferPostStatus(apiKey, row.buffer_post_id);
      if (post.status === 'sent' || post.status === 'published') {
        await sql`
          UPDATE buffer_publish_queue
          SET status = 'published', published_at = coalesce(published_at, now()), updated_at = now()
          WHERE id = ${row.id}::uuid
        `;
        return { ok: false, error: '這篇已有平台發布，不能只取消一部分' };
      }
    }
  }
  for (const row of items) {
    if (row.status === 'cancelled') continue;
    if (row.buffer_post_id) {
      if (!apiKey) return { ok: false, error: 'Buffer Key 已清除，無法取消已送出的 Buffer 排程' };
      await deleteBufferPost(apiKey, row.buffer_post_id);
    }
    await sql`
      UPDATE buffer_publish_queue
      SET status = 'cancelled', updated_at = now()
      WHERE id = ${row.id}::uuid
    `;
  }
  return { ok: true };
}

/** 內容已經排進 Buffer 時，退回、重寫之前要先把它從 Buffer 收回。 */
export async function cancelBufferForContent(env: Env, brandId: string, contentId: string): Promise<{ ok: boolean; error?: string }> {
  await ensureBufferSchema(env);
  const rows = await getSql(env)`
    SELECT id FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid AND content_id = ${contentId}::uuid AND status IN ('queued', 'pushed_to_buffer')
  ` as Array<{ id: string }>;
  for (const row of rows) {
    const result = await cancelBufferQueueItem(env, brandId, row.id)
      .catch((e) => ({ ok: false, error: e instanceof Error ? e.message : '取消失敗' }));
    if (!result.ok) return { ok: false, error: `Buffer 排程取消失敗：${result.error}` };
  }
  return { ok: true };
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
