import type { Env } from './env';
import { getSql } from './db';
import { toPublicMediaUrl } from './media';
import type { PendingItem } from './pending-flow';

// pending-flow 只在型別上用到，執行時不會互相卡住。


// 產稿通知叫醒做內容的外部 AI；審核通知叫醒審核 bot。兩邊分開設定。
// 同一篇的同一個版本只通知一次。失敗會記下來，排程再送。

export type NoticeKind = 'produce' | 'review' | 'patrol' | 'video_produce' | 'task';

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
    CREATE TABLE IF NOT EXISTS patrol_bots (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL, webhook_url TEXT, webhook_auth TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS video_produce_bots (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL, webhook_url TEXT, webhook_auth TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS patrol_bot_id UUID REFERENCES patrol_bots(id) ON DELETE SET NULL`;
  await sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS video_produce_bot_id UUID REFERENCES video_produce_bots(id) ON DELETE SET NULL`;
  await sql`
    CREATE TABLE IF NOT EXISTS bot_notices (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id       UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce', 'task')),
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
  await sql`ALTER TABLE bot_notices DROP CONSTRAINT IF EXISTS bot_notices_kind_check`;
  await sql`ALTER TABLE bot_notices ADD CONSTRAINT bot_notices_kind_check CHECK (kind IN ('produce', 'review', 'patrol', 'video_produce', 'task'))`;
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

async function produceDestination(env: Env, brandId: string): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT webhook_url, webhook_auth FROM brand_agent_connectors
    WHERE brand_id = ${brandId}::uuid AND agent = 'grokbot' AND enabled
    LIMIT 1
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null } | undefined;
  if (!row?.webhook_url || !row.webhook_auth) return null;
  return { url: row.webhook_url, auth: row.webhook_auth };
}

async function videoProduceDestination(env: Env, brandId: string): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.webhook_url, v.webhook_auth, v.organization_id, b.organization_id AS brand_org
    FROM brands b
    JOIN video_produce_bots v ON v.id = b.video_produce_bot_id
    WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
  if (row?.webhook_url && row.webhook_auth && row.brand_org && row.organization_id === row.brand_org) {
    return { url: row.webhook_url, auth: row.webhook_auth };
  }
  return produceDestination(env, brandId);
}

async function destination(env: Env, brandId: string, kind: NoticeKind, producerAgent?: string | null): Promise<{ url: string; auth: string } | null> {
  const sql = getSql(env);
  if (kind === 'video_produce') return videoProduceDestination(env, brandId);
  if (kind === 'produce' || kind === 'task') {
    const agent = String(producerAgent ?? '').trim();
    if (agent === 'muse' || agent === 'grokbot') {
      const rows = await sql`
        SELECT webhook_url, webhook_auth FROM brand_agent_connectors
        WHERE brand_id = ${brandId}::uuid AND agent = ${agent} AND enabled
          AND webhook_url IS NOT NULL AND webhook_auth IS NOT NULL
        LIMIT 1
      `;
      const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null } | undefined;
      if (row?.webhook_url && row.webhook_auth) return { url: row.webhook_url, auth: row.webhook_auth };
    }
    return produceDestination(env, brandId);
  }
  if (kind === 'patrol') {
    const rows = await sql`
      SELECT p.webhook_url, p.webhook_auth, p.organization_id, b.organization_id AS brand_org
      FROM brands b
      JOIN patrol_bots p ON p.id = b.patrol_bot_id
      WHERE b.id = ${brandId}::uuid
    `;
    const row = rows[0] as { webhook_url?: string | null; webhook_auth?: string | null; organization_id: string; brand_org: string | null } | undefined;
    if (!row?.webhook_url || !row.webhook_auth || !row.brand_org || row.organization_id !== row.brand_org) {
      const fallback = await sql`
        SELECT c.webhook_url, c.webhook_auth FROM brand_agent_connectors c
        WHERE c.brand_id = ${brandId}::uuid AND c.enabled AND c.can_patrol AND c.webhook_url IS NOT NULL AND c.webhook_auth IS NOT NULL
        LIMIT 1
      `;
      const f = fallback[0] as { webhook_url?: string; webhook_auth?: string } | undefined;
      if (f?.webhook_url && f?.webhook_auth) return { url: f.webhook_url, auth: f.webhook_auth };
      return null;
    }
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
    const { webhookAuthorizationHeader } = await import('./webhook-auth');
    const header = webhookAuthorizationHeader(auth);
    if (!header) return '驗證碼是空的';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: header,
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return null;
    return `對方回 ${res.status}`;
  } catch (e) {
    return e instanceof Error ? e.message : '連不上';
  }
}

async function syncPatrolReplyAfterNotice(
  env: Env,
  brandId: string,
  payload: Record<string, unknown>,
  sent: boolean,
): Promise<void> {
  if (payload.event !== 'reply_send' || !payload.replyId) return;
  const replyId = String(payload.replyId);
  const revision = Number(payload.revision ?? 0);
  if (!Number.isInteger(revision) || revision < 1) return;
  const sql = getSql(env);
  if (sent) {
    await sql`
      UPDATE threads_reply_targets
      SET patrol_notified_revision = ${revision},
          handoff_detail = '已通知海巡專員',
          status = CASE WHEN status IN ('approved', 'failed') THEN 'sending' ELSE status END,
          updated_at = now()
      WHERE id = ${replyId}::uuid AND brand_id = ${brandId}::uuid
    `;
    return;
  }
  await sql`
    UPDATE threads_reply_targets
    SET status = 'approved', patrol_notified_revision = NULL,
        handoff_detail = '海巡專員通知傳送失敗，排程會重試'
    WHERE id = ${replyId}::uuid AND brand_id = ${brandId}::uuid
      AND status = 'sending' AND claimed_at IS NULL
  `;
}

async function noticeStillNeeded(env: Env, notice: { brand_id: string; kind: NoticeKind; payload: Record<string, unknown> }): Promise<boolean> {
  const sql = getSql(env);
  const event = String(notice.payload.event ?? '');
  const entityId = String(notice.payload.scheduleItemId ?? notice.payload.contentId ?? notice.payload.postId ?? notice.payload.videoId ?? notice.payload.replyId ?? '');
  if (!entityId) return true;
  if (notice.kind === 'produce' || notice.kind === 'video_produce' || event === 'plan_work' || event === 'video_plan_work' || event === 'content_revise') {
    const pending = await sql`
      SELECT status, payload FROM pending_confirmations WHERE id = ${entityId}::uuid AND brand_id = ${notice.brand_id}::uuid LIMIT 1
    `.catch(() => []);
    const row = pending[0] as { status?: string; payload?: { plan?: { stage?: string } } } | undefined;
    if (row) {
      if (['approved', 'rejected', 'expired'].includes(String(row.status))) return false;
      const stage = row.payload?.plan?.stage;
      if (stage === 'submitted' || stage === 'dismissed' || stage === 'replaced' || row.status === 'pending') {
        return event === 'content_revise' ? row.status === 'revise' : false;
      }
    }
    const content = await sql`SELECT status FROM contents WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const st = (content[0] as { status?: string } | undefined)?.status;
    if (st && ['pending_review', 'approved', 'scheduled', 'published', 'rejected', 'cancelled'].includes(st) && event !== 'content_revise') return false;
    const video = await sql`SELECT status FROM video_jobs WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const vs = (video[0] as { status?: string } | undefined)?.status;
    if (vs && ['ready', 'declined', 'cancelled'].includes(vs) && event !== 'content_revise' && event !== 'video_revise') return false;
  }
  if (event === 'review_draft') {
    const pending = await sql`SELECT status FROM pending_confirmations WHERE id = ${entityId}::uuid LIMIT 1`.catch(() => []);
    const st = (pending[0] as { status?: string } | undefined)?.status;
    if (st && st !== 'pending') return false;
  }
  return true;
}

async function deliver(env: Env, noticeId: string): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE bot_notices
    SET attempts = attempts + 1, updated_at = now()
    WHERE id = ${noticeId}::uuid AND status <> 'sent'
    RETURNING id, brand_id, kind, payload, attempts, entity_id
  `;
  const notice = rows[0] as { id: string; brand_id: string; kind: NoticeKind; payload: Record<string, unknown>; attempts: number; entity_id: string } | undefined;
  if (!notice) return;
  if (!(await noticeStillNeeded(env, notice))) {
    await sql`UPDATE bot_notices SET status = 'sent', last_error = '內容已送審、核准、發布或取消，略過重送', updated_at = now() WHERE id = ${notice.id}::uuid`;
    return;
  }
  const dest = await destination(env, notice.brand_id, notice.kind, String(notice.payload.producerAgent ?? '') || null);
  const miss = notice.kind === 'produce' || notice.kind === 'task' ? '還沒設定產稿通知'
    : notice.kind === 'patrol' ? '還沒設定海巡專員通知'
      : notice.kind === 'video_produce' ? '還沒設定影片製作通知，也沒有產稿通知可沿用'
        : '還沒設定審核 bot';
  const error = dest ? await postWebhook(dest.url, dest.auth, notice.payload) : miss;
  if (!error) {
    await sql`UPDATE bot_notices SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${notice.id}::uuid`;
    if (notice.entity_id) {
      await sql`
        UPDATE bot_notices
        SET status = 'sent', last_error = '同一內容已成功通知，略過舊失敗紀錄', updated_at = now()
        WHERE brand_id = ${notice.brand_id}::uuid AND kind = ${notice.kind} AND entity_id = ${notice.entity_id}::uuid
          AND id <> ${notice.id}::uuid AND status <> 'sent'
      `.catch(() => undefined);
    }
    if (notice.kind === 'patrol') {
      await syncPatrolReplyAfterNotice(env, notice.brand_id, notice.payload, true);
    }
    return;
  }
  const waitMin = Math.min(60, 2 ** Math.min(notice.attempts, 5));
  await sql`
    UPDATE bot_notices
    SET status = 'failed', last_error = ${error.slice(0, 300)},
        next_retry_at = now() + make_interval(mins => ${waitMin}::int), updated_at = now()
    WHERE id = ${notice.id}::uuid AND status <> 'sent'
  `;
  if (notice.kind === 'patrol' && notice.attempts >= 8) {
    await syncPatrolReplyAfterNotice(env, notice.brand_id, notice.payload, false);
  }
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

function isVideoPlanFormat(format: string | null | undefined): boolean {
  return format === 'video';
}

export async function notifyVideoProduceWork(env: Env, brandId: string, item: {
  id: string; title: string | null; scheduledAt: string | null; platforms: string[]; reason: string | null; feedback: string | null; updatedAt: string;
  producerAgent?: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片製作');
  await queueNotice(env, {
    brandId,
    kind: 'video_produce',
    entityId: item.id,
    versionKey: item.updatedAt,
    payload: {
      event: 'video_plan_work',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentId: item.id,
      scheduleItemId: item.id,
      topic: item.title,
      format: 'video',
      platforms: item.platforms,
      scheduledAt: item.scheduledAt,
      scheduledLabel: taipei(item.scheduledAt),
      reason: item.reason,
      feedback: item.feedback,
      producerAgent: item.producerAgent ?? null,
      instruction: `${title}。請用 get_schedule 讀這篇影片行程，claim_schedule_item 接單，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇。不要自己核准或發布。`,
    },
  });
}

export async function notifyVideoProduceRevise(env: Env, brandId: string, item: {
  id: string; title: string | null; revision: number; reason: string; originalBody?: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '影片製作');
  await queueNotice(env, {
    brandId,
    kind: 'video_produce',
    entityId: item.id,
    versionKey: `revise:${item.revision}`,
    payload: {
      event: 'video_revise',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: '影片製作',
      contentId: item.id,
      videoId: item.id,
      revision: item.revision,
      reason: item.reason,
      originalTitle: item.title,
      originalBody: item.originalBody ?? null,
      instruction: `${title}。修改原因：${item.reason}。請改好後交回同一支影片（video_id=${item.id}）重新送審，不要另開新稿。`,
    },
  });
}

export async function notifyProduceWork(env: Env, brandId: string, item: {
  id: string; title: string | null; scheduledAt: string | null; platforms: string[]; format: string | null; reason: string | null; feedback: string | null; updatedAt: string;
  producerAgent?: string | null;
}): Promise<void> {
  if (isVideoPlanFormat(item.format)) {
    await notifyVideoProduceWork(env, brandId, item);
    return;
  }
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
      producerAgent: item.producerAgent ?? null,
      instruction: '請用 get_schedule 讀這篇，claim_schedule_item 接單，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇。不要自己核准或發布。',
    },
  });
}

