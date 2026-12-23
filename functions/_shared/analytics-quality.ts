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
  learnFrom: string;
  thresholds: {
    syncedMin: number;
    engagedMin: number;
    engagedShareMin: number;
    interactionsMin: number;
  };
  gaps: string[];
}

export function interactionCount(perf: PerfLike | null | undefined): number {
  if (!perf) return 0;
  return Number(perf.likes ?? 0) + Number(perf.comments ?? 0) + Number(perf.shares ?? 0)
    + Number(perf.saves ?? 0) + Number(perf.clicks ?? 0);
}

const THRESHOLDS = {
  syncedMin: 8,
  engagedMin: 8,
  engagedShareMin: 0.25,
  interactionsMin: 20,
};

export function summarizeAnalyticsQuality(
  posts: Array<{ perf: PerfLike | null; recent?: boolean; platform?: string; job?: { platform?: string } }>,
): AnalyticsQuality {
  const recent = posts.filter((p) => p.recent !== false);
  const synced = recent.filter((p) => p.perf);
  const engagedPosts = synced.filter((p) => interactionCount(p.perf) > 0).length;
  const interactions = synced.reduce((sum, p) => sum + interactionCount(p.perf), 0);
  const impressions = synced.reduce((sum, p) => sum + Number(p.perf?.impressions ?? 0), 0);
  const zeroEngagement = synced.filter((p) => interactionCount(p.perf) === 0).length;
  const unsynced = recent.length - synced.length;
  const facebookUnsynced = recent.filter((p) => !p.perf && (p.platform ?? p.job?.platform) === 'facebook').length;
  const engagedShare = synced.length ? engagedPosts / synced.length : 0;
  let canLearn = true;
  let reason = '已有足夠互動樣本，可以提出待核准建議。';
  if (synced.length < THRESHOLDS.syncedMin) {
    canLearn = false;
    reason = `已回收貼文只有 ${synced.length} 篇，還不能學習。`;
  } else if (
    engagedPosts < THRESHOLDS.engagedMin
    || engagedShare < THRESHOLDS.engagedShareMin
    || interactions < THRESHOLDS.interactionsMin
  ) {
    canLearn = false;
    reason = `已回收 ${synced.length} 篇，其中 ${zeroEngagement} 篇完全沒有按讚、留言、分享或收藏。目前只能確認曝光，不能判斷哪類內容比較好。`;
  }
  const gaps: string[] = [];
  if (facebookUnsynced > 0) {
    gaps.push(`Facebook 有 ${facebookUnsynced} 篇尚未回收成效，這批數字沒有進入學習。`);
  } else if (unsynced > 0) {
    gaps.push(`還有 ${unsynced} 篇尚未回收成效，這批數字沒有進入學習。`);
  }
  if (zeroEngagement > 0) gaps.push(`有 ${zeroEngagement} 篇已回收，但完全沒有按讚、留言、分享或收藏。`);
  if (interactions < THRESHOLDS.interactionsMin) {
    gaps.push(`總互動只有 ${interactions}，還不到學習門檻 ${THRESHOLDS.interactionsMin}。`);
  }
  if (engagedPosts < THRESHOLDS.engagedMin) {
    gaps.push(`有互動的貼文只有 ${engagedPosts} 篇，還不到學習門檻 ${THRESHOLDS.engagedMin} 篇。`);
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
    learnFrom: '近 28 天社群的按讚、留言、分享、收藏、點擊',
    thresholds: THRESHOLDS,
    gaps,
  };
}
