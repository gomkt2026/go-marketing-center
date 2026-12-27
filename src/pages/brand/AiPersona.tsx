import { useEffect, useState } from 'react';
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

type Voice = '' | 'male' | 'female';
interface Draft { nickname: string; characterTitle: string; temperament: string; catchphrase: string; focus: string; voice: Voice }

const FIELDS: { key: Exclude<keyof Draft, 'voice'>; label: string; hint?: string; long?: boolean }[] = [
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
  const canManage = user?.role === 'super_admin' || user?.role === 'brand_manager';

  useEffect(() => { setDraft(null); setNotice(null); setError(null); }, [slug]);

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
    setDraft((d) => ({ ...made, voice: d?.voice ?? '' }));
  });
  const save = () => run('save', async () => {
    if (!agent || !draft) return;
    const { voice, ...fields } = draft;
    const first = !agent.enabled;
    await api.updateAgentPersona(agent.id, { ...fields, ...(voice ? { voice } : {}), enabled: true });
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
    await api.generateAgentAvatar(agent.id);
    setNotice('頭像已更新');
    query.reload();
  });
  const listen = (voice: Voice, nickname?: string) => {
    if (!agent) return;
    if (player.phase !== 'idle') { player.stop(); return; }
    void player.play([{ id: 'voice', load: (signal) => api.agentVoicePreview(agent.id, { ...(voice ? { voice } : {}), nickname }, signal) }]);
  };
  const listenLabel = player.phase === 'loading' ? '準備聲音…' : player.phase === 'playing' ? '停止' : '試聽聲音';
  const p = agent?.persona;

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
                {agent?.enabled && p?.voiceId && <button type="button" className="chip" aria-pressed={draft.voice === ''} onClick={() => setDraft({ ...draft, voice: '' })}>維持現在的聲音</button>}
                <button type="button" className="chip" aria-pressed={draft.voice === 'female'} onClick={() => setDraft({ ...draft, voice: 'female' })}>女聲</button>
                <button type="button" className="chip" aria-pressed={draft.voice === 'male'} onClick={() => setDraft({ ...draft, voice: 'male' })}>男聲</button>
                <Button variant="secondary" disabled={!agent} onClick={() => listen(draft.voice, draft.nickname)}>{listenLabel}</Button>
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
                  <Button variant="secondary" disabled={!p.voiceId} onClick={() => listen('')}>{p.voiceId ? listenLabel : '還沒有聲音'}</Button>
                  <Button variant="secondary" disabled={busy !== null} onClick={() => void avatar()}>{busy === 'avatar' ? '畫頭像中，約 30 秒…' : p.avatarUrl ? '重畫頭像' : '畫一個頭像'}</Button>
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