const headline = (brandName: string, kind: string) => `${brandName}｜${kind}`;

export async function notifyReviewDraft(env: Env, item: PendingItem, baseUrl?: string): Promise<void> {
  if (item.status !== 'pending' || (item.kind !== 'post' && item.kind !== 'seo_article')) return;
  const brand = await brandInfo(env, item.brandId);
  if (!brand) return;
  const hasVideo = Boolean(item.videoKind) || (item.media ?? []).some((m) => m.kind === 'video');
  const kind = hasVideo ? '影片審核' : (item.kind === 'seo_article' ? '文章審核' : '文章審核');
  let mobileReviewUrl: string | null = null;
  const publicBase = baseUrl ?? (await import('./mobile-review')).resolvePublicBase(env);
  if (hasVideo) {
    const { mobileReviewUrl: issueMobileReviewUrl } = await import('./mobile-review');
    mobileReviewUrl = await issueMobileReviewUrl(env, {
      brandId: item.brandId, entityType: 'pending', entityId: item.id, revision: item.revision, baseUrl: publicBase,
    });
  }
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
      contentType: kind,
      media,
      mobileReviewUrl,
      dryRun: Boolean(item.payload?.dryRun),
      instruction: `${headline(brand.name, kind)}。請把品牌、文案、圖片或影片、平台和預定時間拿給使用者看。${mobileReviewUrl ? `手機預覽：${mobileReviewUrl}` : ''} 使用者決定後，帶這個 revision 呼叫核准、修改或退件。回覆使用者也要標示品牌。內容若已改過，舊 revision 不能核准。`,
    },
  });
}

