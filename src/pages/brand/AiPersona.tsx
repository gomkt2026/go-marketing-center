import { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { useVoicePlayer } from '@/hooks/useVoicePlayer';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { api } from '@/lib/api';
import type { AgentWithPersona } from '@/types';

type Voice = '' | 'male' | 'female' | 'custom';
interface Draft {
  nickname: string; characterTitle: string; temperament: string; catchphrase: string; focus: string;
  voice: Voice; voiceId?: string; voiceLabel?: string;
}
interface LibraryVoice { voiceId: string; name: string; labels: Record<string, string> }

const FIELDS: { key: Exclude<keyof Draft, 'voice' | 'voiceId' | 'voiceLabel'>; label: string; hint?: string; long?: boolean }[] = [
  { key: 'nickname', label: '名字', hint: '兩到三個字，例如：阿豪' },
  { key: 'characterTitle', label: '角色', hint: '例如：工班師傅。也會影響頭像造型' },
  { key: 'temperament', label: '個性和說話方式', long: true },
  { key: 'catchphrase', label: '口頭禪' },
  { key: 'focus', label: '最在意什麼', long: true },
];

const toDraft = (agent?: AgentWithPersona): Draft => ({
  nickname: agent?.persona.nickname ?? '',
  characterTitle: agent?.persona.characterTitle ?? '',
  temperament: agent?.persona.temperament ?? '',
  catchphrase: agent?.persona.catchphrase ?? '',
  focus: agent?.persona.focus ?? '',
  voice: '',
});

function voiceTags(labels: Record<string, string>): string {
  return [labels.gender, labels.accent, labels.language, labels.age, labels.use_case ?? labels['use case']]
    .filter(Boolean)
    .join(' · ');
}

/** 品牌 › AI 人物。關掉只影響會議室，不影響寫稿。 */
export function AiPersona() {
  const { brand: slug = '' } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  const brand = brandBySlug(slug);
  const query = useAsyncData(() => api.agents(), [slug]);
  const agent = query.data?.agents.find((a) => a.brandSlug === slug && a.roleCode === 'brand_ai');
  const player = useVoicePlayer();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [library, setLibrary] = useState<LibraryVoice[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(false);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  const [voiceQuery, setVoiceQuery] = useState('');
  const canManage = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const editing = draft !== null;

  useEffect(() => { setDraft(null); setNotice(null); setError(null); setVoiceQuery(''); }, [slug]);

  useEffect(() => {
    if (!editing || !canManage) return;
    let stop = false;
    setVoicesLoading(true);
    setVoicesError(null);
    void api.listElevenLabsVoices()
      .then((data) => { if (!stop) setLibrary(data.voices); })
      .catch((e) => { if (!stop) setVoicesError(e instanceof Error ? e.message : '聲音清單讀不到'); })
      .finally(() => { if (!stop) setVoicesLoading(false); });
    return () => { stop = true; };
  }, [editing, canManage, slug]);

  const filteredVoices = useMemo(() => {
    const q = voiceQuery.trim().toLowerCase();
    if (!q) return library;
    return library.filter((voice) => `${voice.name} ${Object.values(voice.labels).join(' ')}`.toLowerCase().includes(q));
  }, [library, voiceQuery]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  if (query.loading && !query.data) return <LoadingState />;
  if (query.error || !query.data) return <ErrorState message={query.error ?? '載入失敗'} onRetry={query.reload} />;

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    setNotice(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : '沒有成功，請再試一次'); } finally { setBusy(null); }
  }

  /** 第一次建立：先確保有資料列，再請 AI 依品牌智慧擬一份。擬不出來也能自己填。 */
  const create = () => run('create', async () => {
    const id = agent?.id ?? (await api.createAgent(slug)).id;
    if (!agent) query.reload();
    try {
      const { draft: made } = await api.draftAgentPersona(id);
      setDraft({ ...made, voice: 'female' });
    } catch (e) {
      setDraft({ ...toDraft(agent), voice: 'female' });
      setError(`${e instanceof Error ? e.message : 'AI 沒有回應'}。可以先自己填。`);
    }
  });
  const redraft = () => run('draft', async () => {
    if (!agent) return;
    const { draft: made } = await api.draftAgentPersona(agent.id);
    setDraft((d) => ({ ...(d ?? toDraft(agent)), ...made }));
  });
  const save = () => run('save', async () => {
    if (!agent || !draft) return;
    const { voice, voiceId, voiceLabel: _voiceLabel, ...fields } = draft;
    const first = !agent.enabled;
    await api.updateAgentPersona(agent.id, {
      ...fields,
      ...(voice === 'male' || voice === 'female' ? { voice } : {}),
      ...(voice === 'custom' && voiceId ? { voiceId } : {}),
      enabled: true,
    });
    setDraft(null);
    setNotice(first ? `${fields.nickname} 建立好了，可以參加 AI 會議室` : '已儲存');
    query.reload();
  });
  const turnOff = () => {
    if (!agent || !window.confirm('要停用這個 AI 人物嗎？他不會再出現在會議室。寫稿和發文不受影響，資料也會留著。')) return;
    void run('off', async () => {
      await api.updateAgentPersona(agent.id, { enabled: false });
      setNotice('已停用，資料還留著');
      query.reload();
    });
  };
  const avatar = () => run('avatar', async () => {
    if (!agent) return;
    try {
      await api.generateAgentAvatar(agent.id);
      setNotice('頭像已更新');
      query.reload();
    } catch (e) {
      query.reload();
      throw e;
    }
  });
  const listen = (opts: { voice?: Voice; voiceId?: string; nickname?: string; playId?: string }) => {
    if (!agent) return;
    const playId = opts.playId ?? 'voice';
    if (player.phase !== 'idle' && player.activeId === playId) { player.stop(); return; }
    void player.play([{
      id: playId,
      load: (signal) => api.agentVoicePreview(agent.id, {
        ...(opts.voice === 'male' || opts.voice === 'female' ? { voice: opts.voice } : {}),
        ...(opts.voiceId ? { voiceId: opts.voiceId } : {}),
        nickname: opts.nickname,
      }, signal),
    }]);
  };
  const listenLabelFor = (playId: string) => (
    player.activeId === playId && player.phase === 'loading' ? '準備聲音…'
      : player.activeId === playId && player.phase === 'playing' ? '停止'
        : '試聽聲音'
  );
  const listenLabel = listenLabelFor('voice');
  const p = agent?.persona;
  const draftListen = () => {
    if (!draft) return;
    listen({
      voice: draft.voice,
      voiceId: draft.voice === 'custom' ? draft.voiceId : undefined,
      nickname: draft.nickname,
    });
  };

  return (
    <div className="stack">
      <PageHeader title="AI 人物" subtitle={`懂 ${brand.name} 的虛擬小編，可以參加 AI 會議室和 Podcast。不建立也能照常寫稿、發文。`} />
      {notice && <p role="status" className="review-notice">{notice}</p>}
      {(error || player.error) && <p role="alert" className="notice-danger">{error ?? player.error}</p>}

      {draft ? (
        <Card>
          <div className="stack">
            <h2 style={{ fontSize: 18 }}>{agent?.enabled ? '編輯 AI 人物' : `建立 ${brand.name} 的 AI 人物`}</h2>
            {FIELDS.map((f) => (
              <label key={f.key} className="field">{f.label}
                {f.long
                  ? <textarea rows={3} maxLength={500} value={draft[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
                  : <input maxLength={60} value={draft[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />}
                {f.hint && <small>{f.hint}</small>}
              </label>
            ))}
            <div className="field">聲音
              <div className="chip-row">
                {agent?.enabled && p?.voiceId && <button type="button" className="chip" aria-pressed={draft.voice === ''} onClick={() => setDraft({ ...draft, voice: '', voiceId: undefined, voiceLabel: undefined })}>維持現在的聲音</button>}
                <button type="button" className="chip" aria-pressed={draft.voice === 'female'} onClick={() => setDraft({ ...draft, voice: 'female', voiceId: undefined, voiceLabel: undefined })}>女聲</button>
                <button type="button" className="chip" aria-pressed={draft.voice === 'male'} onClick={() => setDraft({ ...draft, voice: 'male', voiceId: undefined, voiceLabel: undefined })}>男聲</button>
                {draft.voice === 'custom' && draft.voiceLabel && <button type="button" className="chip" aria-pressed={true}>已選：{draft.voiceLabel}</button>}
                <Button variant="secondary" disabled={!agent || (draft.voice === 'custom' && !draft.voiceId)} onClick={draftListen}>{listenLabel}</Button>
              </div>
              <div className="voice-picker">
                <strong>更多 ElevenLabs 聲音</strong>
                <small>只列出帳號內建聲音。可先搜尋、試聽，再選給這位人物。</small>
                <input
                  value={voiceQuery}
                  onChange={(e) => setVoiceQuery(e.target.value)}
                  placeholder="搜尋名稱、性別、口音"
                  maxLength={60}
                />
                {voicesLoading && <small>正在讀取聲音清單…</small>}
                {voicesError && <small>{voicesError}</small>}
                {!voicesLoading && !voicesError && !filteredVoices.length && <small>沒有符合的內建聲音。</small>}
                {filteredVoices.length > 0 && (
                  <ul className="voice-picker-list">
                    {filteredVoices.map((voice) => {
                      const tags = voiceTags(voice.labels);
                      const selected = draft.voice === 'custom' && draft.voiceId === voice.voiceId;
                      return (
                        <li key={voice.voiceId} className="voice-picker-row" data-active={selected || undefined}>
                          <button
                            type="button"
                            className="voice-picker-pick"
                            onClick={() => setDraft({ ...draft, voice: 'custom', voiceId: voice.voiceId, voiceLabel: voice.name })}
                          >
                            <span>{voice.name}</span>
                            {tags && <small>{tags}</small>}
                          </button>
                          <Button
                            variant="secondary"
                            disabled={!agent}
                            onClick={() => listen({ voiceId: voice.voiceId, nickname: draft.nickname, playId: voice.voiceId })}
                          >
                            {listenLabelFor(voice.voiceId) === '試聽聲音' ? '試聽' : listenLabelFor(voice.voiceId)}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
            <div className="chip-row">
              <Button disabled={busy !== null || !agent || !draft.nickname.trim()} onClick={() => void save()}>{busy === 'save' ? '儲存中…' : agent?.enabled ? '儲存' : '建立 AI 人物'}</Button>
              <Button variant="secondary" disabled={busy !== null || !agent} onClick={() => void redraft()}>{busy === 'draft' ? 'AI 正在想…' : '請 AI 重新擬一份'}</Button>
              <Button variant="ghost" disabled={busy !== null} onClick={() => { player.stop(); setDraft(null); }}>取消</Button>
            </div>
          </div>
        </Card>
      ) : agent?.enabled && p ? (
        <Card>
          <div className="persona">
            {p.avatarUrl ? <img src={p.avatarUrl} alt={`${p.nickname ?? ''}的頭像`} /> : <span aria-hidden="true">{(p.nickname ?? brand.name).slice(0, 1)}</span>}
            <div className="stack">
              <div className="chip-row" style={{ alignItems: 'center' }}>
                <h2 style={{ fontSize: 20 }}>{p.nickname ?? agent.displayName}</h2>
                {p.characterTitle && <Badge>{p.characterTitle}</Badge>}
                <Badge tone="success">使用中</Badge>
              </div>
              <dl className="persona-facts">
                <div><dt>個性和說話方式</dt><dd>{p.temperament || '還沒填'}</dd></div>
                <div><dt>口頭禪</dt><dd>{p.catchphrase || '還沒填'}</dd></div>
                <div><dt>最在意什麼</dt><dd>{p.focus || '還沒填'}</dd></div>
              </dl>
              {canManage && (
                <div className="chip-row">
                  <Button onClick={() => { setNotice(null); setDraft(toDraft(agent)); }}>編輯</Button>
                  <Button variant="secondary" disabled={!p.voiceId} onClick={() => listen({ voice: '' })}>{p.voiceId ? listenLabel : '還沒有聲音'}</Button>
                  <Button variant="secondary" disabled={busy !== null} onClick={() => void avatar()}>{busy === 'avatar' ? '畫頭像中，約 1 分鐘…' : p.avatarUrl ? '重畫頭像' : '畫一個頭像'}</Button>
                  <Button variant="ghost" disabled={busy !== null} onClick={turnOff}>停用</Button>
                </div>
              )}
              {user?.role === 'super_admin' && <p><Link to="/meetings">帶他去 AI 會議室</Link></p>}
            </div>
          </div>
        </Card>
      ) : (
        <Card>
          <div className="stack">
            <h2 style={{ fontSize: 18 }}>這個品牌還沒有 AI 人物</h2>
            <p>AI 會依品牌智慧先擬好名字、個性、口頭禪，你看過、改過再建立。</p>
            {canManage ? (
              <div className="chip-row">
                <Button disabled={busy !== null} onClick={() => void create()}>{busy === 'create' ? 'AI 正在想，約 20 秒…' : '建立 AI 人物'}</Button>
                {p?.nickname && agent && <Button variant="secondary" disabled={busy !== null} onClick={() => setDraft({ ...toDraft(agent), voice: '' })}>用之前的資料開啟</Button>}
              </div>
            ) : <p>請品牌負責人來建立。</p>}
          </div>
        </Card>
      )}
    </div>
  );
}
