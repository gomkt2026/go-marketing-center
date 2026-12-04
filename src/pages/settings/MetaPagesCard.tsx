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
  askToChoose?: boolean;
  onChanged: () => void;
  notify: (message: string) => void;
}

function plainError(raw: string): string {
  if (/META_APP|THREADS_APP|token|Token|權杖|Graph|OAuth/i.test(raw)) {
    return '這次沒有連上。請再按一次；若還是不行，請聯絡負責系統的人。';
  }
  return raw;
}

function pageTitle(page: MetaPageChoice): string {
  return page.pageName || '未命名粉專';
}

export function MetaPagesCard({ slug, brandName, facebook, instagram, askToChoose, onChanged, notify }: Props) {
  const [busy, setBusy] = useState(false);
  const [showChoices, setShowChoices] = useState(false);
  const [invite, setInvite] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const { data, error, reload } = useAsyncData(() => api.metaPages(slug), [slug]);

  const broken = facebook?.status === 'error' || instagram?.status === 'error';
  const connected = !broken && [facebook, instagram].some((account) => account?.hasToken && account.status !== 'disconnected');
  const igLive = !!instagram?.hasToken && instagram.status !== 'error' && instagram.status !== 'disconnected';
  const igName = igLive
    ? (instagram?.accountName ? `@${instagram.accountName.replace(/^@/, '')}` : '已一併接上')
    : null;
  const reconnectId = data?.pages.find((page) => page.assignedBrandSlug === slug && page.connectionStatus === 'error')?.connectionId
    ?? data?.pages.find((page) => page.connectionStatus === 'error')?.connectionId
    ?? null;
  const pages = data?.pages ?? [];
  const mine = pages.filter((page) => page.assignedBrandSlug === slug);
  const choices = pages.filter((page) => page.assignedBrandSlug !== slug && page.connectionStatus === 'connected' && page.pageStatus === 'connected' && !page.assignedBrandSlug);
  const taken = pages.filter((page) => page.assignedBrandSlug && page.assignedBrandSlug !== slug);
  const choosing = askToChoose || showChoices || (!connected && choices.length > 0);
  const autoOn = !!(facebook?.autoPublish || instagram?.autoPublish);
  const locked = data?.oauthAvailable === false;

  function login(connectionId?: string | null) {
    window.location.href = api.metaOAuthStartUrl(slug, connectionId);
  }

  async function assign(page: MetaPageChoice) {
    setBusy(true);
    try {
      const saved = await api.assignMetaPage(slug, page.id);
      const ig = saved.igUsername ? `，IG 也一起接上了（@${saved.igUsername}）` : '。這個粉專沒有 IG，IG 不會自動發';
      notify(`已改用「${saved.pageName || pageTitle(page)}」發文${ig}`);
      setShowChoices(false);
      onChanged();
      reload();
    } catch (e) {
      notify(plainError(e instanceof Error ? e.message : '沒有選成功，請再試一次'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleAutoPublish(next: boolean) {
    setBusy(true);
    try {
      for (const acc of [facebook, instagram]) {
        if (!acc?.hasToken) continue;
        await api.saveSocialAccount(slug, { platform: acc.platform, autoPublish: next });
      }
      notify(next ? '到了排程時間會直接發出' : '已改成先不要自動發出');
      onChanged();
    } catch (e) {
      notify(plainError(e instanceof Error ? e.message : '沒有儲存成功'));
    } finally {
      setBusy(false);
    }
  }

  async function createInvite() {
    setBusy(true);
    try {
      const created = await api.createMetaInvite(slug);
      setInvite(created);
      const ok = await navigator.clipboard.writeText(created.url).then(() => true).catch(() => false);
      setCopied(ok);
      notify(ok ? '連結已複製，傳給客戶即可' : '連結已產生，請按「複製連結」');
    } catch (e) {
      notify(plainError(e instanceof Error ? e.message : '連結沒有產生，請再試一次'));
    } finally {
      setBusy(false);
    }
  }

  async function copyInvite() {
    if (!invite) return;
    await navigator.clipboard.writeText(invite.url).then(() => setCopied(true)).catch(() => notify('複製失敗，請自己選取連結'));
  }

  const statusLabel = broken ? '需要再登入' : connected ? '已接上' : '還沒接上';
  const statusTone = broken ? 'danger' : connected ? 'primary' : 'default';
  const until = invite
    ? new Date(invite.expiresAt).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false })
    : '';

  return (
    <Card>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: 16 }}>臉書與 IG</strong>
            <Badge tone={statusTone}>{statusLabel}</Badge>
          </div>
          {connected && (
            <div style={{ fontSize: 14, lineHeight: 1.7 }}>
              <div>臉書粉專：{facebook?.accountName || '已接上'}</div>
              <div>IG：{igName || '這個粉專沒有 IG'}</div>
            </div>
          )}
          {!connected && !broken && (
            <p style={{ fontSize: 14, lineHeight: 1.7, margin: 0 }}>
              登入臉書後，選這個品牌要發文的粉專。有綁 IG 的話會一起接上。
            </p>
          )}
          {broken && (
            <p style={{ fontSize: 14, lineHeight: 1.7, margin: 0, color: 'var(--color-danger, #b42318)' }}>
              登入過期了，發文已先停下來。請再登入一次，原本的粉專會恢復。
            </p>
          )}
        </div>
        {!locked && !choosing && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {broken ? (
              <Button variant="primary" disabled={busy} onClick={() => login(reconnectId)}>再登入一次</Button>
            ) : connected ? (
              <Button variant="secondary" disabled={busy} onClick={() => setShowChoices(true)}>換成別的粉專</Button>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => login()}>登入臉書</Button>
            )}
            <Button variant="ghost" disabled={busy} onClick={() => void createInvite()}>請客戶自己登入</Button>
          </div>
        )}
      </div>

      {locked && (
        <p style={{ fontSize: 13, color: 'var(--color-danger, #b42318)', marginTop: 12 }}>
          連線功能還沒開通，請聯絡負責系統的人。
        </p>
      )}
      {error && <p style={{ fontSize: 13, color: 'var(--color-danger, #b42318)', marginTop: 12 }}>{plainError(error)}</p>}

      {connected && (facebook?.hasToken || instagram?.hasToken) && !broken && (
        <label style={{ fontSize: 14, display: 'flex', alignItems: 'center', gap: 8, marginTop: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={autoOn} disabled={busy} onChange={(e) => void toggleAutoPublish(e.target.checked)} />
          到了排程時間就直接發出
        </label>
      )}

      {choosing && (
        <div style={{ marginTop: 16, display: 'grid', gap: 8 }}>
          <div style={{ fontSize: 14 }}>選一個粉專給{brandName}</div>
          {choices.length === 0 && mine.length === 0 && (
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>
              還沒有可以選的粉專。請先登入臉書，在跳出的視窗勾選粉專。
            </p>
          )}
          {choices.map((page) => (
            <div key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', padding: '10px 0', borderTop: '1px solid var(--color-border)' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 650 }}>{pageTitle(page)}</div>
                <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                  {page.igUsername ? `含 IG @${page.igUsername}` : '沒有 IG，只發臉書'}
                </div>
              </div>
              <Button variant="primary" disabled={busy} onClick={() => void assign(page)}>
                {choices.length === 1 ? '就用這個' : '用這個'}
              </Button>
            </div>
          ))}
          {mine.map((page) => (
            <div key={page.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', padding: '10px 0', borderTop: '1px solid var(--color-border)' }}>
              <div>
                <div style={{ fontSize: 15 }}>{pageTitle(page)}</div>
                <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>現在就是用這個</div>
              </div>
              <Badge tone="primary">使用中</Badge>
            </div>
          ))}
          {!locked && (
            <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
              <Button variant="secondary" disabled={busy} onClick={() => login(broken ? reconnectId : null)}>
                {pages.length ? '登入另一個臉書帳號' : '登入臉書'}
              </Button>
              {connected && <Button variant="ghost" disabled={busy} onClick={() => setShowChoices(false)}>先不用換</Button>}
            </div>
          )}
          {taken.length > 0 && (
            <details>
              <summary style={{ cursor: 'pointer', fontSize: 13, color: 'var(--color-text-muted)' }}>其他品牌已經在用的粉專</summary>
              <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 6, display: 'grid', gap: 4 }}>
                {taken.map((page) => (
                  <div key={page.id}>{pageTitle(page)} · {page.assignedBrandName}</div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {invite && (
        <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: 'var(--color-bg-soft)' }}>
          <div style={{ fontSize: 14, lineHeight: 1.7 }}>
            把連結傳給客戶。他登入自己的臉書、勾選粉專就好。{until} 前有效，用過就失效。
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={() => void copyInvite()}>{copied ? '已複製' : '複製連結'}</Button>
            <span style={{ fontSize: 12, color: 'var(--color-text-muted)', wordBreak: 'break-all' }}>{invite.url}</span>
          </div>
        </div>
      )}
    </Card>
  );
}