export async function notifyPodcastReadyForReview(env: Env, params: {
  episodeId: string; title: string | null; listenUrl: string | null;
}): Promise<void> {
  const sql = getSql(env);
  const epRows = await sql`
    SELECT e.brand_id, e.show_slug, e.organization_id, e.source_signal_ids, b.organization_id AS brand_org
    FROM podcast_episodes e
    LEFT JOIN brands b ON b.id = e.brand_id
    WHERE e.id = ${params.episodeId}::uuid
    LIMIT 1
  `;
  const ep = epRows[0] as {
    brand_id: string | null; show_slug: string | null; organization_id: string | null;
    source_signal_ids: unknown; brand_org: string | null;
  } | undefined;
  if (!ep) return;
  let orgId = ep.organization_id ?? ep.brand_org;
  if (!orgId && ep.show_slug === 'meeting') {
    const tags = Array.isArray(ep.source_signal_ids) ? ep.source_signal_ids as string[] : [];
    const meetingTag = tags.find((t) => String(t).startsWith('meeting:'));
    const meetingId = meetingTag ? String(meetingTag).slice('meeting:'.length) : '';
    if (meetingId) {
      const meetingBrands = await sql`
        SELECT DISTINCT b.organization_id
        FROM meeting_participants mp
        JOIN ai_agents a ON a.id = mp.agent_id
        JOIN brands b ON b.id = a.brand_id
        WHERE mp.meeting_id = ${meetingId}::uuid AND b.organization_id IS NOT NULL
      `.catch(() => []);
      const orgIds = [...new Set((meetingBrands as Array<{ organization_id: string }>).map((row) => row.organization_id))];
      orgId = orgIds.length === 1 ? orgIds[0] : null;
    }
  }
  if (!orgId) return;
  const singleBrand = ep.show_slug === 'bbbox' && ep.brand_id;
  let brandId = singleBrand ? ep.brand_id : null;
  if (brandId) {
    const sameOrg = await sql`SELECT 1 FROM brands WHERE id = ${brandId}::uuid AND organization_id = ${orgId}::uuid`;
    if (!sameOrg.length) brandId = null;
  }
  if (!brandId) {
    const orgBrand = await sql`
      SELECT b.id FROM brands b
      WHERE b.organization_id = ${orgId}::uuid AND b.review_bot_id IS NOT NULL AND b.is_active = true
      ORDER BY b.name LIMIT 1
    `;
    brandId = (orgBrand[0] as { id: string } | undefined)?.id ?? null;
  }
  if (!brandId) return;
  const brandInfoRows = await sql`
    SELECT b.id AS brand_id, b.slug, b.name, o.slug AS org_slug
    FROM brands b LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE b.id = ${brandId}::uuid LIMIT 1
  `;
  const brand = brandInfoRows[0] as { brand_id: string; slug: string; name: string; org_slug: string | null } | undefined;
  if (!brand) return;
  const title = headline(brand!.name, 'Podcast 試聽');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: params.episodeId,
    versionKey: 'ready',
    payload: {
      event: 'podcast_listen',
      headline: title,
      brand: brand!.slug,
      brandName: brand!.name,
      organization: brand!.org_slug,
      contentType: 'Podcast 試聽',
      episodeId: params.episodeId,
      episodeTitle: params.title,
      listenUrl: params.listenUrl,
      instruction: `${title}。請讓使用者試聽。核准後只會保存，不會自動對外上架。listenUrl：${params.listenUrl ?? '到 GO Podcast 頁播放'}`,
    },
  });
}

