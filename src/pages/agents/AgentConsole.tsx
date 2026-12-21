import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Tabs } from '@/components/ui/Tabs';
import { useAuth } from '@/context/AuthContext';
import { LoadingState } from '@/hooks/useAsyncData';
import {
  ApiError,
  agentsApi,
  type AgentBrandSummary,
  type AgentConnector,
  type AgentEvent,
  type AgentKind,
  type AgentTask,
  type InboxItem,
} from '@/lib/api';

const TABS = [
  { id: 'grid', label: '品牌總覽' },
  { id: 'inbox', label: '待回覆' },
  { id: 'tasks', label: '任務進度' },
  { id: 'feed', label: '動態與產出' },
];

const AGENT_LABEL: Record<string, string> = { muse: 'Muse', grokbot: 'Grokbot' };
const MODE_LABEL: Record<string, string> = { off: '關閉', draft_only: '只產草稿', auto: '全自動' };
const RISK_TONE: Record<string, BadgeTone> = { high: 'danger', medium: 'accent', low: 'success' };
const RISK_LABEL: Record<string, string> = { high: '高風險', medium: '要確認', low: '一般' };
const TASK_STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  queued: { label: '排隊中', tone: 'default' },
  claimed: { label: '已領取', tone: 'secondary' },
  in_progress: { label: '進行中', tone: 'primary' },
  needs_review: { label: '待審', tone: 'accent' },
  done: { label: '完成', tone: 'success' },
  failed: { label: '失敗', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'default' },
};

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
};

