import type { Env } from './env';
import { getSql } from './db';
import { canReviewThisBrand, canAccessBrand, getFreshAuthUser, type AuthUser } from './auth';
import { cacheDelete, cacheKeys } from './cache';
import { mediaUrlToKey, toPublicMediaUrl } from './media';
import { mobileReviewUrl, resolvePublicBase } from './mobile-review';
import { ensurePendingSchema, expirePending, decidePending, mapPending, whyNotReviewable, type PendingItem } from './pending-flow';
import { resolveBrandAi, type BrandAi } from './org-ai-settings';

// ============================================================================
// LINE 送審：把待審稿私訊給審核者，在私訊裡核准或退回。
// 只負責送出和收按鈕，審核本身一律走 decidePending，跟網頁同一套。
// ============================================================================

const LINE_API = 'https://api.line.me/v2/bot';
const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };
const DRAFT_MIN = 30;
const PAGE_SIZE = 5;

/** 傳訊息只需要 token。排程 worker 不收 webhook，沒有 secret 也要能通知 */
const canPush = (env: Env) => Boolean(env.LINE_OPS_CHANNEL_ACCESS_TOKEN);
export const lineConfigured = (env: Env) => Boolean(env.LINE_OPS_CHANNEL_SECRET && env.LINE_OPS_CHANNEL_ACCESS_TOKEN);

// ---- 額度 ------------------------------------------------------------------

export interface LineQuota { limit: number | null; used: number; remaining: number | null; warn: boolean }

/** 官方帳號本月額度。查不到就回 null，不擋送出。 */
export async function lineQuota(env: Env, fresh = false): Promise<LineQuota | null> {
  if (!canPush(env)) return null;
  const key = 'line-ops:quota';
  if (!fresh) {
    const hit = await env.CACHE?.get(key, 'json').catch(() => null) as LineQuota | null;
    if (hit) return hit;
  }
  try {
    const headers = { Authorization: `Bearer ${env.LINE_OPS_CHANNEL_ACCESS_TOKEN}` };
    const [quota, usage] = await Promise.all([
      fetch(`${LINE_API}/message/quota`, { headers }), fetch(`${LINE_API}/message/quota/consumption`, { headers }),
    ]);
    if (!quota.ok || !usage.ok) return null;
    const q = await quota.json() as { type?: string; value?: number };
    const u = await usage.json() as { totalUsage?: number };
    const limit = q.type === 'limited' && typeof q.value === 'number' ? q.value : null;
    const used = Number(u.totalUsage ?? 0);
    const result: LineQuota = {
      limit, used, remaining: limit === null ? null : Math.max(0, limit - used), warn: limit !== null && used >= limit * 0.8,
    };
    await env.CACHE?.put(key, JSON.stringify(result), { expirationTtl: 120 }).catch(() => undefined);
    return result;
  } catch {
    return null;
  }
}

/** 本月這個組織送出的 LINE 通知數（台北時間） */
export async function orgLineCount(env: Env, organizationId: string): Promise<number> {
  const rows = await getSql(env)`
    SELECT count(*)::int AS n FROM bot_notices
    WHERE organization_id = ${organizationId}::uuid AND channel = 'line' AND status = 'sent' AND sent_at IS NOT NULL
      AND sent_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Taipei') AT TIME ZONE 'Asia/Taipei')
  `;
  return Number((rows[0] as { n: number } | undefined)?.n ?? 0);
}

// ---- 送出 ------------------------------------------------------------------

type PushResult = { ok: true } | { ok: false; error: string; giveUp: boolean; badMessage?: boolean };

