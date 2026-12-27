import type { Env } from './env';
import { getSql } from './db';
import { logActivity } from './activity';
import { fetchBufferPostStatus, type BufferPlatform } from './buffer-client';
import { brandPublishChannel, ensureBufferSchema } from './buffer-schema';
import { getBufferSettingsPublic, loadBufferApiKey, type BufferSettingsPublic } from './buffer-settings';
import { cancelBufferQueueItem, composeText, refillBufferQueue } from './buffer-publish';
import { getGoAccounts, type ConnectionAccount } from './connection-state';

export type PublishChannel = 'go' | 'buffer';

const PLATFORM_LABEL: Record<BufferPlatform, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };
const SOCIAL: BufferPlatform[] = ['facebook', 'instagram', 'threads'];

export function isSocialPlatform(value: unknown): value is BufferPlatform {
  return SOCIAL.includes(value as BufferPlatform);
}

export interface UnpublishedItem {
  id: string;
  platform: BufferPlatform;
  title: string;
  scheduledAt: string;
  hasMedia: boolean;
}

export interface PublishChannelSwitchPreview {
  publishChannel: PublishChannel;
  /** 目前發文方式還沒發出的排程 */
  unpublished: UnpublishedItem[];
  publishingNow: number;
  goAccounts: ConnectionAccount[];
  /** 照目前選好的帳號，還不能切換的原因 */
  blockers: string[];
}

// ---------------------------------------------------------------------------
// 每個平台現在能不能發
// ---------------------------------------------------------------------------

export interface PlatformReadiness {
  ready: boolean;
  account: string | null;
  reason: string | null;
}

function bufferReadiness(settings: BufferSettingsPublic, platform: BufferPlatform): PlatformReadiness {
  if (!settings.keySet) return { ready: false, account: null, reason: '還沒設定 Buffer Key' };
  if (settings.keyStatus !== 'valid') return { ready: false, account: null, reason: 'Buffer Key 無效，請更換 Key' };
  const channel = settings.channels.find((row) => row.platform === platform);
  if (!channel) return { ready: false, account: null, reason: `Buffer 還沒選 ${PLATFORM_LABEL[platform]} 帳號` };
  return { ready: true, account: channel.name, reason: null };
}

function goReadiness(accounts: ConnectionAccount[], platform: BufferPlatform): PlatformReadiness {
  const mine = accounts.filter((row) => row.platform === platform);
  const ok = mine.find((row) => row.state === 'connected');
  if (ok) return { ready: true, account: ok.name, reason: null };
  return {
    ready: false,
    account: null,
    reason: mine.some((row) => row.state === 'needs_reconnect')
      ? `${PLATFORM_LABEL[platform]} 需要重新連線`
      : `${PLATFORM_LABEL[platform]} 還沒連上`,
  };
}

export async function getPlatformReadiness(
  env: Env,
  brandId: string,
  channel?: PublishChannel,
): Promise<{ channel: PublishChannel; platforms: Record<BufferPlatform, PlatformReadiness> }> {
  const settings = await getBufferSettingsPublic(env, brandId);
  const active = channel ?? settings.publishChannel;
  const accounts = active === 'go' ? await getGoAccounts(env, brandId) : [];
  const read = (platform: BufferPlatform) => (
    active === 'buffer' ? bufferReadiness(settings, platform) : goReadiness(accounts, platform)
  );
  return {
    channel: active,
    platforms: { facebook: read('facebook'), instagram: read('instagram'), threads: read('threads') },
  };
}

// ---------------------------------------------------------------------------
// Go 排程單 → Buffer
// ---------------------------------------------------------------------------

/**
 * 產稿、審核、重試都先建 publishing_jobs。品牌用 Buffer 時，在這裡轉進 Buffer 佇列，
 * 不然 Go 不發、Buffer 也沒收到，稿子會卡住。
 */
