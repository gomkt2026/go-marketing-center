import { useEffect, useState, type CSSProperties } from 'react';
import { useParams, Navigate, Link, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { SocialAccount, SocialAccountStatus } from '@/types';
import { ThreadsAccountsPanel } from './ThreadsAccountsPanel';
import { MetaPagesCard } from './MetaPagesCard';

const PLATFORMS: { id: 'facebook' | 'instagram'; label: string; hint: string }[] = [
  { id: 'facebook', label: 'Facebook 粉絲專頁', hint: '必須存粉絲專頁權杖(Page Access Token),不要存個人 User Token。新版粉專體驗用 User Token 回收成效會出現 OAuth 190 / 2069032。自動發文需粉專發文權限;成效回收另需 pages_read_engagement、pages_read_user_content' },
  { id: 'instagram', label: 'Instagram 商業帳號', hint: '需要 IG 商業帳號 ID(與 FB 粉專綁定)與相同的 Page Token。成效回收另需 instagram_manage_insights，否則曝光會是 0' },
];

const statusTone: Record<SocialAccountStatus, BadgeTone> = {
  disconnected: 'default', manual: 'accent', connected: 'primary', error: 'danger',
};
const statusLabel: Record<SocialAccountStatus, string> = {
  disconnected: '未設定', manual: '手動發布模式', connected: 'API 已連線', error: '連線異常',
};

function tokenExpiryLabel(expiresAt?: string | null, platform?: string, status?: SocialAccountStatus): string {
  if (platform === 'threads') {
    if (!expiresAt) return '⏳ Token 效期確認中(24 小時內系統會自動確認並續期)';
    const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
    if (days < 0) return `⚠️ Token 已過期(${expiresAt.slice(0, 10)}),請重新產生長效 token`;
    if (days <= 10) return `⚠️ Token 將於 ${days} 天內到期(${expiresAt.slice(0, 10)}),系統會自動續期`;
    return `✅ Token 效期至 ${expiresAt.slice(0, 10)}(自動續期中,剩 ${days} 天)`;
  }
  if (!expiresAt) {
    if (status === 'connected') return '✅ 粉專權杖不過期（System User / 已延長的 Page Token）';
    return '';
  }
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms < 0) return `⚠️ 資料庫這把權杖已於 ${expiresAt.slice(0, 16).replace('T', ' ')} 到期。Explorer 裡延伸過的是另一把，請重新貼上並儲存`;
  if (ms < 48 * 3600 * 1000) {
    const hours = Math.max(1, Math.round(ms / 3600000));
    return `⚠️ 短效權杖，約 ${hours} 小時後到期。請延伸後把新字串貼回本頁，不要只用 Explorer 測通`;
  }
  const days = Math.ceil(ms / 86400000);
  return `✅ Token 效期至 ${expiresAt.slice(0, 10)}（剩 ${days} 天；粉專權杖不會像 Threads 自動續期）`;
}
function tokenExpiryTone(expiresAt?: string | null): string {
  if (!expiresAt) return 'var(--color-text-muted)';
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
  return days <= 10 ? 'var(--color-danger, #d33)' : 'var(--color-text-muted)';
}

interface FormState {
  accountName: string;
  externalId: string;
  accessToken: string;
  autoPublish: boolean;
  autoReply: boolean;
  replyDailyCap: number;
  replyHourlyCap: number;
}

