import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api, ApiError } from '@/lib/api';
import { useAsyncData, LoadingState } from '@/hooks/useAsyncData';

export function ThreadsPostingRulesCard({ slug }: { slug: string }) {
  const { data, loading, error, reload } = useAsyncData(() => api.threadsDesk(slug), [slug]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function toggleAutoPublish() {
    if (!data) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.actThreadsDesk(slug, { action: 'set_auto_publish', autoPublish: !data.autoPublish });
      setNotice(res.detail ?? (data.autoPublish ? '已關閉到期安全網' : '已開啟到期安全網'));
      reload();
    } catch (e) {
      setNotice(e instanceof ApiError || e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <Card><LoadingState label="載入 Threads 發文規則…" /></Card>;
  if (error && !data) return <Card><p style={{ color: '#B85454', margin: 0 }}>{error}</p></Card>;
  if (!data) return null;

  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>Threads 發文規則</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        到期安全網打開後，沒人批准到點仍會發。日常批准請到
        {' '}
        <Link to={slug === 'homigo' ? `/${slug}/workspace` : `/${slug}/contents?queue=threads`}>{slug === 'homigo' ? '總覽待確認' : '工作台'}</Link>
        。每檔主題在
        {' '}
        <Link to={`/${slug}/posting-times`}>發文時段</Link>
        。
      </p>
      <div>
        <Button
          variant={data.autoPublish ? 'primary' : 'secondary'}
          disabled={busy || !data.hasThreadsAccount}
          onClick={() => void toggleAutoPublish()}
        >
          {busy ? '儲存中…' : data.autoPublish ? '到期安全網：開' : '到期安全網：關'}
        </Button>
      </div>
      {notice && <p style={{ fontSize: 13, margin: 0 }}>{notice}</p>}
    </Card>
  );
}
