import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { LoadingState } from '@/hooks/useAsyncData';
import {
  ApiError,
  brandSettingsApi,
  type AgentConnector,
  type AgentKind,
  type AutomationMode,
  type BrandSettings,
  type ConnectorInput,
} from '@/lib/api';
import { PatrolSettingsCard } from '@/pages/brand/PatrolSettingsCard';
import { ThreadsPostingRulesCard } from '@/pages/brand/ThreadsPostingRulesCard';
import { ReviewAgentSettingsCard } from '@/pages/brand/ReviewAgentSettingsCard';
import { BufferSettingsCard } from '@/pages/brand/BufferSettingsCard';
import { PublishChannelCard } from '@/pages/brand/PublishChannelCard';

const MODE_OPTIONS: { id: AutomationMode; label: string; hint: string }[] = [
  { id: 'off', label: '關閉', hint: '不自動產文，也不自動發。' },
  { id: 'draft_only', label: '只產草稿', hint: '照時段產稿，等人確認後才出去。' },
  { id: 'auto', label: '全自動', hint: '品牌主審核完成前先不要開。現在請用只產草稿。' },
];

const AGENT_INFO: Record<AgentKind, { label: string; hint: string }> = {
  muse: { label: 'Muse', hint: '負責 Threads 海巡與起草回覆。審過後由 Muse 送出，24 小時最多 15 則。接上後請在 Muse 裡說：「請呼叫 GO 的 ping_go。」' },
  grokbot: { label: 'Grokbot', hint: '負責審核推播，也可做圖和影片。接上後請在 Grokbot 裡說：「請呼叫 GO 的 ping_go。」' },
};

const PLATFORMS = [
  { id: 'threads', label: 'Threads' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
];

const inputStyle: CSSProperties = {
  padding: '8px 10px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
};

function connectionState(c: AgentConnector): { label: string; tone: 'success' | 'accent' | 'default' | 'danger' } {
  if (!c.enabled) return { label: '停用', tone: 'default' };
  if (c.paused) return { label: '暫停中', tone: 'accent' };
  if (!c.keyPrefix) return { label: '還沒產金鑰', tone: 'default' };
  if (!c.lastSeenAt) return { label: '等待第一次連線', tone: 'accent' };
  return { label: '已連線', tone: 'success' };
}

type IssuedConnectorSetup = {
  token: string;
  mcpUrl: string;
  mcpSteps: string[];
  systemInstructions: string;
  verifyOk: boolean;
};

async function verifyMcpToken(mcpUrl: string, token: string): Promise<boolean> {
  try {
    const res = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': token },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    });
    const data = await res.json() as { result?: { serverInfo?: unknown }; error?: { message?: string } };
    return Boolean(data.result?.serverInfo && !data.error);
  } catch {
    return false;
  }
}

async function copyText(id: string, text: string, onCopied: (id: string) => void, onError: (msg: string) => void) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      if (!ok) throw new Error('copy failed');
    }
    onCopied(id);
    window.setTimeout(() => onCopied(''), 1600);
  } catch {
    onError('複製失敗，請手動選取文字');
  }
}

