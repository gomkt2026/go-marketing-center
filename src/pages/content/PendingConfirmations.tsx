import { useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { ApiError, pendingApi, type PendingConfirmation } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';

const KIND_LABEL: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };

export function pendingKindLabel(item: Pick<PendingConfirmation, 'kind' | 'platform'>): string {
  if (item.kind === 'seo_article') return '官網文章';
  return item.platform ? KIND_LABEL[item.platform] ?? item.platform : '貼文';
}

export function HomigoReview() {
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = brandBySlug('homigo');
  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  return <PendingConfirmations slug={brand.slug} brandName={brand.name} />;
}

/** 執行端（Muse／Grokbot）送來、等人確認的稿。 */
function PendingConfirmations({ slug, brandName }: { slug: string; brandName: string }) {
  const { user } = useAuth();
  const canReview = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const { data, loading, error, reload } = useAsyncData(() => pendingApi.list(slug), [slug]);
  const [busy, setBusy] = useState<string | null>(null);
  const [revising, setRevising] = useState<{ id: string; comment: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(id: string, fn: () => Promise<unknown>, done: string) {
    setBusy(id);
    setNotice(null);
    try {
      await fn();
      setNotice(done);
      setRevising(null);
      reload();
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '操作失敗，請再試一次');
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <LoadingState />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  const items = data?.items ?? [];

  return (
    <div>
      <PageHeader
        title={`${brandName} 待審`}
        subtitle="核准後才會排程發布。留言回覆在「留言與互動」審。"
        actions={<Link to={`/${slug}/thread-replies`} style={{ fontSize: 14 }}>去審留言回覆</Link>}
      />
      {notice && <p role="status" style={{ fontSize: 14, marginBottom: 12 }}>{notice}</p>}

      {items.length === 0 && (
        <Card><p style={{ fontSize: 14 }}>目前沒有待審的稿。有新稿送來時會出現在這裡。</p></Card>
      )}
      <div style={{ display: 'grid', gap: 12 }}>
        {items.map((item) => (
          <Card key={item.id} style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Badge>{pendingKindLabel(item)}</Badge>
              {item.title && <strong style={{ fontSize: 15 }}>{item.title}</strong>}
              {item.scheduledAt && (
                <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                  預計 {new Date(item.scheduledAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}
                </span>
              )}
            </div>
            <p style={{ whiteSpace: 'pre-wrap', color: 'var(--color-text)', fontSize: 14, lineHeight: 1.7, overflowWrap: 'anywhere' }}>{item.body}</p>
            {(item.media ?? []).length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {item.media.map((m) => (m.kind === 'video'
                  ? <video key={m.url} src={m.url} controls preload="metadata" style={{ height: 180, borderRadius: 8 }} />
                  : <img key={m.url} src={m.url} alt="這篇的配圖" style={{ height: 180, borderRadius: 8 }} />))}
              </div>
            )}
            {canReview && (revising?.id === item.id ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  要修改的地方
                  <textarea
                    autoFocus
                    rows={3}
                    value={revising.comment}
                    onChange={(e) => setRevising({ id: item.id, comment: e.target.value })}
                    style={{ padding: 10, borderRadius: 8, border: '1px solid var(--color-border)', font: 'inherit', fontWeight: 400, resize: 'vertical' }}
                  />
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    disabled={busy !== null || !revising.comment.trim()}
                    onClick={() => void run(item.id, () => pendingApi.decide(slug, item.id, 'revise', revising.comment.trim()), '已退回修改')}
                  >
                    送出修改意見
                  </Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={() => setRevising(null)}>取消</Button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button disabled={busy !== null} onClick={() => void run(item.id, () => pendingApi.decide(slug, item.id, 'approve'), '已核准')}>
                  {busy === item.id ? '處理中…' : '核准'}
                </Button>
                <Button variant="secondary" disabled={busy !== null} onClick={() => setRevising({ id: item.id, comment: '' })}>要修改</Button>
                <Button
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    if (window.confirm('這篇不要了？')) void run(item.id, () => pendingApi.decide(slug, item.id, 'reject'), '已標記不要');
                  }}
                >
                  不要
                </Button>
              </div>
            ))}
          </Card>
        ))}
      </div>

      {canReview && (
        <details className="fold" style={{ marginTop: 16 }}>
          <summary>測試審核流程<span>建立一篇不會對外發文的測試稿</span></summary>
          <div className="fold-body">
            <div>
              <Button variant="secondary" disabled={busy !== null} onClick={() => void run('test', () => pendingApi.createTest(slug), '已建立測試稿')}>建立測試稿</Button>
            </div>
          </div>
        </details>
      )}
    </div>
  );
}