export async function notifySocialInboxReview(env: Env, brandId: string, item: {
  id: string; channel: string; isPrivate: boolean; authorName: string | null; body: string | null;
  permalink: string | null; revision: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const label = item.isPrivate ? '私訊審核' : '社群互動';
  const title = headline(brand.name, label);
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: item.id,
    versionKey: String(item.revision),
    payload: {
      event: 'social_inbox',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: label,
      inboxId: item.id,
      channel: item.channel,
      isPrivate: item.isPrivate,
      revision: item.revision,
      authorName: item.authorName,
      body: item.body,
      permalink: item.permalink,
      instruction: `${title}。請使用者決定回覆內容。私訊核准後由 Go 記錄已回覆，不會公開。`,
    },
  });
}

export async function notifyPatrolScanWork(env: Env, brandId: string, detail: string): Promise<boolean> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return false;
  const { getPatrolSearchDriver } = await import('./threads-muse-replies');
  const patrolSearchDriver = await getPatrolSearchDriver(env, brandId);
  const title = headline(brand.name, '海巡掃描');
  const versionKey = `scan:${Date.now()}`;
  await queueNotice(env, {
    brandId,
    kind: 'patrol',
    entityId: brandId,
    versionKey,
    payload: {
      event: 'patrol_scan',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      patrolSearchDriver,
      patrol_search_driver: patrolSearchDriver,
      detail,
      instruction: patrolSearchDriver === 'go'
        ? `${title}。這個品牌由 GO 搜尋，你不必再搜尋。`
        : `${title}。${detail}。請先 list_patrol_brands，再對這個品牌 get_threads_reply_brief，搜尋後 submit_threads_reply_candidates。不要自己核准或發布。`,
    },
  });
  const rows = await getSql(env)`
    SELECT status FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = 'patrol' AND entity_id = ${brandId}::uuid AND version_key = ${versionKey}
    LIMIT 1
  `;
  return (rows[0] as { status?: string } | undefined)?.status === 'sent';
}

export async function notifyAgentTask(env: Env, brandId: string, item: {
  taskId: string; title: string | null; instruction: string; kind: string;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const video = item.kind === 'video';
  const title = headline(brand.name, video ? '影片製作' : '手動任務');
  await queueNotice(env, {
    brandId,
    kind: video ? 'video_produce' : 'task',
    entityId: item.taskId,
    versionKey: 'created',
    payload: {
      event: 'agent_task',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      taskId: item.taskId,
      taskKind: item.kind,
      title: item.title,
      instruction: `${title}。任務編號 ${item.taskId}。請 list_tasks 找到這筆，claim_task 後依說明完成，再用 report_progress 回報。不要當成行程 plan_work，也不要自己核准或發布。說明：${item.instruction.slice(0, 500)}`,
    },
  });
}

export async function listBotNoticesForBrand(env: Env, brandId: string, limit = 40) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, kind, entity_id, version_key, status, last_error, attempts, sent_at, created_at, updated_at, payload
    FROM bot_notices
    WHERE brand_id = ${brandId}::uuid
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  return rows as Array<Record<string, unknown>>;
}

