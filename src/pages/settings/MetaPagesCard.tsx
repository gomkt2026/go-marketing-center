import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api';
import { useAsyncData } from '@/hooks/useAsyncData';
import type { MetaPageChoice, SocialAccount } from '@/types';

interface Props {
  slug: string;
  brandName: string;
  facebook?: SocialAccount;
  instagram?: SocialAccount;
  onChanged: () => void;
  notify: (message: string) => void;
}

function channelStatus(facebook?: SocialAccount, instagram?: SocialAccount): { label: string; tone: 'primary' | 'danger' | 'default' | 'accent' } {
  const accounts = [facebook, instagram].filter(Boolean) as SocialAccount[];
  if (accounts.some((a) => a.status === 'error')) return { label: '需要重新連線', tone: 'danger' };
  if (facebook?.status === 'connected' || instagram?.status === 'connected') return { label: '已連線', tone: 'primary' };
  if (accounts.some((a) => a.hasToken)) return { label: '手動權杖', tone: 'accent' };
  return { label: '未連線', tone: 'default' };
}

export function MetaPagesCard({ slug, brandName, facebook, instagram, onChanged, notify }: Props) {
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<{ url: string; expiresAt: string } | null>(null);
  const { data, error, reload } = useAsyncData(() => api.metaPages(slug), [slug]);

  const status = channelStatus(facebook, instagram);
  const reconnectId = data?.pages.find((page) => page.connectionStatus === 'error')?.connectionId
    ?? (facebook?.status === 'error' || instagram?.status === 'error'
      ? data?.pages.find((page) => page.assignedBrandSlug === slug)?.connectionId
      : null);

  async function assign(page: MetaPageChoice) {
    setBusy(true);
    try {
      const saved = await api.assignMetaPage(slug, page.id);
      const ig = saved.igUsername ? `，Instagram @${saved.igUsername}` : '。這張粉專沒有綁定 Instagram';
      notify(`已連到${saved.pageName ? `「${saved.pageName}」` : '粉專'}${ig}`);
      onChanged();
      reload();
    } catch (e) {
      notify(e instanceof Error ? e.message : '指派失敗');
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoPublish(next: boolean) {
    setBusy(true);
    try {
      const targets = [facebook, instagram].filter((acc) => acc?.hasToken && acc.platform);
      for (const acc of targets) {
        if (!acc) continue;
        await api.saveSocialAccount(slug, { platform: acc.platform, autoPublish: next });
      }
      notify(next ? '已開啟排程自動發布' : '已關閉排程自動發布');
      onChanged();
    } catch (e) {
      notify(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  }

  async function createInvite() {
    setBusy(true);
    try {
      const created = await api.createMetaInvite(slug);
      setInvite(created);
      await navigator.clipboard.writeText(created.url).catch(() => undefined);
      notify('已產生 24 小時客戶連結，並複製到剪貼簿');
    } catch (e) {
      notify(e instanceof Error ? e.message : '無法產生連結');
    } finally {
      setBusy(false);
    }
  }

  const pages = data?.pages ?? [];
  const autoOn = !!(facebook?.autoPublish || instagram?.autoPublish);

  return (
    <Card>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
            <strong style={{ fontSize: 15 }}>Facebook／Instagram</strong>
            <Badge tone={status.tone}>{status.label}</Badge>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', lineHeight: 1.7 }}>
            用 Facebook 登入一次，勾選粉專。Instagram 商業帳號會跟著這張粉專一起連上，不用各貼一串權杖。
          </p>
          <div style={{ fontSize: 13, marginTop: 10, display: 'grid', gap: 4 }}>
            <div>粉專：{facebook?.accountName || facebook?.externalId || '尚未選擇'}</div>
            <div>Instagram：{instagram?.status === 'connected' ? (instagram.accountName ? `@${instagram.accountName}` : instagram.externalId) : '尚未綁定'}</div>
            {(facebook?.notes || instagram?.notes) && (
              <div style={{ color: status.tone === 'danger' ? 'var(--color-danger, #b42318)' : 'var(--color-text-muted)', fontSize: 12 }}>
                {facebook?.notes || instagram?.notes}
              </div>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {status.tone === 'danger' ? (
            <Button
              variant="primary"
              disabled={busy || data?.oauthAvailable === false}
              onClick={() => { window.location.href = api.metaOAuthStartUrl(slug, reconnectId); }}
            >
              重新連線
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || data?.oauthAvailable === false} onClick={() => { window.location.href = api.metaOAuthStartUrl(slug); }}>
              用 Facebook 連線
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={() => void createInvite()}>請客戶連線</Button>
        </div>
      </div>

      {error && (
        <p style={{ fontSize: 12.5, color: 'var(--color-danger, #b42318)', marginTop: 10 }}>{error}</p>
      )}
      {data?.oauthAvailable === false && (
        <p style={{ fontSize: 12.5, color: 'var(--color-danger, #b42318)', marginTop: 10 }}>
          尚未設定 META_APP_ID / META_APP_SECRET，授權視窗暫時不能用。
        </p>
      )}

      {(facebook?.hasToken || instagram?.hasToken) && (
        <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, cursor: 'pointer' }}>
          <input type="checkbox" checked={autoOn} disabled={busy} onChange={(e) => void toggleAutoPublish(e.target.checked)} />
          排程自動發布（Facebook 與 Instagram 一起套用）
        </label>
      )}

      {pages.length > 0 && (
        <div style={{ marginTop: 14, display: 'grid', gap: 8 }}>
          <div style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>
            已授權的粉專，選一張連到{brandName}
          </div>
          {pages.map((page) => {
            const mine = page.assignedBrandSlug === slug;
            const taken = !!page.assignedBrandSlug && !mine;
            const broken = page.connectionStatus === 'error' || page.pageStatus === 'missing';
            return (
              <div key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: 13 }}>
                  <div>{page.pageName || page.pageId}{page.facebookUserName ? ` · ${page.facebookUserName}` : ''}</div>
                  <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    {page.igUsername ? `Instagram @${page.igUsername}` : '沒有綁定 Instagram'}
                    {mine ? ' · 已連到這個品牌' : ''}
                    {taken ? ` · 已連到${page.assignedBrandName}` : ''}
                    {broken ? ' · 需要重新連線' : ''}
                  </div>
                </div>
                {mine ? (
                  <Badge tone="primary">使用中</Badge>
                ) : (
                  <Button variant="secondary" disabled={busy || taken || broken} onClick={() => void assign(page)}>
                    {taken ? '已被使用' : '連到這個品牌'}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {invite && (
        <div style={{ marginTop: 12, fontSize: 12.5, lineHeight: 1.7 }}>
          <div>客戶連結（{new Date(invite.expiresAt).toLocaleString('zh-TW', { hour12: false })} 前有效，用過即失效）</div>
          <div style={{ wordBreak: 'break-all' }}>{invite.url}</div>
        </div>
      )}
    </Card>
  );
}
