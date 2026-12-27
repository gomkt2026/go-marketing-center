import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { api, ApiError, brandSettingsApi, type AutomationMode, type BrandSettings, type PublishConnection } from '@/lib/api';
import { CHANNEL_LABEL, CONNECTION_LABEL, channelName } from '@/lib/connection';
import { BufferSettingsCard } from '@/pages/brand/BufferSettingsCard';
import { ChannelSwitchGuide } from '@/pages/brand/ChannelSwitchGuide';

const MODE_OPTIONS: { id: AutomationMode; label: string; hint: string }[] = [
  { id: 'off', label: '關閉', hint: '不自動產文，也不自動發。' },
  { id: 'draft_only', label: '只產草稿', hint: '照時段產稿，等人確認後才出去。' },
  { id: 'auto', label: '全自動', hint: '目前不開放。貼文都要先審過才會發出。' },
];

const PLATFORMS = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'threads', label: 'Threads' },
] as const;

function when(value: string | null): string {
  if (!value) return '還沒檢查過';
  return new Date(value).toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** 只列目前發文方式的帳號，沒連的平台也會出現，才知道缺哪個。 */
function AccountList({ slug, connection, canManage, onChanged }: {
  slug: string;
  connection: PublishConnection;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const [testing, setTesting] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const isGo = connection.channel === 'go';

  async function test(platform: string, accountId: string) {
    setTesting(accountId);
    setMessage(null);
    try {
      const res = await api.testSocialAccount(slug, platform, accountId);
      setMessage(res.detail);
      await onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '測試失敗');
    } finally {
      setTesting(null);
    }
  }

  type Row = { id: string; label: string; account: PublishConnection['accounts'][number] | null };
  const rows = PLATFORMS.flatMap((p): Row[] => {
    const accounts = connection.accounts.filter((a) => a.platform === p.id);
    return accounts.length ? accounts.map((account) => ({ ...p, account })) : [{ ...p, account: null }];
  });

  return (
    <>
      <ul className="account-list">
        {rows.map(({ id, label, account }) => {
          const state = account?.state ?? 'not_set';
          const info = CONNECTION_LABEL[state];
          return (
            <li key={account?.id ?? id} className="account-row">
              <strong>{label}</strong>
              <span className="account-name">{account?.name ?? '沒有帳號'}</span>
              <Badge tone={info.tone}>{info.label}</Badge>
              <span className="account-checked">{account && state !== 'not_set' ? `檢查：${when(account.lastCheckedAt)}` : ''}</span>
              <span className="account-action">
                {isGo && canManage && (
                  account && (state === 'connected' || state === 'unchecked') ? (
                    <Button variant="secondary" disabled={testing !== null} onClick={() => void test(id, account.id)}>
                      {testing === account.id ? '測試中…' : '測試連線'}
                    </Button>
                  ) : (
                    <Link to={`/${slug}/social`}>{state === 'needs_reconnect' ? '重新連線' : '去連線'}</Link>
                  )
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {message && <p role="status" style={{ fontSize: 13 }}>{message}</p>}
    </>
  );
}

export function BrandSettingsCenter() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  const brand = slug ? brandBySlug(slug) : undefined;
  const canManage = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const isAdmin = user?.role === 'super_admin';
  const [settings, setSettings] = useState<BrandSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchNote, setSwitchNote] = useState<string | null>(null);

  const load = async () => {
    if (!slug) return;
    setError(null);
    try {
      setSettings(await brandSettingsApi.get(slug));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '載入失敗');
    }
  };

  useEffect(() => {
    setSettings(null);
    setSwitching(false);
    setSwitchNote(null);
    void load();
  }, [slug]);

  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  if (!settings) return error ? <ErrorState message={error} onRetry={() => void load()} /> : <LoadingState />;

  const update = async (patch: { automationMode?: AutomationMode; organizationId?: string | null }) => {
    setSaving(true);
    setError(null);
    try {
      setSettings(await brandSettingsApi.update(slug, patch));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  const { connection } = settings;
  const isBuffer = connection.channel === 'buffer';
  const mode = MODE_OPTIONS.find((m) => m.id === settings.automationMode);

  return (
    <div className="stack">
      <PageHeader title="社群發文設定" subtitle={`${brand.name} 用哪一種方式發文、連了哪些社群帳號。`} />

      {!switching && (
        <Card style={{ display: 'grid', gap: 14 }}>
          <div className="page-header" style={{ marginBottom: 0 }}>
            <div className="page-header-text">
              <p style={{ fontSize: 13 }}>{brand.name} 目前使用</p>
              <h2 style={{ fontSize: 24, margin: '2px 0 4px' }}>{CHANNEL_LABEL[connection.channel]}</h2>
              <p style={{ fontSize: 13 }}>
                {isBuffer ? '貼文審核通過後，由 Go 送到 Buffer 排程發布。' : '貼文審核通過後，由 Go 直接發到社群平台。'}
              </p>
            </div>
            {canManage && (
              <div className="page-header-actions">
                <Button onClick={() => { setSwitchNote(null); setSwitching(true); }}>更換發文方式</Button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
            <Badge tone={CONNECTION_LABEL[connection.state].tone}>{CONNECTION_LABEL[connection.state].label}</Badge>
            <span>{connection.summary}</span>
          </div>

          <AccountList key={connection.channel} slug={slug} connection={connection} canManage={canManage} onChanged={load} />

          {!isBuffer && canManage && (
            <div><Link to={`/${slug}/social`} style={{ fontSize: 14 }}>管理 Go 直接發文的帳號</Link></div>
          )}
        </Card>
      )}

      {switchNote && <p role="status" className="review-notice">{switchNote}</p>}

      {switching && (
        <ChannelSwitchGuide
          slug={slug}
          onCancel={() => { setSwitching(false); void load(); }}
          onDone={(note) => { setSwitching(false); setSwitchNote(note); void load(); }}
        />
      )}
      {isBuffer && !switching && <BufferSettingsCard key={slug} slug={slug} connection={settings.bufferConnection} canManage={canManage} onChanged={load} />}

      <div className="grid-2">
        <Card style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h2 style={{ fontSize: 16 }}>上線檢查</h2>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 10 }}>
            {settings.checklist.map((item) => (
              <li key={item.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14 }}>
                <Badge tone={item.done ? 'success' : item.required ? 'accent' : 'default'}>
                  {item.done ? '完成' : item.required ? '未完成' : '建議'}
                </Badge>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{item.label}</div>
                  <div style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>{item.hint}</div>
                </div>
                {!item.done && item.link !== `/${slug}/brand-settings` && <Link to={item.link} style={{ fontSize: 13 }}>去設定</Link>}
              </li>
            ))}
          </ul>
        </Card>

        <Card style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
          <h2 style={{ fontSize: 16 }}>發文時段</h2>
          <p style={{ fontSize: 14, lineHeight: 1.7 }}>各平台幾點發、每一檔寫什麼主題，都在發文時段調整。</p>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 14 }}>
            <Link to={`/${slug}/posting-times`}>調整發文時段</Link>
            <Link to={`/${slug}/schedule`}>看行程表</Link>
          </div>
        </Card>
      </div>

      <details className="fold">
        <summary>
          其他社群設定
          <span>沒在使用的連線、申請手冊、自動產稿、切換紀錄</span>
        </summary>
        <div className="fold-body">
          <section style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ fontSize: 14 }}>自動產稿{mode ? `：${mode.label}` : ''}</h3>
            {slug === 'homigo' ? (
              <p style={{ fontSize: 13, lineHeight: 1.7 }}>
                Homigo 不再用舊稿、舊素材自動產文。圖文和影片由目前執行端製作，審過後由 GO 送 Buffer。
              </p>
            ) : MODE_OPTIONS.map((m) => {
              const blocked = m.id === 'auto';
              return (
                <label key={m.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, color: blocked ? 'var(--color-text-muted)' : undefined }}>
                  <input
                    type="radio"
                    name="automation"
                    checked={settings.automationMode === m.id}
                    disabled={!canManage || saving || blocked}
                    onChange={() => void update({ automationMode: m.id })}
                  />
                  <span><strong>{m.label}</strong> <span style={{ color: 'var(--color-text-muted)' }}>{m.hint}</span></span>
                </label>
              );
            })}
            {error && <p style={{ color: 'var(--color-danger-text)', fontSize: 13 }}>{error}</p>}
          </section>

          <section style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ fontSize: 14 }}>保留的連線</h3>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 14 }}>
              <Link to={`/${slug}/social`}>Go 直接發文的帳號{isBuffer ? '（目前沒在用）' : ''}</Link>
              <Link to="/settings/meta-threads">Threads／Meta 申請手冊</Link>
            </div>
          </section>
          {!isBuffer && !switching && <BufferSettingsCard key={slug} slug={slug} connection={settings.bufferConnection} canManage={canManage} onChanged={load} />}

          <section style={{ display: 'grid', gap: 8 }}>
            <h3 style={{ fontSize: 14 }}>發文方式切換紀錄</h3>
            {settings.channelHistory.length === 0 && <p style={{ fontSize: 13 }}>還沒有切換過。</p>}
            {settings.channelHistory.map((h) => (
              <p key={h.id} style={{ fontSize: 13 }}>
                {when(h.at)}，{h.by ?? '系統'}：{channelName(h.from)} → {channelName(h.to)}
              </p>
            ))}
          </section>

          {isAdmin && (
            <label style={{ fontSize: 14, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong>所屬組織</strong>
              <select
                value={settings.organizationId ?? ''}
                disabled={saving}
                onChange={(e) => void update({ organizationId: e.target.value || null })}
                style={{ padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 8, fontSize: 14 }}
              >
                <option value="">未指定</option>
                {settings.organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
              <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>品牌沒填聯絡方式時，貼文文末用組織的。</span>
            </label>
          )}
        </div>
      </details>
    </div>
  );
}
