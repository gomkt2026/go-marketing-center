import { useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { activeSection, visibleSections, type NavContext } from './nav';

/** 側欄、分頁列和手機底部選單共用同一份可見選單。 */
export function useNav() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { currentBrand } = useBrand();
  const isAdmin = user?.role === 'super_admin';
  const slug = currentBrand?.slug;
  const orgSlug = currentBrand?.organizationSlug;

  const hidePatrol = currentBrand?.hidePatrol;

  const sections = useMemo(() => {
    const ctx: NavContext = { isAdmin, slug, orgSlug, hidePatrol };
    const all = visibleSections(ctx);
    // 沒有任何品牌的帳號，只留不需要品牌的分頁
    return slug ? all : all.flatMap((section) => {
      const tabs = section.tabs.filter((tab) => !tab.brandScoped);
      return tabs.length ? [{ ...section, tabs, entry: tabs[0] }] : [];
    });
  }, [isAdmin, slug, orgSlug, hidePatrol]);

  return { pathname, slug, isAdmin, sections, active: activeSection(pathname, sections, slug) };
}
