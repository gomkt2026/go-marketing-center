import { Navigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { LoadingState } from '@/hooks/useAsyncData';

/** 總管理員進各組織總覽；其他人進上次看的品牌總覽。 */
export function HomeRedirect() {
  const { user } = useAuth();
  const { currentBrand, brandsLoading } = useBrand();
  if (brandsLoading) return <LoadingState />;
  if (user?.role === 'super_admin') return <Navigate to="/overview" replace />;
  const slug = currentBrand?.slug ?? user?.brandSlugs?.[0];
  if (slug) return <Navigate to={`/${slug}/workspace`} replace />;
  return <Navigate to="/settings" replace />;
}