export async function routeGoJobsToBuffer(env: Env, brandId?: string): Promise<number> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const rows = await sql`
    SELECT pj.id, pj.content_id, pj.platform::text AS platform, pj.scheduled_at, c.brand_id,
           cv.body, cv.hashtags, c.generation_prompt_meta->>'replyBody' AS reply_body,
           pj.scheduled_at < now() - interval '1 day' AS stale,
           (SELECT coalesce(json_agg(json_build_object('url', a.file_url, 'kind', a.asset_type::text)), '[]'::json)
              FROM (
                SELECT file_url, asset_type FROM content_assets
                WHERE content_version_id = pj.content_version_id
                  AND asset_type::text IN ('image', 'video') AND file_url IS NOT NULL
                ORDER BY (asset_type::text = 'video') DESC, created_at
                LIMIT 1
              ) a) AS media
    FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    JOIN brands b ON b.id = c.brand_id
    LEFT JOIN content_versions cv ON cv.id = pj.content_version_id
    WHERE b.publish_channel = 'buffer'
      AND (${brandId ?? null}::uuid IS NULL OR b.id = ${brandId ?? null}::uuid)
      AND pj.platform::text IN ('facebook', 'instagram', 'threads')
      AND pj.status IN ('queued', 'scheduled')
      AND pj.scheduled_at IS NOT NULL
    ORDER BY pj.scheduled_at
    LIMIT 100
  ` as Array<{
    id: string; content_id: string; platform: BufferPlatform; scheduled_at: string; brand_id: string;
    body: string | null; hashtags: unknown; reply_body: string | null; stale: boolean;
    media: Array<{ url: string; kind: string }>;
  }>;

  const settingsByBrand = new Map<string, BufferSettingsPublic>();
  let moved = 0;
  for (const row of rows) {
    let settings = settingsByBrand.get(row.brand_id);
    if (!settings) {
      settings = await getBufferSettingsPublic(env, row.brand_id);
      settingsByBrand.set(row.brand_id, settings);
    }
    const media = Array.isArray(row.media) ? row.media : [];
    const ready = bufferReadiness(settings, row.platform);
    const problem = row.stale ? '超過預定時間一天還沒送進 Buffer，沒有自動補發'
      : !row.body?.trim() ? '內容缺少貼文全文'
        : row.platform === 'instagram' && !media.length ? 'Instagram 貼文需要圖片或影片'
          : ready.reason;
    if (problem) {
      await sql`
        WITH hit AS (
          UPDATE publishing_jobs SET status = 'failed', updated_at = now()
          WHERE id = ${row.id}::uuid AND status IN ('queued', 'scheduled')
          RETURNING id
        )
        INSERT INTO publishing_logs (publishing_job_id, event, detail)
        SELECT id, 'failed', ${problem} FROM hit
      `;
      continue;
    }
    const channel = settings.channels.find((item) => item.platform === row.platform)!;
    // Go 發 Threads 時不帶主題標籤，串文第二則另外回覆；Buffer 沒有自動回覆，接在內文後面。
    const reply = row.platform === 'threads' ? row.reply_body?.trim() : '';
    const base = reply && row.body!.length + reply.length + 2 <= 500 ? `${row.body}\n\n${reply}` : row.body!;
    const hashtags = row.platform !== 'threads' && Array.isArray(row.hashtags) ? row.hashtags.map(String) : [];
    // 收單和入列在同一句完成，不會一篇送兩次，也不會兩邊都沒有。
    const done = await sql`
      WITH hit AS (
        UPDATE publishing_jobs SET status = 'cancelled', updated_at = now()
        WHERE id = ${row.id}::uuid AND status IN ('queued', 'scheduled')
        RETURNING id
      ), note AS (
        INSERT INTO publishing_logs (publishing_job_id, event, detail)
        SELECT id, 'cancelled', '改由 Buffer 發布' FROM hit
      )
      INSERT INTO buffer_publish_queue (
        brand_id, content_id, platform, channel_id, body, hashtags, media, scheduled_at, status
      )
      SELECT ${row.brand_id}::uuid, ${row.content_id}::uuid, ${row.platform}, ${channel.channelId},
             ${composeText(base, hashtags, row.platform)}, ${JSON.stringify(hashtags)}::jsonb,
             ${JSON.stringify(media)}::jsonb, ${row.scheduled_at}::timestamptz, 'queued'
      FROM hit
      RETURNING id
    `;
    if (!done.length) continue;
    await sql`
      UPDATE contents SET status = 'scheduled', updated_at = now()
      WHERE id = ${row.content_id}::uuid AND status <> 'published'
    `;
    moved += 1;
  }
  return moved;
}

