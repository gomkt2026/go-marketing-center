import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { useLayout } from '@/context/LayoutContext';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';

interface MenuItem {
  label: string;
  path: string;
  brandScoped?: boolean;
  end?: boolean;
  onlySlug?: string;
  hideFor?: string[];
  adminOnly?: boolean;
}

interface MainItem extends MenuItem {
  children?: MenuItem[];
}

interface OtherGroup {
  title: string;
  items: MenuItem[];
}

const mainItems: MainItem[] = [
  { label: '行銷中心', path: '/office', end: true, adminOnly: true },
  { label: '主控台', path: '/agents', end: true },
  { label: '儀表板', path: '/workspace', brandScoped: true, end: true },
];

/** 六大模組 + 設定。內部工具收在最下面的「其他」。 */
const moduleGroups: OtherGroup[] = [
  {
    title: '品牌智慧',
    items: [
      { label: '品牌智慧', path: '/intelligence', brandScoped: true },
      { label: '品牌客服資料庫', path: '/help', brandScoped: true },
      { label: '人脈資料庫', path: '/network', brandScoped: true },
      { label: '場域地圖', path: '/geo', brandScoped: true },
    ],
  },
  {
    title: '內容產製',
    items: [
      { label: '工作台', path: '/contents', brandScoped: true },
      { label: '時事產題', path: '/market', brandScoped: true },
      { label: '即時熱門', path: '/trending', brandScoped: true },
      { label: '短影音', path: '/shorts', brandScoped: true },
      { label: '教學 Short', path: '/tutorials', brandScoped: true, onlySlug: 'homigo' },
    ],
  },
  {
    title: '排程與發布',
    items: [
      { label: '行程表', path: '/schedule', brandScoped: true },
      { label: '發布紀錄', path: '/publishing', brandScoped: true },
      { label: 'Threads', path: '/threads', brandScoped: true },
      { label: 'Threads 回覆', path: '/thread-replies', brandScoped: true },
    ],
  },
  {
    title: '官網',
    items: [
      { label: '官網工作台', path: '/website', brandScoped: true },
    ],
  },
  {
    title: '活動',
    items: [
      { label: '行銷活動', path: '/campaigns', brandScoped: true },
      { label: '活動報名', path: '/events', brandScoped: true },
    ],
  },
  {
    title: 'AI 小編',
    items: [
      { label: 'AI 會議室', path: '/meetings', hideFor: ['bbbox'] },
      { label: '決策中心', path: '/decisions', hideFor: ['bbbox'] },
      { label: 'Podcast 節目', path: '/podcast', adminOnly: true },
      { label: '小編人設', path: '/personas', hideFor: ['bbbox'], adminOnly: true },
    ],
  },
  {
    title: '成果',
    items: [
      { label: '成效分析', path: '/analytics', brandScoped: true },
      { label: '持續學習', path: '/learning', brandScoped: true },
    ],
  },
  {
    title: '設定',
    items: [
      { label: '品牌設定中心', path: '/brand-settings', brandScoped: true },
      { label: '發文時段', path: '/posting-times', brandScoped: true },
      { label: 'GO 直發帳號', path: '/social', brandScoped: true },
      { label: 'AI 連接器', path: '/settings/mcp' },
      { label: 'Token 成本', path: '/settings/usage', adminOnly: true },
      { label: '帳號與品牌', path: '/settings', end: true },
    ],
  },
];

const otherGroups: OtherGroup[] = [
  {
    title: '內部工具',
    items: [
      { label: '簡報專區', path: '/briefings' },
      { label: '品牌合作', path: '/collaborations', hideFor: ['bbbox'] },
      { label: '時間軸', path: '/timeline' },
      { label: '總覽 Dashboard', path: '/overview', end: true, hideFor: ['bbbox'], adminOnly: true },
      { label: '發文需求', path: '/inquiries', hideFor: ['bbbox'], adminOnly: true },
      { label: '工班客源', path: '/crew-leads', hideFor: ['bbbox'], adminOnly: true },
      { label: '工班拍片', path: '/crew-video-requests', hideFor: ['bbbox'], adminOnly: true },
      { label: '匠城遊戲', path: '/settings/game', hideFor: ['bbbox'], adminOnly: true },
      { label: 'Threads 申請手冊', path: '/settings/meta-threads' },
    ],
  },
];