function ConnectorCard({ slug, agent, connector, canManage, onChanged, compact }: {
  slug: string;
  agent: AgentKind;
  connector: AgentConnector | undefined;
  canManage: boolean;
  onChanged: () => void;
  compact?: boolean;
}) {
  const [draft, setDraft] = useState<ConnectorInput>(() => connector ?? {
    agent,
    canPost: true,
    canDraft: agent === 'grokbot',
    canReply: false,
    canPatrol: false,
    platforms: PLATFORMS.map((p) => p.id),
    monthlyPostQuota: 0,
    priority: agent === 'muse' ? 10 : 20,
    claimTimeoutMin: 30,
    replyPolicy: 'review_all',
    enabled: true,
  });
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedConnectorSetup | null>(null);
  const [copied, setCopied] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const issueGenRef = useRef(0);

  useEffect(() => { if (connector) setDraft(connector); }, [connector]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  const save = () => run(async () => {
    await brandSettingsApi.saveConnector(slug, {
      agent,
      canPost: compact ? false : draft.canPost,
      canDraft: compact ? true : draft.canDraft,
      canPatrol: compact ? true : draft.canPatrol,
      platforms: draft.platforms,
      monthlyPostQuota: draft.monthlyPostQuota,
      priority: draft.priority,
      claimTimeoutMin: draft.claimTimeoutMin,
      enabled: draft.enabled,
    });
    setIssued(null);
    setMessage('已儲存');
    onChanged();
  });

  const issueKey = () => run(async () => {
    const gen = ++issueGenRef.current;
    let target = connector;
    if (!target) target = (await brandSettingsApi.saveConnector(slug, { ...draft, agent })).connector;
    const res = await brandSettingsApi.issueKey(slug, target.id);
    if (gen !== issueGenRef.current) return;
    const verifyOk = await verifyMcpToken(res.setup.mcpUrl, res.token);
    if (gen !== issueGenRef.current) return;
    setIssued({
      token: res.token,
      mcpUrl: res.setup.mcpUrl,
      mcpSteps: res.setup.mcpSteps,
      systemInstructions: res.setup.systemInstructions,
      verifyOk,
    });
    setMessage(verifyOk
      ? '金鑰只會顯示這一次，已通過 GO 連線測試，請依下方步驟貼到 Agent。'
      : '這把金鑰伺服器驗證失敗（常見是連按兩次產生）。請只按一次「重新產生金鑰」再試。');
    if (verifyOk) await copyText('token', res.token, setCopied, setMessage);
    onChanged();
  });

  const action = (a: 'pause' | 'resume' | 'delete') => run(async () => {
    if (!connector) return;
    if (a === 'delete' && !window.confirm(`確定移除 ${AGENT_INFO[agent].label}？金鑰會失效。`)) return;
    await brandSettingsApi.connectorAction(slug, connector.id, a);
    if (a === 'delete') setIssued(null);
    onChanged();
  });

  const state = connector ? connectionState(connector) : null;
  const togglePlatform = (id: string) => {
    const list = draft.platforms ?? [];
    setDraft({ ...draft, platforms: list.includes(id) ? list.filter((p) => p !== id) : [...list, id] });
  };

  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 16, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ fontSize: 16 }}>{AGENT_INFO[agent].label}</strong>
        {state ? <Badge tone={state.tone}>{state.label}</Badge> : <Badge>未接</Badge>}
        {connector && <span style={{ fontSize: 12, color: 'var(--color-text-muted)', marginLeft: 'auto' }}>本月代發 {connector.postsThisMonth} 篇</span>}
      </div>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>
        {compact
          ? `${AGENT_INFO[agent].label} 負責這個品牌的圖文、影片與海巡。確認可在這裡或 GO 完成，同一篇只確認一次。`
          : AGENT_INFO[agent].hint}
      </p>
      {connector?.keyPrefix && !connector.lastSeenAt && (
        <p style={{ fontSize: 13, margin: 0 }}>
          請在 {AGENT_INFO[agent].label} 裡說：「請呼叫 GO 的 ping_go。」成功後，狀態會變成「已連線」。
        </p>
      )}

      {!compact && (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 14 }}>
            <label><input type="checkbox" checked={false} disabled /> 代發貼文（已改由 GO 送 Buffer）</label>
            <label><input type="checkbox" checked={draft.canDraft ?? false} disabled={!canManage} onChange={(e) => setDraft({ ...draft, canDraft: e.target.checked })} /> 交稿</label>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>
            回覆客人請到 <Link to={`/${slug}/help`}>客服資料庫</Link>；Threads 海巡規則在本頁下方。
          </p>
        </>
      )}

      {!compact && draft.canPost && (
        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 14 }}>
            <span style={{ color: 'var(--color-text-muted)' }}>代發平台：</span>
            {PLATFORMS.map((p) => (
              <label key={p.id}>
                <input type="checkbox" checked={(draft.platforms ?? []).includes(p.id)} disabled={!canManage} onChange={() => togglePlatform(p.id)} /> {p.label}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 14, alignItems: 'center' }}>
            <label>優先順序 <input type="number" min={1} max={99} value={draft.priority ?? 10} disabled={!canManage} onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })} style={{ ...inputStyle, width: 64 }} /></label>
            <label>每月上限 <input type="number" min={0} value={draft.monthlyPostQuota ?? 0} disabled={!canManage} onChange={(e) => setDraft({ ...draft, monthlyPostQuota: Number(e.target.value) })} style={{ ...inputStyle, width: 80 }} /> 篇（0＝不限）</label>
            <label>逾時 <input type="number" min={5} value={draft.claimTimeoutMin ?? 30} disabled={!canManage} onChange={(e) => setDraft({ ...draft, claimTimeoutMin: Number(e.target.value) })} style={{ ...inputStyle, width: 64 }} /> 分鐘沒領就改由 GO 送 Buffer</label>
          </div>
        </div>
      )}

      {canManage && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button disabled={busy} onClick={() => void save()}>儲存</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void issueKey()}>{connector?.keyPrefix ? '重新產生金鑰' : '產生金鑰'}</Button>
          {connector && (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => void action(connector.paused ? 'resume' : 'pause')}>{connector.paused ? '恢復' : '暫停'}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void action('delete')}>移除</Button>
            </>
          )}
        </div>
      )}
      {message && <p style={{ fontSize: 13, margin: 0 }}>{message}</p>}
      {issued && (
        <div style={{ display: 'grid', gap: 12, padding: 14, borderRadius: 12, background: 'var(--color-bg-soft)' }}>
          <div style={{ fontSize: 13, fontWeight: 700 }}>
            連到 GO 行銷中心（金鑰只顯示這一次）
            <span style={{ marginLeft: 8, fontWeight: 600, color: issued.verifyOk ? 'var(--color-primary-dark)' : '#B85454' }}>
              {issued.verifyOk ? '· 已通過連線測試' : '· 這把金鑰無效，請重新產生'}
            </span>
          </div>
          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.75 }}>
            {issued.mcpSteps.map((step) => <li key={step}>{step}</li>)}
          </ol>

          <CopyField
            label="API 金鑰（貼到標頭 x-api-key）"
            value={issued.token}
            mono
            copied={copied === 'token'}
            onCopy={() => void copyText('token', issued.token, setCopied, setMessage)}
          />
          <CopyField
            label="MCP 網址"
            value={issued.mcpUrl}
            mono
            copied={copied === 'url'}
            onCopy={() => void copyText('url', issued.mcpUrl, setCopied, setMessage)}
          />
          <CopyField
            label="系統指示（貼到 Agent 的 instructions）"
            value={issued.systemInstructions}
            copied={copied === 'instructions'}
            onCopy={() => void copyText('instructions', issued.systemInstructions, setCopied, setMessage)}
          />
        </div>
      )}
    </div>
  );
}

