import type { PendingConfirmation, VideoOutput } from '@/lib/api';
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
  /** 排序用 */
  at: number;
  /** 產稿時預定的時間 */
  plannedAt: string | null;
  hasMedia: boolean;
  /** AI 送審的稿才有 */
  pending?: PendingConfirmation;
  /** 「剪短影音」送來的影片成品才有 */
  output?: VideoOutput;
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
    at: Date.parse(row.updatedAt ?? row.createdAt ?? '') || 0,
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
    at: Date.parse(row.createdAt ?? '') || 0,
    plannedAt: row.scheduledAt,
    hasMedia: (row.media ?? []).length > 0,
    pending: row,
  };
}

export function fromOutput(row: VideoOutput): ReviewItem {
  return {
    id: row.id,
    title: row.title || '(無標題)',
    website: false,
    platforms: [],
    status: 'pending_review',
    createdLabel: formatTaipei(row.createdAt),
    at: Date.parse(row.createdAt) || 0,
    plannedAt: null,
    hasMedia: true,
    output: row,
  };
}

/** 清單上的一行說明，待審頁和總覽用同一句。 */
export function kindLabel(platforms: string[], source: 'content' | 'submitted' | 'video'): string {
  if (source === 'video') return '影片成品';
  const where = !platforms.length || platforms.includes('website') ? '官網文章' : platforms.map((p) => PLATFORM_LABEL[p] ?? p).join('、');
  return source === 'submitted' ? `${where} · AI 送審` : where;
}
