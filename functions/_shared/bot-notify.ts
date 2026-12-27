import type { Env } from './env';
import { getSql } from './db';
import { toPublicMediaUrl } from './media';
import type { PendingItem } from './pending-flow';

// pending-flow 只在型別上用到，執行時不會互相卡住。


// 產稿通知叫醒做內容的外部 AI；審核通知叫醒審核 bot。兩邊分開設定。
// 同一篇的同一個版本只通知一次。失敗會記下來，排程再送。

export type NoticeKind = 'produce' | 'review';

let schemaReady = false;

export async function ensureBotNoticeSchema(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`ALTER TABLE pending_confirmations ADD COLUMN IF NOT EXISTS revision INT NOT NULL DEFAULT 1`;
  await sql`
    CREATE TABLE IF NOT EXISTS review_bots (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name             TEXT NOT NULL,
      webhook_url      TEXT,
      webhook_auth     TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS review_bot_id UUID REFERENCES review_bots(id) ON DELETE SET NULL`;
  await sql`
    CREATE TABLE IF NOT EXISTS bot_notices (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id       UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL CHECK (kind IN ('produce', 'review')),
      entity_id      UUID NOT NULL,
      version_key    TEXT NOT NULL,
      payload        JSONB NOT NULL DEFAULT '{}',
      status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
      attempts       INT NOT NULL DEFAULT 0,
      last_error     TEXT,
      next_retry_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      sent_at        TIMESTAMPTZ,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (kind, entity_id, version_key)
    )
  `;
  schemaReady = true;
}

const taipei = (iso: string | null) => {
  if (!iso) return '還沒排時間';
  return new Date(Date.parse(iso) + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 16) + '（台灣）';
};

async function brandInfo(env: Env, brandId: string) {
  const rows = await getSql(env)`
    SELECT b.id, b.slug, b.name, b.organization_id, o.name AS org_name, o.slug AS org_slug
    FROM brands b LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.id = ${brandId}::uuid
  `;
  return rows[0] as { id: string; slug: string; name: string; organization_id: string | null; org_name: string | null; org_slug: string | null } | undefined;
}

async function destination(env: Env, brandId: string, kind: NoticeKind): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  if (kind === 'produce') {
    const rows = await sql`
      SELECT webhook_url, webhook_auth FROM brand_agent_connectors
      WHERE brand_id = ${brandId}::uuid AND agent = 'grokbot' AND enabled
      LIMIT 1
    `;
    const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null } | undefined;
    if (!row?.webhook_url || !row.webhook_auth) return null;
    return { url: row.webhook_url, auth: row.webhook_auth };
  }
  const rows = await sql`
    SELECT r.webhook_url, r.webhook_auth, r.organization_id, b.organization_id AS brand_org
    FROM brands b
    JOIN review_bots r ON r.id = b.review_bot_id
    WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
  // 審核 bot 只能收同一個組織的品牌，避免不同組織的稿混在一起
  if (!row?.webhook_url || !row.webhook_auth || !row.brand_org || row.organization_id !== row.brand_org) return null;
  return { url: row.webhook_url, auth: row.webhook_auth };
}

async function postWebhook(url: string, auth: string, payload: Record<string, unknown>): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: auth.startsWith('Bearer ') ? auth : `Bearer ${auth}`,
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return null;
    return `對方回 ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : '連不上';
  }
}

async function deliver(env: Env, noticeId: string): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE bot_notices
    SET attempts = attempts + 1, updated_at = now()
    WHERE id = ${noticeId}::uuid AND status <> 'sent'
    RETURNING id, brand_id, kind, payload, attempts
  `;
  const notice = rows[0] as { id: string; brand_id: string; kind: NoticeKind; payload: Record<string, unknown>; attempts: number } | undefined;
  if (!notice) return;
  const dest = await destination(env, notice.brand_id, notice.kind);
  const error = dest ? await postWebhook(dest.url, dest.auth, notice.payload) : (notice.kind === 'produce' ? '還沒設定產稿通知' : '還沒設定審核 bot');
  if (!error) {
    await sql`UPDATE bot_notices SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${notice.id}::uuid`;
    return;
  }
  const waitMin = Math.min(60, 2 ** Math.min(notice.attempts, 5));
  await sql`
    UPDATE bot_notices
    SET status = 'failed', last_error = ${error.slice(0, 300)},
        next_retry_at = now() + make_interval(mins => ${waitMin}::int), updated_at = now()
    WHERE id = ${notice.id}::uuid AND status <> 'sent'
  `;
}

/** 同一個版本已經通知過就不再送。 */
export async function queueNotice(
  env: Env,
  params: { brandId: string; kind: NoticeKind; entityId: string; versionKey: string; payload: Record<string, unknown> },
): Promise<void> {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    INSERT INTO bot_notices (brand_id, kind, entity_id, version_key, payload)
    VALUES (${params.brandId}::uuid, ${params.kind}, ${params.entityId}::uuid, ${params.versionKey}, ${JSON.stringify(params.payload)}::jsonb)
    ON CONFLICT (kind, entity_id, version_key) DO NOTHING
    RETURNING id
  `;
  if (rows[0]) await deliver(env, (rows[0] as { id: string }).id);
}

