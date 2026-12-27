import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { LoadingState } from '@/hooks/useAsyncData';
import { VideoOutputsPanel } from '@/pages/shorts/VideoOutputsPanel';

/** 工班影片 › 剪輯與成品。只有匠管的 FixerCowork 有。 */
export function CrewVideos() {
  const { brand: slug = '' } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  if (!brandBySlug(slug)) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  if (slug !== 'fixercowork') return <Navigate to={`/${slug}/shorts`} replace />;
  return (
    <div className="stack">
      <PageHeader title="工班影片" subtitle="拍好的訪談在原檔那台電腦剪，成品傳到這裡。看過核准後，再發社群、放公開工班頁，或給工班下載。" />
      {user?.role === 'super_admin' && (
        <p style={{ fontSize: 14 }}>要約拍看 <Link to="/crew-video-requests">拍片需求</Link>，從影片來的客戶看 <Link to="/crew-leads">工班客源</Link>。</p>
      )}
      <VideoOutputsPanel slug={slug} crew />
    </div>
  );
}
