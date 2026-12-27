import type { Env } from './env';
import { resolvePublishableMedia } from './media';
import {
  publishFacebookPhotos, publishFacebookPost, publishInstagramCarousel, type MetaAccount, type MetaPublishResult,
} from './meta';
import { loadVersionMedia, mediaForPlatform, mediaProblems, type PostMedia, type SocialPlatformId } from './post-media';

/**
 * Go 直接發文：這一版有兩個以上的圖片或影片時，整理成這個平台要發的清單。
 * 只有一個就回 null，走原本單張的發法。
 */
export async function loadGallery(
  env: Env, versionId: string, platform: string,
): Promise<{ media: PostMedia[]; problem?: string } | null> {
  if (platform !== 'facebook' && platform !== 'instagram' && platform !== 'threads') return null;
  const all = await loadVersionMedia(env, versionId);
  if (all.length < 2) return null;
  const problem = mediaProblems([platform], all, 'go')[0];
  if (problem) return { media: [], problem };
  const media: PostMedia[] = [];
  for (const item of mediaForPlatform(platform, all)) {
    const { publicUrl } = await resolvePublishableMedia(env, item.url);
    if (!publicUrl) return { media: [], problem: '有一個圖片或影片讀不到，沒有發出' };
    media.push({ ...item, url: publicUrl });
  }
  return { media };
}

export async function publishMetaGallery(
  account: MetaAccount, platform: Exclude<SocialPlatformId, 'threads'>, message: string, media: PostMedia[],
): Promise<MetaPublishResult> {
  if (platform === 'instagram') return publishInstagramCarousel(account, { caption: message, media });
  return media.length === 1
    ? publishFacebookPost(account, { message, imageUrl: media[0].url })
    : publishFacebookPhotos(account, { message, imageUrls: media.map((item) => item.url) });
}