export async function notifyProduceWork(env: Env, brandId: string, item: {
  id: string; title: string | null; scheduledAt: string | null; platforms: string[]; format: string | null; reason: string | null; feedback: string | null; updatedAt: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  await queueNotice(env, {
    brandId,
    kind: 'produce',
    entityId: item.id,
    versionKey: item.updatedAt,
    payload: {
      event: 'plan_work',
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      scheduleItemId: item.id,
      topic: item.title,
      format: item.format,
      platforms: item.platforms,
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      reason: item.reason,
      feedback: item.feedback,
      instruction: '請用 get_schedule 讀這篇，claim_schedule_item 接單，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇。不要自己核准或發布。',
    },
  });
}

const headline = (brandName: string, kind: string) => `${brandName}｜${kind}`;

export async function notifyReviewDraft(env: Env, item: PendingItem): Promise<void> {
  if (item.status !== 'pending' || (item.kind !== 'post' && item.kind !== 'seo_article')) return;
  const brand = await brandInfo(env, item.brandId);
  if (!brand) return;
  const kind = item.kind === 'seo_article' ? '文章審核' : '文章審核';
  const media = item.media.map((row, index) => ({
    order: index + 1,
    kind: row.kind === 'video' ? 'video' : 'image',
    url: toPublicMediaUrl(env, row.url),
  }));
  await queueNotice(env, {
    brandId: item.brandId,
    kind: 'review',
    entityId: item.id,
    versionKey: String(item.revision),
    payload: {
      event: 'review_draft',
      headline: headline(brand.name, kind),
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      postId: item.id,
      revision: item.revision,
      title: item.title,
      body: item.body,
      hashtags: item.hashtags,
      platforms: item.platforms.length ? item.platforms : (item.platform && item.platform !== 'all' ? [item.platform] : ['facebook', 'instagram', 'threads']),
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      media,
      dryRun: Boolean(item.payload?.dryRun),
      instruction: `${headline(brand.name, kind)}。請把品牌、文案、圖片或影片、平台和預定時間拿給使用者看。使用者決定後，帶這個 revision 呼叫核准、修改或退件。回覆使用者也要標示品牌。內容若已改過，舊 revision 不能核准。`,
    },
  });
}

export async function notifyReplyReview(env: Env, brandId: string, reply: {
  id: string; username: string | null; text: string | null; replyText: string; permalink: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '留言審核');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: reply.id,
    versionKey: '1',
    payload: {
      event: 'reply_review',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      replyId: reply.id,
      username: reply.username,
      text: reply.text,
      replyText: reply.replyText,
      permalink: reply.permalink,
      instruction: `${title}。請把原文和回覆拿給使用者看。使用者同意後呼叫 approve_threads_reply。Go 會通知海巡專員用這個品牌的 Threads 帳號回覆，再回報連結或失敗原因。同一則只發一次。回覆使用者也要標示品牌。`,
    },
  });
}

export async function notifyPatrolHandoff(env: Env, brandId: string, reply: {
  id: string; replyText: string; permalink: string | null; reason: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '留言審核');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: reply.id,
    versionKey: 'patrol-missing',
    payload: {
      event: 'reply_handoff_missing',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      replyId: reply.id,
      replyText: reply.replyText,
      permalink: reply.permalink,
      reason: reply.reason,
      instruction: `${title}。${reply.reason}。原文：${reply.permalink ?? ''}。已核准回覆：${reply.replyText}。請告訴使用者，同一則不要重發。`,
    },
  });
}