const OPEN_MODULES_KEY = 'gmc.sidebar.modules';
const DEFAULT_OPEN_MODULES = ['內容產製', '排程與發布'];

function readOpenModules(): Set<string> {
  try {
    const raw = window.localStorage.getItem(OPEN_MODULES_KEY);
    if (raw) return new Set(JSON.parse(raw) as string[]);
  } catch {
    // localStorage 不可用時用預設展開
  }
  return new Set(DEFAULT_OPEN_MODULES);
}

function writeOpenModules(open: Set<string>) {
  try {
    window.localStorage.setItem(OPEN_MODULES_KEY, JSON.stringify([...open]));
  } catch {
    // 無痕模式寫不進去就算了
  }
}

function resolveTo(item: MenuItem, scopedSlug?: string) {
  return item.brandScoped && scopedSlug ? `/${scopedSlug}${item.path}` : item.path;
}

function pathMatches(pathname: string, to: string, end?: boolean) {
  if (end || to === '/') return pathname === to;
  return pathname === to || pathname.startsWith(`${to}/`);
}

function SidebarLink({
  item,
  scopedSlug,
  onNavigate,
  child,
}: {
  item: MenuItem;
  scopedSlug?: string;
  onNavigate: () => void;
  child?: boolean;
}) {
  const to = resolveTo(item, scopedSlug);
  return (
    <NavLink
      to={to}
      end={Boolean(item.end)}
      onClick={onNavigate}
      className={`app-sidebar-nav-link${child ? ' is-child' : ''}`}
      style={({ isActive }) => ({
        fontWeight: isActive ? 700 : 500,
        color: isActive ? 'var(--color-primary-dark)' : 'var(--color-text-muted)',
      })}
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.div
              layoutId="sidebar-active"
              transition={{ duration: 0.2, ease: 'easeOut' }}
              style={{
                position: 'absolute', inset: 0, background: 'var(--color-primary-soft)',
                borderRadius: 8, zIndex: -1,
              }}
            />
          )}
          {item.label}
        </>
      )}
    </NavLink>
  );
}

function canSeeItem(item: MenuItem, isAdmin: boolean, scopedSlug?: string) {
  if (item.onlySlug && item.onlySlug !== scopedSlug) return false;
  if (item.hideFor?.includes(scopedSlug ?? '')) return false;
  if (item.adminOnly && !isAdmin) {
    if (item.path === '/office' && scopedSlug === 'bbbox') return true;
    if (item.path === '/podcast' && scopedSlug === 'bbbox') return true;
    return false;
  }
  return true;
}