async function push(env: Env, to: string, messages: unknown[], retryKey: string): Promise<PushResult> {
  let res: Response;
  try {
    res = await fetch(`${LINE_API}/message/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Authorization: `Bearer ${env.LINE_OPS_CHANNEL_ACCESS_TOKEN}`, 'X-Line-Retry-Key': retryKey,
      },
      body: JSON.stringify({ to, messages: messages.slice(0, 5) }),
    });
  } catch {
    return { ok: false, error: '連不上 LINE，稍後會再試', giveUp: false };
  }
  // 409 是同一把重試鑰匙已經送成功過
  if (res.ok || res.status === 409) return { ok: true };
  const text = await res.text().catch(() => '');
  if (res.status === 429 && /monthly limit/i.test(text)) return { ok: false, error: 'LINE 官方帳號本月訊息額度已用完', giveUp: true };
  if (res.status === 429 || res.status >= 500) return { ok: false, error: `LINE 暫時忙碌（${res.status}），稍後會再試`, giveUp: false };
  if (res.status === 400) return { ok: false, error: `LINE 不接受這則訊息（400）：${text.slice(0, 120)}`, giveUp: true, badMessage: true };
  if (res.status === 401 || res.status === 403) return { ok: false, error: `LINE 官方帳號設定有問題（${res.status}）`, giveUp: true };
  return { ok: false, error: `LINE 回 ${res.status}`, giveUp: true };
}

/** 封鎖官方帳號的人查不到個人資料。查詢本身失敗時當成還是好友。 */
async function isFriend(env: Env, lineUserId: string): Promise<boolean> {
  try {
    const res = await fetch(`${LINE_API}/profile/${lineUserId}`, { headers: { Authorization: `Bearer ${env.LINE_OPS_CHANNEL_ACCESS_TOKEN}` } });
    return res.status !== 404;
  } catch {
    return true;
  }
}

async function lineIdOf(env: Env, userId: string): Promise<string | null> {
  const rows = await getSql(env)`SELECT line_user_id FROM user_line_bindings WHERE user_id = ${userId}::uuid LIMIT 1`.catch(() => []);
  return (rows[0] as { line_user_id: string } | undefined)?.line_user_id ?? null;
}

const text = (value: string, quick?: unknown[]) => ({
  type: 'text', text: value.slice(0, 4900), ...(quick?.length ? { quickReply: { items: quick } } : {}),
});

/** 測試通知：不建立稿件，也沒有任何按鈕。 */
export async function testLineNotice(env: Env, userId: string, scope: string): Promise<{ ok: boolean; error?: string }> {
  if (!canPush(env)) return { ok: false, error: 'LINE 官方帳號還沒設定' };
  const to = await lineIdOf(env, userId);
  if (!to) return { ok: false, error: '還沒綁定 LINE' };
  if (!(await isFriend(env, to))) return { ok: false, error: '已封鎖 GO 行銷機器人，請解除封鎖後再試' };
  const quota = await lineQuota(env);
  if (quota?.remaining === 0) return { ok: false, error: 'LINE 官方帳號本月訊息額度已用完' };
  const sent = await push(env, to, [text(`【測試通知】${scope}\n收到這則就代表 LINE 通知已接好。這是測試，不會建立稿件，也不會發布任何內容。`)], crypto.randomUUID());
  return sent.ok ? { ok: true } : { ok: false, error: sent.error };
}

interface LineNotice {
  id: string; entity_id: string; version_key: string; organization_id: string | null; recipient_user_id: string | null;
  line_retry_key: string | null; payload: Record<string, unknown>;
}

export async function deliverLineNotice(env: Env, ai: BrandAi, notice: LineNotice): Promise<{ error?: string; giveUp?: boolean; cancel?: string }> {
  const sql = getSql(env);
  const event = String(notice.payload.event ?? '');
  const primary = notice.version_key.endsWith('@line:primary');
  const org = ai.org;
  if (!org) return { cancel: '品牌沒有組織' };
  if (!canPush(env)) return { error: 'LINE 官方帳號還沒設定', giveUp: true };

  let userId = notice.recipient_user_id;
  if (primary) {
    if (org.status !== 'active' || org.reviewChannel !== 'line') return { cancel: '組織已改用其他審核方式' };
    // 換了審核者，還沒送出的改給現在的審核者
    userId = org.reviewLineEnabled ? org.reviewUserId : null;
    if (!userId) return { error: '組織還沒設定 LINE 審核者，稿件留在 Go 待審', giveUp: true };
  } else if (event !== 'budget_alert' && event !== 'help_ticket') {
    // 費用提醒和官網留言的接收者不一定在額外通知名單裡
    const rows = await sql`
      SELECT notify_review, notify_failed FROM brand_line_subscribers
      WHERE brand_id = ${ai.brandId}::uuid AND user_id = ${userId}::uuid AND organization_id = ${org.organizationId}::uuid AND status = 'active'
    `;
    if (!rows.length) return { cancel: '這位接收者已停用或移除' };
  }
  if (!userId) return { cancel: '沒有接收者' };
  const user = await getFreshAuthUser(env, userId);
  if (!user) return { error: '接收者的 Go 帳號已停用', giveUp: true };
  if (!canAccessBrand(user, ai.brandId) && event !== 'budget_alert') {
    if (primary) return { error: `${user.displayName} 沒有這個品牌的權限，請更換審核者`, giveUp: true };
    await stopSubscriber(env, ai.brandId, userId, '已失去這個品牌的權限');
    return { cancel: '接收者已失去這個品牌的權限' };
  }
  const to = await lineIdOf(env, userId);
  if (!to) {
    if (!primary) await stopSubscriber(env, ai.brandId, userId, 'LINE 已解除綁定');
    return { error: `${user.displayName} 還沒綁定 LINE`, giveUp: true };
  }
  const quota = await lineQuota(env);
  if (quota?.remaining === 0) return { error: 'LINE 官方帳號本月訊息額度已用完', giveUp: true };
  const success = event === 'publish_result' && notice.payload.ok !== false;
  if (quota?.limit && quota.remaining !== null && (!primary || success) && event !== 'budget_alert' && quota.remaining <= Math.max(5, quota.limit * 0.1)) {
    return { error: 'LINE 額度快用完，先保留給組織審核者的待審通知', giveUp: true };
  }
  if (!(await isFriend(env, to))) {
    if (!primary) await stopSubscriber(env, ai.brandId, userId, '已封鎖官方帳號');
    return { error: `${user.displayName} 已封鎖 GO 行銷機器人`, giveUp: true };
  }

  const messages = await messagesFor(env, ai, notice, canReviewThisBrand(user, ai.brandId));
  if (!messages) return { cancel: '內容已處理或已換版' };
  const retryKey = notice.line_retry_key ?? crypto.randomUUID();
  let sent = await push(env, to, messages, retryKey);
  if (!sent.ok && sent.badMessage) {
    // 卡片或素材不合 LINE 規定時改送文字，不讓整則通知失敗。換一把鑰匙並記下來，之後重試才不會重複。
    const key = crypto.randomUUID();
    await sql`UPDATE bot_notices SET line_retry_key = ${key}::uuid WHERE id = ${notice.id}::uuid`;
    console.error('[line-review] 卡片被拒，改送文字', sent.error);
    sent = await push(env, to, [plainFallback(env, ai, notice)], key);
  }
  if (sent.ok) {
    await sql`UPDATE bot_notices SET recipient_user_id = ${userId}::uuid, recipient_name = ${user.displayName} WHERE id = ${notice.id}::uuid`;
    await env.CACHE?.delete('line-ops:quota').catch(() => undefined);
    return {};
  }
  return { error: sent.error, giveUp: sent.giveUp };
}

async function stopSubscriber(env: Env, brandId: string, userId: string, reason: string): Promise<void> {
  await getSql(env)`
    UPDATE brand_line_subscribers SET status = 'pending', status_reason = ${reason}, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND user_id = ${userId}::uuid AND status = 'active'
  `;
}

/** 封鎖或解除綁定：這個人的所有額外通知都標成失效。 */
export async function deactivateLineUser(env: Env, who: { userId?: string; lineUserId?: string }, reason: string): Promise<void> {
  const sql = getSql(env);
  const rows = await sql`
    UPDATE brand_line_subscribers SET status = 'pending', status_reason = ${reason}, updated_at = now()
    WHERE status = 'active' AND user_id IN (
      SELECT user_id FROM user_line_bindings WHERE user_id = ${who.userId ?? null}::uuid OR line_user_id = ${who.lineUserId ?? null}
    ) RETURNING user_id, brand_id
  `;
  for (const row of rows as Array<{ user_id: string; brand_id: string }>) await cancelSubscriberNotices(env, row.brand_id, row.user_id, reason);
}

/** 綁定完成或解除封鎖後，把等綁定的額外通知打開。 */
export async function activateLineUser(env: Env, lineUserId: string): Promise<number> {
  const rows = await getSql(env)`
    UPDATE brand_line_subscribers s SET status = 'active', status_reason = NULL, updated_at = now()
    FROM user_line_bindings l, brands b
    WHERE l.user_id = s.user_id AND l.line_user_id = ${lineUserId} AND s.status = 'pending'
      AND b.id = s.brand_id AND b.organization_id = s.organization_id
      AND coalesce(s.status_reason, '') <> '已失去這個品牌的權限'
    RETURNING s.id
  `;
  return rows.length;
}

export async function cancelSubscriberNotices(env: Env, brandId: string, userId: string, reason: string): Promise<void> {
  await getSql(env)`
    UPDATE bot_notices SET status = 'cancelled', last_error = ${reason}, updated_at = now()
    WHERE brand_id = ${brandId}::uuid AND recipient_user_id = ${userId}::uuid AND channel = 'line' AND status IN ('pending', 'failed')
      AND version_key NOT LIKE '%@line:primary' AND payload->>'event' <> 'budget_alert'
  `;
}

// ---- 卡片 ------------------------------------------------------------------

const box = (contents: unknown[], extra: Record<string, unknown> = {}) => ({ type: 'box', layout: 'vertical', contents, ...extra });
const line = (value: string, extra: Record<string, unknown> = {}) => ({ type: 'text', text: value.trim() || '—', wrap: true, size: 'sm', color: '#3A3A3A', ...extra });
const linkButton = (label: string, uri: string, style = 'link') => ({ type: 'button', style, height: 'sm', action: { type: 'uri', label, uri } });

function when(iso: string | null): string {
  if (!iso) return '沒指定，核准後約 10 分鐘內發布';
  const at = Date.parse(iso);
  const label = new Date(at + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  return at < Date.now() + 10 * 60_000 ? `${label}（已過，核准後約 10 分鐘內發布）` : `${label}（台北時間）`;
}

/** LINE 只吃 HTTPS 的 JPEG/PNG。格式不合或太大的，改走會轉成 JPEG 的預覽網址。 */
async function linePreview(env: Env, url: string, reviewUrl: string, index: number): Promise<string> {
  const converted = `${reviewUrl}/image?i=${index}`;
  const publicUrl = toPublicMediaUrl(env, url);
  if (!publicUrl?.startsWith('https://') || publicUrl.length > 1900 || !/\.(jpe?g|png)(\?|$)/i.test(publicUrl)) return converted;
  const key = mediaUrlToKey(url);
  if (key && env.MEDIA) {
    const head = await env.MEDIA.head(key).catch(() => null);
    const type = head?.httpMetadata?.contentType ?? '';
    if (head && (head.size > 9_000_000 || (type && !/jpe?g|png/i.test(type)))) return converted;
  }
  return publicUrl;
}

const data = (action: string, item: { id: string; revision: number }, orgId: string) => `rv:${action}:${item.id}:${item.revision}:${orgId}`;

function decisionButtons(item: PendingItem, orgId: string): unknown[] {
  return [
    { type: 'button', style: 'primary', height: 'sm', color: '#2F6F5E', action: { type: 'postback', label: '核准並排程發布', data: data('a', item, orgId), displayText: '核准並排程發布' } },
    { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: '退回修改', data: data('r', item, orgId), displayText: '退回修改' } },
  ];
}

async function reviewLink(env: Env, item: PendingItem): Promise<string> {
  return mobileReviewUrl(env, {
    brandId: item.brandId, entityType: 'pending', entityId: item.id, revision: item.revision, baseUrl: resolvePublicBase(env), ttlHours: 24 * 14,
  });
}

function summary(item: PendingItem, brandName: string, orgId: string, opts: { canReview: boolean; url: string; max: number; hero?: string; mode: 'dm' | 'group' }) {
  const tags = item.hashtags.map((tag) => (tag.startsWith('#') ? tag : `#${tag}`)).join(' ');
  const full = [item.body.trim(), tags].filter(Boolean).join('\n\n');
  const cut = full.length > opts.max;
  const images = item.media.filter((m) => m.kind !== 'video').length;
  const videos = item.media.length - images;
  const platforms = (item.platforms.length ? item.platforms : [item.platform ?? '']).map((p) => PLATFORM[p] ?? p).filter(Boolean).join('、') || '全部平台';
  return {
    type: 'bubble', size: 'mega',
    header: box([
      line(brandName, { size: 'md', weight: 'bold', color: '#FFFFFF' }),
      line(item.kind === 'seo_article' ? '文章待審' : videos ? '影片待審' : '貼文待審', { size: 'xs', color: '#D7E8E2' }),
    ], { backgroundColor: '#2F6F5E', paddingAll: '14px' }),
    ...(opts.hero ? { hero: { type: 'image', url: opts.hero, size: 'full', aspectRatio: '4:3', aspectMode: 'fit', backgroundColor: '#F2F2F0', action: { type: 'uri', label: '看完整內容', uri: opts.url } } } : {}),
    body: box([
      ...(item.title ? [line(item.title, { weight: 'bold', size: 'md' })] : []),
      line(`平台：${platforms}`, { size: 'xs', color: '#6C6C6C' }),
      line(`時間：${when(item.scheduledAt)}`, { size: 'xs', color: '#6C6C6C' }),
      ...(item.media.length ? [line(`素材：${[images ? `${images} 張圖` : '', videos ? `${videos} 支影片` : ''].filter(Boolean).join('、')}`, { size: 'xs', color: '#6C6C6C' })] : []),
      { type: 'separator', margin: 'md' },
      line(cut ? `${full.slice(0, opts.max)}…` : full || '（沒有文案）', { margin: 'md' }),
      ...(cut ? [line('文案較長，請點「看完整內容」看完再核准。', { size: 'xs', color: '#B4691F' })] : []),
    ], { spacing: 'sm', paddingAll: '16px' }),
    footer: box([
      linkButton('看完整內容', opts.url),
      ...(opts.mode === 'group' ? [line('群組只能查看，請私訊機器人審核', { size: 'xs', color: '#6C6C6C', align: 'center' })]
        : opts.canReview ? decisionButtons(item, orgId) : [line('僅供查看', { size: 'xs', color: '#6C6C6C', align: 'center' })]),
    ], { spacing: 'sm' }),
  };
}

function altFor(item: PendingItem, brandName: string): string {
  return `${brandName}｜待審：${item.title || item.body}`.replace(/\s+/g, ' ').slice(0, 380);
}

async function postMessages(env: Env, item: PendingItem, ai: BrandAi, canReview: boolean): Promise<unknown[]> {
  const url = await reviewLink(env, item);
  const images = item.media.map((m, index) => ({ ...m, index })).filter((m) => m.kind !== 'video');
  const video = item.media.find((m) => m.kind === 'video');
  const previews = await Promise.all(images.slice(0, 10).map((m) => linePreview(env, m.url, url, m.index)));
  const messages: unknown[] = [];
  const videoUrl = video ? toPublicMediaUrl(env, video.url) : null;
  if (videoUrl?.startsWith('https://') && /\.mp4(\?|$)/i.test(videoUrl)) {
    messages.push({ type: 'video', originalContentUrl: videoUrl, previewImageUrl: previews[0] ?? `${url}/image?i=poster` });
  }
  if (previews.length > 1) {
    messages.push({
      type: 'flex', altText: `${ai.brandName}｜共 ${images.length} 張圖`,
      contents: {
        type: 'carousel',
        contents: previews.map((src, i) => ({
          type: 'bubble', size: 'kilo',
          hero: { type: 'image', url: src, size: 'full', aspectRatio: '4:5', aspectMode: 'fit', backgroundColor: '#F2F2F0', action: { type: 'uri', label: '看完整內容', uri: url } },
          body: box([line(`${i + 1} / ${images.length}`, { size: 'xs', color: '#6C6C6C', align: 'center' })], { paddingAll: '8px' }),
        })),
      },
    });
  }
  messages.push({
    type: 'flex', altText: altFor(item, ai.brandName),
    contents: summary(item, ai.brandName, ai.org!.organizationId, { canReview, url, max: 900, hero: previews.length === 1 && !video ? previews[0] : undefined, mode: 'dm' }),
  });
  return messages;
}

const goUrl = (env: Env, slug: string) => `${resolvePublicBase(env)}/${slug}/contents`;

/** 送出前重讀稿件。已處理或已換版就不送。 */
async function messagesFor(env: Env, ai: BrandAi, notice: LineNotice, canReview: boolean): Promise<unknown[] | null> {
  const p = notice.payload;
  const event = String(p.event ?? '');
  const head = `【${ai.brandName}】`;
  const go = goUrl(env, ai.brandSlug);
  const str = (key: string) => (typeof p[key] === 'string' ? (p[key] as string).trim() : '');
  switch (event) {
    case 'review_draft': {
      const rows = await getSql(env)`SELECT * FROM pending_confirmations WHERE id = ${notice.entity_id}::uuid AND brand_id = ${ai.brandId}::uuid`;
      if (!rows[0]) return null;
      const item = mapPending(rows[0] as Record<string, unknown>);
      if (item.status !== 'pending' || item.revision !== Number(p.revision)) return null;
      return postMessages(env, item, ai, canReview);
    }
    case 'video_review': {
      const link = str('mobileReviewUrl') || go;
      const video = str('videoUrl');
      return [
        ...(video.startsWith('https://') && /\.mp4(\?|$)/i.test(video) && str('mobileReviewUrl')
          ? [{ type: 'video', originalContentUrl: video, previewImageUrl: `${str('mobileReviewUrl')}/image?i=poster` }] : []),
        text(`${head}影片待審\n《${str('title') || '未命名影片'}》\n${str('caption').slice(0, 800)}\n\n看影片：${link}\n${canReview ? `到 Go 核准或退回：${go}` : '僅供查看'}`),
      ];
    }
    case 'reply_review':
      return [text(`${head}留言回覆待審\n對方${str('username') ? `（@${str('username')}）` : ''}：${str('text').slice(0, 600) || '—'}\n\n準備回覆：${str('replyText')}\n${str('permalink') ? `原文：${str('permalink')}\n` : ''}\n${canReview ? `到 Go 核准：${resolvePublicBase(env)}/${ai.brandSlug}/thread-replies` : '僅供查看'}`)];
    case 'podcast_listen':
      return [text(`${head}Podcast 請試聽\n《${str('episodeTitle') || '未命名'}》\n${str('listenUrl') || `${resolvePublicBase(env)}/${ai.brandSlug}/podcast`}\n核准後只會保存，不會自動上架。`)];
    case 'publish_result':
      return [text(p.ok === false
        ? `${head}發布失敗\n原因：${str('error') || '未知錯誤'}\n到 Go 處理：${resolvePublicBase(env)}/${ai.brandSlug}/publishing`
        : `${head}已發布\n${Array.isArray(p.permalinks) ? (p.permalinks as Array<{ platform: string; url: string | null }>).filter((row) => row.url).map((row) => `${PLATFORM[row.platform] ?? row.platform}：${row.url}`).join('\n') : str('permalink')}`)];
    case 'social_inbox':
      return [text(`${head}有新的社群互動\n${str('authorName') ? `${str('authorName')}：` : ''}${str('body').slice(0, 800)}\n到 Go 處理：${go}`)];
    case 'reply_expired':
      return [text(`${head}有一則留言回覆已過期，不會再發送。\n${str('replyText').slice(0, 500)}\n要發送請到 Go 重新核准：${resolvePublicBase(env)}/${ai.brandSlug}/thread-replies`)];
    case 'reply_handoff_missing':
      return [text(`${head}已核准的回覆還沒送出\n原因：${str('reason')}\n回覆內容：${str('replyText').slice(0, 500)}\n${str('permalink') ? `原文：${str('permalink')}` : ''}`)];
    case 'account_paused':
      return [text(`${head}${PLATFORM[str('platform')] ?? str('platform')} 帳號已暫停\n原因：${str('reason')}`)];
    case 'budget_alert':
      return [text(`【${ai.org?.organizationName ?? ai.brandName}】${str('message')}\n${resolvePublicBase(env)}/settings/org-ai?org=${ai.org?.organizationId ?? ''}`)];
    case 'help_ticket': {
      const rows = await getSql(env)`
        SELECT name, phone, request_note, status FROM product_help_tickets
        WHERE id = ${notice.entity_id}::uuid AND brand_id = ${ai.brandId}::uuid
      `;
      const ticket = rows[0] as { name: string; phone: string; request_note: string; status: string } | undefined;
      // 已經有人處理就不用再吵
      if (!ticket || ticket.status !== 'new') return null;
      return [text(`${head}官網有新留言\n姓名：${ticket.name}\n電話：${ticket.phone}\n內容：${ticket.request_note.slice(0, 300)}\n\n到 Go 處理：${resolvePublicBase(env)}/${ai.brandSlug}/help?tab=tickets`)];
    }
    default:
      return [text(`【${str('headline') || ai.brandName}】\n到 Go 查看：${go}`)];
  }
}

function plainFallback(env: Env, ai: BrandAi, notice: LineNotice) {
  const p = notice.payload;
  if (p.event === 'help_ticket') return text(`【${ai.brandName}】官網有新留言\n到 Go 處理：${resolvePublicBase(env)}/${ai.brandSlug}/help?tab=tickets`);
  const body = typeof p.body === 'string' ? p.body.slice(0, 1500) : '';
  return text([
    `【${ai.brandName}】${notice.payload.event === 'review_draft' ? '有一篇待審' : String(p.headline ?? '有新通知')}`,
    typeof p.title === 'string' ? p.title : '', body, `到 Go 看完整內容並審核：${goUrl(env, ai.brandSlug)}`,
  ].filter(Boolean).join('\n\n'));
}

// ---- 主動查詢待審 ------------------------------------------------------------

/** 使用者問「待審」時的清單。用免費的回覆訊息，群組只給看。 */
export async function pendingReviewMessages(env: Env, brandIds: string[], opts: { user: AuthUser | null; page?: number; group?: boolean; scope?: string }): Promise<unknown[]> {
  if (!brandIds.length) return [text('目前沒有待審內容。')];
  await ensurePendingSchema(env);
  await expirePending(env);
  const page = Math.max(0, opts.page ?? 0);
  const rows = await getSql(env)`
    SELECT p.*, b.name AS brand_name, b.organization_id, count(*) OVER ()::int AS total
    FROM pending_confirmations p JOIN brands b ON b.id = p.brand_id AND b.is_active = true
    WHERE p.brand_id = ANY(${brandIds}::uuid[]) AND p.status = 'pending' AND p.kind IN ('post', 'seo_article')
    ORDER BY p.scheduled_at NULLS LAST, p.created_at LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
  ` as Array<Record<string, unknown>>;
  if (!rows.length) return [text(page ? '沒有更多待審內容了。' : '目前沒有待審內容。')];
  const total = Number(rows[0].total);
  const bubbles = await Promise.all(rows.map(async (row) => {
    const item = mapPending(row);
    const url = await reviewLink(env, item);
    const index = item.media.findIndex((m) => m.kind !== 'video');
    const hero = index >= 0 ? await linePreview(env, item.media[index].url, url, index) : item.media.length ? `${url}/image?i=poster` : undefined;
    return summary(item, String(row.brand_name), String(row.organization_id ?? ''), {
      canReview: Boolean(opts.user && canReviewThisBrand(opts.user, item.brandId)), url, max: 260, hero, mode: opts.group ? 'group' : 'dm',
    });
  }));
  const more = total > (page + 1) * PAGE_SIZE;
  return [{
    type: 'flex', altText: `待審內容共 ${total} 篇`, contents: bubbles.length === 1 ? bubbles[0] : { type: 'carousel', contents: bubbles },
    ...(more ? { quickReply: { items: [{ type: 'action', action: { type: 'postback', label: `下一頁（共 ${total} 篇）`, data: `rv:p:${page + 1}:${opts.scope ?? ''}`, displayText: '下一頁' } }] } } : {}),
  }];
}

// ---- 按鈕與退回意見 -----------------------------------------------------------

const isUuid = (value: string | undefined): value is string => Boolean(value && /^[0-9a-f-]{36}$/i.test(value));

async function reviewer(env: Env, lineUserId: string | undefined): Promise<AuthUser | null> {
  if (!lineUserId) return null;
  const rows = await getSql(env)`SELECT user_id FROM user_line_bindings WHERE line_user_id = ${lineUserId} LIMIT 1`.catch(() => []);
  const id = (rows[0] as { user_id: string } | undefined)?.user_id;
  return id ? getFreshAuthUser(env, id) : null;
}

/** 每次按按鈕都重新確認：綁定、帳號啟用、品牌權限、品牌還在原組織、版本。 */
async function check(env: Env, lineUserId: string | undefined, id: string, revision: number, orgId?: string): Promise<{ ok: true; user: AuthUser; item: PendingItem; ai: BrandAi } | { ok: false; error: string }> {
  const user = await reviewer(env, lineUserId);
  if (!user) return { ok: false, error: '請先到 GO 行銷中心設定頁綁定 LINE，再審核。' };
  await ensurePendingSchema(env);
  const rows = await getSql(env)`SELECT * FROM pending_confirmations WHERE id = ${id}::uuid`;
  const item = rows[0] ? mapPending(rows[0] as Record<string, unknown>) : null;
  // 沒有權限的人不透露這篇是否存在
  if (!item || !canReviewThisBrand(user, item.brandId)) return { ok: false, error: '你沒有這個品牌的審核權限，或這篇已不存在。' };
  const ai = await resolveBrandAi(env, item.brandId);
  if (!ai?.isActive) return { ok: false, error: '這個品牌已停用，不能審核。' };
  if (orgId && ai.org?.organizationId !== orgId) return { ok: false, error: '這個品牌已換到另一個組織，舊的通知不能審核。' };
  if (item.status !== 'pending' || item.revision !== revision || Date.parse(item.expiresAt) < Date.now()) {
    return { ok: false, error: `${await whyNotReviewable(env, item, revision)}。` };
  }
  return { ok: true, user, item, ai };
}

async function decide(env: Env, user: AuthUser, item: PendingItem, ai: BrandAi, decision: 'approve' | 'revise', comment?: string): Promise<string> {
  const result = await decidePending(env, {
    brandId: item.brandId, pendingId: item.id, decision, decidedBy: `user:${user.id}`, comment, revision: item.revision,
  });
  await cacheDelete(env, cacheKeys.workspace(ai.brandSlug)).catch(() => undefined);
  const name = `${ai.brandName}《${(item.title || item.body).replace(/\s+/g, ' ').slice(0, 30)}》`;
  if (!result.ok) return `${name}\n沒有完成：${result.error ?? '請到 Go 再試一次'}`;
  if (decision === 'revise') return `${name}\n已退回修改${comment ? `，意見：${comment.slice(0, 200)}` : ''}。改好後會再送一次。`;
  return `${name}\n已核准。${item.payload.dryRun ? '這是測試稿，不會發布。' : result.scheduledAt ? `預定 ${when(result.scheduledAt)} 發布。` : ''}`;
}

export type ReviewReply = { messages: unknown[]; page?: undefined } | { page: number; scope: string; messages?: undefined };

/** 審核按鈕。不是審核按鈕就回 null，交給原本的問答。 */
export async function handleReviewPostback(env: Env, raw: string, lineUserId: string | undefined, inGroup: boolean): Promise<ReviewReply | null> {
  if (!raw.startsWith('rv:')) return null;
  const [, action, id, rev, orgId] = raw.split(':');
  if (action === 'p') return { page: Math.max(0, Number(id) || 0), scope: rev ?? '' };
  if (inGroup) return { messages: [text('審核只能在私訊裡進行，請私訊 GO 行銷機器人。')] };
  const sql = getSql(env);
  if (action === 'c') {
    if (lineUserId) await sql`DELETE FROM line_revise_drafts WHERE line_user_id = ${lineUserId}`;
    return { messages: [text('已取消，這篇還在待審。')] };
  }
  const revision = Number(rev);
  if (!isUuid(id) || !Number.isInteger(revision)) return { messages: [text('這個按鈕已失效，請到 Go 審核。')] };
  const found = await check(env, lineUserId, id, revision, isUuid(orgId) ? orgId : undefined);
  if (!found.ok) return { messages: [text(found.error)] };
  const { user, item, ai } = found;
  if (action === 'a') {
    const reply = await decide(env, user, item, ai, 'approve');
    await sql`DELETE FROM line_revise_drafts WHERE line_user_id = ${lineUserId!} AND pending_id = ${id}::uuid`;
    return { messages: [text(reply)] };
  }
  if (action === 'n') {
    await sql`DELETE FROM line_revise_drafts WHERE line_user_id = ${lineUserId!}`;
    return { messages: [text(await decide(env, user, item, ai, 'revise'))] };
  }
  if (action === 'r') {
    await sql`
      INSERT INTO line_revise_drafts (line_user_id, pending_id, revision, expires_at)
      VALUES (${lineUserId!}, ${id}::uuid, ${revision}, now() + make_interval(mins => ${DRAFT_MIN}::int))
      ON CONFLICT (line_user_id) DO UPDATE SET pending_id = EXCLUDED.pending_id, revision = EXCLUDED.revision, expires_at = EXCLUDED.expires_at, created_at = now()
    `;
    const quick = (label: string, value: string) => ({ type: 'action', action: { type: 'postback', label, data: value, displayText: label } });
    return {
      messages: [text(
        `${ai.brandName}《${(item.title || item.body).replace(/\s+/g, ' ').slice(0, 30)}》\n請直接回覆這篇要改的地方（${DRAFT_MIN} 分鐘內有效）。`,
        [quick('不填意見，直接退回', data('n', item, orgId ?? '')), quick('取消', 'rv:c')],
      )],
    };
  }
  return { messages: [text('這個按鈕已失效，請到 Go 審核。')] };
}

/** 按了「退回修改」後的下一句話就是意見。沒有在等意見就回 null。 */
export async function handleReviseText(env: Env, lineUserId: string | undefined, comment: string): Promise<unknown[] | null> {
  if (!lineUserId || !comment.trim()) return null;
  // 先取走這筆，同一句話不會用兩次
  const rows = await getSql(env)`
    DELETE FROM line_revise_drafts WHERE line_user_id = ${lineUserId} RETURNING pending_id, revision, expires_at > now() AS live
  `.catch(() => []);
  const draft = rows[0] as { pending_id: string; revision: number; live: boolean } | undefined;
  if (!draft) return null;
  if (!draft.live) return [text('剛才的退回已超過 30 分鐘，沒有送出。要退回請再按一次卡片上的「退回修改」。')];
  if (/^取消$/.test(comment.trim())) return [text('已取消，這篇還在待審。')];
  const found = await check(env, lineUserId, draft.pending_id, Number(draft.revision));
  if (!found.ok) return [text(found.error)];
  return [text(await decide(env, found.user, found.item, found.ai, 'revise', comment.trim().slice(0, 1000)))];
}

/** LINE 會重送同一個事件。第一次看到才回 true。 */
export async function firstTimeEvent(env: Env, eventId: string | undefined): Promise<boolean> {
  if (!eventId) return true;
  const sql = getSql(env);
  const rows = await sql`INSERT INTO line_webhook_events (event_id) VALUES (${eventId}) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`;
  if (rows.length && Math.random() < 0.02) await sql`DELETE FROM line_webhook_events WHERE created_at < now() - interval '7 days'`.catch(() => undefined);
  return rows.length > 0;
}