export async function notifyAccountPaused(env: Env, brandId: string, pause: {
  platform: string; reason: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '帳號已暫停');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: brandId,
    versionKey: `${pause.platform}:${pause.reason}`.slice(0, 80),
    payload: {
      event: 'account_paused',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      platform: pause.platform,
      reason: pause.reason.slice(0, 300),
      instruction: `${title}。平台：${pause.platform}。原因：${pause.reason.slice(0, 200)}。不要改用其他帳號或方式繼續發送。`,
    },
  });
}

export async function notifyVideoReview(env: Env, brandId: string, video: {
  id: string; title: string; caption: string | null; videoUrl: string | null; revision: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片審核');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: video.id,
    versionKey: String(video.revision),
    payload: {
      event: 'video_review',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      videoId: video.id,
      revision: video.revision,
      title: video.title,
      caption: video.caption,
      videoUrl: video.videoUrl,
      instruction: `${title}。請把影片拿給使用者看。使用者決定後呼叫 approve_video_output 或 return_video_output，並帶 revision。回覆使用者也要標示品牌。`,
    },
  });
}

/** 排程重送還沒成功的通知。同一個版本已送出的不會再送。 */
export async function retryBotNotices(env: Env): Promise<number> {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id FROM bot_notices
    WHERE status <> 'sent' AND next_retry_at <= now() AND attempts < 8
    ORDER BY next_retry_at
    LIMIT 20
  `;
  for (const row of rows as Array<{ id: string }>) await deliver(env, row.id);
  return rows.length;
}

export async function listReviewBots(env: Env, organizationId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, name, webhook_url IS NOT NULL AS has_url, webhook_auth IS NOT NULL AS has_auth
    FROM review_bots WHERE organization_id = ${organizationId}::uuid
    ORDER BY name
  `;
  return (rows as Array<{ id: string; name: string; has_url: boolean; has_auth: boolean }>).map((row) => ({
    id: row.id, name: row.name, hasUrl: row.has_url, hasAuth: row.has_auth,
  }));
}

export async function brandReviewBot(env: Env, brandId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT b.review_bot_id, r.name, r.webhook_url IS NOT NULL AS has_url, r.webhook_auth IS NOT NULL AS has_auth
    FROM brands b LEFT JOIN review_bots r ON r.id = b.review_bot_id
    WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { review_bot_id: string | null; name: string | null; has_url: boolean | null; has_auth: boolean | null } | undefined;
  return {
    id: row?.review_bot_id ?? null,
    name: row?.name ?? null,
    hasUrl: Boolean(row?.has_url),
    hasAuth: Boolean(row?.has_auth),
  };
}

export async function saveReviewBot(
  env: Env,
  brand: { id: string; organizationId: string | null },
  input: { botId?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureBotNoticeSchema(env);
  if (!brand.organizationId) return { ok: false, error: '這個品牌還沒有組織，不能設定審核 bot' };
  const sql = getSql(env);
  let botId = input.botId ?? null;
  if (botId) {
    const rows = await sql`SELECT id, organization_id FROM review_bots WHERE id = ${botId}::uuid`;
    const bot = rows[0] as { id: string; organization_id: string } | undefined;
    if (!bot) return { ok: false, error: '找不到這個審核 bot' };
    if (bot.organization_id !== brand.organizationId) return { ok: false, error: '這個審核 bot 屬於另一個組織，不能混用' };
  } else if (input.name?.trim()) {
    const created = await sql`
      INSERT INTO review_bots (organization_id, name, webhook_url, webhook_auth)
      VALUES (${brand.organizationId}::uuid, ${input.name.trim().slice(0, 40)}, ${input.webhookUrl?.trim() || null}, ${input.webhookAuth?.trim() || null})
      RETURNING id
    `;
    botId = (created[0] as { id: string }).id;
  }
  if (botId && (input.webhookUrl !== undefined || input.webhookAuth !== undefined) && input.botId) {
    await sql`
      UPDATE review_bots
      SET webhook_url = coalesce(${input.webhookUrl?.trim() || null}, webhook_url),
          webhook_auth = coalesce(${input.webhookAuth?.trim() || null}, webhook_auth),
          name = coalesce(${input.name?.trim() || null}, name),
          updated_at = now()
      WHERE id = ${botId}::uuid
    `;
  }
  if (input.botId === null && !input.name?.trim()) botId = null;
  await sql`UPDATE brands SET review_bot_id = ${botId}::uuid, updated_at = now() WHERE id = ${brand.id}::uuid`;
  return { ok: true };
}
