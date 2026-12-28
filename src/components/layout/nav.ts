export interface MenuItem {
  label: string;
  path: string;
  brandScoped?: boolean;
  end?: boolean;
  /** 只有這些品牌看得到 */
  onlySlugs?: string[];
  /** 只有這個組織的品牌看得到 */
  onlyOrg?: string;
  hideFor?: string[];
  adminOnly?: boolean;
  /** 簡易版組織沒開海巡時收起來。頁面和資料都還在 */
  patrol?: boolean;
  /** 公開頁，另開分頁 */
  external?: boolean;
  /** 這些路徑也算在這個分頁底下 */
  matchPaths?: string[];
}

export interface NavSection {
  id: string;
  label: string;
  /** 選單旁的淡色小字 */
  note?: string;
  /** 同一組的選單放在一起，組與組之間有分隔線 */
  group: 'daily' | 'create' | 'operate' | 'more' | 'settings' | 'admin';
  tabs: MenuItem[];
}

export interface NavContext {
  isAdmin: boolean;
  slug?: string;
  orgSlug?: string | null;
  hidePatrol?: boolean;
}

const b = (label: string, path: string, extra: Partial<MenuItem> = {}): MenuItem => ({ label, path, brandScoped: true, ...extra });

const JIANGGUAN = 'jiangguan';

/** 所有品牌共用這一份選單。品牌差異只用看不看得到來控制，不另外寫一套。 */
export const navSections: NavSection[] = [
  {
    id: 'overview',
    label: '總覽',
    group: 'daily',
    tabs: [
      b('總覽', '/workspace'),
      b('和居行銷中心', '/center', { onlySlugs: ['bbbox'] }),
    ],
  },
  { id: 'review', label: '待審', group: 'daily', tabs: [b('待審', '/contents')] },
  {
    id: 'schedule',
    label: '行程與發布',
    group: 'daily',
    tabs: [b('行程表', '/schedule'), b('發布紀錄', '/publishing')],
  },
  {
    id: 'brand',
    label: '品牌',
    group: 'create',
    tabs: [
      b('品牌智慧', '/intelligence'),
      b('AI 人物', '/personas'),
      b('發文時段', '/posting-times'),
    ],
  },
  {
    id: 'topics',
    label: '找題材',
    group: 'create',
    tabs: [b('靈感', '/inspire'), b('時事', '/market'), b('熱門', '/trending')],
  },
  {
    id: 'meeting',
    label: 'AI 會議室',
    note: '特色',
    group: 'create',
    tabs: [
      { label: '會議室', path: '/meetings', adminOnly: true },
      { label: 'Podcast', path: '/podcast', adminOnly: true, hideFor: ['bbbox'] },
      b('Podcast', '/podcast', { onlySlugs: ['bbbox'] }),
    ],
  },
  {
    id: 'engage',
    label: '留言與互動',
    group: 'operate',
    tabs: [b('留言紀錄', '/thread-replies'), b('海巡設定', '/patrol', { patrol: true })],
  },
  {
    id: 'analytics',
    label: '成效',
    group: 'operate',
    tabs: [
      b('成效分析', '/analytics'),
      b('持續學習', '/learning'),
      b('品牌建議', '/chief'),
      { label: '組織建議', path: '/org-chief' },
    ],
  },
  {
    id: 'website',
    label: '官網',
    group: 'operate',
    tabs: [b('官網工作台', '/website'), b('網站文章', '/seo'), b('場域地圖', '/geo')],
  },
  { id: 'help', label: '客服', group: 'operate', tabs: [b('客服資料庫', '/help')] },
  {
    id: 'media',
    label: '圖片與影片',
    note: '選用',
    group: 'more',
    tabs: [
      b('做圖', '/media', { hideFor: ['homigo'] }),
      b('剪短影音', '/shorts'),
      b('教學片', '/tutorials', { onlySlugs: ['homigo'] }),
    ],
  },
  {
    id: 'crew',
    label: '工班影片',
    group: 'more',
    tabs: [
      b('剪輯與成品', '/crew-videos', { onlySlugs: ['fixercowork'] }),
      { label: '剪輯與成品', path: '/fixercowork/crew-videos', onlyOrg: JIANGGUAN, adminOnly: true, hideFor: ['fixercowork'] },
      { label: '拍片需求', path: '/crew-video-requests', onlyOrg: JIANGGUAN, adminOnly: true },
      { label: '工班客源', path: '/crew-leads', onlyOrg: JIANGGUAN, adminOnly: true },
      { label: '公開工班頁', path: '/crews', onlyOrg: JIANGGUAN, adminOnly: true, external: true },
    ],
  },
  {
    id: 'briefings',
    label: '簡報',
    group: 'more',
    tabs: [b('簡報', '/briefings')],
  },
  {
    id: 'customers',
    label: '客戶與活動',
    note: '選用',
    group: 'more',
    tabs: [
      b('人脈', '/network'),
      b('活動報名', '/events'),
      b('行銷活動', '/campaigns'),
      { label: '品牌合作', path: '/collaborations', hideFor: ['bbbox'], adminOnly: true },
    ],
  },
  {
    id: 'settings',
    label: '設定',
    group: 'settings',
    tabs: [
      b('社群發文設定', '/brand-settings', { matchPaths: ['/social'] }),
      b('AI 與通知', '/ai-connect'),
      { label: '組織 AI 設定', path: '/settings/org-ai' },
      { label: '組織設定', path: '/settings', end: true },
      { label: '通知', path: '/settings/notifications' },
    ],
  },
  {
    id: 'admin',
    label: '管理',
    note: '只有你',
    group: 'admin',
    tabs: [
      { label: '各組織總覽', path: '/overview', adminOnly: true },
      {
        label: '管理工具',
        path: '/admin',
        adminOnly: true,
        matchPaths: ['/chief', '/office', '/decisions', '/timeline', '/inquiries', '/settings/usage', '/settings/ai-models', '/settings/game'],
      },
    ],
  },
];

