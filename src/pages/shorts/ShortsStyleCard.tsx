import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/context/AuthContext';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { videoOutputsApi, type ShortsStyle } from '@/lib/api';

/** 剪片樣式。沒填的就不會出現在影片裡。 */
export function ShortsStyleCard({ slug }: { slug: string }) {
  const { user } = useAuth();
  const query = useAsyncData(() => videoOutputsApi.style(slug), [slug]);
  const [draft, setDraft] = useState<ShortsStyle | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const canEdit = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const style = draft ?? query.data?.style;
  const set = (patch: Partial<ShortsStyle>) => { if (style) setDraft({ ...style, ...patch }); setResult(null); };
  const line = (i: number) => style?.endLines[i] ?? '';
  const setLine = (i: number, value: string) => set({ endLines: [0, 1].map((n) => (n === i ? value : line(n))) });

  async function save() {
    if (!style) return;
    setBusy(true);
    try {
      setDraft((await videoOutputsApi.saveStyle(slug, style)).style);
      setResult({ ok: true, text: '已儲存，下次剪片會用新的樣式' });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : '沒有存成功' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="fold">
      <summary>剪片樣式<span>標誌、顏色、片尾。沒填的不會放</span></summary>
      <div className="fold-body stack">
        {query.loading && !style && <LoadingState />}
        {query.error && <ErrorState message={query.error} onRetry={query.reload} />}
        {style && (
          <>
            <fieldset disabled={!canEdit} className="pick-group">
              <label className="pick-consent">
                <input type="checkbox" checked={style.showLogo && Boolean(query.data?.logoUrl)} disabled={!query.data?.logoUrl} onChange={(e) => set({ showLogo: e.target.checked })} />
                <span>左上角放品牌標誌{query.data?.logoUrl ? '' : '（這個品牌還沒有標誌）'}</span>
              </label>
              <div className="brief-grid">
                <label className="field">系列標題（12 字內）
                  <input value={style.seriesTitle} maxLength={12} onChange={(e) => set({ seriesTitle: e.target.value })} />
                </label>
                <label className="field">主色<input type="color" value={style.mainColor} onChange={(e) => set({ mainColor: e.target.value })} /></label>
                <label className="field">重點色<input type="color" value={style.accentColor} onChange={(e) => set({ accentColor: e.target.value })} /></label>
              </div>
              <div className="brief-grid">
                <label className="field">片尾第一行（14 字內）<input value={line(0)} maxLength={14} onChange={(e) => setLine(0, e.target.value)} /></label>
                <label className="field">片尾第二行，會放大強調<input value={line(1)} maxLength={14} onChange={(e) => setLine(1, e.target.value)} /></label>
                <label className="field">片尾小字<input value={style.endSub} maxLength={24} onChange={(e) => set({ endSub: e.target.value })} /></label>
                <label className="field">片尾按鈕字<input value={style.endCta} maxLength={20} placeholder="例如：追蹤看更多" onChange={(e) => set({ endCta: e.target.value })} /></label>
              </div>
            </fieldset>
            {canEdit ? (
              <div className="chip-row" style={{ alignItems: 'center' }}>
                <Button disabled={busy || !draft} onClick={() => void save()}>{busy ? '儲存中…' : '儲存樣式'}</Button>
                {result && <span role="status" style={{ fontSize: 14, color: result.ok ? undefined : 'var(--color-danger-text)' }}>{result.text}</span>}
              </div>
            ) : <p style={{ fontSize: 14 }}>品牌負責人可以修改。</p>}
          </>
        )}
      </div>
    </details>
  );
}
