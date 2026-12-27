import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import type { AgentWithPersona } from '@/types';

/** 開一場討論：寫話題、挑人物。跨組織要另外勾選同意。 */
export function NewMeeting({ initialTopic, onCreated }: { initialTopic: string; onCreated: (id: string) => void }) {
  const { brands } = useBrand();
  const query = useAsyncData(() => api.agents(), []);
  const [topic, setTopic] = useState(initialTopic);
  const [picked, setPicked] = useState<string[]>([]);
  const [mode, setMode] = useState<'live_editors' | 'standard'>('live_editors');
  const [allowCross, setAllowCross] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (query.loading) return <LoadingState />;
  if (query.error || !query.data) return <ErrorState message={query.error ?? '載入失敗'} onRetry={query.reload} />;

  const editors = query.data.agents.filter((a) => a.roleCode === 'brand_ai' && a.brandId);
  const groups = new Map<string, { slug: string; name: string; agent?: AgentWithPersona }[]>();
  for (const b of brands) {
    const org = b.organizationName ?? '未分組';
    const agent = editors.find((a) => a.brandId === b.id);
    groups.set(org, [...(groups.get(org) ?? []), { slug: b.slug, name: b.name, agent: agent?.enabled ? agent : undefined }]);
  }
  const orgOf = (id: string) => {
    const brand = brands.find((b) => b.id === editors.find((a) => a.id === id)?.brandId);
    return brand?.organizationSlug ?? brand?.id;
  };
  const cross = new Set(picked.map(orgOf)).size > 1;
  const hint = !topic.trim() ? '先寫下要聊什麼' : picked.length < 2 ? '至少選兩位' : cross && !allowCross ? '請先勾選跨組織的同意' : '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (hint || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { meeting } = await api.createMeeting({ topic: topic.trim(), agentIds: picked, allowCrossOrg: cross && allowCross, mode });
      onCreated(meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '開不了會議，請再試一次');
      setBusy(false);
    }
  }

  return (
    <Card>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <h2 style={{ fontSize: 18 }}>開始新的討論</h2>
        <label className="field">要聊什麼
          <textarea rows={3} maxLength={500} value={topic} placeholder="例如：客人臨時改需求，現場怎麼收尾" onChange={(e) => setTopic(e.target.value)} />
        </label>

        <fieldset className="pick-group">
          <legend>誰來聊（至少兩位，最多六位）</legend>
          {[...groups].map(([org, rows]) => (
            <div key={org}>
              <small>{org}</small>
              <div className="pick-list">
                {rows.map(({ slug, name, agent }) => (agent ? (
                  <label key={slug} className="pick-card" data-on={picked.includes(agent.id) || undefined}>
                    <input
                      type="checkbox"
                      checked={picked.includes(agent.id)}
                      disabled={!picked.includes(agent.id) && picked.length >= 6}
                      onChange={() => setPicked((p) => (p.includes(agent.id) ? p.filter((x) => x !== agent.id) : [...p, agent.id]))}
                    />
                    {agent.persona.avatarUrl && <img src={agent.persona.avatarUrl} alt="" />}
                    <span><strong>{agent.persona.nickname ?? agent.displayName}</strong><small>{name}</small></span>
                  </label>
                ) : (
                  <div key={slug} className="pick-card" data-off>
                    <span><strong>{name}</strong><small>還沒有 AI 人物。<Link to={`/${slug}/personas`}>去建立</Link></small></span>
                  </div>
                )))}
              </div>
            </div>
          ))}
        </fieldset>

        {cross && (
          <label className="notice-warn pick-consent">
            <input type="checkbox" checked={allowCross} onChange={(e) => setAllowCross(e.target.checked)} />
            <span>這場會包含其他組織的品牌。人物只會用公開的品牌資料，只有總管理員看得到這場討論。</span>
          </label>
        )}

        <label className="field">討論方式
          <select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="live_editors">輪流聊 3 分鐘，你可以插話</option>
            <option value="standard">每人先講一輪，你回一句、他們再講一輪</option>
          </select>
        </label>

        {error && <p role="alert" className="talk-error">{error}</p>}
        <div className="chip-row" style={{ alignItems: 'center' }}>
          <Button type="submit" disabled={busy || Boolean(hint)}>{busy ? '準備中…' : '開始討論'}</Button>
          {hint && <small style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{hint}</small>}
        </div>
      </form>
    </Card>
  );
}