/** Buffer 佇列 → Go 排程單。只處理已經從 Buffer 取消（或失敗）的那一筆。 */
export async function moveQueueItemToGo(env: Env, brandId: string, queueId: string): Promise<boolean> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, content_id, platform, body, media, scheduled_at, pending_id
    FROM buffer_publish_queue
    WHERE id = ${queueId}::uuid AND brand_id = ${brandId}::uuid AND status IN ('cancelled', 'failed')
  ` as Array<{
    id: string; content_id: string | null; platform: BufferPlatform; body: string;
    media: Array<{ url: string; kind?: string }>; scheduled_at: string; pending_id: string | null;
  }>;
  const row = rows[0];
  if (!row) return false;

  if (row.content_id) {
    const made = await sql`
      WITH v AS (
        SELECT id FROM content_versions WHERE content_id = ${row.content_id}::uuid
        ORDER BY version_number DESC LIMIT 1
      ), done AS (
        UPDATE buffer_publish_queue SET status = 'cancelled', updated_at = now() WHERE id = ${row.id}::uuid
      ), c AS (
        UPDATE contents SET status = 'scheduled', updated_at = now() WHERE id = ${row.content_id}::uuid
      )
      INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
      SELECT ${row.content_id}::uuid, v.id, ${row.platform}::publishing_platform, 'scheduled',
             greatest(${row.scheduled_at}::timestamptz, now() + interval '10 minutes')
      FROM v
      RETURNING id
    `;
    return made.length > 0;
  }

  // 執行端送來的稿沒有內容紀錄，補建一份，之後在行程表和發布紀錄才看得到。
  const media = (Array.isArray(row.media) ? row.media : [])
    .filter((item) => item?.url)
    .map((item) => ({ url: item.url, kind: item.kind === 'video' ? 'video' : 'image' }));
  const made = await sql`
    WITH done AS (
      UPDATE buffer_publish_queue SET status = 'cancelled', updated_at = now() WHERE id = ${row.id}::uuid
    ), c AS (
      INSERT INTO contents (brand_id, content_type, target_platform, title, status, generation_prompt_meta)
      VALUES (
        ${brandId}::uuid, ${row.platform === 'instagram' ? 'image' : 'article'}, ${row.platform},
        ${row.body.split('\n')[0].slice(0, 40) || '貼文'}, 'scheduled',
        ${JSON.stringify({ source: 'approved_flow', pendingId: row.pending_id })}::jsonb
      )
      RETURNING id
    ), v AS (
      INSERT INTO content_versions (content_id, version_number, body, hashtags, cta)
      SELECT id, 1, ${row.body}, '[]'::jsonb, '' FROM c
      RETURNING id, content_id
    ), a AS (
      INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
      SELECT v.id, (m->>'kind')::asset_type, m->>'url', '{"source":"approved_flow"}'::jsonb
      FROM v, jsonb_array_elements(${JSON.stringify(media)}::jsonb) m
    )
    INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, scheduled_at)
    SELECT v.content_id, v.id, ${row.platform}::publishing_platform, 'scheduled',
           greatest(${row.scheduled_at}::timestamptz, now() + interval '10 minutes')
    FROM v
    RETURNING id
  `;
  return made.length > 0;
}

// ---------------------------------------------------------------------------
// 更換發文方式
// ---------------------------------------------------------------------------

/** 時間已到的 Buffer 貼文先跟 Buffer 對一次，才分得出「正在發送」和「已經發完」。 */
async function syncDueBufferItems(env: Env, brandId: string): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, buffer_post_id, content_id FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid AND status = 'pushed_to_buffer'
      AND buffer_post_id IS NOT NULL AND scheduled_at <= now()
    ORDER BY scheduled_at DESC LIMIT 20
  ` as Array<{ id: string; buffer_post_id: string; content_id: string | null }>;
  if (!rows.length) return;
  const apiKey = await loadBufferApiKey(env, brandId);
  if (!apiKey) return;
  for (const row of rows) {
    const post = await fetchBufferPostStatus(apiKey, row.buffer_post_id).catch(() => null);
    if (!post) continue;
    await applyBufferStatus(env, row, post.status);
  }
}

