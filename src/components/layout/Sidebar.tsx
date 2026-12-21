import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { useLayout } from '@/context/LayoutContext';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import {
  activeStep,
  adjustItem,
  canSeeItem,
  mainItems,
  navSteps,
  otherItems,
  pathMatches,
  resolveTo,
  type MenuItem,
} from './nav';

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

export function Sidebar() {
  const { currentBrand, brands } = useBrand();
  const { user, logout } = useAuth();
  const isAdmin = user?.role === 'super_admin';
  const { isMobile, sidebarOpen, closeSidebar } = useLayout();
  const { pathname } = useLocation();
  const scopedBrand = currentBrand ?? brands[0];
  const scopedSlug = scopedBrand?.slug;

  const stepItems = navSteps
    .map((step) => ({ ...step, items: step.items.filter((item) => canSeeItem(item, isAdmin, scopedSlug)) }))
    .filter((step) => step.items.length > 0);
  const currentStep = activeStep(pathname, isAdmin, scopedSlug)?.title;
  const others = otherItems
    .filter((item) => canSeeItem(item, isAdmin, scopedSlug))
    .map((item) => adjustItem(item, scopedSlug));
  const otherActive = others.some((item: MenuItem) => pathMatches(pathname, resolveTo(item, scopedSlug), item.end));
  const [otherOpen, setOtherOpen] = useState(otherActive);

  useEffect(() => {
    if (otherActive) setOtherOpen(true);
  }, [otherActive]);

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
                : item;
              return <SidebarLink key={entry.path} item={entry} scopedSlug={scopedSlug} onNavigate={closeSidebar} />;
            })}
          </div>

          {stepItems.map((step) => (
            <div key={step.title} className="app-sidebar-module">
              <div className={`app-sidebar-group-title${currentStep === step.title ? ' is-active' : ''}`}>{step.title}</div>
              {step.items.map((item) => (
                <SidebarLink
                  key={item.path}
                  item={item}
                  scopedSlug={scopedSlug}
                  onNavigate={closeSidebar}
                  child
                />
              ))}
            </div>
          ))}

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
            {otherOpen && others.map((item) => (
              <SidebarLink
                key={item.path}
                item={item}
                scopedSlug={scopedSlug}
                onNavigate={closeSidebar}
              />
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
