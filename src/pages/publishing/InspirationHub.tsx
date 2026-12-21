import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { LoadingState } from '@/hooks/useAsyncData';

export function InspirationHub() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;

  return (
    <div>
      <PageHeader
        title={`${brand.name} 靈感`}
        subtitle="寫稿前先看時事與熱門。這裡只提供參考，審稿與海巡請回工作台。"
      />
      <div className="grid-2" style={{ gap: 14 }}>
        <Card style={{ display: 'grid', gap: 10 }}>
          <strong style={{ fontSize: 16 }}>時事產題</strong>
          <p style={{ fontSize: 13.5, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            看這個品牌相關的新聞、政策與時事，可一鍵生成貼文草稿，再回工作台審。
          </p>
          <Link to={`/${brand.slug}/market`}>
            <Button variant="secondary">看時事產題</Button>
          </Link>
        </Card>
        <Card style={{ display: 'grid', gap: 10 }}>
          <strong style={{ fontSize: 16 }}>即時熱門</strong>
          <p style={{ fontSize: 13.5, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            看近兩天判定跟這個品牌有關的熱門題，決定要不要跟。
          </p>
          <Link to={`/${brand.slug}/trending`}>
            <Button variant="secondary">看即時熱門</Button>
          </Link>
        </Card>
      </div>
    </div>
  );
}