export function Sidebar() {
  const { currentBrand, brands } = useBrand();
  const { user, logout } = useAuth();
  const isAdmin = user?.role === 'super_admin';
  const { isMobile, sidebarOpen, closeSidebar } = useLayout();
  const { pathname } = useLocation();
  const scopedBrand = currentBrand ?? brands[0];
  const scopedSlug = scopedBrand?.slug;

  const visible = (groups: OtherGroup[]) => groups
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => canSeeItem(item, isAdmin, scopedSlug))
        .map((item) => (
          (item.path === '/podcast' || item.path === '/briefings') && scopedSlug === 'bbbox'
            ? { ...item, brandScoped: true }
            : item
        )),
    }))
    .filter((group) => group.items.length > 0);
  const isGroupActive = (group: OtherGroup) =>
    group.items.some((item) => pathMatches(pathname, resolveTo(item, scopedSlug), item.end));
  const visibleModules = visible(moduleGroups);
  const visibleGroups = visible(otherGroups);
  const otherActive = visibleGroups.some(isGroupActive);
  const [otherOpen, setOtherOpen] = useState(otherActive);
  const [openModules, setOpenModules] = useState<Set<string>>(() => readOpenModules());

  useEffect(() => {
    if (otherActive) setOtherOpen(true);
  }, [otherActive]);

  const activeModule = visibleModules.find(isGroupActive)?.title;
  useEffect(() => {
    if (!activeModule) return;
    setOpenModules((prev) => (prev.has(activeModule) ? prev : new Set(prev).add(activeModule)));
  }, [activeModule]);

  const toggleModule = (title: string) => {
    setOpenModules((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      writeOpenModules(next);
      return next;
    });
  };

  return (
    <>
      {isMobile && sidebarOpen && (
        <div className="sidebar-backdrop" onClick={closeSidebar} aria-hidden />
      )}
      <aside
        className={`app-sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-hidden={isMobile && !sidebarOpen}
      >
        <div style={{ padding: '20px 20px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                width: 32, height: 32, borderRadius: 8, background: 'var(--color-primary)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#2E3B26', fontWeight: 800,
              }}
            >
              G
            </div>
            <div style={{ fontWeight: 800, fontSize: 15 }}>GO 行銷中心</div>
          </div>
          {isMobile && (
            <button className="app-icon-btn" aria-label="關閉選單" onClick={closeSidebar}>
              ✕
            </button>
          )}
        </div>

        <nav style={{ flex: 1, padding: '4px 12px 20px' }}>
          <div style={{ marginBottom: 16 }}>
            {mainItems.filter((item) => canSeeItem(item, isAdmin, scopedSlug)).map((item) => {
              const entry = item.path === '/office' && scopedSlug === 'bbbox'
                ? { ...item, path: '/bbbox/center', brandScoped: false, adminOnly: false }
                : item.path === '/briefings' && scopedSlug === 'bbbox'
                  ? { ...item, brandScoped: true }
                  : item;
              return (
              <div key={entry.path}>
                <SidebarLink item={entry} scopedSlug={scopedSlug} onNavigate={closeSidebar} />
                {entry.children?.map((child) => (
                  <SidebarLink
                    key={child.path}
                    item={child}
                    scopedSlug={scopedSlug}
                    onNavigate={closeSidebar}
                    child
                  />
                ))}
              </div>
              );
            })}
          </div>

          {visibleModules.map((group) => {
            const open = openModules.has(group.title);
            return (
              <div key={group.title} className="app-sidebar-module">
                <button
                  type="button"
                  className={`app-sidebar-module-toggle${isGroupActive(group) ? ' is-active' : ''}`}
                  aria-expanded={open}
                  onClick={() => toggleModule(group.title)}
                >
                  {group.title}
                  <span aria-hidden>{open ? '▴' : '▾'}</span>
                </button>
                {open && group.items.map((item) => (
                  <SidebarLink
                    key={item.path}
                    item={item}
                    scopedSlug={scopedSlug}
                    onNavigate={closeSidebar}
                    child
                  />
                ))}
              </div>
            );
          })}

          <div className="app-sidebar-more">
            <button
              type="button"
              className={`app-sidebar-more-toggle${otherOpen ? ' is-open' : ''}${otherActive ? ' is-active' : ''}`}
              aria-expanded={otherOpen}
              onClick={() => setOtherOpen((open) => !open)}
            >
              其他
              <span aria-hidden>{otherOpen ? '▴' : '▾'}</span>
            </button>
            {otherOpen && visibleGroups.map((group) => (
              <div key={group.title} className="app-sidebar-more-group">
                <div className="app-sidebar-group-title">{group.title}</div>
                {group.items.map((item) => (
                  <SidebarLink
                    key={item.path}
                    item={item}
                    scopedSlug={scopedSlug}
                    onNavigate={closeSidebar}
                  />
                ))}
              </div>
            ))}
          </div>
        </nav>

        {isMobile && user && (
          <div style={{ padding: 16, borderTop: '1px solid var(--color-border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <Avatar label={user.displayName} color="var(--color-secondary)" size={36} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{user.displayName}</div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{user.role}</div>
              </div>
            </div>
            <Button
              variant="ghost"
              onClick={() => void logout()}
              style={{ width: '100%', justifyContent: 'center' }}
            >
              登出
            </Button>
          </div>
        )}
      </aside>
    </>
  );
}
