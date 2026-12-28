import type { Env } from './env';
import { getSql } from './db';
import { lintCaption } from './caption-lint';
import { submitPending } from './pending-flow';
import { VIDEO_KINDS } from './post-submit-tool';
import { cacheDelete, cacheKeys } from './cache';
import { brandPublishChannel } from './buffer-schema';
import { claimPlanItem, FORMAT_LABEL, getPlanItem, loadTaken, taipeiLabel, timeClash, type PlanItem } from './plan-items';
import {
  mediaNotes, mediaProblems, publicMediaProblem, SOCIAL_PLATFORMS, type PostMedia, type SocialPlatformId,
} from './post-media';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function readPlatforms(args: Record<string, unknown>): SocialPlatformId[] | string {
  const listed = Array.isArray(args.platforms) ? args.platforms.map(String) : [];
  const single = str(args.platform, 20);
  const wanted = listed.length ? listed : single && single !== 'all' ? [single] : [...SOCIAL_PLATFORMS];
  if (wanted.includes('all')) return [...SOCIAL_PLATFORMS];
  const unknown = wanted.find((p) => !(SOCIAL_PLATFORMS as string[]).includes(p));
  if (unknown) return `不支援的平台：${unknown}。只能是 facebook、instagram、threads`;
  return SOCIAL_PLATFORMS.filter((p) => wanted.includes(p));
}

