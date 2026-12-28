import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { videoOutputsApi, type OutputPlatform, type VideoOutput } from '@/lib/api';
import { formatTaipei } from '@/lib/time';
import { NoticeLine } from '@/pages/content/NoticeLine';
import { PLATFORM_LABEL } from '@/pages/content/review-items';

const SOCIAL: OutputPlatform[] = ['facebook', 'instagram', 'threads'];

/** 「剪短影音」送來的成品。先審影片，要發社群的話再幫忙建好貼文。 */
export function OutputReview({ slug, output, canReview, refreshing, onBack, onDone }: {
  slug: string;
  output: VideoOutput;
  canReview: boolean;
  refreshing: boolean;
  onBack: () => void;
  onDone: (message: string) => void;
}) {
  const [platforms, setPlatforms] = useState<OutputPlatform[]>([]);
  const [mode, setMode] = useState<'idle' | 'revise' | 'reject'>('idle');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = busy || refreshing;

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError('');
    try {
      onDone(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : '沒有成功，請再試一次');
    } finally {
      setBusy(false);
    }
  }

  const approve = () => run(async () => {
    await videoOutputsApi.act(output.id, { action: 'approve', revision: output.revision });
    if (!platforms.length) return '影片已核准，可到「剪短影音」選要放到哪裡';
    try {
      await videoOutputsApi.act(output.id, { action: 'social', platforms });
    } catch (e) {
      return `影片已核准，但貼文沒有建好：${e instanceof Error ? e.message : '請再試一次'}。請到「剪短影音」再送一次`;
    }
    return `影片已核准。${platforms.map((p) => PLATFORM_LABEL[p]).join('、')} 的貼文已放進待審，選好時間再核准`;
  });

  return (
    <Card style={{ display: 'grid', gap: 16 }}>
      <div>
        <button type="button" className="review-back" onClick={onBack}>回清單</button>
        <div style={{ marginBottom: 8 }}><Badge>影片成品</Badge></div>
        <h2 style={{ fontSize: 18, lineHeight: 1.5, overflowWrap: 'anywhere' }}>{output.title}</h2>
        <p style={{ fontSize: 13 }}>
          {output.crewName ? `${output.crewName}，` : ''}{output.via === 'skill' ? '剪輯 Skill 上傳' : '從後台上傳'}{output.uploader ? `，${output.uploader}` : ''}，{formatTaipei(output.createdAt)}
        </p>
        <NoticeLine slug={slug} notice={output.notice} canReview={canReview} />
      </div>
      {output.videoUrl && <video key={output.videoUrl} className="out-video" src={output.videoUrl} poster={output.coverUrl ?? undefined} controls playsInline preload="metadata" />}
      <div className="review-body">
        <p>{output.caption || '還沒寫貼文文案。'}</p>
        {output.hashtags.length > 0 && <p style={{ color: 'var(--color-primary)' }}>{output.hashtags.map((t) => `#${t}`).join(' ')}</p>}
      </div>
      {error && <p role="alert" className="notice-danger">{error}</p>}

      {canReview && (
        <div className="review-decide">
          {mode === 'idle' && (
            <>
              <div className="field">
                <span id="output-platforms">核准後要發社群嗎</span>
                <div className="chip-row" role="group" aria-labelledby="output-platforms">
                  {SOCIAL.map((p) => (
                    <button key={p} type="button" className="chip" aria-pressed={platforms.includes(p)} onClick={() => setPlatforms((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]))}>{PLATFORM_LABEL[p]}</button>
                  ))}
                </div>
                <small>{platforms.length ? '會先建好貼文放進待審，選好時間再核准才會發。' : '沒選就只核准影片，之後可到「剪短影音」再選。'}</small>
              </div>
              <div className="review-buttons">
                <Button disabled={locked} onClick={() => void approve()}>{busy ? '處理中…' : '核准影片'}</Button>
                <Button variant="secondary" disabled={locked} onClick={() => setMode('revise')}>請修改</Button>
                <Button variant="ghost" disabled={locked} onClick={() => setMode('reject')}>不採用</Button>
              </div>
            </>
          )}
          {mode === 'revise' && (
            <>
              <label className="field">
                要改哪裡
                <textarea autoFocus rows={3} maxLength={500} value={reason} placeholder="例如：第 12 秒的店名打錯了" onChange={(e) => setReason(e.target.value)} />
                <small>會退回「剪短影音」，換好新版影片會再回到待審。</small>
              </label>
              <div className="review-buttons">
                <Button disabled={locked || !reason.trim()} onClick={() => void run(async () => { await videoOutputsApi.act(output.id, { action: 'changes', reason: reason.trim() }); return '影片已退回修改'; })}>送出</Button>
                <Button variant="ghost" disabled={locked} onClick={() => setMode('idle')}>取消</Button>
              </div>
            </>
          )}
          {mode === 'reject' && (
            <>
              <p style={{ fontSize: 14 }}>這支影片不採用，會從待審移除，也不會發布。</p>
              <div className="review-buttons">
                <Button variant="danger" disabled={locked} onClick={() => void run(async () => { await videoOutputsApi.act(output.id, { action: 'declined', reason: '' }); return '已標記不採用'; })}>確定不採用</Button>
                <Button variant="ghost" disabled={locked} onClick={() => setMode('idle')}>取消</Button>
              </div>
            </>
          )}
        </div>
      )}
      <p style={{ fontSize: 14 }}><Link to={`/${slug}/shorts`}>到「剪短影音」改文字或換影片</Link></p>
    </Card>
  );
}
