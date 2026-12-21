import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ApiError, weeklyPlanApi, type WeeklyPlan } from '@/lib/api';

const PLATFORM_LABEL: Record<string, string> = { threads: 'Threads', facebook: 'Facebook', instagram: 'Instagram' };

/** 行程表上方的週計畫：看爆款、照內容支柱排下週，給人或 Agent 照著產稿。 */
export function WeeklyPlanPanel({ slug }: { slug: string }) {
  const [plan, setPlan] = useState<WeeklyPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const generate = async () => {
    setBusy(true);
    setError(null);
    setOpen(true);
    try {
      setPlan(await weeklyPlanApi.generate(slug));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '週計畫產生失敗');
    } finally {
      setBusy(false);
    }
  };

  const copyText = () => {
    if (!plan) return;
    const text = [
      plan.summary,
      ...plan.items.map((it) => `${it.day} ${it.time} ${PLATFORM_LABEL[it.platform]}｜${it.pillar}｜${it.format}\n主題：${it.topic}\n鉤子：${it.hook}\nCTA：${it.cta}`),
    ].join('\n\n');
    void navigator.clipboard.writeText(text);
  };

  return (
    <Card style={{ marginBottom: 12, display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 15 }}>週計畫</strong>
        <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>看最近的爆款（觀看 ÷ 中位數），照內容支柱排下週 7 天。</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {plan && <Button variant="ghost" onClick={() => setOpen(!open)}>{open ? '收起' : '展開'}</Button>}
          {plan && <Button variant="secondary" onClick={copyText}>複製（貼給 Agent）</Button>}
          <Button disabled={busy} onClick={() => void generate()}>{busy ? '排計畫中…' : plan ? '重新產生' : '產生下週計畫'}</Button>
        </div>
      </div>
      {error && <p style={{ color: '#B85454', fontSize: 13, margin: 0 }}>{error}</p>}
      {plan && open && (
        <div style={{ display: 'grid', gap: 10 }}>
          {plan.summary && <p style={{ fontSize: 14, margin: 0 }}>{plan.summary}</p>}
          {plan.outliers.length > 0 && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 13 }}>
              <span style={{ color: 'var(--color-text-muted)' }}>延伸的爆款：</span>
              {plan.outliers.map((o, i) => <Badge key={i} tone="accent">{PLATFORM_LABEL[o.platform] ?? o.platform} {o.multiple} 倍・{o.title.slice(0, 18)}</Badge>)}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 10 }}>
            {plan.items.map((it, i) => (
              <div key={i} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 4, fontSize: 13 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <strong>{it.day} {it.time}</strong>
                  <Badge>{PLATFORM_LABEL[it.platform]}</Badge>
                  <span style={{ color: 'var(--color-text-muted)' }}>{it.format}</span>
                </div>
                <div style={{ color: 'var(--color-text-muted)' }}>{it.pillar}</div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{it.topic}</div>
                <div>「{it.hook}」</div>
                <div style={{ color: 'var(--color-primary-dark)' }}>→ {it.cta}</div>
                {it.why && <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>{it.why}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
