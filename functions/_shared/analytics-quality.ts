export interface PerfLike {
  impressions?: number | null;
  clicks?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  likes?: number | null;
}

export interface AnalyticsQuality {
  published: number;
  synced: number;
  unsynced: number;
  zeroEngagement: number;
  engagedPosts: number;
  interactions: number;
  impressions: number;
  canLearn: boolean;
  reason: string;
}

export function interactionCount(perf: PerfLike | null | undefined): number {
  if (!perf) return 0;
  return Number(perf.likes ?? 0) + Number(perf.comments ?? 0) + Number(perf.shares ?? 0)
    + Number(perf.saves ?? 0) + Number(perf.clicks ?? 0);
}

export function summarizeAnalyticsQuality(
  posts: Array<{ perf: PerfLike | null; recent?: boolean }>,
): AnalyticsQuality {
  const recent = posts.filter((p) => p.recent !== false);
  const synced = recent.filter((p) => p.perf);
  const engagedPosts = synced.filter((p) => interactionCount(p.perf) > 0).length;
  const interactions = synced.reduce((sum, p) => sum + interactionCount(p.perf), 0);
  const impressions = synced.reduce((sum, p) => sum + Number(p.perf?.impressions ?? 0), 0);
  const zeroEngagement = synced.filter((p) => interactionCount(p.perf) === 0).length;
  const unsynced = recent.length - synced.length;
  const engagedShare = synced.length ? engagedPosts / synced.length : 0;
  let canLearn = true;
  let reason = '已有足夠互動樣本，可以提出待核准建議。';
  if (synced.length < 8) {
    canLearn = false;
    reason = `已回收貼文只有 ${synced.length} 篇，還不能學習。`;
  } else if (engagedPosts < 8 || engagedShare < 0.25 || interactions < 20) {
    canLearn = false;
    reason = `已回收 ${synced.length} 篇，其中 ${zeroEngagement} 篇完全沒有按讚、留言、分享或收藏。目前只能確認曝光，不能判斷哪類內容比較好。`;
  }
  return {
    published: recent.length,
    synced: synced.length,
    unsynced,
    zeroEngagement,
    engagedPosts,
    interactions,
    impressions,
    canLearn,
    reason,
  };
}