export async function applyBufferStatus(
  env: Env,
  row: { id: string; content_id?: string | null },
  status: string,
): Promise<void> {
  const sql = getSql(env);
  if (status === 'sent' || status === 'published') {
    await sql`
      UPDATE buffer_publish_queue
      SET status = 'published', published_at = coalesce(published_at, now()), last_error = NULL, updated_at = now()
      WHERE id = ${row.id}::uuid
    `;
    if (row.content_id) {
      await sql`UPDATE contents SET status = 'published', updated_at = now() WHERE id = ${row.content_id}::uuid AND status = 'scheduled'`;
    }
  } else if (status === 'error') {
    await sql`
      UPDATE buffer_publish_queue
      SET status = 'failed', last_error = 'Buffer 發布失敗，請到 Buffer 後台看原因', updated_at = now()
      WHERE id = ${row.id}::uuid AND status = 'pushed_to_buffer'
    `;
  }
}

async function listUnpublished(env: Env, brandId: string, channel: PublishChannel): Promise<UnpublishedItem[]> {
  const sql = getSql(env);
  const rows = channel === 'go'
    ? await sql`
        SELECT pj.id, pj.platform::text AS platform, coalesce(c.title, '') AS title, pj.scheduled_at,
               EXISTS (
                 SELECT 1 FROM content_assets a
                 WHERE a.content_version_id = pj.content_version_id AND a.asset_type::text IN ('image', 'video')
               ) AS has_media
        FROM publishing_jobs pj
        JOIN contents c ON c.id = pj.content_id
        WHERE c.brand_id = ${brandId}::uuid
          AND pj.platform::text IN ('facebook', 'instagram', 'threads')
          AND pj.status IN ('queued', 'scheduled') AND pj.scheduled_at IS NOT NULL
        ORDER BY pj.scheduled_at
      `
    : await sql`
        SELECT q.id, q.platform, coalesce(c.title, p.title, split_part(q.body, E'\n', 1)) AS title, q.scheduled_at,
               jsonb_array_length(q.media) > 0 AS has_media
        FROM buffer_publish_queue q
        LEFT JOIN contents c ON c.id = q.content_id
        LEFT JOIN pending_confirmations p ON p.id = q.pending_id
        WHERE q.brand_id = ${brandId}::uuid AND q.status IN ('queued', 'pushed_to_buffer')
        ORDER BY q.scheduled_at
      `;
  return (rows as Array<{ id: string; platform: BufferPlatform; title: string; scheduled_at: string; has_media: boolean }>)
    .map((row) => ({
      id: String(row.id),
      platform: row.platform,
      title: row.title.slice(0, 60) || '(無標題)',
      scheduledAt: new Date(row.scheduled_at).toISOString(),
      hasMedia: row.has_media,
    }));
}

