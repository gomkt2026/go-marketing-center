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
        <h1 style={{ fontSize: 22, margin: '6px 0 8px' }}>把粉專交給我們發文</h1>
        {loading && <LoadingState />}
        {!loading && error && <ErrorState message={error} onRetry={reload} />}
        {data && (
          <>
            <p style={{ fontSize: 14, lineHeight: 1.7 }}>
              請用你的臉書登入，勾選要交給 <strong>{data.brandName}</strong> 的粉專。登入後只要再按一次確認。
            </p>
            {!data.oauthAvailable && !data.blockReason && (
              <p style={{ fontSize: 13, color: 'var(--color-danger, #b42318)' }}>
                目前還沒開放，請把這個畫面轉給邀請你的人。
              </p>
            )}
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
                  用臉書登入
                </Button>
              </div>
            )}
            {!data.blockReason && !done && data.pages && (
              <div style={{ marginTop: 16, display: 'grid', gap: 8 }}>
                {data.pages.length === 0 && <p style={{ fontSize: 13 }}>沒有看到粉專。請再登入一次，並在臉書視窗勾選粉專。</p>}
                {data.pages.map((page) => {
                  const taken = !!page.assignedBrandSlug && page.assignedBrandSlug !== data.brandSlug;
                  return (
                    <div key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center' }}>
                      <div style={{ fontSize: 14 }}>
                        <div>{page.pageName || '未命名粉專'}</div>
                        <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                          {page.igUsername ? `含 IG @${page.igUsername}` : '沒有 IG，只發臉書'}
                          {taken ? ` · ${page.assignedBrandName} 已經在用` : ''}
                        </div>
                      </div>
                      {!taken && page.pageStatus === 'connected' ? (
                        <Button variant="primary" disabled={busy} onClick={() => void assign(page.id)}>
                          {(data.pages?.length ?? 0) === 1 ? '就用這個' : '用這個'}
                        </Button>
                      ) : (
                        <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{taken ? '已經在用' : '請再登入一次'}</span>
                      )}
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
