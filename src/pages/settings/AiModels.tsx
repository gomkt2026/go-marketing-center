import { useState } from 'react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { aiModelsApi } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';

const PURPOSE_LABEL: Record<string, string> = {
  social_copy: '社群文案（簡易版的行程製作也用這個）',
  social_image: '產圖',
  support: '客服回答',
  seo_article: '官網長文',
  seo_topic: '長文選題',
  market_filter: 'Homigo 時事篩選',
  chief: 'Chief 建議',
};

export function AiModels() {
  const query = useAsyncData(() => aiModelsApi.get(), []);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (query.error && !query.data) return <ErrorState message={query.error} onRetry={query.reload} />;
  if (!query.data) return <LoadingState label="載入模型設定…" />;

  return (
    <div>
      <PageHeader title="AI 模型" subtitle="每種用途可切換模型、測試連線或恢復預設。只限集團管理者。" />
      {notice && <p style={{ color: 'var(--color-text-muted)' }}>{notice}</p>}
      {query.data.settings.map((row) => (
        <Card key={row.purpose} style={{ marginBottom: 12 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>{PURPOSE_LABEL[row.purpose] ?? row.purpose}</div>
          <select
            value={row.model}
            disabled={busy === row.purpose}
            onChange={async (e) => {
              setBusy(row.purpose);
              try {
                await aiModelsApi.save(row.purpose, e.target.value);
                setNotice('已儲存模型');
                query.reload();
              } catch (err) {
                setNotice(err instanceof Error ? err.message : '儲存失敗');
              } finally {
                setBusy(null);
              }
            }}
            style={{ padding: '8px 10px', marginRight: 8 }}
          >
            {(row.purpose === 'social_image' ? query.data!.imageCatalog : query.data!.catalog).map((item) => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
          <Button
            variant="secondary"
            disabled={busy === row.purpose}
            onClick={async () => {
              setBusy(row.purpose);
              try {
                const result = await aiModelsApi.test(row.model);
                setNotice(result.detail);
              } finally {
                setBusy(null);
              }
            }}
          >
            測試連線
          </Button>
          <Button
            variant="secondary"
            disabled={busy === row.purpose}
            onClick={async () => {
              setBusy(row.purpose);
              try {
                await aiModelsApi.reset(row.purpose);
                setNotice('已恢復預設');
                query.reload();
              } finally {
                setBusy(null);
              }
            }}
          >
            恢復預設
          </Button>
        </Card>
      ))}
    </div>
  );
}
