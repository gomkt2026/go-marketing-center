import type { UserRole } from '@/types';

/** 非品牌 slug 的頂層路徑,不可被 RouteBrandSync 當成品牌導走 */
export const RESERVED_APP_PATHS = new Set([
  'settings', 'trending', 'meetings', 'personas', 'decisions',
  'collaborations', 'podcast', 'timeline', 'login', 'e', 'checkin', 'privacy',
  'overview', 'briefings', 'crews', 'crew-leads', 'crew-video-requests', 'agents', 's',
  'home', 'admin', 'office', 'chief', 'org-chief', 'inquiries',
]);

export const BRAND_SCOPED_PREFIXES = [
  'workspace', 'center', 'editor', 'intelligence', 'help', 'network', 'geo', 'seo', 'market', 'trending', 'briefings', 'campaigns', 'events', 'contents',
  'shorts', 'tutorials', 'podcast', 'publishing', 'schedule', 'threads', 'thread-replies', 'social', 'posting-times', 'analytics', 'learning',
  'website', 'brand-settings', 'media', 'inspire', 'chief', 'ai-connect', 'patrol',
];

export function brandSlugFromPath(pathname: string): string | null {
  const first = pathname.split('/').filter(Boolean)[0];
  if (!first || RESERVED_APP_PATHS.has(first)) return null;
  return first;
}

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  super_admin: '總管理員',
  brand_manager: '品牌負責人',
  brand_editor: '品牌編輯',
  viewer: '唯讀',
};

export const ROLE_LABELS: Record<string, string> = {
  brand_ai: '品牌 AI',
  market_analyst: '市場分析',
  content_strategist: '內容策略',
  risk_advisor: '風險評估',
  devils_advocate: '反方觀點',
  moderator: '會議主持',
};