function CopyField({
  label,
  value,
  mono,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 700 }}>{label}</span>
      <code
        style={{
          display: 'block',
          fontSize: mono ? 12.5 : 13,
          lineHeight: 1.65,
          wordBreak: 'break-all',
          whiteSpace: mono ? 'pre-wrap' : 'pre-wrap',
          fontFamily: mono ? 'ui-monospace, monospace' : 'inherit',
        }}
      >
        {value}
      </code>
      <button
        type="button"
        onClick={onCopy}
        style={{
          justifySelf: 'start',
          background: 'none',
          border: 'none',
          color: 'var(--color-primary-dark)',
          fontWeight: 700,
          cursor: 'pointer',
          padding: 0,
          fontSize: 13,
        }}
      >
        {copied ? '已複製' : '複製'}
      </button>
    </div>
  );
}

function HomigoExecutorCard({
  slug,
  settings,
  connectors,
  canManage,
  onChanged,
}: {
  slug: string;
  settings: BrandSettings;
  connectors: AgentConnector[];
  canManage: boolean;
  onChanged: () => void;
}) {
  const executor = (settings.executorAgent ?? 'grokbot') === 'muse' ? 'muse' : 'grokbot';
  const [saving, setSaving] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookAuth, setWebhookAuth] = useState('');
  const [intervalMin, setIntervalMin] = useState(settings.museReviewIntervalMin ?? 5);
  const [notice, setNotice] = useState<string | null>(null);

  const pickExecutor = async (next: AgentKind) => {
    if (!canManage || next === executor) return;
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, { executorAgent: next, reviewAgent: next, mediaAgent: next });
      onChanged();
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '切換失敗');
    } finally {
      setSaving(false);
    }
  };

  const saveBind = async () => {
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, {
        executorAgent: executor,
        reviewAgent: executor,
        mediaAgent: executor,
        museReviewIntervalMin: intervalMin,
        ...(executor === 'grokbot' && (webhookUrl || webhookAuth)
          ? { grokbotWebhookUrl: webhookUrl, grokbotWebhookAuth: webhookAuth }
          : {}),
      });
      setWebhookUrl('');
      setWebhookAuth('');
      setNotice('已儲存執行端綁定');
      onChanged();
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card style={{ display: 'grid', gap: 16 }}>
      <div>
        <h3 style={{ fontSize: 16, margin: 0 }}>執行端</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '6px 0 0', lineHeight: 1.7 }}>
          先選誰來做圖文、影片與海巡。選好後才出現該執行端的綁定欄位。貼文核准後由 GO 送 Buffer。
        </p>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {(['grokbot', 'muse'] as AgentKind[]).map((agent) => (
          <Button
            key={agent}
            variant={executor === agent ? 'primary' : 'secondary'}
            disabled={!canManage || saving}
            onClick={() => void pickExecutor(agent)}
          >
            {agent === 'grokbot' ? 'Grokbot' : 'Muse'}
          </Button>
        ))}
      </div>
      <ConnectorCard
        slug={slug}
        agent={executor}
        connector={connectors.find((c) => c.agent === executor)}
        canManage={canManage}
        onChanged={onChanged}
        compact
      />
      {executor === 'grokbot' ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <strong style={{ fontSize: 13 }}>Grokbot webhook</strong>
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>
            {settings.grokbotWebhook?.hasUrl && settings.grokbotWebhook?.hasAuth
              ? '已儲存 webhook。若要更換，再貼一次新的 URL 與 Authorization。'
              : '到 Grokbot 例行任務複製 webhook URL 與 Authorization，貼在這裡。'}
          </p>
          <input value={webhookUrl} disabled={!canManage} placeholder="Webhook URL" onChange={(e) => setWebhookUrl(e.target.value)} style={{ padding: '8px 10px' }} />
          <input value={webhookAuth} disabled={!canManage} placeholder="Authorization: Bearer ..." onChange={(e) => setWebhookAuth(e.target.value)} style={{ padding: '8px 10px' }} />
        </div>
      ) : (
        <label style={{ fontSize: 14 }}>
          Muse 領任務間隔
          <select
            value={intervalMin}
            disabled={!canManage}
            onChange={(e) => setIntervalMin(Number(e.target.value))}
            style={{ marginLeft: 8, padding: '6px 8px' }}
          >
            <option value={5}>每 5 分鐘</option>
            <option value={10}>每 10 分鐘</option>
            <option value={15}>每 15 分鐘</option>
          </select>
        </label>
      )}
      {canManage && (
        <div>
          <Button disabled={saving} onClick={() => void saveBind()}>{saving ? '儲存中…' : '儲存綁定'}</Button>
        </div>
      )}
      {notice && <p style={{ fontSize: 13, margin: 0 }}>{notice}</p>}
    </Card>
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
  const [connectors, setConnectors] = useState<AgentConnector[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    if (!slug) return;
    try {
      const [s, c] = await Promise.all([brandSettingsApi.get(slug), brandSettingsApi.connectors(slug)]);
      setSettings(s);
      setConnectors(c.connectors);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '載入失敗');
    }
  };

  useEffect(() => { void load(); }, [slug]);

  if (brandsLoading) return <LoadingState />;
  if (!brand || !slug) return <Navigate to="/" replace />;
  if (!settings) return error ? <p style={{ color: '#B85454' }}>{error}</p> : <LoadingState />;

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

  const requiredMissing = settings.checklist.filter((c) => c.required && !c.done);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <PageHeader title="品牌設定中心" subtitle={slug === 'homigo' ? `${brand.name} 的自動化、發文管道、時段、帳號與執行端都在這裡。日常確認請回總覽的待確認。` : `${brand.name} 的自動化、發文管道、時段、帳號與海巡規則都在這裡。日常審稿請回工作台。`} />

      <Card style={{ display: 'grid', gap: 12 }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>上線檢查</h3>
        <div style={{ display: 'grid', gap: 8 }}>
          {settings.checklist.map((item) => (
            <div key={item.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14 }}>
              <span style={{ fontSize: 16, lineHeight: 1.3 }}>{item.done ? '✅' : item.required ? '⬜' : '◻️'}</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700 }}>
                  {item.label}
                  {!item.required && <span style={{ fontWeight: 400, color: 'var(--color-text-muted)', marginLeft: 6 }}>建議</span>}
                </div>
                <div style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>{item.hint}</div>
              </div>
              {!item.done && <Link to={item.link} style={{ fontSize: 13 }}>去設定</Link>}
            </div>
          ))}
        </div>
      </Card>

      {slug === 'homigo' ? (
        <Card style={{ display: 'grid', gap: 8 }}>
          <h3 style={{ fontSize: 16, margin: 0 }}>舊的自動產稿已停用</h3>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            Homigo 不再用舊稿、舊素材自動發文。新的圖文、影片與海巡由目前執行端製作，確認後由 GO 送 Buffer 排程發布。
          </p>
        </Card>
      ) : (
      <Card style={{ display: 'grid', gap: 12 }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>自動化模式</h3>
        <div style={{ display: 'grid', gap: 8 }}>
          {MODE_OPTIONS.map((m) => {
            const blocked = m.id === 'auto';
            return (
              <label key={m.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, opacity: blocked ? 0.5 : 1 }}>
                <input
                  type="radio"
                  name="automation"
                  checked={settings.automationMode === m.id}
                  disabled={!canManage || saving || blocked}
                  onChange={() => void update({ automationMode: m.id })}
                />
                <span>
                  <strong>{m.label}</strong>
                  <span style={{ color: 'var(--color-text-muted)', marginLeft: 8 }}>{m.hint}</span>
                  {blocked && <span style={{ color: 'var(--color-accent)', marginLeft: 8 }}>還差 {requiredMissing.length} 項檢查</span>}
                </span>
              </label>
            );
          })}
        </div>
        {isAdmin && (
          <label style={{ fontSize: 14, display: 'flex', gap: 8, alignItems: 'center' }}>
            所屬組織
            <select
              value={settings.organizationId ?? ''}
              disabled={saving}
              onChange={(e) => void update({ organizationId: e.target.value || null })}
              style={inputStyle}
            >
              <option value="">未指定</option>
              {settings.organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>沒填 CTA 時，貼文文末會用組織的聯絡方式。</span>
          </label>
        )}
        {error && <p style={{ color: '#B85454', fontSize: 13, margin: 0 }}>{error}</p>}
      </Card>
      )}

      <PublishChannelCard slug={slug} canManage={canManage} />

      <BufferSettingsCard slug={slug} canManage={canManage} />

      {slug === 'homigo' ? (
        <HomigoExecutorCard
          slug={slug}
          settings={settings}
          connectors={connectors}
          canManage={canManage}
          onChanged={() => void load()}
        />
      ) : (
        <Card style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h3 style={{ fontSize: 16, margin: 0 }}>發文管道</h3>
            <Link to={`/${slug}/social`} style={{ fontSize: 13, marginLeft: 'auto' }}>舊的 GO 直發帳號（僅未接 Buffer 時使用）</Link>
          </div>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            接好 Buffer 後，貼文審過由 GO 送 Buffer 發布。每個 Agent 有自己的金鑰，只看得到這個品牌。
          </p>
          <div className="grid-2" style={{ gap: 12 }}>
            {(['muse', 'grokbot'] as AgentKind[]).map((agent) => (
              <ConnectorCard
                key={agent}
                slug={slug}
                agent={agent}
                connector={connectors.find((c) => c.agent === agent)}
                canManage={canManage}
                onChanged={() => void load()}
              />
            ))}
          </div>
        </Card>
      )}

      <Card style={{ display: 'grid', gap: 10 }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>發文規則</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
          各平台幾點發、Threads 每檔寫什麼主題，在發文時段設定。社群帳號在 Buffer 綁定。行程表只負責看已排好的內容。
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 14 }}>
          <Link to={`/${slug}/posting-times`}>發文時段</Link>
          <Link to={`/${slug}/brand-settings`}>Buffer 發布</Link>
          <Link to={`/${slug}/schedule`}>看行程表</Link>
        </div>
      </Card>

      {slug !== 'homigo' && (
        <ReviewAgentSettingsCard
          slug={slug}
          settings={settings}
          canManage={canManage}
          onChanged={() => void load()}
        />
      )}

      {slug !== 'homigo' && <ThreadsPostingRulesCard slug={slug} />}

      <PatrolSettingsCard
        slug={slug}
        brandName={brand.name}
        executorLabel={(settings.executorAgent ?? 'grokbot') === 'muse' ? 'Muse' : 'Grokbot'}
      />

      <Card style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 14 }}>
        <Link to={`/${slug}/intelligence`}>品牌智慧</Link>
        <Link to={`/${slug}/help`}>客服資料庫</Link>
        <Link to={`/${slug}/website`}>官網工作台</Link>
        <Link to={slug === 'homigo' ? `/${slug}/workspace` : `/${slug}/contents`}>{slug === 'homigo' ? '回總覽' : '回工作台'}</Link>
        <Link to="/settings">帳號與品牌</Link>
      </Card>
    </div>
  );
}