export async function notifyReplyReview(env: Env, brandId: string, reply: {
  id: string; username: string | null; text: string | null; replyText: string; permalink: string | null; revision?: number;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const { threadsUsernameForBrand } = await import('./reply-limits');
  const threadsUsername = await threadsUsernameForBrand(env, brandId);
  const revision = reply.revision ?? 1;
  const title = headline(brand.name, '留言審核');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: reply.id,
    versionKey: String(revision),
    payload: {
      event: 'reply_review',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      threadsUsername,
      replyId: reply.id,
      revision,
      username: reply.username,
      text: reply.text,
      replyText: reply.replyText,
      permalink: reply.permalink,
      instruction: `${title}。請把原文和回覆拿給使用者看。使用者同意後呼叫 approve_threads_reply。Go 會通知海巡專員用這個品牌的 Threads 帳號回覆，再回報連結或失敗原因。同一則只發一次。回覆使用者也要標示品牌。`,
    },
  });
}

export async function notifyPatrolReplySend(env: Env, brandId: string, reply: {
  id: string; replyText: string; permalink: string | null; revision: number; approvedAt?: string | null;
  forceNew?: boolean;
}): Promise<boolean> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return false;
  const { threadsUsernameForBrand } = await import('./reply-limits');
  const threadsUsername = await threadsUsernameForBrand(env, brandId);
  const title = headline(brand.name, '留言審核');
  await ensureBotNoticeSchema(env);
  const versionKey = reply.forceNew ? `send:${reply.revision}:retry:${Date.now()}` : `send:${reply.revision}`;
  const rows = await getSql(env)`
    INSERT INTO bot_notices (brand_id, kind, entity_id, version_key, payload)
    VALUES (${brandId}::uuid, 'patrol', ${reply.id}::uuid, ${versionKey},
      ${JSON.stringify({
        event: 'reply_send',
        headline: title,
        brand: brand.slug,
        brandName: brand.name,
        organization: brand.org_slug,
        threadsUsername,
        replyId: reply.id,
        revision: reply.revision,
        approvedAt: reply.approvedAt ?? null,
        permalink: reply.permalink,
        replyText: reply.replyText,
        retry: Boolean(reply.forceNew),
        noticeKey: versionKey,
        instruction: `${title}。${reply.forceNew ? '這是重試通知。' : ''}請用這個品牌的 Threads 帳號回覆原文，不要改內容。完成後 report_threads_reply，帶 reply_id、連結與時間；失敗寫原因。同一則只發一次。`,
      })}::jsonb)
    ON CONFLICT (kind, entity_id, version_key) DO NOTHING
    RETURNING id
  `;
  let noticeId = (rows[0] as { id: string } | undefined)?.id;
  if (!noticeId) {
    const existing = await getSql(env)`
      SELECT id, status FROM bot_notices
      WHERE kind = 'patrol' AND entity_id = ${reply.id}::uuid AND version_key = ${versionKey}
      LIMIT 1
    `;
    const ex = existing[0] as { id: string; status: string } | undefined;
    if (!ex) return false;
    if (ex.status === 'sent') return true;
    noticeId = ex.id;
  }
  await getSql(env)`
    UPDATE bot_notices SET payload = payload || ${JSON.stringify({ noticeId })}::jsonb
    WHERE id = ${noticeId}::uuid
  `.catch(() => undefined);
  await deliver(env, noticeId);
  const check = await getSql(env)`SELECT status FROM bot_notices WHERE id = ${noticeId}::uuid`;
  const st = check[0] as { status?: string } | undefined;
  return st?.status === 'sent';
}

export async function notifyReplyExpired(env: Env, brandId: string, reply: {
  id: string; replyText: string | null; permalink: string | null;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, '留言審核');
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: reply.id,
    versionKey: 'expired',
    payload: {
      event: 'reply_expired',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      replyId: reply.id,
      replyText: reply.replyText,
      permalink: reply.permalink,
      instruction: `${title}。這則回覆已過期，不會再自動通知海巡。若要發送請在 Go 重新核准。`,
    },
  });
}

export async function notifyContentRevise(env: Env, brandId: string, item: {
  id: string; title: string | null; revision: number; reason: string; kind: string;
  originalBody?: string | null; producerAgent?: string | null;
}): Promise<void> {
  const contentType = item.kind === 'video' ? '影片製作' : item.kind === 'seo_article' ? '文章審核' : '文章審核';
  if (item.kind === 'video') {
    await notifyVideoProduceRevise(env, brandId, {
      id: item.id, title: item.title, revision: item.revision, reason: item.reason, originalBody: item.originalBody,
    });
    return;
  }
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const title = headline(brand.name, contentType);
  await queueNotice(env, {
    brandId,
    kind: 'produce',
    entityId: item.id,
    versionKey: `revise:${item.revision}`,
    payload: {
      event: 'content_revise',
      headline: title,
      brand: brand.slug,
      brand_slug: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType,
      contentId: item.id,
      revision: item.revision,
      reason: item.reason,
      originalTitle: item.title,
      originalBody: item.originalBody ?? null,
      producerAgent: item.producerAgent ?? null,
      instruction: `${title}。修改原因：${item.reason}。請原本製作的 AI${item.producerAgent ? `（${item.producerAgent}）` : ''} 用 list_pending_posts 且 status=revise 看意見，改好後用同一個 client_key 再 submit_pending_post，不要另開新稿。`,
    },
  });
}