/** 網址指到其他品牌的素材就擋下來。素材不能跨品牌使用。 */
export async function mediaBelongsElsewhere(env: Env, brandId: string, urls: string[]): Promise<string | null> {
  const paths = [...new Set(urls.flatMap((url) => {
    try {
      const path = decodeURIComponent(new URL(url, 'https://go.invalid').pathname);
      return [url, path];
    } catch { return [url]; }
  }))];
  if (!paths.length) return null;
  const rows = await getSql(env)`
    SELECT 1 FROM brand_assets a
    WHERE a.file_url = ANY(${paths}::text[]) AND a.brand_id <> ${brandId}::uuid
      AND NOT EXISTS (SELECT 1 FROM brand_assets mine WHERE mine.brand_id = ${brandId}::uuid AND mine.file_url = a.file_url)
    LIMIT 1
  `;
  const folder = paths.map((path) => /\/brand-assets\/([^/]+)\//.exec(path)?.[1]).filter(Boolean) as string[];
  const other = folder.length ? await getSql(env)`SELECT 1 FROM brands WHERE slug = ANY(${folder}::text[]) AND id <> ${brandId}::uuid LIMIT 1` : [];
  return rows.length || other.length ? '這個素材屬於其他品牌，不能用在這一篇' : null;
}

export async function readMedia(env: Env, brandId: string, args: Record<string, unknown>): Promise<PostMedia[] | string> {
  if (args.media !== undefined && !Array.isArray(args.media)) return 'media 要是陣列';
  const given = (args.media as unknown[] | undefined) ?? [];
  if (given.length > 20) return `一篇最多 20 個圖片或影片，這篇有 ${given.length} 個`;
  const items = given.map((row) => (row && typeof row === 'object' ? row as Record<string, unknown> : {}));
  if (!items.length) {
    if (str(args.image_url, 2000)) items.push({ url: args.image_url, kind: 'image' });
    if (str(args.video_url, 2000)) items.push({ url: args.video_url, kind: 'video' });
  }
  const ids = items.map((item) => str(item.asset_id, 40)).filter(Boolean);
  const badId = ids.find((id) => !UUID_RE.test(id));
  if (badId) return `素材 id 格式不對：${badId}`;
  const found = ids.length ? await getSql(env)`
    SELECT id, file_url, asset_type::text AS kind FROM brand_assets
    WHERE brand_id = ${brandId}::uuid AND id = ANY(${ids}::uuid[]) AND asset_status = 'active'
      AND asset_type::text IN ('image', 'video') AND file_url IS NOT NULL AND file_url NOT LIKE 'data:%'
  ` as Array<{ id: string; file_url: string; kind: 'image' | 'video' }> : [];
  const byId = new Map(found.map((row) => [row.id, row]));

  const media: PostMedia[] = [];
  for (const [i, item] of items.entries()) {
    const id = str(item.asset_id, 40).toLowerCase();
    if (id) {
      const asset = byId.get(id);
      if (!asset) return `第 ${i + 1} 個素材不在這個品牌的素材庫：${id}`;
      media.push({ url: asset.file_url, kind: asset.kind });
      continue;
    }
    const url = str(item.url, 2000);
    if (!url) return `第 ${i + 1} 個圖片或影片沒有 asset_id 也沒有 url`;
    const problem = publicMediaProblem(env, url);
    if (problem) return problem;
    const path = url.split(/[?#]/)[0];
    const kind = item.kind === 'image' || item.kind === 'video' ? item.kind
      : /\.(mp4|mov|m4v|webm)$/i.test(path) ? 'video' : /\.(jpe?g|png|webp|gif|heic|avif)$/i.test(path) ? 'image' : null;
    if (!kind) return `第 ${i + 1} 個請填 kind：image 或 video`;
    media.push({ url, kind });
  }
  const elsewhere = await mediaBelongsElsewhere(env, brandId, items.filter((item) => !str(item.asset_id, 40)).map((item) => str(item.url, 2000)));
  return elsewhere ?? media;
}

/** 品牌金鑰和個人金鑰送審走同一套檢查。不合平台規定的當場退回，AI 才知道要改什麼。 */
export async function submitPostForReview(
  env: Env,
  params: {
    brand: { id: string; slug: string };
    args: Record<string, unknown>;
    agent: string;
    /** Go 自己或使用者已經領好的行程；外部 AI 用 args.schedule_item_id，這裡會先幫它領 */
    planItem?: PlanItem;
    /** 用組織共用連線交稿時，負責的 AI */
    assignee?: { id: string; name: string } | null;
  },
): Promise<{ ok: boolean; payload: Record<string, unknown> }> {
  const { brand, args } = params;
  const fail = (error: string, extra: Record<string, unknown> = {}) => ({ ok: false, payload: { error, ...extra } });

  const planId = str(args.schedule_item_id, 40);
  let plan = params.planItem ?? null;
  if (!plan && planId) {
    // 同一件工作重複交稿：回原本那篇，不新增也不改內容
    const before = await getPlanItem(env, brand.id, planId);
    const mine = before && (params.assignee ? before.assigneeId === params.assignee.id : before.plan.claimedBy === params.agent);
    if (before && mine && (before.status === 'pending' || before.status === 'approved')) {
      return {
        ok: true,
        payload: {
          summary: before.status === 'pending' ? '這篇已經交過稿，正在待審，沒有新增或修改' : '這篇已經核准，沒有新增或修改',
          duplicate: true, pendingId: before.id, status: before.status, revision: before.revision, platforms: before.platforms,
          mediaCount: before.media.length, notes: [], issues: [], item: before,
        },
      };
    }
    const claimed = await claimPlanItem(env, brand.id, planId, params.agent, params.assignee?.id ?? null);
    if (!claimed.ok) return fail(claimed.error);
    plan = claimed.item;
  }
  const clientKey = plan?.clientKey ?? str(args.client_key, 180);
  if (!clientKey) return fail('請給 client_key，同一篇稿重送時才不會重複');
  // Go 重做和使用者自己改時，手上拿的就是最新版
  const revision = params.planItem ? params.planItem.revision : typeof args.revision === 'number' ? args.revision : Number(args.revision);
  const existingRows = await getSql(env)`
    SELECT status, revision, decided_at FROM pending_confirmations
    WHERE brand_id = ${brand.id}::uuid AND client_key = ${clientKey}
    LIMIT 1
  `.catch(() => []);
  const existing = existingRows[0] as { status?: string; revision?: number; decided_at?: string | null } | undefined;
  if (existing && (existing.status === 'revise' || existing.status === 'expired')) {
    const returned = Boolean(existing.decided_at);
    if (returned && (!Number.isInteger(revision) || revision < 1)) return fail('退回稿請帶上看到的 revision');
    if (Number.isInteger(revision) && revision >= 1 && revision !== Number(existing.revision)) {
      return fail('內容版本已變更，請重新讀取再送');
    }
  }
  const body = str(args.body, 6000);
  if (!body) return fail('內文是空的');
  const videoKind = str(args.video_kind, 40) || null;
  if (videoKind && !VIDEO_KINDS.includes(videoKind)) return fail(`video_kind 只能是 ${VIDEO_KINDS.join('、')}`);
  if (videoKind === 'tutorial') return fail('教學片只歸檔，請存進素材庫，不要送社群待審');
  const platforms = plan ? SOCIAL_PLATFORMS.filter((p) => plan.platforms.includes(p)) : readPlatforms(args);
  if (typeof platforms === 'string') return fail(platforms);
  const media = await readMedia(env, brand.id, args);
  if (typeof media === 'string') return fail(media);

  // 行程說好是圖文或影片，就不能只交文字
  if (plan && plan.plan.mode !== 'existing') {
    const { format } = plan.plan;
    const images = media.filter((item) => item.kind === 'image').length;
    const lacking = format === 'video' ? images === media.length : format === 'carousel' ? media.length < 2 : format === 'image' && !media.length;
    if (lacking) return fail(`這篇行程要的是「${FORMAT_LABEL[format]}」，media 還缺${format === 'video' ? '影片' : format === 'carousel' ? '圖，至少要 2 個' : '圖'}`);
  }

  const problems = mediaProblems(platforms, media, await brandPublishChannel(env, brand.id));
  if (problems.length) {
    return fail(`${problems.join('；')}。請減少數量，或從 platforms 拿掉那個平台。`);
  }

  // 交回行程的稿，時間以行程為準
  const scheduled = plan ? plan.scheduledAt ?? '' : str(args.scheduled_at, 40);
  if (scheduled && Number.isNaN(Date.parse(scheduled))) return fail('scheduled_at 不是有效的 ISO 時間');

  const hashtags = Array.isArray(args.hashtags)
    ? args.hashtags.map((h) => String(h).replace(/^#/, '').trim()).filter(Boolean).slice(0, 15) : [];
  const variants = platforms.flatMap((platform) => {
    const text = str(args[`${platform}_body`], 6000);
    return text ? [{ platform, body: text, hashtags }] : [];
  });
  const issues = platforms.flatMap((platform) => (
    lintCaption(variants.find((v) => v.platform === platform)?.body ?? body, { platform, hashtags })
  ));
  const errors = [...new Set(issues.filter((issue) => issue.level === 'error').map((issue) => issue.message))];
  if (errors.length) return fail(`${errors.join('；')}。可以用 threads_body、instagram_body 給各平台不同文案。`, { issues });

  const notes = mediaNotes(platforms, media);
  if (!plan && scheduled) {
    const time = Date.parse(scheduled);
    const taken = await loadTaken(env, brand.id, new Date(time - 7200_000).toISOString(), new Date(time + 7200_000).toISOString()).catch(() => []);
    const busy = timeClash(taken.filter((row) => row.title !== str(args.title, 120)), new Date(time).toISOString(), platforms);
    if (busy) notes.push(`行程上 ${taipeiLabel(busy.at as string)} 已經有「${busy.title.slice(0, 40)}」，請提醒審核的人確認時間`);
  }

  try {
    const item = await submitPending(env, {
      brandId: brand.id,
      kind: 'post',
      clientKey,
      platform: platforms.length === 1 ? platforms[0] : 'all',
      ...(plan ? { planItem: { id: plan.id, claimedBy: plan.plan.claimedBy as string } } : {}),
      title: str(args.title, 120) || plan?.title || body.split('\n')[0].slice(0, 40),
      body,
      hashtags,
      media,
      scheduledAt: scheduled ? new Date(scheduled).toISOString() : null,
      sourceUrls: Array.isArray(args.source_urls) ? args.source_urls.map(String).slice(0, 8) : [],
      submittedByAgent: params.agent,
      productionMode: plan?.plan.mode ?? (params.agent === 'go' ? 'go' : params.agent.startsWith('user:') ? 'existing' : 'external'),
      assignee: params.assignee ?? null,
      videoKind,
      platforms,
      payload: variants.length ? { variants } : {},
      ...(Number.isInteger(revision) && revision >= 1 ? { revision } : {}),
    });
    await cacheDelete(env, cacheKeys.workspace(brand.slug));
    const summary = item.status === 'pending' ? (plan ? '已交回行程上的同一篇，正在等人審核，核准前不會發布' : '已送到 GO 待審，核准前不會發布')
      : item.status === 'approved' ? '這個 client_key 的稿已經核准過，沒有重送。新的稿請換一個 client_key'
        : '這個 client_key 的稿之前沒有被採用，沒有重送。新的稿請換一個 client_key';
    return {
      ok: true,
      payload: {
        summary, pendingId: item.id, status: item.status, platforms: item.platforms, mediaCount: item.media.length,
        notes, issues, item,
      },
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : '送審失敗');
  }
}
