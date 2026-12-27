import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { itemMatches, resolveTo } from './nav';
import { useNav } from './useNav';

/** 同一個主選單底下的頁面，在內容頂端切換。 */
export function StepTabs() {
  const { pathname, slug, active } = useNav();
  const ref = useRef<HTMLElement>(null);

  // 手機上分頁可以左右滑，切換後讓選取的那格留在畫面內
  useEffect(() => {
    const bar = ref.current;
    const tab = bar?.querySelector<HTMLElement>('.is-active');
    if (bar && tab) bar.scrollLeft = tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
  }, [pathname, active?.id]);

  if (!active || active.tabs.length < 2) return null;
  return (
    <nav ref={ref} className="step-tabs" aria-label={active.label}>
      {active.tabs.map((tab) => {
        const to = resolveTo(tab, slug);
        if (tab.external) {
          return <a key={tab.label} href={to} target="_blank" rel="noreferrer" className="step-tabs-link">{tab.label} ↗</a>;
        }
        const isActive = itemMatches(pathname, tab, slug);
        return (
          <Link key={tab.label} to={to} aria-current={isActive ? 'page' : undefined} className={`step-tabs-link${isActive ? ' is-active' : ''}`}>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