export async function siblingPublishPermalinks(env: Env, params: {
  brandId: string; jobId?: string | null; contentId?: string | null; pendingId?: string | null;
}): Promise<{ entityId: string; permalinks: Array<{ platform: string; url: string | null }> }> {
  const sql = getSql(env);
  let pendingId = params.pendingId ?? null;
  if (!pendingId && params.contentId) {
    const meta = await sql`
      SELECT generation_prompt_meta->>'pendingId' AS pending_id
      FROM contents WHERE id = ${params.contentId}::uuid LIMIT 1
    `.catch(() => []);
    pendingId = (meta[0] as { pending_id?: string | null } | undefined)?.pending_id ?? null;
  }
  if (!pendingId && params.jobId) {
    const meta = await sql`
      SELECT c.generation_prompt_meta->>'pendingId' AS pending_id, pj.content_id
      FROM publishing_jobs pj JOIN contents c ON c.id = pj.content_id
      WHERE pj.id = ${params.jobId}::uuid LIMIT 1
    `.catch(() => []);
    pendingId = (meta[0] as { pending_id?: string | null } | undefined)?.pending_id ?? null;
  }
  const rows = pendingId
    ? await sql`
        SELECT pj.platform::text AS platform, coalesce(pj.external_url, CASE WHEN pj.external_post_id LIKE 'http%' THEN pj.external_post_id END) AS url
        FROM publishing_jobs pj
        JOIN contents c ON c.id = pj.content_id
        WHERE c.brand_id = ${params.brandId}::uuid AND c.generation_prompt_meta->>'pendingId' = ${pendingId}
        ORDER BY pj.platform
      `.catch(() => [])
    : params.jobId
      ? await sql`
          SELECT platform::text AS platform, coalesce(external_url, CASE WHEN external_post_id LIKE 'http%' THEN external_post_id END) AS url
          FROM publishing_jobs WHERE id = ${params.jobId}::uuid
        `.catch(() => [])
      : [];
  return {
    entityId: pendingId ?? params.contentId ?? params.jobId ?? params.brandId,
    permalinks: (rows as Array<{ platform: string; url: string | null }>).map((row) => ({ platform: row.platform, url: row.url })),
  };
}

export async function notifyPublishResult(env: Env, brandId: string, item: {
  id: string; ok: boolean; kind: string; permalink?: string | null; error?: string | null;
  contentType?: string | null; permalinks?: Array<{ platform: string; url: string | null }>;
}): Promise<void> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return;
  const label = item.contentType
    ?? (item.kind === 'video' ? '影片審核' : item.kind === 'reply' ? '留言審核' : item.kind === 'inbox' ? '社群互動' : '文章審核');
  const title = headline(brand.name, label);
  await queueNotice(env, {
    brandId,
    kind: 'review',
    entityId: item.id,
      versionKey: item.ok
        ? `published:${(item.permalinks ?? []).map((p) => `${p.platform}:${p.url ?? ''}`).join('|') || (item.permalink ?? 'ok')}`
        : `fail:${(item.error ?? '').slice(0, 40)}`,
    payload: {
      event: 'publish_result',
      headline: title,
      brand: brand.slug,
      brandName: brand.name,
      organization: brand.org_slug,
      contentType: label,
      ok: item.ok,
      permalink: item.permalink ?? item.permalinks?.find((p) => p.url)?.url ?? null,
      permalinks: item.permalinks ?? null,
      error: item.error ?? null,
      instruction: item.ok
        ? `${title}。已發布成功。${(item.permalinks ?? []).filter((p) => p.url).map((p) => `${p.platform}：${p.url}`).join('；') || (item.permalink ? `連結：${item.permalink}` : '')}`
        : `${title}。發布失敗：${item.error ?? '未知錯誤'}`,
    },
  });
}

/** 測試通知：不寫 bot_notices、不觸發製作或發送。 */
export async function testWebhook(
  env: Env,
  brandId: string,
  kind: NoticeKind,
  event: string,
): Promise<{ ok: boolean; error?: string }> {
  const brand = await brandInfo(env, brandId);
  if (!brand) return { ok: false, error: '找不到品牌' };
  const dest = await destination(env, brandId, kind);
  if (!dest) {
    const msg = kind === 'produce' || kind === 'task' ? '還沒設定產稿通知'
      : kind === 'patrol' ? '還沒設定海巡專員通知'
        : kind === 'video_produce' ? '還沒設定影片製作通知，也沒有產稿 webhook 可沿用'
          : '還沒設定審核 bot';
    return { ok: false, error: msg };
  }
  const title = headline(brand.name, kind === 'video_produce' ? '影片製作' : kind === 'patrol' ? '留言審核' : kind === 'produce' || kind === 'task' ? '產稿' : '測試');
  const err = await postWebhook(dest.url, dest.auth, {
    event,
    headline: title,
    brand: brand.slug,
    brandName: brand.name,
    organization: brand.org_slug,
    test: true,
    instruction: '這是測試通知，請忽略，不要執行任何工具。',
  });
  return err ? { ok: false, error: err } : { ok: true };
}

