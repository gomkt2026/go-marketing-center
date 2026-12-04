import { useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';

export function MetaConnect() {
  const { token = '' } = useParams();
  const [searchParams] = useSearchParams();
  const connectionId = searchParams.get('connection');
  const oauthError = searchParams.get('meta_oauth') === 'error' ? searchParams.get('message') : null;
  const [message, setMessage] = useState<string | null>(oauthError);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const { data, loading, error, reload } = useAsyncData(
    () => api.metaInviteInfo(token, connectionId),
    [token, connectionId],
  );

  async function assign(pageId: string) {
    if (!connectionId) return;
    setBusy(true);
    try {
      const saved = await api.assignMetaInvite(token, pageId, connectionId);
      setDone(true);
      setMessage(saved.pageName
        ? `已連上「${saved.pageName}」${saved.igUsername ? ` 與 Instagram @${saved.igUsername}` : ''}`
        : '已連上粉專');
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '連線失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--color-bg-soft, #f6f7f4)' }}>
      <Card style={{ width: 'min(560px, 100%)' }}>
        <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>GO 行銷中心</div>
        <h1 style={{ fontSize: 22, margin: '6px 0 8px' }}>連接 Facebook 粉專</h1>
        {loading && <LoadingState />}
        {!loading && error && <ErrorState message={error} onRetry={reload} />}
        {data && (
          <>
            <p style={{ fontSize: 14, lineHeight: 1.7 }}>
              把粉專交給 <strong>{data.brandName}</strong> 發文。你會在 Facebook 勾選要交出的粉專，這裡看不到權杖。
            </p>
            {data.blockReason && !done && (
              <p style={{ fontSize: 13, color: 'var(--color-danger, #b42318)' }}>{data.blockReason}</p>
            )}
            {message && <p style={{ fontSize: 13, marginTop: 8 }}>{message}</p>}
            {!data.blockReason && !done && !connectionId && (
              <div style={{ marginTop: 16 }}>
                <Button
                  variant="primary"
                  disabled={!data.oauthAvailable}
                  onClick={() => { window.location.href = `/api/meta-connect/${encodeURIComponent(token)}/start`; }}
                >
                  用 Facebook 連線
                </Button>
              </div>
            )}
            {!data.blockReason && !done && data.pages && (
              <div style={{ marginTop: 16, display: 'grid', gap: 8 }}>
                {data.pages.length === 0 && <p style={{ fontSize: 13 }}>這次授權沒有看到粉專。請回到 Facebook 重新勾選。</p>}
                {data.pages.map((page) => {
                  const taken = !!page.assignedBrandSlug && page.assignedBrandSlug !== data.brandSlug;
                  return (
                    <div key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                      <div style={{ fontSize: 14 }}>
                        <div>{page.pageName || page.pageId}</div>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {page.igUsername ? `Instagram @${page.igUsername}` : '沒有綁定 Instagram'}
                          {taken ? ` · 已連到${page.assignedBrandName}` : ''}
                        </div>
                      </div>
                      <Button variant="secondary" disabled={busy || taken || page.pageStatus !== 'connected'} onClick={() => void assign(page.id)}>
                        交給{data.brandName}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
