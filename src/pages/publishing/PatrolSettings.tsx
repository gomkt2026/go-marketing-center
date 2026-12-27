import { Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { useBrand } from '@/context/BrandContext';
import { brandSettingsApi } from '@/lib/api';
import { useAsyncData, LoadingState } from '@/hooks/useAsyncData';
import { PatrolSettingsCard } from '@/pages/brand/PatrolSettingsCard';

export function PatrolSettings() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const settings = useAsyncData(() => (slug ? brandSettingsApi.get(slug) : Promise.reject(new Error('no slug'))), [slug]);

  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  if (settings.loading) return <LoadingState />;

  return (
    <div>
      <PageHeader title="海巡設定" subtitle="什麼時候去 Threads 找公開貼文、找哪些關鍵字、一天最多回幾則。" />
      <PatrolSettingsCard
        key={slug}
        slug={slug}
        brandName={brand.name}
        executorLabel={(settings.data?.executorAgent ?? 'grokbot') === 'muse' ? 'Muse' : 'Grokbot'}
      />
    </div>
  );
}