export async function listFailedProduceNotices(env: Env, brandId: string, limit = 20) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, entity_id, version_key, last_error, attempts, updated_at
    FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = 'produce' AND status <> 'sent'
    ORDER BY updated_at DESC
    LIMIT ${limit}
  `;
  return rows as Array<{ id: string; entity_id: string; version_key: string; last_error: string | null; attempts: number; updated_at: string }>;
}

export async function resendBotNotice(env: Env, noticeId: string, brandId: string): Promise<boolean> {
  await ensureBotNoticeSchema(env);
  const sql = getSql(env);
  const current = await sql`
    SELECT id, kind, entity_id, created_at FROM bot_notices
    WHERE id = ${noticeId}::uuid AND brand_id = ${brandId}::uuid
    LIMIT 1
  `;
  const notice = current[0] as { id: string; kind: string; entity_id: string; created_at: string } | undefined;
  if (!notice) return false;
  const laterSent = await sql`
    SELECT 1 FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND kind = ${notice.kind} AND entity_id = ${notice.entity_id}::uuid
      AND status = 'sent' AND created_at > ${notice.created_at}::timestamptz
    LIMIT 1
  `;
  if (laterSent.length) {
    await sql`
      UPDATE bot_notices
      SET status = 'sent', last_error = '同一內容已成功通知，略過舊失敗紀錄', updated_at = now()
      WHERE id = ${notice.id}::uuid AND status <> 'sent'
    `;
    return true;
  }
  const rows = await sql`
    UPDATE bot_notices SET status = 'pending', next_retry_at = now(), updated_at = now()
    WHERE id = ${noticeId}::uuid AND brand_id = ${brandId}::uuid AND status <> 'sent'
    RETURNING id
  `;
  if (!rows.length) return false;
  await deliver(env, noticeId);
  const check = await getSql(env)`SELECT status FROM bot_notices WHERE id = ${noticeId}::uuid`;
  return (check[0] as { status?: string } | undefined)?.status === 'sent';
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
  mobileReviewUrl?: string | null;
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
      contentType: '影片審核',
      videoId: video.id,
      revision: video.revision,
      title: video.title,
      caption: video.caption,
      videoUrl: video.videoUrl,
      mobileReviewUrl: video.mobileReviewUrl ?? null,
      instruction: `${title}。請把影片拿給使用者看。${video.mobileReviewUrl ? `手機預覽：${video.mobileReviewUrl}` : ''} 使用者決定後呼叫 approve_video_output 或 return_video_output，並帶 revision。回覆使用者也要標示品牌。`,
    },
  });
}

/** 排程重送還沒成功的通知。同一個版本已送出的不會再送。 */
export async function retryBotNotices(env: Env): Promise<number> {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT n.id FROM bot_notices n
    WHERE n.status <> 'sent' AND n.next_retry_at <= now() AND n.attempts < 8
      AND NOT EXISTS (
        SELECT 1 FROM bot_notices s
        WHERE s.brand_id = n.brand_id AND s.kind = n.kind AND s.entity_id = n.entity_id
          AND s.status = 'sent' AND s.created_at > n.created_at
      )
    ORDER BY n.next_retry_at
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
      VALUES (${brand.organizationId}::uuid, ${input.name.trim().slice(0, 40)}, ${input.webhookUrl?.trim() || null}, ${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null})
      RETURNING id
    `;
    botId = (created[0] as { id: string }).id;
  }
  if (botId && (input.webhookUrl !== undefined || input.webhookAuth !== undefined) && input.botId) {
    await sql`
      UPDATE review_bots
      SET webhook_url = coalesce(${input.webhookUrl?.trim() || null}, webhook_url),
          webhook_auth = coalesce(${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null}, webhook_auth),
          name = coalesce(${input.name?.trim() || null}, name),
          updated_at = now()
      WHERE id = ${botId}::uuid
    `;
  }
  if (input.botId === null && !input.name?.trim()) botId = null;
  await sql`UPDATE brands SET review_bot_id = ${botId}::uuid, updated_at = now() WHERE id = ${brand.id}::uuid`;
  return { ok: true };
}

