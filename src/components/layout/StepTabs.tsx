import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { activeStep, canSeeItem, itemMatches, resolveTo } from './nav';

/** 同一步驟的頁面在內容頂端互相切換，側選單只留主入口。 */
export function StepTabs() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const { currentBrand, brands } = useBrand();
  const isAdmin = user?.role === 'super_admin';
  const scopedSlug = (currentBrand ?? brands[0])?.slug;
  const step = activeStep(pathname, isAdmin, scopedSlug);
  const tabs = step?.tabs.filter((t) => canSeeItem(t, isAdmin, scopedSlug)) ?? [];
  if (!step || tabs.length < 2) return null;
  return (
    <nav className="step-tabs" aria-label={step.title}>
      {tabs.map((t) => (
        <NavLink
          key={t.path}
          to={resolveTo(t, scopedSlug)}
          end={Boolean(t.end)}
          className={() => `step-tabs-link${itemMatches(pathname, t, scopedSlug) ? ' is-active' : ''}`}
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}
