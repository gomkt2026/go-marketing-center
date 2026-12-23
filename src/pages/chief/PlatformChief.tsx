import { useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { chiefApi } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { ChartCard, PlatformBarChart } from '@/components/charts/KpiCharts';

export function PlatformChief() {
  const query = useAsyncData(() => chiefApi.platform(), []);
  const [busy, setBusy] = useState(false);
  if (query.error && !query.data) return <ErrorState message={query.error} onRetry={query.reload} />;
  if (!query.data) return <LoadingState label="載入平台 Chief…" />;

  const chart = query.data.organizations.map((org) => ({
    platform: org.organization.name,
    impressions: org.brands.reduce((n, item) => n + Number(item.metrics.impressions28 ?? 0), 0),
    comments: org.brands.reduce((n, item) => n + Number(item.metrics.comments28 ?? 0), 0),
    likes: org.brands.reduce((n, item) => n + Number(item.metrics.published28 ?? 0), 0),
  }));
  const advice = (query.data.latest?.advice ?? query.data.advice ?? []) as Array<{ title: string; detail: string; evidence: string }>;

  return (
    <div>
      <PageHeader
        title="平台 Chief"
        subtitle="比較各組織。數字由資料庫計算，資料不足時不下結論。建議只供參考，不會自動發文。"
        actions={(
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await chiefApi.buildPlatform();
                query.reload();
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? '計算中…' : '重新產生建議'}
          </Button>
        )}
      />
      <Card style={{ marginBottom: 16 }}>
        <ChartCard title="各組織近 28 天曝光">
          <PlatformBarChart data={chart} />
        </ChartCard>
      </Card>
      {query.data.gaps.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <strong>資料缺口</strong>
          {query.data.gaps.map((gap) => <p key={gap} style={{ fontSize: 13 }}>{gap}</p>)}
        </Card>
      )}
      <Card>
        <strong>建議</strong>
        {advice.length === 0 && <p style={{ fontSize: 13 }}>還沒有建議。按「重新產生建議」。</p>}
        {advice.map((item) => (
          <div key={item.title} style={{ borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
            <div style={{ fontWeight: 700 }}>{item.title}</div>
            <div style={{ fontSize: 13 }}>{item.detail}</div>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>證據：{item.evidence}</div>
          </div>
        ))}
      </Card>
    </div>
  );
}
