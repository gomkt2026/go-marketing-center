import type { PendingConfirmation, ReviewNotice, VideoOutput } from '@/lib/api';
import { formatTaipei } from '@/lib/time';
import type { ContentListItem, PlanEntry } from '@/types';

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
  /** 送審進來的稿才有 */
  pending?: PendingConfirmation;
  /** 「剪短影音」送來的影片成品才有 */
  output?: VideoOutput;
  /** 自己做的稿被退回，要自己改 */
  returned?: PlanEntry;
  /** 誰做的 */
  source: string;
  /** 審核通知送到哪裡 */
  notice?: ReviewNotice | null;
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
    source: 'Go 製作',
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
    source: row.source === 'go' ? 'Go 製作' : row.source === 'existing' ? '自己上傳' : `外部 AI${row.assigneeName ? `：${row.assigneeName}` : ''}`,
    notice: row.notice,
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
    source: row.via === 'skill' ? '外部 AI' : '自己上傳',
    notice: row.notice,
  };
}

export function fromReturned(row: PlanEntry): ReviewItem {
  return {
    id: row.id, title: row.title || '(無標題)', website: false, platforms: row.platforms, status: 'needs_revision',
    createdLabel: `預計 ${formatTaipei(row.at)}`, at: Number.MAX_SAFE_INTEGER, plannedAt: row.at, hasMedia: row.media.length > 0, returned: row, source: '自己上傳',
  };
}

/** 清單上的一行說明，待審頁和總覽用同一句。 */
export function kindLabel(platforms: string[], source: 'content' | 'submitted' | 'video'): string {
  if (source === 'video') return '影片成品';
  const where = !platforms.length || platforms.includes('website') ? '官網文章' : platforms.map((p) => PLATFORM_LABEL[p] ?? p).join('、');
  return where;
}