export async function getPublishChannelSwitchPreview(env: Env, brandId: string): Promise<PublishChannelSwitchPreview> {
  await ensureBufferSchema(env);
  const sql = getSql(env);
  const current = await brandPublishChannel(env, brandId);
  if (current === 'buffer') await syncDueBufferItems(env, brandId);
  const next: PublishChannel = current === 'go' ? 'buffer' : 'go';

  const [items, sendingRows, goAccounts, target] = await Promise.all([
    listUnpublished(env, brandId, current),
    current === 'go'
      ? sql`
          SELECT count(*)::int AS n FROM publishing_jobs pj
          JOIN contents c ON c.id = pj.content_id
          WHERE c.brand_id = ${brandId}::uuid
            AND pj.platform::text IN ('facebook', 'instagram', 'threads')
            AND pj.status = 'publishing'
        `
      // 排進 Buffer 不等於正在發送；時間到了、Buffer 還沒回報結果的才算。
      : sql`
          SELECT count(*)::int AS n FROM buffer_publish_queue
          WHERE brand_id = ${brandId}::uuid AND status = 'pushed_to_buffer'
            AND scheduled_at <= now() + interval '1 minute'
        `,
    getGoAccounts(env, brandId),
    getPlatformReadiness(env, brandId, next),
  ]);

  const blockers: string[] = [];
  const ready = SOCIAL.filter((platform) => target.platforms[platform].ready);
  if (!ready.length) {
    blockers.push(next === 'buffer'
      ? target.platforms.facebook.reason?.includes('Key') ? target.platforms.facebook.reason : '請先選至少一個 Buffer 帳號'
      : '還沒有任何一個 Go 直接發文的帳號連上');
  } else {
    for (const platform of SOCIAL) {
      const n = items.filter((item) => item.platform === platform).length;
      if (n && !target.platforms[platform].ready) blockers.push(`有 ${n} 篇 ${PLATFORM_LABEL[platform]} 排程，但${target.platforms[platform].reason}`);
    }
  }
  const noMedia = items.filter((item) => item.platform === 'instagram' && !item.hasMedia).length;
  if (noMedia) blockers.push(`有 ${noMedia} 篇 Instagram 排程沒有圖片或影片，請先到行程表處理`);

  return {
    publishChannel: current,
    unpublished: items,
    publishingNow: Number((sendingRows[0] as { n?: number } | undefined)?.n ?? 0),
    goAccounts,
    blockers,
  };
}

/** 已從 Buffer 取消的排回去，讓原本的發文方式照舊。 */
async function restoreBufferItems(env: Env, brandId: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  await getSql(env)`
    UPDATE buffer_publish_queue
    SET status = 'queued', buffer_post_id = NULL, attempt_count = 0, last_error = NULL, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND id = ANY(${ids}::uuid[]) AND status = 'cancelled'
  `;
  await refillBufferQueue(env, brandId).catch(() => 0);
}

export async function switchPublishChannel(
  env: Env,
  brandId: string,
  nextChannel: PublishChannel,
  actorUserId: string,
  reschedule: boolean,
): Promise<{ settings: BufferSettingsPublic; moved: number }> {
  const preview = await getPublishChannelSwitchPreview(env, brandId);
  const current = preview.publishChannel;
  if (current === nextChannel) return { settings: await getBufferSettingsPublic(env, brandId), moved: 0 };
  if (preview.publishingNow > 0) throw new Error(`有 ${preview.publishingNow} 篇貼文正在發送，請等它完成再切換`);
  if (preview.blockers.length) throw new Error(preview.blockers.join('；'));
  if (preview.unpublished.length && !reschedule) {
    throw new Error(`還有 ${preview.unpublished.length} 篇排程沒發出，請先選擇怎麼處理`);
  }

  const sql = getSql(env);
  const cancelled: string[] = [];
  if (current === 'buffer') {
    for (const item of preview.unpublished) {
      let failure: string | null = null;
      try {
        const result = await cancelBufferQueueItem(env, brandId, item.id);
        if (!result.ok) failure = result.error ?? '取消失敗';
      } catch (e) {
        failure = e instanceof Error ? e.message : '取消失敗';
      }
      if (!failure) { cancelled.push(item.id); continue; }
      const now = await sql`SELECT status FROM buffer_publish_queue WHERE id = ${item.id}::uuid`;
      if ((now[0] as { status?: string } | undefined)?.status === 'published') continue; // 剛好發完了，不用搬
      await restoreBufferItems(env, brandId, cancelled);
      throw new Error(`「${item.title}」取消失敗：${failure}。沒有切換，原本的排程照舊`);
    }
  }

  await sql`UPDATE brands SET publish_channel = ${nextChannel}, updated_at = now() WHERE id = ${brandId}::uuid`;

  let moved = 0;
  if (nextChannel === 'buffer') {
    // 切換後 Go 就不會再發這些單，轉送時不會重複發文。
    moved = await routeGoJobsToBuffer(env, brandId);
  } else {
    for (const id of cancelled) if (await moveQueueItemToGo(env, brandId, id)) moved += 1;
  }

  await logActivity(env, {
    brandId,
    actorType: 'user',
    actorUserId,
    action: 'brand.publish_channel_changed',
    entityType: 'brand',
    entityId: brandId,
    beforeState: { publishChannel: current },
    afterState: { publishChannel: nextChannel, rescheduled: moved },
  });
  return { settings: await getBufferSettingsPublic(env, brandId), moved };
}