/** 不屬於主選單分頁，但打開時要讓「設定」保持選取 */
const SETTINGS_EXTRA_PATHS = ['/agents', '/settings/mcp', '/settings/meta-threads'];

export function resolveTo(item: MenuItem, slug?: string) {
  return item.brandScoped && slug ? `/${slug}${item.path}` : item.path;
}

export function pathMatches(pathname: string, to: string, end?: boolean) {
  if (end) return pathname === to;
  return pathname === to || pathname.startsWith(`${to}/`);
}

export function itemMatches(pathname: string, item: MenuItem, slug?: string) {
  if (item.external) return false;
  if (pathMatches(pathname, resolveTo(item, slug), item.end)) return true;
  return (item.matchPaths ?? []).some((path) => pathMatches(pathname, item.brandScoped && slug ? `/${slug}${path}` : path));
}

export function canSeeItem(item: MenuItem, { isAdmin, slug, orgSlug, hidePatrol }: NavContext) {
  if (item.patrol && hidePatrol) return false;
  if (item.adminOnly && !isAdmin) return false;
  if (item.onlySlugs && !item.onlySlugs.includes(slug ?? '')) return false;
  if (item.onlyOrg && item.onlyOrg !== orgSlug) return false;
  if (item.hideFor?.includes(slug ?? '')) return false;
  return true;
}

export interface VisibleSection extends NavSection {
  /** 點主選單會到第一個分頁 */
  entry: MenuItem;
}

export function visibleSections(ctx: NavContext): VisibleSection[] {
  return navSections.flatMap((section) => {
    const tabs = section.tabs.filter((tab) => canSeeItem(tab, ctx));
    if (!tabs.length) return [];
    // 還看不到會議室的帳號，不要用「AI 會議室」當入口名稱
    const podcastOnly = section.id === 'meeting' && !tabs.some((tab) => tab.path === '/meetings');
    return [{
      ...section,
      tabs,
      entry: tabs[0],
      ...(podcastOnly ? { label: 'Podcast', note: undefined } : {}),
    }];
  });
}

export function activeSection(pathname: string, sections: VisibleSection[], slug?: string): VisibleSection | undefined {
  return sections.find((section) => section.tabs.some((tab) => itemMatches(pathname, tab, slug)))
    ?? (SETTINGS_EXTRA_PATHS.some((path) => pathMatches(pathname, path))
      ? sections.find((section) => section.id === 'settings')
      : undefined);
}

/** 切換品牌時，新品牌沒有這一頁就回總覽。 */
export function brandHasPage(page: string, ctx: NavContext): boolean {
  const items = navSections.flatMap((section) => section.tabs).filter((tab) => tab.brandScoped && tab.path === `/${page}`);
  return !items.length || items.some((tab) => canSeeItem(tab, ctx));
}

/** 手機底部四格。看不到會議室的帳號改放行程。 */
export function mobileSections(sections: VisibleSection[]): VisibleSection[] {
  const byId = (id: string) => sections.find((section) => section.id === id);
  const meeting = byId('meeting');
  const third = meeting?.entry.path === '/meetings' ? meeting : byId('schedule');
  return [byId('overview'), byId('review'), third, byId('settings')].filter((s): s is VisibleSection => Boolean(s));
}