function ThreadsSimpleCard({ slug, accounts, oauthAvailable }: {
  slug: string;
  accounts: SocialAccount[];
  oauthAvailable?: boolean;
}) {
  const usable = accounts.filter((account) => account.hasToken);
  const primary = usable.find((account) => account.isPrimary) ?? usable[0];
  const broken = primary?.status === 'error';
  const name = primary?.accountName?.replace(/^@/, '');
  const locked = oauthAvailable === false;
  const label = broken ? '需要再登入' : name ? '已接上' : '還沒接上';
  const tone: BadgeTone = broken ? 'danger' : name ? 'primary' : 'default';

  return (
    <Card style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ fontSize: 16 }}>Threads</strong>
            <Badge tone={tone}>{label}</Badge>
          </div>
          {name && !broken && <p style={{ fontSize: 14, margin: 0 }}>目前用 @{name} 發文。</p>}
          {!name && !broken && <p style={{ fontSize: 14, margin: 0 }}>用這個品牌的 Threads 帳號登入一次即可。</p>}
          {broken && (
            <p style={{ fontSize: 14, margin: 0, color: 'var(--color-danger, #b42318)' }}>
              登入過期了，發文已先停下來。請再登入一次。
            </p>
          )}
          {locked && (
            <p style={{ fontSize: 13, color: 'var(--color-danger, #b42318)', marginTop: 8 }}>
              連線功能還沒開通，請聯絡負責系統的人。
            </p>
          )}
        </div>
        {!locked && (
          <Button variant={broken || !name ? 'primary' : 'secondary'} onClick={() => { window.location.href = api.threadsOAuthStartUrl(slug, broken); }}>
            {broken ? '再登入一次' : name ? '換成別的帳號' : '用 Threads 登入'}
          </Button>
        )}
      </div>
    </Card>
  );
}

function TokenHowTo() {
  const [open, setOpen] = useState(false);
  const linkStyle: CSSProperties = { color: 'var(--color-primary)', wordBreak: 'break-all' };
  const listStyle: CSSProperties = { fontSize: 13, lineHeight: 1.85, paddingLeft: 18, margin: '8px 0 0' };

  return (
    <Card style={{ marginTop: 14 }}>
      <strong style={{ fontSize: 14 }}>進階：手動貼上權杖</strong>
      <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', marginTop: 6 }}>
        一般用上方「用 Facebook 連線」。只有授權視窗不能用時，才到 Graph API 探索工具產生粉專權杖，Facebook 與 Instagram 貼同一把。
      </p>
      <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
        <Button variant={open ? 'primary' : 'secondary'} onClick={() => setOpen((v) => !v)}>
          手動步驟
        </Button>
        <a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noreferrer">
          <Button variant="ghost">開啟 Graph API 探索工具</Button>
        </a>
      </div>
      {open && (
        <ol style={listStyle}>
          <li>
            打開{' '}
            <a href="https://developers.facebook.com/tools/explorer/" target="_blank" rel="noreferrer" style={linkStyle}>
              developers.facebook.com/tools/explorer
            </a>
            ，右上角選 GO 行銷中心這支 Meta App，不要選舊的品牌專用 App。
          </li>
          <li>
            「用戶或粉絲專頁」選取得粉絲專頁存取權杖，勾這一個品牌的粉專。權限至少：
            <code> pages_show_list</code>、<code>pages_manage_posts</code>、<code>instagram_basic</code>、
            <code>instagram_content_publish</code>。要回收成效再加 <code>pages_read_engagement</code>、
            <code>instagram_manage_insights</code>。
          </li>
          <li>按「產生存取權杖」，複製 Page Token。要長效就到存取權杖偵錯工具按「延伸存取權杖」，再複製延伸後的那一把。</li>
          <li>回到本頁進階區，Facebook 與 Instagram 都按編輯，貼同一把，儲存後按測試連線。</li>
          <li>Threads 請用上方「連線 Threads 帳號」，不要把粉專權杖貼進 Threads。</li>
        </ol>
      )}
    </Card>
  );
}