function timeAgo(iso: string | null): string {
  if (!iso) return '從未';
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} 小時前`;
  return `${Math.round(hr / 24)} 天前`;
}

function AgentCell({ connector, onToggle }: { connector: AgentConnector | undefined; onToggle: (c: AgentConnector) => void }) {
  if (!connector) return <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>未接</span>;
  const online = connector.lastSeenAt && Date.now() - new Date(connector.lastSeenAt).getTime() < 6 * 3600_000;
  return (
    <div style={{ display: 'grid', gap: 4, fontSize: 12 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <span style={{ width: 8, height: 8, borderRadius: 4, background: connector.paused ? '#D9A441' : online ? '#5FA36B' : '#BDBDBD' }} />
        <span>{connector.paused ? '暫停' : online ? '在線' : `最後 ${timeAgo(connector.lastSeenAt)}`}</span>
      </div>
      <span style={{ color: 'var(--color-text-muted)' }}>本月 {connector.postsThisMonth} 篇</span>
      <button
        type="button"
        onClick={() => onToggle(connector)}
        style={{ border: 'none', background: 'none', color: 'var(--color-primary-dark)', cursor: 'pointer', padding: 0, textAlign: 'left', fontSize: 12 }}
      >
        {connector.paused ? '恢復' : '暫停'}
      </button>
    </div>
  );
}

function InboxCard({ item, canAct, onDone }: { item: InboxItem; canAct: boolean; onDone: (msg: string) => void }) {
  const [reply, setReply] = useState(item.draftReply ?? '');
  const [busy, setBusy] = useState(false);
  const act = async (action: 'approve' | 'takeover' | 'resolve' | 'save_knowledge') => {
    setBusy(true);
    try {
      const res = await agentsApi.inboxAction(item.id, action, reply);
      onDone(res.message);
    } catch (e) {
      onDone(e instanceof ApiError ? e.message : '處理失敗');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 14, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <strong>{item.brandName}</strong>
        <Badge tone={RISK_TONE[item.riskLevel] ?? 'default'}>{RISK_LABEL[item.riskLevel] ?? item.riskLevel}</Badge>
        <span style={{ color: 'var(--color-text-muted)' }}>{item.channel} · {item.author ?? '匿名'} · {item.agent ? AGENT_LABEL[item.agent] ?? item.agent : ''}</span>
        {item.status === 'human' && <Badge tone="secondary">真人處理中</Badge>}
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-muted)' }}>{timeAgo(item.createdAt)}</span>
      </div>
      <div style={{ fontSize: 14, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{item.body}</div>
      {item.riskReason && <div style={{ fontSize: 12, color: 'var(--color-accent)' }}>{item.riskReason}</div>}
      <textarea rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="AI 沒有草稿，請自己寫回覆" style={inputStyle} disabled={!canAct} />
      {canAct && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button disabled={busy || !reply.trim()} onClick={() => void act('approve')}>確認，讓 Agent 回覆</Button>
          <Button variant="secondary" disabled={busy} onClick={() => void act('takeover')}>我自己回</Button>
          <Button variant="ghost" disabled={busy || !reply.trim()} onClick={() => void act('save_knowledge')}>存成客服知識</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void act('resolve')}>結案</Button>
        </div>
      )}
    </div>
  );
}

function TaskCard({ task, onAction }: { task: AgentTask; onAction: (id: string, action: 'cancel' | 'done' | 'retry') => void }) {
  const [open, setOpen] = useState(false);
  const status = TASK_STATUS[task.status] ?? { label: task.status, tone: 'default' as BadgeTone };
  const assets = task.events.filter((e) => e.assetUrl);
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 14, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <strong>{task.brandName}</strong>
        <span>{AGENT_LABEL[task.agent] ?? task.agent}</span>
        <Badge tone={status.tone}>{status.label}</Badge>
        {task.step && <span style={{ color: 'var(--color-text-muted)' }}>目前：{task.step}</span>}
        <span style={{ marginLeft: 'auto', color: 'var(--color-text-muted)' }}>{timeAgo(task.updatedAt)}</span>
      </div>
      <div style={{ fontSize: 14, fontWeight: 700 }}>{task.title || task.instruction.slice(0, 60)}</div>
      {task.title && <div style={{ fontSize: 13, color: 'var(--color-text-muted)', whiteSpace: 'pre-wrap' }}>{task.instruction}</div>}
      {assets.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {assets.map((a) => (
            <a key={a.id} href={a.assetUrl!} target="_blank" rel="noreferrer">
              {/\.(png|jpe?g|webp|gif)(\?|$)/i.test(a.assetUrl!)
                ? <img src={a.assetUrl!} alt={a.message ?? '產出'} style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 8 }} />
                : <span style={{ fontSize: 13 }}>{a.message ?? '產出檔案'}</span>}
            </a>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button variant="ghost" onClick={() => setOpen(!open)}>{open ? '收起進度' : `看進度（${task.events.length}）`}</Button>
        {task.contentId && <Link to={`/${task.brandSlug}/contents`} style={{ fontSize: 13, alignSelf: 'center' }}>去審稿</Link>}
        {['queued', 'claimed', 'in_progress', 'needs_review'].includes(task.status) && (
          <>
            <Button variant="secondary" onClick={() => onAction(task.id, 'done')}>標記完成</Button>
            <Button variant="danger" onClick={() => onAction(task.id, 'cancel')}>取消</Button>
          </>
        )}
        {task.status === 'failed' && <Button variant="secondary" onClick={() => onAction(task.id, 'retry')}>重派</Button>}
      </div>
      {open && (
        <div style={{ display: 'grid', gap: 6, borderLeft: '2px solid var(--color-border)', paddingLeft: 12 }}>
          {task.events.length === 0 && <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>Agent 還沒回報</span>}
          {task.events.map((e) => (
            <div key={e.id} style={{ fontSize: 13 }}>
              <span style={{ color: 'var(--color-text-muted)', marginRight: 8 }}>{new Date(e.createdAt).toLocaleString('zh-TW', { hour12: false })}</span>
              {e.step && <strong style={{ marginRight: 6 }}>{e.step}</strong>}
              {e.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Instruct({ brands, connectors, onCreated }: {
  brands: AgentBrandSummary[];
  connectors: AgentConnector[];
  onCreated: (msg: string) => void;
}) {
  const [agent, setAgent] = useState<AgentKind>('grokbot');
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const available = brands.filter((b) => connectors.some((c) => c.brandId === b.id && c.agent === agent && c.enabled));
  const submit = async () => {
    setBusy(true);
    try {
      const res = await agentsApi.createTasks({ brandIds: picked, agent, title, instruction });
      onCreated(`已派給 ${res.created} 個品牌${res.skipped.length ? `；${res.skipped.join('、')} 沒接 ${AGENT_LABEL[agent]}` : ''}`);
      setInstruction('');
      setTitle('');
    } catch (e) {
      onCreated(e instanceof ApiError ? e.message : '派任務失敗');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 15, margin: 0 }}>派任務</h3>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
        <select value={agent} onChange={(e) => { setAgent(e.target.value as AgentKind); setPicked([]); }} style={{ ...inputStyle, width: 'auto' }}>
          <option value="grokbot">Grokbot</option>
          <option value="muse">Muse</option>
        </select>
        {available.length === 0 && <span style={{ color: 'var(--color-text-muted)' }}>還沒有品牌接 {AGENT_LABEL[agent]}，到各品牌「品牌設定中心」接上。</span>}
        {available.map((b) => (
          <label key={b.id}>
            <input
              type="checkbox"
              checked={picked.includes(b.id)}
              onChange={() => setPicked(picked.includes(b.id) ? picked.filter((id) => id !== b.id) : [...picked, b.id])}
            /> {b.name}
          </label>
        ))}
        {available.length > 1 && (
          <Button variant="ghost" onClick={() => setPicked(picked.length === available.length ? [] : available.map((b) => b.id))}>
            {picked.length === available.length ? '全不選' : '全選'}
          </Button>
        )}
      </div>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="標題（選填）" style={inputStyle} />
      <textarea rows={3} value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="例如：這週幫我寫 3 篇聖誕節檔期 Threads，交稿給我審" style={inputStyle} />
      <div>
        <Button disabled={busy || !picked.length || instruction.trim().length < 2} onClick={() => void submit()}>
          {busy ? '派送中…' : picked.length > 1 ? `一次派給 ${picked.length} 個品牌` : '派任務'}
        </Button>
      </div>
    </Card>
  );
}

export function AgentConsole() {
  const { user } = useAuth();
  const canAct = user?.role !== 'viewer';
  const [tab, setTab] = useState('grid');
  const [brands, setBrands] = useState<AgentBrandSummary[]>([]);
  const [connectors, setConnectors] = useState<AgentConnector[]>([]);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [inbox, setInbox] = useState<InboxItem[]>([]);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [brandFilter, setBrandFilter] = useState('');

  const load = async () => {
    try {
      const [o, i, t] = await Promise.all([agentsApi.overview(), agentsApi.inbox(), agentsApi.tasks()]);
      setBrands(o.brands);
      setConnectors(o.connectors);
      setEvents(o.events);
      setInbox(i.items);
      setTasks(t.tasks);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '主控台載入失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleConnector = async (c: AgentConnector) => {
    try {
      await agentsApi.connectorPause(c.id, !c.paused);
      await load();
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '操作失敗');
    }
  };

  const taskAction = async (id: string, action: 'cancel' | 'done' | 'retry') => {
    try {
      await agentsApi.taskAction(id, action);
      await load();
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '操作失敗');
    }
  };

  const filteredInbox = useMemo(() => inbox.filter((i) => !brandFilter || i.brandSlug === brandFilter), [inbox, brandFilter]);
  const filteredTasks = useMemo(() => tasks.filter((t) => !brandFilter || t.brandSlug === brandFilter), [tasks, brandFilter]);
  const filteredEvents = useMemo(() => events.filter((e) => !brandFilter || e.brandSlug === brandFilter), [events, brandFilter]);

  if (loading) return <LoadingState />;

  const inboxCount = inbox.filter((i) => i.status !== 'human').length;
  const tabs = TABS.map((t) => (t.id === 'inbox' && inboxCount ? { ...t, label: `${t.label}（${inboxCount}）` } : t));

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="主控台"
        subtitle="所有品牌的 Muse、Grokbot 在這裡看進度、看回覆、派任務。每 30 秒自動更新。"
        actions={(
          <select value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)} style={{ ...inputStyle, width: 'auto' }}>
            <option value="">全部品牌</option>
            {brands.map((b) => <option key={b.id} value={b.slug}>{b.name}</option>)}
          </select>
        )}
      />
      {notice && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--color-primary-soft)', fontSize: 14, display: 'flex' }}>
          <span style={{ flex: 1 }}>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} style={{ border: 'none', background: 'none', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      {canAct && <Instruct brands={brands} connectors={connectors} onCreated={(msg) => { setNotice(msg); void load(); }} />}

      <Card style={{ padding: 0 }}>
        <div style={{ padding: '4px 16px 0' }}>
          <Tabs tabs={tabs} active={tab} onChange={setTab} />
        </div>
        <div style={{ padding: 16 }}>
          {tab === 'grid' && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--color-text-muted)' }}>
                    <th style={{ padding: 8 }}>品牌</th>
                    <th style={{ padding: 8 }}>模式</th>
                    <th style={{ padding: 8 }}>Muse</th>
                    <th style={{ padding: 8 }}>Grokbot</th>
                    <th style={{ padding: 8 }}>待回覆</th>
                    <th style={{ padding: 8 }}>任務</th>
                    <th style={{ padding: 8 }}>待審稿</th>
                    <th style={{ padding: 8 }}>7 天發文</th>
                  </tr>
                </thead>
                <tbody>
                  {brands.filter((b) => !brandFilter || b.slug === brandFilter).map((b) => (
                    <tr key={b.id} style={{ borderTop: '1px solid var(--color-border)', verticalAlign: 'top' }}>
                      <td style={{ padding: 8 }}>
                        <Link to={`/${b.slug}/brand-settings`} style={{ fontWeight: 700 }}>{b.name}</Link>
                        {!b.interviewDone && <div style={{ fontSize: 12, color: 'var(--color-accent)' }}>品牌資料待補</div>}
                      </td>
                      <td style={{ padding: 8 }}>{MODE_LABEL[b.automationMode] ?? b.automationMode}</td>
                      <td style={{ padding: 8 }}><AgentCell connector={connectors.find((c) => c.brandId === b.id && c.agent === 'muse')} onToggle={(c) => void toggleConnector(c)} /></td>
                      <td style={{ padding: 8 }}><AgentCell connector={connectors.find((c) => c.brandId === b.id && c.agent === 'grokbot')} onToggle={(c) => void toggleConnector(c)} /></td>
                      <td style={{ padding: 8 }}>
                        {b.inboxOpen}
                        {b.inboxHigh > 0 && <span style={{ color: '#B85454', marginLeft: 4 }}>（高風險 {b.inboxHigh}）</span>}
                      </td>
                      <td style={{ padding: 8 }}>{b.tasksActive}{b.tasksReview > 0 && <span style={{ marginLeft: 4 }}>／待審 {b.tasksReview}</span>}</td>
                      <td style={{ padding: 8 }}><Link to={`/${b.slug}/contents`}>{b.pendingReview}</Link></td>
                      <td style={{ padding: 8 }}>
                        {b.published7d}
                        {b.failed7d > 0 && <span style={{ color: '#B85454', marginLeft: 4 }}>失敗 {b.failed7d}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === 'inbox' && (
            <div style={{ display: 'grid', gap: 10 }}>
              {filteredInbox.length === 0 && <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>沒有等待處理的留言或私訊。</p>}
              {filteredInbox.map((item) => (
                <InboxCard key={item.id} item={item} canAct={canAct} onDone={(msg) => { setNotice(msg); void load(); }} />
              ))}
            </div>
          )}

          {tab === 'tasks' && (
            <div style={{ display: 'grid', gap: 10 }}>
              {filteredTasks.length === 0 && <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>還沒有任務。上方可以一次派給多個品牌。</p>}
              {filteredTasks.map((task) => <TaskCard key={task.id} task={task} onAction={(id, a) => void taskAction(id, a)} />)}
            </div>
          )}

          {tab === 'feed' && (
            <div style={{ display: 'grid', gap: 8 }}>
              {filteredEvents.length === 0 && <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>Agent 還沒有回報。</p>}
              {filteredEvents.map((e) => (
                <div key={e.id} style={{ display: 'flex', gap: 10, fontSize: 13, alignItems: 'flex-start' }}>
                  <span style={{ color: 'var(--color-text-muted)', minWidth: 80 }}>{timeAgo(e.createdAt)}</span>
                  <strong style={{ minWidth: 90 }}>{e.brandName}</strong>
                  <span style={{ minWidth: 60 }}>{AGENT_LABEL[e.agent ?? ''] ?? e.agent}</span>
                  <span style={{ flex: 1 }}>
                    {e.message}
                    {e.assetUrl && <a href={e.assetUrl} target="_blank" rel="noreferrer" style={{ marginLeft: 6 }}>看產出</a>}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
