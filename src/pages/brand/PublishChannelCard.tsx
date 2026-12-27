import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ApiError, bufferApi, type BufferSettings, type PublishChannelSwitchPreview } from '@/lib/api';

export function PublishChannelCard({ slug, canManage, onSwitched }: { slug: string; canManage: boolean; onSwitched?: () => void }) {
  const [settings, setSettings] = useState<BufferSettings | null>(null);
  const [preview, setPreview] = useState<PublishChannelSwitchPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    const data = await bufferApi.get(slug);
    setSettings(data.settings);
    setPreview(data.switchPreview);
  };

  useEffect(() => { void load().catch(() => setSettings(null)); }, [slug]);

  const current = settings?.publishChannel === 'buffer' ? 'buffer' : 'go';

  const switchTo = async (next: 'go' | 'buffer') => {
    if (!canManage || next === current) return;
    const pending = current === 'go' ? preview?.unpublishedGoJobs ?? 0 : preview?.unpublishedBufferItems ?? 0;
    const label = next === 'buffer' ? 'Buffer 發文' : 'Go 直接發文（Meta／Threads）';
    const warn = pending
      ? `目前還有 ${pending} 篇尚未發出的排程。切換前必須先取消這些排程。`
      : '切換後，手動發布、審核後發布、排程與重試都會改走新方式。失敗時不會自動改走另一種方式。';
    if (!window.confirm(`確定改成「${label}」？\n${warn}`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = await bufferApi.switchChannel(slug, next);
      setSettings(data.settings);
      setPreview(data.switchPreview);
      onSwitched?.();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '切換失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ fontSize: 16, margin: 0 }}>更換發文方式</h2>
        <Badge tone={current === 'buffer' ? 'success' : 'default'}>
          {current === 'buffer' ? 'Buffer 發文' : 'Go 直接發文'}
        </Badge>
      </div>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        同一個品牌同一時間只用一種方式。可以先填 Buffer Key、綁定頻道，儲存本身不會切換。確認連線正常後再切換，按下之前都照原本的方式發文。
      </p>
      {preview && (
        <p style={{ fontSize: 13, margin: 0 }}>
          尚未發出：Go 直發 {preview.unpublishedGoJobs} 篇、Buffer {preview.unpublishedBufferItems} 篇
          {preview.publishingNow ? ` · 正在發送 ${preview.publishingNow} 篇` : ''}
        </p>
      )}
      {canManage && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant={current === 'go' ? 'primary' : 'secondary'} disabled={busy || current === 'go'} onClick={() => void switchTo('go')}>
            Go 直接發文（Meta／Threads）
          </Button>
          <Button variant={current === 'buffer' ? 'primary' : 'secondary'} disabled={busy || current === 'buffer'} onClick={() => void switchTo('buffer')}>
            Buffer 發文
          </Button>
        </div>
      )}
      {message && <p style={{ color: 'var(--color-danger-text)', fontSize: 13, margin: 0 }}>{message}</p>}
    </Card>
  );
}
