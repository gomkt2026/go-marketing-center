import type { Env } from './env';
import { getSql } from './db';
import { canAccessBrand, forbidden, getAuthUser, requireAuth, requireReviewRole, type AuthUser } from './auth';
import { allowMcpCall, authenticateMcp, readMcpToken, touchMcpKey } from './mcp-auth';
import { orgBotDestination, productionStopped, resolveBrandAi } from './org-ai-settings';
import { CREW_SLUGS } from './crew-leads';
import { error } from './response';
import { PRIVATE_PREFIX } from './voice-clip';
import { taipeiInputToIso } from './taipei-time';

// ============================================================================
// 剪好的成品：上傳 → 審核 → 決定去向。
// 存在 video_jobs，用 edit_pack.kind 跟剪片工作區分。原檔不會進來。
// ============================================================================

export const FINISHED_KIND = 'finished_upload';
/** Cloudflare 單次上傳上限是 100MB，留一點空間 */
export const MAX_VIDEO_BYTES = 95 * 1024 * 1024;
export const MAX_COVER_BYTES = 8 * 1024 * 1024;
const PLATFORMS = ['facebook', 'instagram', 'threads'] as const;
export type OutputPlatform = (typeof PLATFORMS)[number];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OutputPack {
  kind: typeof FINISHED_KIND;
  /** 每換一次影片或封面就加一，審核時用來確認看到的是同一版 */
  revision: number;
  videoKey: string | null;
  coverKey: string | null;
  videoSize: number;
  caption: string;
  hashtags: string[];
  crewName: string;
  crewSlug: string | null;
  editLog: string;
  via: 'web' | 'skill';
  uploader: string;
  /** 組織連線上傳時，負責製作的 AI；退回時送回給它 */
  assigneeId?: string | null;
  assigneeName?: string | null;
  decision: 'approved' | 'changes' | 'declined' | null;
  reviewer: string | null;
  reviewedAt: string | null;
  social: Partial<Record<OutputPlatform, string>>;
  crewPage: boolean;
  downloadToken: string | null;
  platforms: OutputPlatform[];
  scheduledAt: string | null;
  videoKind: string | null;
}

interface OutputRow {
  id: string;
  brand_id: string;
  brand_slug: string;
  org_slug: string | null;
  title: string | null;
  status: string;
  final_url: string | null;
  error_message: string | null;
  created_at: string;
  edit_pack: OutputPack;
}

export type OutputStatus = 'uploading' | 'pending' | 'changes' | 'declined' | 'approved';

function statusOf(row: OutputRow): OutputStatus {
  if (row.status === 'ready') return 'approved';
  if (row.status === 'preview_review') return 'pending';
  if (row.status === 'rejected') return row.edit_pack.decision === 'declined' ? 'declined' : 'changes';
  return 'uploading';
}

export function publicOutput(row: OutputRow) {
  const p = row.edit_pack;
  const base = `/api/video-outputs/${row.id}`;
  return {
    id: row.id,
    brandSlug: row.brand_slug,
    title: row.title ?? '',
    status: statusOf(row),
    revision: p.revision,
    videoUrl: p.videoKey ? `${base}/video?v=${p.revision}` : null,
    coverUrl: p.coverKey ? `${base}/cover?v=${p.revision}` : null,
    videoSize: p.videoSize,
    caption: p.caption,
    hashtags: p.hashtags,
    crewName: p.crewName,
    crewSlug: p.crewSlug,
    editLog: p.editLog,
    via: p.via,
    uploader: p.uploader,
    reviewer: p.reviewer,
    reviewedAt: p.reviewedAt,
    reason: row.error_message,
    social: Object.keys(p.social ?? {}),
    platforms: p.platforms ?? [],
    scheduledAt: p.scheduledAt ?? null,
    videoKind: p.videoKind ?? null,
    crewPage: p.crewPage,
    downloadPath: p.downloadToken ? `/api/public/video-outputs/${p.downloadToken}` : null,
    createdAt: row.created_at,
  };
}

export interface OutputCaller {
  user: AuthUser;
  viaKey: boolean;
  /** 組織共用製作連線的組織；個人和舊品牌金鑰是 null */
  organizationId: string | null;
  /** 用連線上傳時，標頭 x-assignee-id 帶通知裡的 assigneeId */
  assigneeId: string | null;
}

