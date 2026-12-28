import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { BrandMark } from '@/components/brand/BrandMark';
import { groupBrandsByOrg } from '@/lib/brand-groups';
import { brandHasPage } from './nav';

export function BrandSwitcher({ compact }: { compact?: boolean }) {
  const { currentBrand, brands, setBrandBySlug } = useBrand();
  const { user } = useAuth();
  const isAdmin = user?.role === 'super_admin';
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const groups = useMemo(() => groupBrandsByOrg(brands), [brands]);

  useEffect(() => {
    if (!open) return;
    function onPointer(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!currentBrand) return null;

  /** 換品牌時留在同一頁；新品牌沒有這一頁才回總覽。 */
  function select(slug: string) {
    setOpen(false);
    if (slug === currentBrand?.slug && pathname.startsWith(`/${slug}/`)) return;
    const next = brands.find((b) => b.slug === slug);
    setBrandBySlug(slug);
    const [first, page] = pathname.split('/').filter(Boolean);
    if (first === 'meetings') {
      navigate('/meetings');
      return;
    }
    const onBrandPage = brands.some((b) => b.slug === first) && page;
    const keep = onBrandPage && brandHasPage(page, { isAdmin, slug, orgSlug: next?.organizationSlug, hidePatrol: next?.hidePatrol });
    navigate(`/${slug}/${keep ? page : 'workspace'}`);
  }

  return (
    <div ref={ref} className={`brand-switcher${compact ? ' is-compact' : ''}`}>
      <button
        type="button"
        className="brand-switcher-btn"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={`目前品牌：${currentBrand.name}，切換品牌`}
        onClick={() => setOpen((v) => !v)}
      >
        <BrandMark brand={currentBrand} size={28} />
        <span className="brand-switcher-text">
          <small>{currentBrand.organizationName ?? '品牌'}</small>
          <strong>{currentBrand.name}</strong>
        </span>
        <span aria-hidden className="brand-switcher-caret">▾</span>
      </button>

      {open && (
        <div className="brand-switcher-menu">
          {groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name}>
              <div className="brand-switcher-org">{group.name}</div>
              {group.brands.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={b.id === currentBrand.id ? 'is-current' : undefined}
                  aria-current={b.id === currentBrand.id ? 'true' : undefined}
                  onClick={() => select(b.slug)}
                >
                  <BrandMark brand={b} size={22} />
                  <span>{b.name}</span>
                </button>
              ))}
            </div>
          ))}
          {isAdmin && (
            <button
              type="button"
              className="brand-switcher-all"
              onClick={() => { setOpen(false); navigate('/overview'); }}
            >
              看各組織總覽
            </button>
          )}
        </div>
      )}
    </div>
  );
}
