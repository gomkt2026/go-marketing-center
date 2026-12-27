import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { LayoutProvider, useLayout } from '@/context/LayoutContext';
import { prefetchEditorPages } from '@/lib/prefetch-pages';
import { MobileNav } from './MobileNav';
import { Sidebar } from './Sidebar';
import { StepTabs } from './StepTabs';
import { TopBar } from './TopBar';

function AppShellInner({ children }: { children: ReactNode }) {
  const { isMobile } = useLayout();
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  // 後台配色掛在 body，開在 body 底下的抽屜才會同色；離開後台就拿掉，公開頁不受影響
  useLayoutEffect(() => {
    document.body.classList.add('is-app');
    return () => document.body.classList.remove('is-app');
  }, []);

  useEffect(() => {
    const idle = window.requestIdleCallback
      ?? ((cb: IdleRequestCallback) => window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 400));
    const id = idle(() => prefetchEditorPages());
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(id as number);
      else window.clearTimeout(id as number);
    };
  }, []);

  // 換頁後從最上面開始看（電腦版捲整頁，手機版捲內容區）
  useEffect(() => {
    mainRef.current?.scrollTo(0, 0);
    window.scrollTo(0, 0);
    // html 與 body 都設了 overflow-x，電腦版實際在捲的是 body
    document.body.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className="app-shell">
      <Sidebar />
      <div className="app-main-col">
        {isMobile && <TopBar />}
        <main ref={mainRef} className="app-main">
          <StepTabs />
          {children}
        </main>
        {isMobile && <MobileNav />}
      </div>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <LayoutProvider>
      <AppShellInner>{children}</AppShellInner>
    </LayoutProvider>
  );
}