/** 登入的人或製作金鑰都能上傳；金鑰只能上傳，不能審核。 */
export async function outputCaller(request: Request, env: Env): Promise<OutputCaller | Response> {
  const token = readMcpToken(request);
  if (token) {
    const principal = await authenticateMcp(env, token);
    if (!principal) return error('金鑰無效或已停用', 401);
    if (principal.keyRole === 'review' || principal.keyRole === 'patrol') return error('這把金鑰不能用來製作影片，請用組織的共用製作連線', 403);
    if (!(await allowMcpCall(env, principal.keyId, principal.keyRole))) return error('呼叫太頻繁，請稍等一分鐘', 429);
    await touchMcpKey(env, principal.keyId).catch(() => undefined);
    const assigneeId = request.headers.get('x-assignee-id')?.trim() ?? '';
    return { user: principal.user, viaKey: true, organizationId: principal.organizationId, assigneeId: UUID_RE.test(assigneeId) ? assigneeId : null };
  }
  const user = await getAuthUser(request, env);
  return user ? { user, viaKey: false, organizationId: null, assigneeId: null } : error('請先登入', 401);
}

/** 金鑰寫入前的檢查：品牌要還在這個組織、只能動自己負責的影片。回錯誤原因，可以就回 null。 */
export async function outputWriteProblem(
  env: Env, caller: OutputCaller, brandId: string, row?: OutputRow,
): Promise<{ error: string } | { assignee: { id: string; name: string } | null }> {
  if (!caller.viaKey) return { assignee: null };
  const ai = await resolveBrandAi(env, brandId);
  if (!ai?.org || !ai.isActive) return { error: '這個品牌已停用或沒有組織' };
  if (!caller.organizationId) return ai.org.status === 'active' ? { error: '請改用組織的共用製作連線，個人金鑰和品牌金鑰不能製作影片' } : { assignee: null };
  if (ai.org.organizationId !== caller.organizationId) return { error: '這條連線不屬於這個品牌的組織' };
  if (ai.org.status === 'legacy') return { error: '這個組織還沒開始切換，請先用原本的連線' };
  const bot = caller.assigneeId ? await orgBotDestination(env, caller.organizationId, ['video', 'produce'], caller.assigneeId) : null;
  if (!bot) return { error: '請在標頭 x-assignee-id 帶通知裡的 assigneeId' };
  if (row) {
    if (row.edit_pack.assigneeId && row.edit_pack.assigneeId !== bot.botId) return { error: `這支影片由「${row.edit_pack.assigneeName ?? '另一個 AI'}」負責` };
  } else {
    const stopped = productionStopped(ai) ?? (ai.org.mode === 'external' && ai.org.canDraft ? null : '這個組織目前不收外部 AI 製作的影片');
    if (stopped) return { error: stopped };
  }
  return { assignee: { id: bot.botId as string, name: bot.botName ?? '' } };
}

export function canUpload(user: AuthUser): boolean {
  return user.role !== 'viewer';
}

