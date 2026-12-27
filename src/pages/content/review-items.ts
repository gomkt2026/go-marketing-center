import type { PendingConfirmation } from '@/lib/api';
import { formatTaipei } from '@/lib/time';
import type { ContentListItem } from '@/types';

export const PLATFORM_LABEL: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', website: '官網',
};
const SOCIAL = ['facebook', 'instagram', 'threads'];

export interface ReviewItem {
  id: string;
  title: string;
  website: boolean;
  platforms: string[];
  status: string;
  createdLabel: string;
  /** 產稿時預定的時間 */
  plannedAt: string | null;
  hasMedia: boolean;
  /** 執行端（Muse／Grokbot）送來的稿才有 */
  pending?: PendingConfirmation;
}

export function fromContent(row: ContentListItem): ReviewItem {
  const website = row.targetPlatform === 'website' || (!row.targetPlatform && row.contentType === 'article');
  return {
    id: row.id,
    title: row.title || '(無標題)',
    website,
    platforms: website || !row.targetPlatform ? [] : [row.targetPlatform],
    status: row.status,
    createdLabel: formatTaipei(row.createdAt),
    plannedAt: row.slotAt ?? null,
    hasMedia: Boolean(row.hasImage || row.hasVideo),
  };
}

export function pendingPlatforms(item: Pick<PendingConfirmation, 'platform' | 'platforms'>): string[] {
  if (item.platform && item.platform !== 'all') return [item.platform];
  const listed = (item.platforms ?? []).filter((p) => SOCIAL.includes(p));
  return listed.length ? listed : SOCIAL;
}

export function fromPending(row: PendingConfirmation): ReviewItem {
  const website = row.kind === 'seo_article';
  return {
    id: row.id,
    title: row.title || row.body.split('\n')[0].slice(0, 40) || '(無標題)',
    website,
    platforms: website ? [] : pendingPlatforms(row),
    status: 'pending_review',
    createdLabel: formatTaipei(row.createdAt),
    plannedAt: row.scheduledAt,
    hasMedia: (row.media ?? []).length > 0,
    pending: row,
  };
}
