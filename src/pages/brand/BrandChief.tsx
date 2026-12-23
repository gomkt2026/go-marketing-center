import { useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { chiefApi } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { useState } from 'react';

function Metric({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <Card>
      <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 8 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 800 }}>{value == null ? '資料不足' : value.toLocaleString()}</div>
    </Card>
  );
}

export function BrandChief() {
  const { brand: slug } = useParams();
  const { brandBySlug } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const query = useAsyncData(() => slug ? chiefApi.get(slug) : Promise.reject(new Error('no slug')), [slug]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  if (!brand) return <LoadingState />;
  if (query.error && !query.data) return <ErrorState message={query.error} onRetry={query.reload} />;
  if (!query.data) return <LoadingState label="載入 Chief…" />;

  const metrics = query.data.metrics;
  const latest = query.data.latest;
  const advice = (latest?.advice ?? query.data.advice ?? []) as Array<{ title: string; detail: string; evidence: string }>;
  const gaps = [...new Set([
    ...((query.data.gaps ?? []) as string[]),
    ...(((latest?.gaps ?? []) as string[])),
  ])].filter((gap) => !gap.includes('Search Console'));

  return (
    <div>
      <PageHeader
        title={`${brand.name} Chief`}
        subtitle="數字由資料庫計算。資料不足時不下結論。建議只供參考，不會自動改稿或發文。"
        actions={(
          <Button
            disabled={busy}
            onClick={async () => {
              if (!slug) return;
              setBusy(true);
              setNotice(null);
              try {
                await chiefApi.build(slug);
                query.reload();
              } catch (e) {
                setNotice(e instanceof Error ? e.message : '產生失敗');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '計算中…' : '重新產生建議'}
          </Button>
        )}
      />
      {notice && <p style={{ color: 'var(--color-danger)' }}>{notice}</p>}
      <div className="grid-4" style={{ marginBottom: 16 }}>
        <Metric label="近 28 天已發" value={metrics.published28} />
        <Metric label="近 28 天失敗" value={metrics.failed28} />
        <Metric label="近 28 天曝光" value={metrics.impressions28} />
        <Metric label="待確認" value={metrics.pendingConfirmations} />
      </div>
      {gaps.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <strong>資料缺口</strong>
          {gaps.map((gap) => <p key={gap} style={{ fontSize: 13, margin: '8px 0 0' }}>{gap}</p>)}
        </Card>
      )}
      <Card>
        <strong>建議</strong>
        {advice.length === 0 && <p style={{ fontSize: 13 }}>還沒有建議。按「重新產生建議」。</p>}
        {advice.map((item) => (
          <div key={item.title} style={{ borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
            <div style={{ fontWeight: 700 }}>{item.title}</div>
            <div style={{ fontSize: 13, marginTop: 4 }}>{item.detail}</div>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>證據：{item.evidence}</div>
          </div>
        ))}
      </Card>
    </div>
  );
}
