import { useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { chiefApi, orgApi } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { ChartCard, CompareBarChart } from '@/components/charts/KpiCharts';

export function OrgChief() {
  const orgsQuery = useAsyncData(() => orgApi.list(), []);
  const [orgId, setOrgId] = useState('');
  const selected = orgId || orgsQuery.data?.organizations[0]?.id || '';
  const query = useAsyncData(
    () => selected ? chiefApi.org(selected) : Promise.resolve(null),
    [selected],
  );
  const [busy, setBusy] = useState(false);

  if (orgsQuery.error && !orgsQuery.data) return <ErrorState message={orgsQuery.error} onRetry={orgsQuery.reload} />;
  if (!orgsQuery.data) return <LoadingState label="載入組織…" />;

  const orgs = orgsQuery.data.organizations;
  const data = query.data;
  const chart = (data?.brands ?? [])
    .filter((item) => item.metrics.impressions28 != null)
    .map((item) => ({
      name: item.brand.name,
      impressions: item.metrics.impressions28 ?? 0,
      comments: item.metrics.comments28 ?? 0,
      published: item.metrics.published28 ?? 0,
    }));
  const missing = (data?.brands ?? []).filter((item) => item.metrics.impressions28 == null);

  return (
    <div>
      <PageHeader
        title="組織 Chief"
        subtitle="只比較這個組織旗下品牌。數字由資料庫計算，資料不足時不下結論。"
        actions={(
          <Button
            disabled={!selected || busy}
            onClick={async () => {
              if (!selected) return;
              setBusy(true);
              try {
                await chiefApi.buildOrg(selected);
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
        <label style={{ fontSize: 13 }}>
          組織
          <select value={selected} onChange={(e) => setOrgId(e.target.value)} style={{ marginLeft: 8, padding: 8 }}>
            {orgs.map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>
        </label>
      </Card>
      {query.error && <ErrorState message={query.error} onRetry={query.reload} />}
      {data && (
        <>
          <Card style={{ marginBottom: 16 }}>
            {chart.length ? (
              <ChartCard title="旗下品牌近 28 天曝光">
                <CompareBarChart data={chart} />
              </ChartCard>
            ) : (
              <p style={{ fontSize: 13, margin: 0 }}>資料不足，先不比較曝光。</p>
            )}
            {missing.length > 0 && (
              <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '12px 0 0' }}>
                資料不足：{missing.map((item) => item.brand.name).join('、')}
              </p>
            )}
          </Card>
          {data.gaps.length > 0 && (
            <Card style={{ marginBottom: 16 }}>
              <strong>資料缺口</strong>
              {data.gaps.map((gap) => <p key={gap} style={{ fontSize: 13 }}>{gap}</p>)}
            </Card>
          )}
          <Card>
            <strong>建議</strong>
            {((data.latest?.advice ?? data.advice ?? []) as Array<{ title: string; detail: string; evidence: string }>).map((item) => (
              <div key={item.title} style={{ borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
                <div style={{ fontWeight: 700 }}>{item.title}</div>
                <div style={{ fontSize: 13 }}>{item.detail}</div>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>證據：{item.evidence}</div>
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}
