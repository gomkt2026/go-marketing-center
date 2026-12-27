import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { LoadingState, ErrorState } from '@/hooks/useAsyncData';
import {
  ApiError,
  api,
  brandSettingsApi,
  type AgentConnector,
  type AgentKind,
  type BrandSettings,
  type ConnectorInput,
} from '@/lib/api';
import { ReviewAgentSettingsCard } from '@/pages/brand/ReviewAgentSettingsCard';
import { ReviewBotCard } from '@/pages/settings/ReviewBotCard';
import { PatrolBotCard } from '@/pages/settings/PatrolBotCard';
import { VideoProduceBotCard } from '@/pages/settings/VideoProduceBotCard';
import { McpConnect } from '@/pages/settings/McpConnect';
import { ShortsSkillCard } from '@/pages/shorts/ShortsSkillCard';
import { BotNoticesCard } from '@/pages/settings/BotNoticesCard';
import { ContentProduceSkillCard } from '@/pages/settings/ContentProduceSkillCard';

const AGENT_INFO: Record<AgentKind, { label: string; hint: string }> = {
  muse: { label: 'Muse', hint: '負責圖文與影片製作。海巡請用上面的海巡專員。接上後請在 Muse 裡說：「請呼叫 GO 的 ping_go。」' },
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
            回覆客人請到 <Link to={`/${slug}/help`}>客服資料庫</Link>；Threads 海巡規則在 <Link to={`/${slug}/patrol`}>海巡設定</Link>。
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
          <strong style={{ fontSize: 13 }}>產稿通知 webhook</strong>
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>
            {settings.grokbotWebhook?.hasUrl && settings.grokbotWebhook?.hasAuth
              ? '已儲存。行程交給外部 AI 時會通知這裡。審核通知在上面另外設定。'
              : '行程交給外部 AI 時，用這個 webhook 通知來接單。審核通知請用上面的手機審核。'}
          </p>
          <input value={webhookUrl} disabled={!canManage} placeholder="Webhook URL" onChange={(e) => setWebhookUrl(e.target.value)} style={{ padding: '8px 10px' }} />
          <input value={webhookAuth} disabled={!canManage} placeholder="只貼 token，不要加 Authorization 或 Bearer" onChange={(e) => setWebhookAuth(e.target.value)} style={{ padding: '8px 10px' }} />
          {canManage && (
            <Button variant="secondary" onClick={() => void api.testBotWebhook(slug, 'produce').then(() => setNotice('產稿測試通知已送出，不會觸發製作')).catch((e) => setNotice(e instanceof Error ? e.message : '測試失敗'))}>
              測試產稿通知
            </Button>
          )}
        </div>
      ) : (
        <label style={{ fontSize: 14 }}>
          領任務間隔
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

export function AiConnect() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  const brand = slug ? brandBySlug(slug) : undefined;
  const canManage = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const [settings, setSettings] = useState<BrandSettings | null>(null);
  const [connectors, setConnectors] = useState<AgentConnector[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    if (!slug) return;
    setError(null);
    try {
      const [s, c] = await Promise.all([brandSettingsApi.get(slug), brandSettingsApi.connectors(slug)]);
      setSettings(s);
      setConnectors(c.connectors);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '載入失敗');
    }
  };

  useEffect(() => {
    setSettings(null);
    setConnectors([]);
    void load();
  }, [slug]);

  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;

  const connected = connectors.filter((c) => c.enabled && c.keyPrefix).map((c) => AGENT_INFO[c.agent].label);

  return (
    <div className="stack">
      <PageHeader
        title="連接我的 AI"
        subtitle="讓你自己的 AI 讀品牌資料、寫稿、送待審。社群帳號和發文方式在「社群發文設定」。"
      />

      <McpConnect embedded />
      <ContentProduceSkillCard slug={slug} />
      <ShortsSkillCard slug={slug} />

      {error && <ErrorState message={error} onRetry={() => void load()} />}
      {!settings && !error && <LoadingState />}
      {settings && <ReviewBotCard key={`review-${slug}`} slug={slug} settings={settings} canManage={canManage} onChanged={() => void load()} />}
      {settings && <PatrolBotCard key={`patrol-${slug}`} slug={slug} settings={settings} canManage={canManage} onChanged={() => void load()} />}
      {settings && <VideoProduceBotCard key={`video-produce-${slug}`} slug={slug} settings={settings} canManage={canManage} onChanged={() => void load()} />}
      {settings && <BotNoticesCard key={`bot-notices-${slug}`} slug={slug} canManage={canManage} />}

      {settings && (
        <details className="fold" key={slug}>
          <summary>
            進階：品牌執行端接線
            <span>{connected.length ? `${brand.name} 已接 ${connected.join('、')}` : `${brand.name} 還沒接`}</span>
          </summary>
          <div className="fold-body">
            <p style={{ fontSize: 13, lineHeight: 1.7 }}>
              每個品牌各接一次，金鑰只看得到這個品牌。進度和派任務在 <Link to="/agents">AI 主控台</Link>。
            </p>
            {slug === 'homigo' ? (
              <HomigoExecutorCard slug={slug} settings={settings} connectors={connectors} canManage={canManage} onChanged={() => void load()} />
            ) : (
              <>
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
                <ReviewAgentSettingsCard slug={slug} settings={settings} canManage={canManage} onChanged={() => void load()} />
              </>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
