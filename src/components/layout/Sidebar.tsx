import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useLayout } from '@/context/LayoutContext';
import { USER_ROLE_LABELS } from '@/lib/constants';
import { BrandSwitcher } from './BrandSwitcher';
import { resolveTo } from './nav';
import { useNav } from './useNav';

export function Sidebar() {
  const { user, logout } = useAuth();
  const { isMobile, sidebarOpen, closeSidebar } = useLayout();
  const { slug, sections, active } = useNav();
  const hidden = isMobile && !sidebarOpen;

  return (
    <>
      {isMobile && sidebarOpen && (
        <div className="sidebar-backdrop" onClick={closeSidebar} aria-hidden />
      )}
      <aside
        id="app-sidebar"
        className={`app-sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-hidden={hidden}
        // 收起時不要讓鍵盤或報讀軟體跑進去
        {...(hidden ? { inert: '' } : {})}
      >
        <div className="app-sidebar-head">
          <Link to="/home" className="app-logo" onClick={closeSidebar}>Go 行銷中心</Link>
          {isMobile && (
            <button type="button" className="app-icon-btn" aria-label="關閉選單" onClick={closeSidebar}>✕</button>
          )}
        </div>

        {!isMobile && <BrandSwitcher />}

        <nav className="app-sidebar-nav" aria-label="主選單">
          {sections.map((section, i) => {
            const isActive = active?.id === section.id;
            const to = resolveTo(section.entry, slug);
            const className = `app-nav-link${isActive ? ' is-active' : ''}`;
            const content = (
              <>
                <span>{section.label}</span>
                {section.entry.external
                  ? <span className="app-nav-note" aria-label="另開分頁">↗</span>
                  : section.note && <span className="app-nav-note">{section.note}</span>}
              </>
            );
            return (
              <Fragment key={section.id}>
                {i > 0 && sections[i - 1].group !== section.group && <div className="app-nav-sep" role="separator" />}
                {section.entry.external ? (
                  <a href={to} target="_blank" rel="noreferrer" className={className} onClick={closeSidebar}>{content}</a>
                ) : (
                  <Link to={to} className={className} aria-current={isActive ? 'page' : undefined} onClick={closeSidebar}>{content}</Link>
                )}
              </Fragment>
            );
          })}
        </nav>

        {user && (
          <div className="app-sidebar-user">
            <div>
              <strong>{user.displayName}</strong>
              <span>{USER_ROLE_LABELS[user.role]}</span>
            </div>
            <button type="button" onClick={() => void logout()}>登出</button>
          </div>
        )}
      </aside>
    </>
  );
}
