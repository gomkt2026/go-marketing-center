export interface MenuItem {
  label: string;
  path: string;
  brandScoped?: boolean;
  end?: boolean;
  onlySlug?: string;
  hideFor?: string[];
  adminOnly?: boolean;
  /** 這些路徑也算進這個分頁，例如靈感底下的時事、熱門 */
  matchPaths?: string[];
}

export interface NavStep {
  title: string;
  /** 側選單上的入口，每步最多兩個 */
  items: MenuItem[];
  /** 進到這一步任一頁時，內容頂端顯示的子分頁 */
  tabs: MenuItem[];
}

export const mainItems: MenuItem[] = [
  { label: '儀表板', path: '/workspace', brandScoped: true, end: true },
];

const b = (label: string, path: string, extra: Partial<MenuItem> = {}): MenuItem => ({ label, path, brandScoped: true, ...extra });

/** Homigo 上線後的側欄：總覽、品牌、行銷、社群、官網、客服、設定。 */
export const homigoNavSteps: NavStep[] = [
  {
    title: '總覽',
    items: [b('總覽', '/workspace', { end: true })],
    tabs: [
      b('總覽', '/workspace', { end: true }),
      b('成效', '/analytics'),
      b('Chief', '/chief'),
      b('學習', '/learning'),
    ],
  },
  {
    title: '品牌',
    items: [b('品牌', '/intelligence')],
    tabs: [
      b('品牌智慧', '/intelligence'),
      b('發文時段', '/posting-times'),
      b('直發帳號', '/social'),
    ],
  },
  {
    title: '行銷',
    items: [b('行銷', '/inspire', { matchPaths: ['/market', '/trending'] })],
    tabs: [
      b('靈感', '/inspire'),
      b('時事', '/market'),
      b('熱門', '/trending'),
    ],
  },
  {
    title: '社群',
    items: [b('社群', '/schedule', { matchPaths: ['/publishing', '/thread-replies'] })],
    tabs: [
      b('行程表', '/schedule'),
      b('發布紀錄', '/publishing'),
      b('留言紀錄', '/thread-replies'),
    ],
  },
  {
    title: '官網',
    items: [b('官網', '/website')],
    tabs: [b('官網工作台', '/website'), b('SEO 長文', '/seo'), b('場域地圖', '/geo')],
  },
  {
    title: '客服',
    items: [b('客服', '/help')],
    tabs: [b('客服資料庫', '/help')],
  },
  {
    title: '設定',
    items: [b('設定', '/brand-settings', { matchPaths: ['/social'] })],
    tabs: [
      b('品牌設定', '/brand-settings'),
      b('直發帳號', '/social'),
    ],
  },
];

export function navStepsFor(slug?: string): NavStep[] {
  return slug === 'homigo' ? homigoNavSteps : navSteps;
}

/** 照「品牌智慧 → 靈感 → 工作台 → 行程表 → 官網 → 客服」排，再加成效與設定。 */
export const navSteps: NavStep[] = [
  {
    title: '① 品牌智慧',
    items: [b('品牌智慧', '/intelligence')],
    tabs: [
      b('品牌智慧', '/intelligence'),
      b('品牌設定', '/brand-settings', { matchPaths: ['/posting-times', '/social'] }),
      b('發文時段', '/posting-times'),
      b('直發帳號', '/social'),
    ],
  },
  {
    title: '② 靈感',
    items: [b('靈感', '/inspire', { matchPaths: ['/market', '/trending'] })],
    tabs: [
      b('靈感', '/inspire'),
      b('時事', '/market'),
      b('熱門', '/trending'),
    ],
  },
  {
    title: '③ 工作台',
    items: [b('工作台', '/contents', { matchPaths: ['/threads', '/thread-replies'] })],
    tabs: [
      b('工作台', '/contents', { matchPaths: ['/threads', '/thread-replies'] }),
    ],
  },
  {
    title: '④ 行程表',
    items: [b('行程表', '/schedule')],
    tabs: [
      b('行程表', '/schedule'),
      b('發布紀錄', '/publishing'),
    ],
  },
  {
    title: '⑤ 官網',
    items: [b('官網', '/website')],
    tabs: [b('官網工作台', '/website'), b('SEO 長文', '/seo'), b('場域地圖', '/geo')],
  },
  {
    title: '⑥ 客戶與客服',
    items: [b('客服', '/help'), b('活動', '/events')],
    tabs: [
      b('客服資料庫', '/help'),
      b('活動報名', '/events'),
      b('人脈資料庫', '/network'),
      { label: '工班客源', path: '/crew-leads', hideFor: ['bbbox'], adminOnly: true },
      { label: '發文需求', path: '/inquiries', hideFor: ['bbbox'], adminOnly: true },
    ],
  },
  {
    title: '成效',
    items: [b('成效分析', '/analytics')],
    tabs: [b('成效分析', '/analytics'), b('持續學習', '/learning')],
  },
  {
    title: '設定',
    items: [{ label: '帳號與品牌', path: '/settings', end: true }],
    tabs: [
      { label: '帳號與品牌', path: '/settings', end: true },
      { label: 'AI 連接器', path: '/settings/mcp' },
      { label: 'Token 成本', path: '/settings/usage', adminOnly: true },
      { label: 'AI 模型', path: '/settings/ai-models', adminOnly: true },
    ],
  },
];

