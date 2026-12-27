import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Tabs } from '@/components/ui/Tabs';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { LoadingState } from '@/hooks/useAsyncData';
import {
  ApiError,
  mediaApi,
  type AgentKind,
  type AgentTask,
  type MediaAgentOption,
  type MediaPostOption,
} from '@/lib/api';

type MediaKind = 'card' | 'video';

const AGENT_LABEL: Record<string, string> = { muse: '舊執行端', grokbot: 'Grokbot' };
const KIND_LABEL: Record<string, string> = { card: '圖卡', video: '短影音' };
const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  queued: { label: '等 Agent 領單', tone: 'default' },
  claimed: { label: '已領單', tone: 'secondary' },
  in_progress: { label: '製作中', tone: 'primary' },
  needs_review: { label: '待你確認', tone: 'accent' },
  done: { label: '完成', tone: 'success' },
  failed: { label: '失敗', tone: 'danger' },
  cancelled: { label: '已取消', tone: 'default' },
};
const FILTERS = [
  { id: 'review', label: '待確認' },
  { id: 'working', label: '製作中' },
  { id: 'done', label: '已完成' },
];

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
};

function isVideo(url: string) {
  return /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url);
}

function isImage(url: string) {
  return /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url);
}

function postLabel(p: MediaPostOption) {
  const when = p.scheduledAt ? new Date(p.scheduledAt).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '未排程';
  return `${when}｜${p.platform}｜${p.title || '（無標題）'}`;
}

function MediaTaskCard({ task, post, onAction }: {
  task: AgentTask;
  post: MediaPostOption | undefined;
  onAction: (id: string, action: 'done' | 'retry' | 'cancel') => void;
}) {
  const status = STATUS[task.status] ?? { label: task.status, tone: 'default' as BadgeTone };
  const assets = task.events.filter((e) => e.assetUrl);
  const lastMessage = [...task.events].reverse().find((e) => e.message && !e.assetUrl)?.message;
  const open = ['queued', 'claimed', 'in_progress', 'needs_review'].includes(task.status);
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 14, display: 'grid', gap: 10, alignContent: 'start' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}>
        <Badge tone="secondary">{KIND_LABEL[task.kind] ?? task.kind}</Badge>
        <Badge tone={status.tone}>{status.label}</Badge>
        <span style={{ color: 'var(--color-text-muted)' }}>{AGENT_LABEL[task.agent] ?? task.agent}</span>
      </div>
      {assets.length > 0 ? (
        <div style={{ display: 'grid', gap: 8 }}>
          {assets.map((a) => (
            isVideo(a.assetUrl!)
              ? <video key={a.id} src={a.assetUrl!} controls style={{ width: '100%', maxHeight: 360, borderRadius: 8, background: '#000' }} />
              : isImage(a.assetUrl!)
                ? (
                  <a key={a.id} href={a.assetUrl!} target="_blank" rel="noreferrer">
                    <img src={a.assetUrl!} alt={a.message ?? '圖卡'} style={{ width: '100%', borderRadius: 8, display: 'block' }} />
                  </a>
                )
                : <a key={a.id} href={a.assetUrl!} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>{a.message ?? '打開成品'}</a>
          ))}
        </div>
      ) : (
        <div style={{ aspectRatio: task.kind === 'video' ? '9 / 16' : '4 / 5', maxHeight: 220, borderRadius: 8, background: 'var(--color-bg-soft, #F6F6F3)', display: 'grid', placeItems: 'center', fontSize: 13, color: 'var(--color-text-muted)' }}>
          {task.step || '還沒有成品'}
        </div>
      )}
      <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{task.instruction}</div>
      {post && <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>連到貼文：{postLabel(post)}</div>}
      {lastMessage && <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>Agent：{lastMessage}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {task.status === 'needs_review' && <Button onClick={() => onAction(task.id, 'done')}>確認可以用</Button>}
        {(task.status === 'needs_review' || task.status === 'failed') && (
          <Button variant="secondary" onClick={() => onAction(task.id, 'retry')}>請 Agent 重做</Button>
        )}
        {open && task.status !== 'needs_review' && <Button variant="ghost" onClick={() => onAction(task.id, 'done')}>標記完成</Button>}
        {open && <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>取消</Button>}
      </div>
    </div>
  );
}

