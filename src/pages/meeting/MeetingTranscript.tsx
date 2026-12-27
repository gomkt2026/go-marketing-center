import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useVoicePlayer, type VoiceItem } from '@/hooks/useVoicePlayer';
import { useAuth } from '@/context/AuthContext';
import { useMeta } from '@/context/MetaContext';
import { api } from '@/lib/api';
import type { AgentWithPersona, MeetingMessage } from '@/types';

/** 逐字稿：預設只有文字，按播放才會出聲。可以改字、刪掉不適合公開的句子，再做成 Podcast。 */
export function MeetingTranscript({ meetingId, messages, agents, busy, onChange }: {
  meetingId: string;
  messages: MeetingMessage[];
  agents: AgentWithPersona[];
  /** 討論還在進行時，先不能改稿或做成 Podcast */
  busy?: boolean;
  onChange: (messages: MeetingMessage[]) => void;
}) {
  const { user } = useAuth();
  const { userName } = useMeta();
  const navigate = useNavigate();
  const player = useVoicePlayer();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const agentOf = (m: MeetingMessage) => agents.find((a) => a.id === m.senderAgentId);
  const nameOf = (m: MeetingMessage) => {
    const agent = agentOf(m);
    return m.senderType === 'user' ? userName(m.senderUserId) : agent?.persona.nickname ?? agent?.displayName ?? '小編';
  };
  const voiced = messages.filter((m) => agentOf(m)?.persona.voiceId);
  const toItem = (m: MeetingMessage): VoiceItem => ({ id: m.id, load: (signal) => api.meetingMessageAudio(meetingId, m.id, signal) });
  const canEdit = user?.role === 'super_admin' || user?.role === 'brand_manager';

  async function run(fn: () => Promise<void>) {
    setSaving(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : '沒有存成功，請再試一次'); } finally { setSaving(false); }
  }
  const save = () => run(async () => {
    if (!editing) return;
    const { content } = await api.editMeetingMessage(meetingId, editing.id, editing.text);
    onChange(messages.map((m) => (m.id === editing.id ? { ...m, content } : m)));
    setEditing(null);
  });
  const remove = (m: MeetingMessage) => {
    if (!window.confirm('要刪掉這句話嗎？刪掉後不能復原。')) return;
    void run(async () => {
      await api.deleteMeetingMessage(meetingId, m.id);
      onChange(messages.filter((x) => x.id !== m.id));
    });
  };
  async function makePodcast() {
    setMaking(true);
    setError(null);
    try {
      const { episodeId } = await api.meetingToPodcast(meetingId);
      navigate(`/podcast?show=meeting&episode=${episodeId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '做成 Podcast 失敗');
      setMaking(false);
    }
  }

  if (!messages.length) return null;
  return (
    <Card style={{ marginBottom: 14 }}>
      <div className="talk-head">
        <div>
          <strong>逐字稿</strong>
          <small>{messages.length} 句。預設只有文字，按播放才會用他們的聲音唸。</small>
        </div>
        <div className="chip-row">
          {player.phase === 'idle'
            ? <Button variant="secondary" disabled={!voiced.length} onClick={() => void player.play(voiced.map(toItem))}>連續播放</Button>
            : <Button variant="danger" onClick={player.stop}>停止播放</Button>}
          {user?.role === 'super_admin' && (
            <Button disabled={busy || making || saving || Boolean(editing)} onClick={() => void makePodcast()}>{making ? '處理中…' : '做成 Podcast'}</Button>
          )}
        </div>
      </div>
      {(error || player.error) && <p role="alert" className="talk-error">{error ?? player.error}</p>}
      <ol className="talk-list">
        {messages.map((m) => {
          const agent = agentOf(m);
          const active = player.activeId === m.id;
          return (
            <li key={m.id} data-active={active || undefined} data-user={m.senderType === 'user' || undefined}>
              {agent?.persona.avatarUrl
                ? <img src={agent.persona.avatarUrl} alt="" />
                : <span className="talk-face" aria-hidden="true">{nameOf(m).slice(0, 1)}</span>}
              <div>
                <span className="talk-name">{nameOf(m)}{agent?.brandName && <small>{agent.brandName}</small>}</span>
                {editing?.id === m.id ? (
                  <>
                    <textarea aria-label="修改這句話" rows={3} maxLength={1000} value={editing.text} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} />
                    <div className="chip-row">
                      <Button disabled={saving || !editing.text.trim()} onClick={() => void save()}>{saving ? '儲存中…' : '儲存'}</Button>
                      <Button variant="ghost" disabled={saving} onClick={() => setEditing(null)}>取消</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p>{m.content}</p>
                    <div className="talk-tools">
                      {agent?.persona.voiceId && (
                        <button type="button" onClick={() => (active ? player.stop() : void player.play([toItem(m)]))}>
                          {active ? (player.phase === 'loading' ? '準備聲音…' : '停止') : '播放'}
                        </button>
                      )}
                      {canEdit && !busy && <button type="button" disabled={saving} onClick={() => setEditing({ id: m.id, text: m.content })}>修改</button>}
                      {canEdit && !busy && <button type="button" disabled={saving} onClick={() => remove(m)}>刪除</button>}
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