/** 不在五步驟裡的工具，只給管理員看。 */
export const otherItems: MenuItem[] = [
  { label: '交給 Grokbot 做圖', path: '/media', brandScoped: true, hideFor: ['homigo'] },
  { label: '自己剪短影音', path: '/shorts', brandScoped: true },
  { label: '教學 Short', path: '/tutorials', brandScoped: true, onlySlug: 'homigo' },
  { label: '行銷活動', path: '/campaigns', brandScoped: true },
  { label: '行銷中心', path: '/office', end: true, adminOnly: true },
  { label: '主控台', path: '/agents', end: true },
  { label: 'AI 會議室', path: '/meetings', hideFor: ['bbbox'], adminOnly: true },
  { label: '決策中心', path: '/decisions', hideFor: ['bbbox'], adminOnly: true },
  { label: 'Podcast 節目', path: '/podcast', adminOnly: true },
  { label: '小編人設', path: '/personas', hideFor: ['bbbox'], adminOnly: true },
  { label: '簡報專區', path: '/briefings', adminOnly: true },
  { label: '品牌合作', path: '/collaborations', hideFor: ['bbbox'], adminOnly: true },
  { label: '時間軸', path: '/timeline', adminOnly: true },
  { label: '總覽 Dashboard', path: '/overview', end: true, hideFor: ['bbbox'], adminOnly: true },
  { label: '組織 Chief', path: '/org-chief', end: true },
  { label: '平台 Chief', path: '/chief', end: true, adminOnly: true },
  { label: '工班拍片', path: '/crew-video-requests', hideFor: ['bbbox'], adminOnly: true },
  { label: '匠城遊戲', path: '/settings/game', hideFor: ['bbbox'], adminOnly: true },
  { label: 'Threads 申請手冊', path: '/settings/meta-threads', adminOnly: true },
];

export function resolveTo(item: MenuItem, scopedSlug?: string) {
  return item.brandScoped && scopedSlug ? `/${scopedSlug}${item.path}` : item.path;
}

export function pathMatches(pathname: string, to: string, end?: boolean) {
  if (end || to === '/') return pathname === to;
  return pathname === to || pathname.startsWith(`${to}/`);
}

export function itemMatches(pathname: string, item: MenuItem, scopedSlug?: string) {
  if (pathMatches(pathname, resolveTo(item, scopedSlug), item.end)) return true;
  return (item.matchPaths ?? []).some((path) => {
    const to = item.brandScoped && scopedSlug ? `/${scopedSlug}${path}` : path;
    return pathMatches(pathname, to);
  });
}

export function canSeeItem(item: MenuItem, isAdmin: boolean, scopedSlug?: string) {
  if (item.onlySlug && item.onlySlug !== scopedSlug) return false;
  if (item.hideFor?.includes(scopedSlug ?? '')) return false;
  if (item.adminOnly && !isAdmin) {
    if (item.path === '/office' && scopedSlug === 'bbbox') return true;
    if (item.path === '/podcast' && scopedSlug === 'bbbox') return true;
    if (item.path === '/briefings' && scopedSlug === 'bbbox') return true;
    return false;
  }
  return true;
}

/** bbbox 的 Podcast、簡報走品牌專屬頁。 */
export function adjustItem(item: MenuItem, scopedSlug?: string): MenuItem {
  if ((item.path === '/podcast' || item.path === '/briefings') && scopedSlug === 'bbbox') return { ...item, brandScoped: true };
  return item;
}

export function activeStep(pathname: string, isAdmin: boolean, scopedSlug?: string): NavStep | undefined {
  return navStepsFor(scopedSlug).find((step) => step.tabs
    .filter((t) => canSeeItem(t, isAdmin, scopedSlug))
    .some((t) => itemMatches(pathname, t, scopedSlug)));
}

const STEP_PREFIX = /^([①②③④⑤⑥⑦⑧⑨⑩])\s*/;

/** 側選單只出一行（或多行但不含重複大標）；細項改在頁頂分頁切換。 */
export function sidebarLinks(step: NavStep, isAdmin: boolean, scopedSlug?: string): MenuItem[] {
  const items = step.items.filter((item) => canSeeItem(item, isAdmin, scopedSlug));
  if (!items.length) return [];
  const prefix = step.title.match(STEP_PREFIX)?.[1] ?? '';
  if (items.length === 1) {
    return [{ ...items[0], label: step.title }];
  }
  return items.map((item) => ({
    ...item,
    label: prefix ? `${prefix} ${item.label}` : item.label,
  }));
}
