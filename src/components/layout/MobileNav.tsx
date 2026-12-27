import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useLayout } from '@/context/LayoutContext';
import { mobileSections, resolveTo } from './nav';
import { useNav } from './useNav';

const ICONS: Record<string, ReactNode> = {
  overview: <path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z" />,
  review: <path d="M5 4h14v16H5zM8.5 12l2.5 2.5 4.5-5" />,
  meeting: <path d="M4 5h16v11h-9l-4 4v-4H4zM8 9.5h8M8 12.5h5" />,
  schedule: <path d="M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8" />,
  settings: <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4" />,
  more: <path d="M4 7h16M4 12h16M4 17h16" />,
};

function Icon({ id }: { id: string }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICONS[id]}
    </svg>
  );
}

export function MobileNav() {
  const { sidebarOpen, toggleSidebar } = useLayout();
  const { slug, sections, active } = useNav();
  const items = mobileSections(sections);
  const inMore = !items.some((section) => section.id === active?.id);

  return (
    <nav className="mobile-nav" aria-label="常用選單">
      {items.map((section) => {
        const isActive = active?.id === section.id && !sidebarOpen;
        return (
          <Link
            key={section.id}
            to={resolveTo(section.entry, slug)}
            className={isActive ? 'is-active' : undefined}
            aria-current={isActive ? 'page' : undefined}
          >
            <Icon id={section.id} />
            {section.id === 'schedule' ? '行程' : section.label}
          </Link>
        );
      })}
      <button
        type="button"
        className={sidebarOpen || inMore ? 'is-active' : undefined}
        aria-expanded={sidebarOpen}
        aria-controls="app-sidebar"
        onClick={toggleSidebar}
      >
        <Icon id="more" />
        更多
      </button>
    </nav>
  );
}
