import { createContext, useContext, useMemo, useState, useEffect, useCallback, type ReactNode } from 'react';
import { api } from '@/lib/api';
import type { Brand } from '@/types';
import { brandSlugFromPath } from '@/lib/constants';

interface BrandContextValue {
  currentBrand: Brand | null;
  setBrandBySlug: (slug: string) => void;
  brands: Brand[];
  brandsLoading: boolean;
  reloadBrands: () => Promise<void>;
  brandBySlug: (slug: string) => Brand | undefined;
  brandById: (id: string) => Brand | undefined;
}

const LAST_BRAND_KEY = 'go-last-brand';

function readLastBrand(): string | null {
  try { return window.localStorage.getItem(LAST_BRAND_KEY); } catch { return null; }
}

const BrandContext = createContext<BrandContextValue | undefined>(undefined);

export function BrandProvider({ children }: { children: ReactNode }) {
  const [slug, setSlug] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : brandSlugFromPath(window.location.pathname) ?? readLastBrand(),
  );
  const [brands, setBrands] = useState<Brand[]>([]);
  const [brandsLoading, setBrandsLoading] = useState(true);

  const reloadBrands = useCallback(async () => {
    setBrandsLoading(true);
    try {
      const { brands: list } = await api.brands();
      setBrands(list);
      setSlug((current) => {
        if (current && list.some((b) => b.slug === current)) return current;
        const last = readLastBrand();
        return list.find((b) => b.slug === last)?.slug ?? list[0]?.slug ?? null;
      });
    } catch {
      setBrands([]);
    } finally {
      setBrandsLoading(false);
    }
  }, []);

  useEffect(() => {
    void reloadBrands();
  }, []);

  // 記住上次看的品牌，下次登入或從管理頁回來時接著看
  useEffect(() => {
    if (!slug || !brands.some((b) => b.slug === slug)) return;
    try { window.localStorage.setItem(LAST_BRAND_KEY, slug); } catch { /* 無痕模式可能不能存 */ }
  }, [slug, brands]);

  const value = useMemo<BrandContextValue>(() => {
    const brandBySlugFn = (s: string) => brands.find((b) => b.slug === s);
    const brandByIdFn = (id: string) => brands.find((b) => b.id === id);
    const currentBrand = slug ? brandBySlugFn(slug) ?? null : null;
    return {
      currentBrand,
      setBrandBySlug: setSlug,
      brands,
      brandsLoading,
      reloadBrands,
      brandBySlug: brandBySlugFn,
      brandById: brandByIdFn,
    };
  }, [slug, brands, brandsLoading]);

  return <BrandContext.Provider value={value}>{children}</BrandContext.Provider>;
}

export function useBrand(): BrandContextValue {
  const ctx = useContext(BrandContext);
  if (!ctx) throw new Error('useBrand must be used within BrandProvider');
  return ctx;
}