export function MediaStudio() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [agents, setAgents] = useState<MediaAgentOption[]>([]);
  const [posts, setPosts] = useState<MediaPostOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState('review');

  const [kind, setKind] = useState<MediaKind>('card');
  const [agent, setAgent] = useState<AgentKind>('grokbot');
  const [contentId, setContentId] = useState('');
  const [count, setCount] = useState(1);
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (quiet = false) => {
    if (!slug) return;
    if (!quiet) setLoading(true);
    try {
      const data = await mediaApi.load(slug);
      setTasks(data.tasks);
      const grokbotAgents = data.agents.filter((a) => a.agent === 'grokbot');
      setAgents(grokbotAgents);
      setPosts(data.posts);
      if (grokbotAgents.length && !grokbotAgents.some((a) => a.agent === agent)) setAgent('grokbot');
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '載入失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 30_000);
    return () => window.clearInterval(timer);
  }, [slug]);

  const postById = useMemo(() => new Map(posts.map((p) => [p.id, p])), [posts]);
  const counts = useMemo(() => ({
    review: tasks.filter((t) => t.status === 'needs_review').length,
    working: tasks.filter((t) => ['queued', 'claimed', 'in_progress', 'failed'].includes(t.status)).length,
    done: tasks.filter((t) => t.status === 'done').length,
  }), [tasks]);
  const shown = tasks.filter((t) => (
    filter === 'review' ? t.status === 'needs_review'
      : filter === 'working' ? ['queued', 'claimed', 'in_progress', 'failed'].includes(t.status)
        : t.status === 'done'
  ));

  if (!slug) return <Navigate to="/" replace />;
  if (brandsLoading) return <LoadingState />;
  if (!brand) return <Navigate to="/" replace />;

  const canAct = user?.role !== 'viewer';
  const activeAgent = agents.find((a) => a.agent === agent);

  const submit = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await mediaApi.create(slug, { kind, agent, instruction, contentId: contentId || null, count: kind === 'card' ? count : 1 });
      setNotice(`已派 ${res.created} 個${KIND_LABEL[kind]}給 ${AGENT_LABEL[agent]}，做好會出現在「待確認」。`);
      setInstruction('');
      setFilter('working');
      await load(true);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '派單失敗');
    } finally {
      setBusy(false);
    }
  };

  const act = async (id: string, action: 'done' | 'retry' | 'cancel') => {
    try {
      await mediaApi.action(slug, id, action);
      await load(true);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '處理失敗');
    }
  };

  return (
    <div>
      <PageHeader
        title="圖卡與影片"
        subtitle={`${brand.name} · 交給 Grokbot 做。它會照品牌智慧的色系、Logo、產圖風格和貼文內文製作，做好回到這裡給你確認。`}
      />

      {loading ? <LoadingState /> : (
        <div style={{ display: 'grid', gap: 16 }}>
          {agents.length === 0 ? (
            <Card style={{ display: 'grid', gap: 8 }}>
              <strong>這個品牌還沒接 Grokbot</strong>
              <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                到「連接我的 AI」接上 Grokbot、產生金鑰，把設定包貼給 Grokbot，就可以在這裡派圖卡與影片。
              </span>
              <div><Link to={`/${slug}/ai-connect`}><Button>去接 Grokbot</Button></Link></div>
            </Card>
          ) : canAct && (
            <Card style={{ display: 'grid', gap: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {(['card', 'video'] as MediaKind[]).map((k) => (
                  <Button key={k} variant={kind === k ? 'primary' : 'ghost'} onClick={() => setKind(k)}>做{KIND_LABEL[k]}</Button>
                ))}
                {agents.length > 1 && (
                  <select value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)} style={{ ...inputStyle, width: 'auto' }}>
                    {agents.map((a) => <option key={a.agent} value={a.agent}>{AGENT_LABEL[a.agent]}</option>)}
                  </select>
                )}
                {activeAgent && (
                  <span style={{ fontSize: 12, color: activeAgent.paused || !activeAgent.connected ? 'var(--color-accent)' : 'var(--color-text-muted)' }}>
                    {activeAgent.paused ? `${AGENT_LABEL[agent]} 暫停中，派了也不會做`
                      : !activeAgent.connected ? `${AGENT_LABEL[agent]} 還沒產生金鑰，到「連接我的 AI」完成連線`
                        : activeAgent.lastSeenAt ? `${AGENT_LABEL[agent]} 最後上線 ${new Date(activeAgent.lastSeenAt).toLocaleString('zh-TW', { hour12: false })}`
                          : `${AGENT_LABEL[agent]} 還沒連線過`}
                  </span>
                )}
              </div>
              <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                幫哪篇貼文做（選填）
                <select value={contentId} onChange={(e) => setContentId(e.target.value)} style={inputStyle}>
                  <option value="">不連貼文，自由發揮</option>
                  {posts.map((p) => <option key={p.id} value={p.id}>{postLabel(p)}</option>)}
                </select>
              </label>
              <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
                想要什麼樣子（選填）
                <textarea
                  rows={3}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder={kind === 'card' ? '例如：大標用「冬天也能準時交屋」，放工地照片感' : '例如：30 秒，開頭先拍客人最常問的問題，結尾放 LINE'}
                  style={inputStyle}
                />
              </label>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                {kind === 'card' && (
                  <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
                    做幾張
                    <select value={count} onChange={(e) => setCount(Number(e.target.value))} style={{ ...inputStyle, width: 'auto' }}>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                )}
                <Button disabled={busy || (!contentId && !instruction.trim())} onClick={() => void submit()}>
                  {busy ? '派送中…' : `派給 ${AGENT_LABEL[agent]}`}
                </Button>
                {!contentId && !instruction.trim() && <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>選一篇貼文或寫一句需求</span>}
              </div>
            </Card>
          )}

          {notice && <Card style={{ fontSize: 13 }}>{notice}</Card>}

          {tasks.length > 0 && (
            <>
              <Tabs
                tabs={FILTERS.map((f) => ({ id: f.id, label: `${f.label}（${counts[f.id as keyof typeof counts]}）` }))}
                active={filter}
                onChange={setFilter}
              />
              {shown.length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>這裡目前沒有東西。</p>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12 }}>
                  {shown.map((t) => (
                    <MediaTaskCard key={t.id} task={t} post={t.contentId ? postById.get(t.contentId) : undefined} onAction={(id, a) => void act(id, a)} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