export function SocialAccounts() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({ accountName: '', externalId: '', accessToken: '', autoPublish: false, autoReply: false, replyDailyCap: 12, replyHourlyCap: 5 });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [askToChoose, setAskToChoose] = useState(false);

  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    setMessage(null);
    setAskToChoose(false);
  }, [slug]);

  const { data, loading, error, reload } = useAsyncData(
    () => slug ? api.socialAccounts(slug) : Promise.reject(new Error('no slug')),
    [slug],
  );

  useEffect(() => {
    const threads = searchParams.get('threads_oauth');
    const meta = searchParams.get('meta_oauth');
    if (!threads && !meta) return;
    const detail = searchParams.get('message');
    if (threads === 'ok') {
      const account = searchParams.get('account');
      const missing = searchParams.get('missing');
      const connected = account ? `已接上 Threads（@${account}）。` : '已接上 Threads。';
      setMessage(missing ? `${connected}還缺這些權限：${missing}` : connected);
    } else if (threads) {
      setMessage(detail ? `這次沒有接上 Threads：${detail}` : '這次沒有接上 Threads，請再登入一次。');
    } else if (meta === 'pick') {
      setAskToChoose(true);
      setMessage('臉書已登入。請在下面選一個粉專。');
    } else if (meta) {
      setMessage(detail ? `這次沒有連上臉書：${detail}` : '這次沒有連上臉書，請再登入一次。');
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (loading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? '載入失敗'} onRetry={reload} />;

  const accountByPlatform = new Map<string, SocialAccount>(
    data.accounts.filter((a) => a.platform !== 'threads').map((a) => [a.platform, a]),
  );
  const threadsAccounts = data.accounts.filter((a) => a.platform === 'threads');

  function startEdit(platform: string) {
    const acc = accountByPlatform.get(platform);
    setForm({
      accountName: acc?.accountName ?? '',
      externalId: acc?.externalId ?? '',
      accessToken: '',
      autoPublish: acc?.autoPublish ?? false,
      autoReply: acc?.autoReply ?? false,
      replyDailyCap: acc?.replyDailyCap ?? 12,
      replyHourlyCap: acc?.replyHourlyCap ?? 5,
    });
    setEditing(platform);
    setMessage(null);
  }

  async function save(platform: string) {
    if (!slug) return;
    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.saveSocialAccount(slug, {
        platform,
        accountName: form.accountName || undefined,
        externalId: form.externalId || undefined,
        accessToken: form.accessToken || undefined,
        autoPublish: form.autoPublish,
        autoReply: form.autoReply,
        replyDailyCap: form.replyDailyCap,
        replyHourlyCap: form.replyHourlyCap,
      });
      setEditing(null);
      setMessage(form.accessToken && saved.account.notes ? saved.account.notes : '已儲存設定');
      reload();
    } catch (e) {
      setMessage(`儲存失敗:${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setBusy(false);
    }
  }

  async function test(platform: string) {
    if (!slug) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.testSocialAccount(slug, platform);
      setMessage(res.detail);
      reload();
    } catch (e) {
      setMessage(`測試失敗:${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setBusy(false);
    }
  }

  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '8px 10px', borderRadius: 8, fontSize: 13,
    border: '1px solid var(--color-border)', background: 'var(--color-bg)',
  };

  return (
    <div>
      <PageHeader
        title={`${brand.name} 的發文帳號`}
        subtitle="接上之後，排程到了時間就會發出去。每張卡只做一件事。"
      />

      {message && (
        <Card style={{ marginBottom: 12, borderLeft: '4px solid var(--color-primary)' }}>
          <p style={{ fontSize: 14 }}>{message}</p>
        </Card>
      )}

      <ThreadsSimpleCard
        slug={brand.slug}
        accounts={threadsAccounts}
        oauthAvailable={data.threads?.oauthAvailable}
      />

      <MetaPagesCard
        slug={brand.slug}
        brandName={brand.name}
        facebook={accountByPlatform.get('facebook')}
        instagram={accountByPlatform.get('instagram')}
        askToChoose={askToChoose}
        notify={setMessage}
        onChanged={reload}
      />

      <details style={{ marginTop: 18 }}>
        <summary style={{ cursor: 'pointer', fontSize: 13, color: 'var(--color-text-muted)' }}>進階設定（一般不用開）</summary>
        <Card style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>
              這裡是給負責系統的人看的：帳號細節、權限與手動貼上。
            </p>
            <Link to="/settings/meta-threads">
              <Button variant="ghost">Threads 申請手冊</Button>
            </Link>
          </div>
        </Card>
        <div style={{ marginTop: 12 }}>
          <ThreadsAccountsPanel
            slug={brand.slug}
            accounts={threadsAccounts}
            meta={data.threads}
            notify={setMessage}
            reload={reload}
          />
        </div>
        <div style={{ display: 'grid', gap: 14, marginTop: 12 }}>
        {PLATFORMS.map((p) => {
          const acc = accountByPlatform.get(p.id);
          const status = acc?.status ?? 'disconnected';
          const isEditing = editing === p.id;
          return (
            <Card key={p.id}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
                    <strong style={{ fontSize: 15 }}>{p.label}</strong>
                    <Badge tone={statusTone[status]}>{statusLabel[status]}</Badge>
                  </div>
                  <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>{p.hint}</p>
                  {acc && !isEditing && (
                    <div style={{ fontSize: 13, marginTop: 10, display: 'grid', gap: 4 }}>
                      {acc.accountName && <div>帳號名稱:{acc.accountName}</div>}
                      {acc.externalId && <div>平台 ID:{acc.externalId}</div>}
                      {acc.hasToken && <div>Token:{acc.tokenMasked}</div>}
                      {acc.hasToken && tokenExpiryLabel(acc.tokenExpiresAt, p.id, status) && (
                        <div style={{ color: tokenExpiryTone(acc.tokenExpiresAt) }}>
                          {tokenExpiryLabel(acc.tokenExpiresAt, p.id, status)}
                        </div>
                      )}
                      {acc.autoPublish && <div>排程自動發布:已開啟</div>}
                      {acc.notes && (
                        <div style={{ color: status === 'error' ? 'var(--color-danger, #b42318)' : 'var(--color-text-muted)', fontSize: 12 }}>
                          {acc.notes}
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {!isEditing && (
                  <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                    {acc?.hasToken && (
                      <Button variant="secondary" disabled={busy} onClick={() => void test(p.id)}>測試連線</Button>
                    )}
                    <Button variant="ghost" onClick={() => startEdit(p.id)}>{acc ? '編輯' : '設定'}</Button>
                  </div>
                )}
              </div>

              {isEditing && (
                <div style={{ marginTop: 14, display: 'grid', gap: 10, maxWidth: 520 }}>
                  <label style={{ fontSize: 12.5 }}>
                    帳號名稱(粉專 / 帳號顯示名稱)
                    <input
                      style={inputStyle}
                      value={form.accountName}
                      onChange={(e) => setForm((f) => ({ ...f, accountName: e.target.value }))}
                      placeholder={`例如:${brand.name} 官方`}
                    />
                  </label>
                  <label style={{ fontSize: 12.5 }}>
                    平台 ID({p.id === 'facebook' ? 'Page ID' : 'IG 商業帳號 ID'},選填)
                    <input
                      style={inputStyle}
                      value={form.externalId}
                      onChange={(e) => setForm((f) => ({ ...f, externalId: e.target.value }))}
                    />
                  </label>
                  <label style={{ fontSize: 12.5 }}>
                    Access Token(選填;留空表示不變更)
                    <input
                      style={inputStyle}
                      type="password"
                      value={form.accessToken}
                      onChange={(e) => setForm((f) => ({ ...f, accessToken: e.target.value }))}
                      placeholder="貼上 token 後會加密儲存"
                    />
                  </label>
                  <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={form.autoPublish}
                      onChange={(e) => setForm((f) => ({ ...f, autoPublish: e.target.checked }))}
                    />
                    排程自動發布(每日早晚主題圖文生成後直接透過 API 發布,不經人工審核;需已填入平台 ID 與有效 token{p.id === 'instagram' ? ';IG 必須有配圖,無圖時會留待人工審核' : ''})
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <Button variant="primary" disabled={busy} onClick={() => void save(p.id)}>{busy ? '儲存中...' : '儲存'}</Button>
                    <Button variant="ghost" onClick={() => setEditing(null)}>取消</Button>
                  </div>
                </div>
              )}
            </Card>
          );
        })}
        </div>
      <TokenHowTo />
      </details>

      <Card style={{ marginTop: 16, background: 'var(--color-bg-soft)' }}>
        <strong style={{ fontSize: 14 }}>還沒接上時，可以先自己貼</strong>
        <ol style={{ fontSize: 13, color: 'var(--color-text-muted)', lineHeight: 1.9, paddingLeft: 18, marginTop: 6 }}>
          <li>在「內容中心」把貼文標成可以發</li>
          <li>複製文案、下載圖片，貼到臉書、IG 或 Threads</li>
          <li>回到內容中心按「標記已發布」</li>
        </ol>
      </Card>
    </div>
  );
}