// ---------------------------------------------------------------------------
// Buffer 發布失敗的處理
// ---------------------------------------------------------------------------

/** 重試走品牌目前的發文方式：還在用 Buffer 就重送，已換回 Go 就改建 Go 排程。 */
export async function retryBufferFailure(env: Env, brandId: string, queueId: string): Promise<boolean> {
  if (await brandPublishChannel(env, brandId) === 'go') return moveQueueItemToGo(env, brandId, queueId);
  const rows = await getSql(env)`
    UPDATE buffer_publish_queue
    SET status = 'queued', buffer_post_id = NULL, attempt_count = 0, last_error = NULL,
        scheduled_at = now() + interval '5 minutes', updated_at = now()
    WHERE id = ${queueId}::uuid AND brand_id = ${brandId}::uuid AND status = 'failed'
    RETURNING id
  `;
  return rows.length > 0;
}

export async function dismissBufferFailure(env: Env, brandId: string, queueId: string): Promise<boolean> {
  await ensureBufferSchema(env);
  const rows = await getSql(env)`
    UPDATE buffer_publish_queue SET status = 'cancelled', updated_at = now()
    WHERE id = ${queueId}::uuid AND brand_id = ${brandId}::uuid AND status = 'failed'
    RETURNING id
  `;
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// 核准時的預設時間
// ---------------------------------------------------------------------------

/** 各平台從明天中午起，第一個前後一小時都沒排文的日子。避免積稿核准後全擠在同一時間。 */
export async function suggestPublishTimes(env: Env, brandId: string): Promise<Record<BufferPlatform, string>> {
  await ensureBufferSchema(env);
  const rows = await getSql(env)`
    SELECT pj.platform::text AS platform, pj.scheduled_at FROM publishing_jobs pj
    JOIN contents c ON c.id = pj.content_id
    WHERE c.brand_id = ${brandId}::uuid AND pj.status IN ('queued', 'scheduled') AND pj.scheduled_at > now()
    UNION ALL
    SELECT platform, scheduled_at FROM buffer_publish_queue
    WHERE brand_id = ${brandId}::uuid AND status IN ('queued', 'pushed_to_buffer') AND scheduled_at > now()
  ` as Array<{ platform: string; scheduled_at: string }>;
  const HOUR = 3600_000;
  const day = new Date(Date.now() + 8 * HOUR).toISOString().slice(0, 10);
  const firstNoon = Date.parse(`${day}T12:00:00+08:00`) + 24 * HOUR;
  const pick = (platform: BufferPlatform) => {
    const taken = rows.filter((row) => row.platform === platform).map((row) => new Date(row.scheduled_at).getTime());
    let at = firstNoon;
    while (taken.some((time) => Math.abs(time - at) < HOUR)) at += 24 * HOUR;
    return new Date(at).toISOString();
  };
  return { facebook: pick('facebook'), instagram: pick('instagram'), threads: pick('threads') };
}

export async function getPublishOptions(env: Env, brandId: string) {
  const [readiness, times] = await Promise.all([getPlatformReadiness(env, brandId), suggestPublishTimes(env, brandId)]);
  return {
    channel: readiness.channel,
    platforms: Object.fromEntries(SOCIAL.map((platform) => [
      platform, { ...readiness.platforms[platform], suggestedAt: times[platform] },
    ])) as Record<BufferPlatform, PlatformReadiness & { suggestedAt: string }>,
  };
}