export async function listPatrolBots(env: Env, organizationId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, name, webhook_url IS NOT NULL AS has_url, webhook_auth IS NOT NULL AS has_auth
    FROM patrol_bots WHERE organization_id = ${organizationId}::uuid ORDER BY name
  `;
  return (rows as Array<{ id: string; name: string; has_url: boolean; has_auth: boolean }>).map((row) => ({
    id: row.id, name: row.name, hasUrl: row.has_url, hasAuth: row.has_auth,
  }));
}

export async function brandPatrolBot(env: Env, brandId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT b.patrol_bot_id, p.name, p.webhook_url IS NOT NULL AS has_url, p.webhook_auth IS NOT NULL AS has_auth
    FROM brands b LEFT JOIN patrol_bots p ON p.id = b.patrol_bot_id WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { patrol_bot_id: string | null; name: string | null; has_url: boolean | null; has_auth: boolean | null } | undefined;
  return {
    id: row?.patrol_bot_id ?? null,
    name: row?.name ?? null,
    hasUrl: Boolean(row?.has_url),
    hasAuth: Boolean(row?.has_auth),
  };
}

export async function savePatrolBot(
  env: Env,
  brand: { id: string; organizationId: string | null },
  input: { botId?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureBotNoticeSchema(env);
  if (!brand.organizationId) return { ok: false, error: '這個品牌還沒有組織，不能設定海巡專員通知' };
  const sql = getSql(env);
  let botId = input.botId ?? null;
  if (botId) {
    const rows = await sql`SELECT id, organization_id FROM patrol_bots WHERE id = ${botId}::uuid`;
    const bot = rows[0] as { id: string; organization_id: string } | undefined;
    if (!bot) return { ok: false, error: '找不到這個海巡 bot' };
    if (bot.organization_id !== brand.organizationId) return { ok: false, error: '這個海巡 bot 屬於另一個組織，不能混用' };
  } else if (input.name?.trim()) {
    const created = await sql`
      INSERT INTO patrol_bots (organization_id, name, webhook_url, webhook_auth)
      VALUES (${brand.organizationId}::uuid, ${input.name.trim().slice(0, 40)}, ${input.webhookUrl?.trim() || null}, ${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null})
      RETURNING id
    `;
    botId = (created[0] as { id: string }).id;
  }
  if (botId && (input.webhookUrl !== undefined || input.webhookAuth !== undefined) && input.botId) {
    await sql`
      UPDATE patrol_bots
      SET webhook_url = coalesce(${input.webhookUrl?.trim() || null}, webhook_url),
          webhook_auth = coalesce(${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null}, webhook_auth),
          name = coalesce(${input.name?.trim() || null}, name), updated_at = now()
      WHERE id = ${botId}::uuid
    `;
  }
  if (input.botId === null && !input.name?.trim()) botId = null;
  await sql`UPDATE brands SET patrol_bot_id = ${botId}::uuid, updated_at = now() WHERE id = ${brand.id}::uuid`;
  return { ok: true };
}

export async function listVideoProduceBots(env: Env, organizationId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT id, name, webhook_url IS NOT NULL AS has_url, webhook_auth IS NOT NULL AS has_auth
    FROM video_produce_bots WHERE organization_id = ${organizationId}::uuid ORDER BY name
  `;
  return (rows as Array<{ id: string; name: string; has_url: boolean; has_auth: boolean }>).map((row) => ({
    id: row.id, name: row.name, hasUrl: row.has_url, hasAuth: row.has_auth,
  }));
}

export async function brandVideoProduceBot(env: Env, brandId: string) {
  await ensureBotNoticeSchema(env);
  const rows = await getSql(env)`
    SELECT b.video_produce_bot_id, v.name, v.webhook_url IS NOT NULL AS has_url, v.webhook_auth IS NOT NULL AS has_auth
    FROM brands b LEFT JOIN video_produce_bots v ON v.id = b.video_produce_bot_id WHERE b.id = ${brandId}::uuid
  `;
  const row = rows[0] as { video_produce_bot_id: string | null; name: string | null; has_url: boolean | null; has_auth: boolean | null } | undefined;
  return {
    id: row?.video_produce_bot_id ?? null,
    name: row?.name ?? null,
    hasUrl: Boolean(row?.has_url),
    hasAuth: Boolean(row?.has_auth),
  };
}

export async function saveVideoProduceBot(
  env: Env,
  brand: { id: string; organizationId: string | null },
  input: { botId?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  await ensureBotNoticeSchema(env);
  if (!brand.organizationId) return { ok: false, error: '這個品牌還沒有組織，不能設定影片製作通知' };
  const sql = getSql(env);
  let botId = input.botId ?? null;
  if (botId) {
    const rows = await sql`SELECT id, organization_id FROM video_produce_bots WHERE id = ${botId}::uuid`;
    const bot = rows[0] as { id: string; organization_id: string } | undefined;
    if (!bot) return { ok: false, error: '找不到這個影片製作 bot' };
    if (bot.organization_id !== brand.organizationId) return { ok: false, error: '這個 bot 屬於另一個組織，不能混用' };
  } else if (input.name?.trim()) {
    const created = await sql`
      INSERT INTO video_produce_bots (organization_id, name, webhook_url, webhook_auth)
      VALUES (${brand.organizationId}::uuid, ${input.name.trim().slice(0, 40)}, ${input.webhookUrl?.trim() || null}, ${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null})
      RETURNING id
    `;
    botId = (created[0] as { id: string }).id;
  }
  if (botId && (input.webhookUrl !== undefined || input.webhookAuth !== undefined) && input.botId) {
    await sql`
      UPDATE video_produce_bots
      SET webhook_url = coalesce(${input.webhookUrl?.trim() || null}, webhook_url),
          webhook_auth = coalesce(${(await import('./webhook-auth')).normalizeWebhookAuth(input.webhookAuth) || null}, webhook_auth),
          name = coalesce(${input.name?.trim() || null}, name), updated_at = now()
      WHERE id = ${botId}::uuid
    `;
  }
  if (input.botId === null && !input.name?.trim()) botId = null;
  await sql`UPDATE brands SET video_produce_bot_id = ${botId}::uuid, updated_at = now() WHERE id = ${brand.id}::uuid`;
  return { ok: true };
}