async function readRow(env: Env, id: string): Promise<OutputRow | null> {
  if (!UUID_RE.test(id)) return null;
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.id, v.brand_id, b.slug AS brand_slug, o.slug AS org_slug, v.title, v.status::text AS status,
           v.final_url, v.error_message, v.created_at, v.edit_pack
    FROM video_jobs v
    JOIN brands b ON b.id = v.brand_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE v.id = ${id}::uuid AND v.edit_pack->>'kind' = ${FINISHED_KIND}
    LIMIT 1
  `;
  return (rows[0] as OutputRow | undefined) ?? null;
}

/** 讀一筆並檢查品牌權限。看不到的一律回 404，不透露有沒有這一筆。 */
export async function loadOutput(env: Env, id: string, user: AuthUser): Promise<OutputRow | Response> {
  const row = await readRow(env, id);
  if (!row || !canAccessBrand(user, row.brand_id)) return error('找不到這支影片', 404);
  return row;
}

export async function listOutputs(env: Env, brandId: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.id, v.brand_id, b.slug AS brand_slug, o.slug AS org_slug, v.title, v.status::text AS status,
           v.final_url, v.error_message, v.created_at, v.edit_pack
    FROM video_jobs v
    JOIN brands b ON b.id = v.brand_id
    LEFT JOIN organizations o ON o.id = b.organization_id
    WHERE v.brand_id = ${brandId}::uuid AND v.edit_pack->>'kind' = ${FINISHED_KIND} AND v.status <> 'analyzing'
    ORDER BY v.created_at DESC
    LIMIT 100
  `;
  return (rows as OutputRow[]).map(publicOutput);
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function cleanHashtags(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[\s,，、#]+/) : [];
  return [...new Set(list.map((t) => t.replace(/^#+/, '').trim()).filter(Boolean))].slice(0, 20);
}

export interface OutputInput {
  title?: unknown;
  caption?: unknown;
  hashtags?: unknown;
  crewName?: unknown;
  crewSlug?: unknown;
  editLog?: unknown;
  platforms?: unknown;
  scheduledAt?: unknown;
  videoKind?: unknown;
}

function cleanInput(body: OutputInput) {
  const slug = text(body.crewSlug, 40);
  return {
    title: text(body.title, 120),
    caption: text(body.caption, 2000),
    hashtags: cleanHashtags(body.hashtags),
    crewName: text(body.crewName, 60),
    crewSlug: (CREW_SLUGS as readonly string[]).includes(slug) ? slug : null,
    editLog: text(typeof body.editLog === 'object' && body.editLog ? JSON.stringify(body.editLog) : body.editLog, 20000),
    platforms: PLATFORMS.filter((p) => Array.isArray(body.platforms) && body.platforms.includes(p)),
    scheduledAt: typeof body.scheduledAt === 'string' ? taipeiInputToIso(body.scheduledAt) : null,
    videoKind: typeof body.videoKind === 'string' ? body.videoKind.slice(0, 40) : null,
  };
}

export async function createOutput(
  env: Env,
  params: { brandId: string; user: AuthUser; viaKey: boolean; body: OutputInput; assignee?: { id: string; name: string } | null },
): Promise<string> {
  const { title, ...rest } = cleanInput(params.body);
  if (!title) throw new Error('請填影片名稱');
  const pack: OutputPack = {
    kind: FINISHED_KIND, revision: 0, videoKey: null, coverKey: null, videoSize: 0, ...rest,
    via: params.viaKey ? 'skill' : 'web', uploader: params.assignee?.name || (params.user.displayName ?? ''),
    assigneeId: params.assignee?.id ?? null, assigneeName: params.assignee?.name ?? null,
    decision: null, reviewer: null, reviewedAt: null, social: {}, crewPage: false, downloadToken: null,
  };
  const sql = getSql(env);
  const rows = await sql`
    INSERT INTO video_jobs (source_type, status, brand_id, title, edit_pack, created_by)
    VALUES ('upload', 'analyzing', ${params.brandId}::uuid, ${title}, ${JSON.stringify(pack)}::jsonb, ${params.user.id}::uuid)
    RETURNING id
  `;
  return (rows[0] as { id: string }).id;
}

/** 只有還沒核准的可以改文字；核准後文案在待審頁改。 */
export async function editOutput(env: Env, row: OutputRow, body: OutputInput): Promise<void> {
  if (row.status === 'ready') throw new Error('已經核准了，文案請到待審頁修改');
  const next = cleanInput({ title: row.title, ...row.edit_pack, ...body });
  if (!next.title) throw new Error('請填影片名稱');
  const { title, ...rest } = next;
  const sql = getSql(env);
  await sql`
    UPDATE video_jobs SET title = ${title}, edit_pack = edit_pack || ${JSON.stringify(rest)}::jsonb, updated_at = now()
    WHERE id = ${row.id}::uuid AND status <> 'ready'
  `;
}

async function looksRight(env: Env, key: string, kind: 'video' | 'cover'): Promise<string | null> {
  const part = await env.MEDIA!.get(key, { range: { offset: 0, length: 12 } });
  const b = part ? new Uint8Array(await part.arrayBuffer()) : new Uint8Array();
  if (kind === 'video') return String.fromCharCode(...b.slice(4, 8)) === 'ftyp' ? 'video/mp4' : null;
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  return null;
}

/** 影片或封面直接串流進內部資料夾。換檔會回到待審。 */
export async function putOutputFile(env: Env, row: OutputRow, kind: 'video' | 'cover', request: Request): Promise<void> {
  if (!env.MEDIA) throw new Error('檔案空間還沒設定');
  if (row.status === 'ready') throw new Error('已經核准了，要換影片請另外上傳一支');
  const size = Number(request.headers.get('content-length') ?? 0);
  const max = kind === 'video' ? MAX_VIDEO_BYTES : MAX_COVER_BYTES;
  if (!size || !request.body) throw new Error('沒有收到檔案');
  if (size > max) throw new Error(kind === 'video' ? '影片超過 95MB，請先壓縮' : '封面超過 8MB，請先壓縮');
  const key = `${PRIVATE_PREFIX}outputs/${row.id}/${crypto.randomUUID()}.${kind === 'video' ? 'mp4' : 'img'}`;
  await env.MEDIA.put(key, request.body as unknown as ReadableStream & import('@cloudflare/workers-types').ReadableStream, {
    httpMetadata: { contentType: kind === 'video' ? 'video/mp4' : 'image/jpeg' },
  });
  const type = await looksRight(env, key, kind);
  if (!type) {
    await env.MEDIA.delete(key);
    throw new Error(kind === 'video' ? '只收 MP4 影片' : '封面只收 JPG 或 PNG');
  }
  const old = kind === 'video' ? row.edit_pack.videoKey : row.edit_pack.coverKey;
  const patch = {
    ...(kind === 'video' ? { videoKey: key, videoSize: size } : { coverKey: key }),
    decision: null, reviewer: null, reviewedAt: null,
  };
  const sql = getSql(env);
  const saved = await sql`
    UPDATE video_jobs SET
      edit_pack = edit_pack || ${JSON.stringify(patch)}::jsonb
        || jsonb_build_object('revision', coalesce((edit_pack->>'revision')::int, 0) + 1),
      status = (CASE WHEN ${kind} = 'video' OR edit_pack->>'videoKey' IS NOT NULL THEN 'preview_review' ELSE 'analyzing' END)::video_job_status,
      error_message = NULL, updated_at = now()
    WHERE id = ${row.id}::uuid AND status <> 'ready'
    RETURNING id, brand_id, title, edit_pack
  `;
  if (!saved.length) {
    await env.MEDIA.delete(key);
    throw new Error('這支影片剛被核准，沒有換檔');
  }
  if (old) await env.MEDIA.delete(old);
  const { revokeMobileReviewToken } = await import('./mobile-review');
  await revokeMobileReviewToken(env, 'video_output', row.id).catch(() => undefined);
  const next = saved[0] as { id: string; brand_id: string; title: string; edit_pack: { revision?: number; caption?: string; videoKey?: string } };
  if (next.edit_pack?.videoKey) {
    const { notifyVideoReview } = await import('./bot-notify');
    const { mobileReviewUrl, resolvePublicBase } = await import('./mobile-review');
    const revision = Number(next.edit_pack.revision ?? 1);
    const previewUrl = await mobileReviewUrl(env, {
      brandId: next.brand_id,
      entityType: 'video_output',
      entityId: next.id,
      revision,
      baseUrl: resolvePublicBase(env),
    }).catch(() => null);
    await notifyVideoReview(env, next.brand_id, {
      id: next.id, title: next.title, caption: next.edit_pack.caption ?? null,
      videoUrl: previewUrl, revision,
      mobileReviewUrl: previewUrl,
    }).catch((e) => console.error('[review] 影片通知失敗', e));
  }
}

async function copyObject(env: Env, from: string, to: string, contentType: string): Promise<void> {
  const object = await env.MEDIA!.get(from);
  if (!object) throw new Error('找不到影片檔，請重新上傳');
  await env.MEDIA!.put(to, object.body, { httpMetadata: { contentType } });
}

/** 核准：把檔案從內部資料夾搬到公開位置。這之後才能發布、公開、給人下載。 */
export async function approveOutput(env: Env, row: OutputRow, user: AuthUser, revision: number): Promise<void> {
  const pack = row.edit_pack;
  if (row.status !== 'preview_review' || !pack.videoKey) throw new Error('這支影片不在待審');
  if (pack.revision !== revision) throw new Error('影片剛換過新版，請重新看過再核准');
  const videoKey = `videos/${row.id}/final.mp4`;
  await copyObject(env, pack.videoKey, videoKey, 'video/mp4');
  let coverKey: string | null = null;
  if (pack.coverKey) {
    const type = await looksRight(env, pack.coverKey, 'cover') ?? 'image/jpeg';
    coverKey = `videos/${row.id}/cover.${type === 'image/png' ? 'png' : 'jpg'}`;
    await copyObject(env, pack.coverKey, coverKey, type);
  }
  const patch = { videoKey, coverKey, decision: 'approved', reviewer: user.displayName ?? '', reviewedAt: new Date().toISOString() };
  const sql = getSql(env);
  const saved = await sql`
    UPDATE video_jobs SET status = 'ready', final_url = ${`/api/media/${videoKey}`}, error_message = NULL,
      edit_pack = edit_pack || ${JSON.stringify(patch)}::jsonb, updated_at = now()
    WHERE id = ${row.id}::uuid AND status = 'preview_review' AND (edit_pack->>'revision')::int = ${revision}
    RETURNING id
  `;
  if (!saved.length) {
    await env.MEDIA!.delete([videoKey, ...(coverKey ? [coverKey] : [])]);
    throw new Error('影片剛換過新版，請重新看過再核准');
  }
  await env.MEDIA!.delete([pack.videoKey, ...(pack.coverKey ? [pack.coverKey] : [])]);
  const { revokeMobileReviewToken } = await import('./mobile-review');
  await revokeMobileReviewToken(env, 'video_output', row.id).catch(() => undefined);
  const approved = await readRow(env, row.id);
  if (approved) {
    try {
      await publishApprovedOutput(env, approved, user);
    } catch (e) {
      throw new Error(`影片已核准，但無法排程：${e instanceof Error ? e.message : '未知原因'}`);
    }
  }
}

async function publishApprovedOutput(env: Env, row: OutputRow, user: AuthUser): Promise<void> {
  const pack = row.edit_pack;
  if (pack.videoKind === 'tutorial') return;
  const platforms = (pack.platforms ?? []).filter((p) => PLATFORMS.includes(p));
  if (!platforms.length || !row.final_url) return;
  const { submitPending, decidePending } = await import('./pending-flow');
  const item = await submitPending(env, {
    brandId: row.brand_id,
    kind: 'post',
    clientKey: `video-output:${row.id}`,
    title: row.title,
    body: pack.caption || row.title || '',
    hashtags: pack.hashtags,
    media: [{ url: row.final_url, kind: 'video' }],
    scheduledAt: pack.scheduledAt,
    platforms,
    videoKind: pack.videoKind && pack.videoKind !== 'tutorial' ? pack.videoKind : 'short_drama',
    payload: { source: 'video_output', videoJobId: row.id },
    productionMode: pack.via === 'skill' ? 'external' : 'existing',
    assignee: pack.assigneeId ? { id: pack.assigneeId, name: pack.assigneeName ?? '' } : null,
    silent: true,
  });
  const decided = await decidePending(env, {
    brandId: row.brand_id,
    pendingId: item.id,
    decision: 'approve',
    decidedBy: user.id,
    revision: item.revision,
    scheduledAt: pack.scheduledAt ?? undefined,
  });
  if (!decided.ok) throw new Error(decided.error ?? '排程失敗');
}

export async function returnOutput(
  env: Env, row: OutputRow, user: AuthUser, decision: 'changes' | 'declined', reason: string,
): Promise<void> {
  if (row.status !== 'preview_review') throw new Error('這支影片不在待審');
  if (decision === 'changes' && !reason) throw new Error('請寫下要改哪裡');
  const sql = getSql(env);
  const revision = Number(row.edit_pack.revision ?? 1);
  const saved = await sql`
    UPDATE video_jobs SET status = 'rejected', error_message = ${reason || null},
      edit_pack = edit_pack || ${JSON.stringify({ decision, reviewer: user.displayName ?? '', reviewedAt: new Date().toISOString() })}::jsonb,
      updated_at = now()
    WHERE id = ${row.id}::uuid AND status = 'preview_review' AND coalesce((edit_pack->>'revision')::int, 1) = ${revision}
    RETURNING id
  `;
  if (!saved.length) throw new Error('這支影片剛被處理過或換了新版，請重新整理');
  const { revokeMobileReviewToken } = await import('./mobile-review');
  await revokeMobileReviewToken(env, 'video_output', row.id).catch(() => undefined);
  // 使用者在網頁自己上傳的，留給使用者改
  if (decision === 'changes' && reason && row.edit_pack.via === 'skill') {
    const { notifyVideoProduceRevise } = await import('./bot-notify');
    await notifyVideoProduceRevise(env, row.brand_id, {
      id: row.id, title: row.title, revision, reason: reason.slice(0, 500), assigneeId: row.edit_pack.assigneeId ?? null,
    }).catch((e) => console.error('[video] 製作退回通知失敗', e));
  }
}

export async function deleteOutput(env: Env, row: OutputRow): Promise<void> {
  if (row.status === 'ready') throw new Error('已核准的影片不能刪除，可以關掉公開頁和下載連結');
  const sql = getSql(env);
  const gone = await sql`DELETE FROM video_jobs WHERE id = ${row.id}::uuid AND status <> 'ready' RETURNING id`;
  const keys = [row.edit_pack.videoKey, row.edit_pack.coverKey].filter((k): k is string => Boolean(k));
  if (gone.length && keys.length) await env.MEDIA?.delete(keys);
}

function needApproved(row: OutputRow): void {
  if (row.status !== 'ready' || !row.final_url) throw new Error('影片還沒核准，不能發布或公開');
}

/** 每個平台各建一篇待審貼文，用這支影片自己的文案。 */
export async function sendToSocial(env: Env, row: OutputRow, platforms: unknown): Promise<OutputPlatform[]> {
  needApproved(row);
  const list = PLATFORMS.filter((p) => Array.isArray(platforms) && platforms.includes(p) && !row.edit_pack.social?.[p]);
  if (!list.length) throw new Error('請選還沒送過的平台');
  const sql = getSql(env);
  const pack = row.edit_pack;
  for (const platform of list) {
    // 先佔位再建稿，連按兩次也只會有一篇
    const claimed = await sql`
      UPDATE video_jobs SET edit_pack = jsonb_set(edit_pack, ${`{social,${platform}}`}::text[], '"pending"'::jsonb), updated_at = now()
      WHERE id = ${row.id}::uuid AND status = 'ready' AND edit_pack->'social'->>${platform}::text IS NULL
      RETURNING id
    `;
    if (!claimed.length) continue;
    try {
      const made = await sql`
        WITH c AS (
          INSERT INTO contents (brand_id, content_type, target_platform, title, status, generation_prompt_meta)
          VALUES (${row.brand_id}::uuid, 'video', ${platform}, ${row.title ?? '短影片'}, 'pending_review',
                  ${JSON.stringify({ source: 'video_output', videoJobId: row.id })}::jsonb)
          RETURNING id
        ), v AS (
          INSERT INTO content_versions (content_id, version_number, body, hashtags, cta)
          SELECT id, 1, ${pack.caption || row.title || ''}, ${JSON.stringify(pack.hashtags)}::jsonb, '' FROM c
          RETURNING id, content_id
        ), a AS (
          INSERT INTO content_assets (content_version_id, asset_type, file_url, metadata)
          SELECT id, 'video', ${row.final_url}, ${JSON.stringify({ videoJobId: row.id, coverUrl: pack.coverKey ? `/api/media/${pack.coverKey}` : null })}::jsonb FROM v
        )
        SELECT content_id FROM v
      `;
      const contentId = (made[0] as { content_id: string }).content_id;
      await sql`
        UPDATE video_jobs SET edit_pack = jsonb_set(edit_pack, ${`{social,${platform}}`}::text[], to_jsonb(${contentId}::text)),
          content_id = coalesce(content_id, ${contentId}::uuid), updated_at = now()
        WHERE id = ${row.id}::uuid
      `;
    } catch (e) {
      await sql`UPDATE video_jobs SET edit_pack = edit_pack #- ${`{social,${platform}}`}::text[] WHERE id = ${row.id}::uuid`;
      throw e;
    }
  }
  return list;
}

export async function setCrewPage(env: Env, row: OutputRow, on: boolean, crewSlug: string): Promise<void> {
  needApproved(row);
  if (row.org_slug !== 'jiangguan') throw new Error('公開工班頁只給匠管使用');
  if (on && !(CREW_SLUGS as readonly string[]).includes(crewSlug)) throw new Error('請選一個有公開頁的工班');
  const sql = getSql(env);
  await sql`
    UPDATE video_jobs SET edit_pack = edit_pack || ${JSON.stringify(on ? { crewPage: true, crewSlug } : { crewPage: false })}::jsonb, updated_at = now()
    WHERE id = ${row.id}::uuid AND status = 'ready'
  `;
}

export async function setDownload(env: Env, row: OutputRow, on: boolean): Promise<void> {
  needApproved(row);
  const token = on ? row.edit_pack.downloadToken ?? [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('') : null;
  const sql = getSql(env);
  await sql`
    UPDATE video_jobs SET edit_pack = edit_pack || ${JSON.stringify({ downloadToken: token })}::jsonb, updated_at = now()
    WHERE id = ${row.id}::uuid AND status = 'ready'
  `;
}

export async function outputByToken(env: Env, token: string): Promise<{ title: string; videoKey: string; coverKey: string | null } | null> {
  if (!/^[0-9a-f]{48}$/.test(token)) return null;
  const sql = getSql(env);
  const rows = await sql`
    SELECT title, edit_pack FROM video_jobs
    WHERE status = 'ready' AND edit_pack->>'kind' = ${FINISHED_KIND} AND edit_pack->>'downloadToken' = ${token}
    LIMIT 1
  `;
  const row = rows[0] as { title: string | null; edit_pack: OutputPack } | undefined;
  return row?.edit_pack.videoKey ? { title: row.title ?? '影片', videoKey: row.edit_pack.videoKey, coverKey: row.edit_pack.coverKey } : null;
}

/** 公開工班頁：只有匠管、已核准、而且打開公開的影片。 */
export async function crewPageVideos(env: Env, crewSlug: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.id, v.title, v.edit_pack->>'videoKey' AS video_key, v.edit_pack->>'coverKey' AS cover_key
    FROM video_jobs v
    JOIN brands b ON b.id = v.brand_id
    JOIN organizations o ON o.id = b.organization_id
    WHERE o.slug = 'jiangguan' AND v.status = 'ready' AND v.edit_pack->>'kind' = ${FINISHED_KIND}
      AND v.edit_pack->>'crewPage' = 'true' AND v.edit_pack->>'crewSlug' = ${crewSlug}
    ORDER BY v.updated_at DESC
    LIMIT 12
  `;
  return (rows as { id: string; title: string | null; video_key: string; cover_key: string | null }[]).map((r) => ({
    id: r.id, title: r.title ?? '', videoUrl: `/api/media/${r.video_key}`, coverUrl: r.cover_key ? `/api/media/${r.cover_key}` : null,
  }));
}

// ---------------------------------------------------------------- 剪片樣式

export interface ShortsStyle {
  showLogo: boolean;
  seriesTitle: string;
  mainColor: string;
  accentColor: string;
  endLines: string[];
  endSub: string;
  endCta: string;
}

const styleKey = (brandId: string) => `${PRIVATE_PREFIX}shorts-style/${brandId}.json`;
const color = (value: unknown, fallback: string) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback);

/** 品牌沒設定的項目留空，剪片時就不放。 */
export async function readShortsStyle(env: Env, brand: { id: string; primaryColor?: string | null }): Promise<ShortsStyle> {
  const saved = await env.MEDIA?.get(styleKey(brand.id));
  const s = saved ? await saved.json<Partial<ShortsStyle>>().catch(() => ({} as Partial<ShortsStyle>)) : {};
  return cleanStyle(s, color(brand.primaryColor, '#1F2937'));
}

function cleanStyle(s: Partial<Record<keyof ShortsStyle, unknown>>, main: string): ShortsStyle {
  return {
    showLogo: s.showLogo !== false,
    seriesTitle: text(s.seriesTitle, 12),
    mainColor: color(s.mainColor, main),
    accentColor: color(s.accentColor, main),
    endLines: (Array.isArray(s.endLines) ? s.endLines : []).map((l) => text(l, 14)).filter(Boolean).slice(0, 2),
    endSub: text(s.endSub, 24),
    endCta: text(s.endCta, 20),
  };
}

export async function saveShortsStyle(
  env: Env, brand: { id: string; primaryColor?: string | null }, body: Partial<Record<keyof ShortsStyle, unknown>>,
): Promise<ShortsStyle> {
  if (!env.MEDIA) throw new Error('檔案空間還沒設定');
  const style = cleanStyle(body, color(brand.primaryColor, '#1F2937'));
  await env.MEDIA.put(styleKey(brand.id), JSON.stringify(style), { httpMetadata: { contentType: 'application/json' } });
  return style;
}

/** 審核、決定去向：一定要登入，而且是能審核的人。 */
export async function requireReviewer(request: Request, env: Env): Promise<AuthUser | Response> {
  if (readMcpToken(request)) return forbidden('金鑰只能上傳，審核請登入後台');
  const auth = await requireAuth(request, env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  return allowed === true ? auth : allowed;
}
