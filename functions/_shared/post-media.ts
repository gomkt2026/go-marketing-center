import type { Env } from './env';
import { getSql } from './db';
import { mediaUrlToKey, toPublicMediaUrl } from './media';
import { PRIVATE_PREFIX } from './voice-clip';

// ============================================================================
// 一篇貼文的多張圖片和影片：順序、各平台上限、每個平台實際會收到哪些。
// ============================================================================

export type SocialPlatformId = 'facebook' | 'instagram' | 'threads';
export interface PostMedia { url: string; kind: 'image' | 'video' }

const LABEL: Record<SocialPlatformId, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };
export const SOCIAL_PLATFORMS: SocialPlatformId[] = ['facebook', 'instagram', 'threads'];

export function cleanMedia(value: unknown): PostMedia[] {
  return (Array.isArray(value) ? value : [])
    .filter((row): row is { url: string; kind?: string } => Boolean(row && typeof row === 'object' && typeof row.url === 'string' && row.url))
    .map((row) => ({ url: row.url, kind: row.kind === 'video' ? 'video' : 'image' }));
}

/** Facebook 一篇只能放多張圖，或一支影片。圖和影片一起送時，Facebook 用圖片。 */
export function mediaForPlatform(platform: string, media: PostMedia[]): PostMedia[] {
  if (platform !== 'facebook') return media;
  const images = media.filter((item) => item.kind === 'image');
  return images.length ? images : media;
}

/** 超過平台上限就先擋下，不默默丟掉。Instagram 用 Go 直接發最多 10 個，用 Buffer 最多 20 個。 */
export function mediaProblems(platforms: string[], media: PostMedia[], channel: 'go' | 'buffer'): string[] {
  const problems: string[] = [];
  for (const platform of SOCIAL_PLATFORMS.filter((p) => platforms.includes(p))) {
    const mine = mediaForPlatform(platform, media);
    if (platform === 'facebook') {
      if (mine.length > 1 && mine[0].kind === 'video') problems.push('Facebook 一篇只能放一支影片');
      else if (mine.length > 10) problems.push(`Facebook 一篇最多 10 張圖，這篇有 ${mine.length} 張`);
      continue;
    }
    const max = platform === 'instagram' && channel === 'go' ? 10 : 20;
    if (mine.length > max) problems.push(`${LABEL[platform]} 一篇最多 ${max} 個圖片或影片，這篇有 ${mine.length} 個`);
    if (platform === 'instagram' && !mine.length) problems.push('Instagram 貼文需要圖片或影片');
  }
  return problems;
}

export function mediaNotes(platforms: string[], media: PostMedia[]): string[] {
  return platforms.includes('facebook') && mediaForPlatform('facebook', media).length < media.length
    ? ['Facebook 一篇不能同時放圖片和影片，所以 Facebook 只會放圖片']
    : [];
}

/** 站外要是 http(s) 網址；站內只收公開素材，內部資料夾的檔案不能拿來發文。 */
export function publicMediaProblem(env: Env, url: string): string | null {
  const absolute = toPublicMediaUrl(env, url);
  if (!absolute || !/^(https?:\/\/|\/api\/media\/)/i.test(url)) return `這個媒體網址不能用：${url.slice(0, 80)}`;
  let path: string;
  try {
    path = decodeURIComponent(new URL(absolute).pathname);
  } catch {
    return `這個媒體網址不能用：${url.slice(0, 80)}`;
  }
  const key = mediaUrlToKey(path);
  return key?.replace(/^\/+/, '').startsWith(PRIVATE_PREFIX) ? '內部檔案不能拿來發文' : null;
}

/** 寫進 content_assets 時記住順序。同一次寫入的 created_at 會一樣，不能拿來排序。 */
export function withPosition(media: PostMedia[]): string {
  return JSON.stringify(media.map((item, position) => ({ ...item, position })));
}

export interface AssetRow { url: string; kind: string; position: number | string | null }

/** 有記順序的照順序全部用；以前的稿沒有順序，有影片就只用影片（圖片是封面），不然用全部圖片。 */
export function pickVersionMedia(rows: AssetRow[]): PostMedia[] {
  const list = rows.filter((row) => row.url && (row.kind === 'image' || row.kind === 'video'));
  const placed = list.filter((row) => row.position !== null && row.position !== undefined);
  if (placed.length) return cleanMedia(placed.sort((a, b) => Number(a.position) - Number(b.position)));
  const video = list.find((row) => row.kind === 'video');
  return cleanMedia(video ? [video] : list);
}

export async function loadVersionMedia(env: Env, versionId: string): Promise<PostMedia[]> {
  const rows = await getSql(env)`
    SELECT file_url AS url, asset_type::text AS kind, metadata->>'position' AS position
    FROM content_assets
    WHERE content_version_id = ${versionId}::uuid AND asset_type::text IN ('image', 'video') AND file_url IS NOT NULL
    ORDER BY created_at
  `;
  return pickVersionMedia(rows as AssetRow[]);
}
