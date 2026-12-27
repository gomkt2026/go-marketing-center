import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { useAuth } from '@/context/AuthContext';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { videoOutputsApi, type OutputAction, type OutputPlatform, type VideoOutput, type VideoOutputInput } from '@/lib/api';
import { formatTaipei, toTaipeiInput } from '@/lib/time';
import { ALLIANCE_CREWS } from '@/data/alliance-crews';

const MAX_VIDEO = 95 * 1024 * 1024;
const STATUS: Record<VideoOutput['status'], { label: string; tone: BadgeTone }> = {
  uploading: { label: '還沒傳完', tone: 'default' },
  pending: { label: '待審', tone: 'accent' },
  changes: { label: '請修改', tone: 'danger' },
  declined: { label: '不採用', tone: 'default' },
  approved: { label: '已核准', tone: 'success' },
};
const PLATFORM: Record<OutputPlatform, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };
const EMPTY: VideoOutputInput = { title: '', caption: '', hashtags: '', crewName: '', crewSlug: '', platforms: [], scheduledAt: '', videoKind: 'short_drama' };

/** 剪好的成品：上傳、審核、決定去向。工班影片和一般品牌共用。 */
export function VideoOutputsPanel({ slug, crew = false }: { slug: string; crew?: boolean }) {
  const { user } = useAuth();
  const query = useAsyncData(() => videoOutputsApi.list(slug), [slug]);
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  const outputs = query.data?.outputs ?? [];
  const shown = outputs.filter((o) => filter === 'all' || (filter === 'approved' ? o.status === 'approved' : o.status === 'pending' || o.status === 'changes'));
  const open = outputs.find((o) => o.id === openId);
  const canUpload = user?.role !== 'viewer';
  const canReview = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const waiting = outputs.filter((o) => o.status === 'pending').length;

  return (
    <section className="stack">
      <div className="talk-head" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ fontSize: 18 }}>剪好的成品</h2>
          <small>{waiting ? `有 ${waiting} 支等你看過。` : ''}原檔留在你的電腦，這裡只收成品、封面和剪輯紀錄。</small>
        </div>
        {canUpload && !adding && <Button onClick={() => { setAdding(true); setNotice(''); }}>上傳成品</Button>}
      </div>
      {notice && <p role="status" className="review-notice" style={{ margin: 0 }}>{notice}</p>}
      {adding && (
        <UploadForm
          slug={slug}
          crew={crew}
          onCancel={() => setAdding(false)}
          onDone={() => { setAdding(false); setNotice('已上傳，等審核。'); query.reload(); }}
        />
      )}
      {query.loading && !query.data && <LoadingState />}
      {query.error && <ErrorState message={query.error} onRetry={query.reload} />}
      {query.data && outputs.length > 0 && (
        <div className="chip-row">
          {([['all', '全部'], ['pending', '待處理'], ['approved', '已核准']] as const).map(([id, label]) => (
            <button key={id} type="button" className="chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
      )}
      {query.data && !shown.length && !adding && <Card><p>{outputs.length ? '這裡沒有影片。' : '還沒有成品。上傳後，先審核才能發布、公開或給人下載。'}</p></Card>}
      <div className="out-grid">
        {shown.map((o) => (
          <button key={o.id} type="button" className="out-card" onClick={() => setOpenId(o.id)}>
            {o.coverUrl ? <img src={o.coverUrl} alt="" loading="lazy" /> : <span className="out-blank" aria-hidden="true">沒有封面</span>}
            <span className="out-text">
              <Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge>
              <strong>{o.title}</strong>
              <small>{crew && o.crewName ? `${o.crewName}　` : ''}{formatTaipei(o.createdAt)}</small>
            </span>
          </button>
        ))}
      </div>
      {open && (
        <OutputDialog
          key={open.id}
          output={open}
          crew={crew}
          canReview={canReview}
          canUpload={canUpload}
          onClose={() => setOpenId(null)}
          onChanged={query.reload}
          onRemoved={() => { setOpenId(null); setNotice('已刪除'); query.reload(); }}
        />
      )}
    </section>
  );
}

function checkVideo(file: File): string | null {
  if (!/\.mp4$/i.test(file.name) && file.type !== 'video/mp4') return '只收 MP4 影片';
  return file.size > MAX_VIDEO ? '影片超過 95MB，請先壓縮' : null;
}

function UploadForm({ slug, crew, onCancel, onDone }: { slug: string; crew: boolean; onCancel: () => void; onDone: () => void }) {
  const [form, setForm] = useState(EMPTY);
  const [video, setVideo] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [step, setStep] = useState('');
  const [error, setError] = useState('');
  // 傳到一半失敗時，再按一次沿用同一筆，不會多出一支
  const made = useRef<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!video || step) return;
    const bad = checkVideo(video);
    if (bad) { setError(bad); return; }
    setError('');
    try {
      setStep('準備中…');
      if (made.current) await videoOutputsApi.edit(made.current, form);
      else made.current = (await videoOutputsApi.create(slug, form)).id;
      if (cover) await videoOutputsApi.putFile(made.current, 'cover', cover);
      await videoOutputsApi.putFile(made.current, 'video', video, (n) => setStep(n < 100 ? `上傳影片 ${n}%` : '存檔中…'));
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : '上傳失敗，請再試一次');
      setStep('');
    }
  }

  return (
    <Card>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        <h3 style={{ fontSize: 17 }}>上傳成品</h3>
        <label className="field">影片（MP4，95MB 以內）
          <input type="file" accept="video/mp4,.mp4" onChange={(e) => { const f = e.target.files?.[0] ?? null; setVideo(f); if (f && !form.title) setForm({ ...form, title: f.name.replace(/\.[^.]+$/, '') }); }} />
        </label>
        <label className="field">封面（JPG 或 PNG，可不放）
          <input type="file" accept="image/jpeg,image/png" onChange={(e) => setCover(e.target.files?.[0] ?? null)} />
        </label>
        <Fields form={form} crew={crew} onChange={setForm} />
        {error && <p role="alert" className="talk-error">{error}</p>}
        <div className="chip-row">
          <Button type="submit" disabled={!video || !form.title.trim() || Boolean(step)}>{step || '上傳送審'}</Button>
          <Button type="button" variant="ghost" disabled={Boolean(step)} onClick={onCancel}>取消</Button>
        </div>
      </form>
    </Card>
  );
}

function Fields({ form, crew, onChange }: { form: VideoOutputInput; crew: boolean; onChange: (next: VideoOutputInput) => void }) {
  return (
    <>
      <label className="field">影片名稱
        <input value={form.title} maxLength={120} onChange={(e) => onChange({ ...form, title: e.target.value })} />
      </label>
      {crew && (
        <label className="field">工班
          <input value={form.crewName} maxLength={60} placeholder="例如：御風淨水 彥博" onChange={(e) => onChange({ ...form, crewName: e.target.value })} />
        </label>
      )}
      <label className="field">貼文文案（可之後再寫）
        <textarea rows={4} value={form.caption} maxLength={2000} onChange={(e) => onChange({ ...form, caption: e.target.value })} />
      </label>
      <label className="field">標籤
        <input value={form.hashtags} placeholder="用空格分開" onChange={(e) => onChange({ ...form, hashtags: e.target.value })} />
      </label>
      <fieldset className="field">
        <legend>送審時指定平台（核准一次就依預定時間發布；不選則只歸檔）</legend>
        {(['facebook', 'instagram', 'threads'] as OutputPlatform[]).map((p) => (
          <label key={p} style={{ marginRight: 12 }}>
            <input
              type="checkbox"
              checked={(form.platforms ?? []).includes(p)}
              onChange={(e) => {
                const cur = new Set(form.platforms ?? []);
                if (e.target.checked) cur.add(p); else cur.delete(p);
                onChange({ ...form, platforms: [...cur] });
              }}
            /> {PLATFORM[p]}
          </label>
        ))}
      </fieldset>
      <label className="field">預定發布時間（台北時間）
        <input type="datetime-local" value={form.scheduledAt ?? ''} onChange={(e) => onChange({ ...form, scheduledAt: e.target.value })} />
      </label>
      <label className="field">影片類型
        <select value={form.videoKind ?? 'short_drama'} onChange={(e) => onChange({ ...form, videoKind: e.target.value })}>
          <option value="short_drama">短影音</option>
          <option value="pain_point_video">痛點影片</option>
          <option value="repair_weekly">修繕週報</option>
          <option value="tutorial">內部教學片（只歸檔）</option>
        </select>
      </label>
    </>
  );
}

function OutputDialog({ output: first, crew, canReview, canUpload, onClose, onChanged, onRemoved }: {
  output: VideoOutput; crew: boolean; canReview: boolean; canUpload: boolean;
  onClose: () => void; onChanged: () => void; onRemoved: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [output, setOutput] = useState(first);
  const [form, setForm] = useState<VideoOutputInput | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [platforms, setPlatforms] = useState<OutputPlatform[]>([]);
  const [crewSlug, setCrewSlug] = useState(first.crewSlug ?? '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  useEffect(() => { ref.current?.showModal(); }, []);

  async function run(label: string, fn: () => Promise<VideoOutput>, message: string) {
    setBusy(label);
    setError('');
    setDone('');
    try {
      setOutput(await fn());
      setDone(message);
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '沒有成功，請再試一次');
      return false;
    } finally {
      setBusy('');
    }
  }
  const act = (label: string, body: OutputAction, message: string) =>
    run(label, async () => (await videoOutputsApi.act(output.id, body)).output, message);

  async function replace(kind: 'video' | 'cover', file: File | undefined) {
    if (!file) return;
    const bad = kind === 'video' ? checkVideo(file) : null;
    if (bad) { setError(bad); return; }
    await run('file', () => videoOutputsApi.putFile(output.id, kind, file, (n) => setDone(`上傳中 ${n}%`)), kind === 'video' ? '新版已上傳，回到待審。' : '封面已換好。');
  }
  async function remove() {
    if (!window.confirm(`要刪除「${output.title}」嗎？只會刪掉 Go 上的成品，不影響你電腦裡的檔案。`)) return;
    setBusy('remove');
    try { await videoOutputsApi.remove(output.id); onRemoved(); } catch (e) { setError(e instanceof Error ? e.message : '刪除失敗'); setBusy(''); }
  }
  async function copyDownload() {
    if (!output.downloadPath) return;
    try {
      await navigator.clipboard.writeText(new URL(output.downloadPath, window.location.origin).href);
      setDone('下載連結已複製');
    } catch {
      setError('複製失敗，請長按連結複製');
    }
  }
  const approved = output.status === 'approved';
  const locked = Boolean(busy);

  return (
    <dialog ref={ref} className="detail-dialog" aria-label={output.title} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="detail-inner">
        <div className="detail-head">
          <div>
            <Badge tone={STATUS[output.status].tone}>{STATUS[output.status].label}</Badge>
            <h2 style={{ fontSize: 18, marginTop: 6 }}>{output.title}</h2>
          </div>
          <Button variant="ghost" onClick={() => ref.current?.close()}>關閉</Button>
        </div>
        {output.videoUrl && <video key={output.videoUrl} className="out-video" src={output.videoUrl} poster={output.coverUrl ?? undefined} controls playsInline preload="metadata" />}
        {output.status === 'changes' && output.reason && <p className="notice-danger"><strong>請修改：</strong>{output.reason}</p>}
        {done && <p role="status" className="review-notice" style={{ margin: 0 }}>{done}</p>}
        {error && <p role="alert" className="notice-danger">{error}</p>}

        {form ? (
          <div className="stack">
            <Fields form={form} crew={crew} onChange={setForm} />
            <div className="chip-row">
              <Button disabled={locked || !form.title.trim()} onClick={() => void run('edit', async () => (await videoOutputsApi.edit(output.id, form)).output, '已儲存').then((ok) => { if (ok) setForm(null); })}>儲存</Button>
              <Button variant="ghost" onClick={() => setForm(null)}>取消</Button>
            </div>
          </div>
        ) : (
          <>
            {crew && output.crewName && <p>工班：{output.crewName}</p>}
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{output.caption || '還沒寫貼文文案。'}</p>
            {output.hashtags.length > 0 && <p style={{ fontSize: 14 }}>{output.hashtags.map((t) => `#${t}`).join(' ')}</p>}
            {output.scheduledAt && <p style={{ fontSize: 13 }}>預定發布：{formatTaipei(output.scheduledAt)}（台北時間）</p>}
          </>
        )}
        <p style={{ fontSize: 13 }}>
          {output.via === 'skill' ? '剪輯 Skill 上傳' : '從後台上傳'}{output.uploader ? `，${output.uploader}` : ''}，{formatTaipei(output.createdAt)}
          {output.reviewer && output.reviewedAt ? `。審核：${output.reviewer}，${formatTaipei(output.reviewedAt)}` : ''}
        </p>
        {output.editLog && <details className="fold"><summary>剪輯紀錄</summary><pre className="out-log">{prettyLog(output.editLog)}</pre></details>}

        {!approved && !form && (
          <div className="stack">
            {canReview && output.status === 'pending' && (reason === null ? (
              <div className="chip-row detail-actions">
                <Button disabled={locked} onClick={() => void act('approve', { action: 'approve', revision: output.revision }, '已核准，可以選要放到哪裡了。')}>{busy === 'approve' ? '核准中…' : '核准'}</Button>
                <Button variant="secondary" disabled={locked} onClick={() => setReason('')}>請修改</Button>
                <Button variant="ghost" disabled={locked} onClick={() => void act('declined', { action: 'declined', reason: '' }, '已標成不採用。')}>不採用</Button>
              </div>
            ) : (
              <>
                <label className="field">要改哪裡
                  <textarea rows={3} maxLength={500} value={reason} placeholder="例如：第 12 秒的店名打錯了" onChange={(e) => setReason(e.target.value)} />
                </label>
                <div className="chip-row">
                  <Button disabled={locked || !reason.trim()} onClick={() => void act('changes', { action: 'changes', reason }, '已退回修改。').then((ok) => { if (ok) setReason(null); })}>送出</Button>
                  <Button variant="ghost" onClick={() => setReason(null)}>取消</Button>
                </div>
              </>
            ))}
            {canUpload && (
              <div className="chip-row" style={{ alignItems: 'center' }}>
                <Button variant="secondary" disabled={locked} onClick={() => setForm({
                    title: output.title, caption: output.caption, hashtags: output.hashtags.join(' '),
                    crewName: output.crewName, crewSlug: output.crewSlug ?? '',
                    platforms: output.platforms ?? [], scheduledAt: output.scheduledAt ? toTaipeiInput(output.scheduledAt) : '',
                    videoKind: output.videoKind ?? 'short_drama',
                  })}>改文字與發布設定</Button>
                <label className="chip">換影片<input type="file" hidden accept="video/mp4,.mp4" disabled={locked} onChange={(e) => void replace('video', e.target.files?.[0])} /></label>
                <label className="chip">換封面<input type="file" hidden accept="image/jpeg,image/png" disabled={locked} onChange={(e) => void replace('cover', e.target.files?.[0])} /></label>
                {canReview && <Button variant="ghost" disabled={locked} onClick={() => void remove()}>刪除</Button>}
              </div>
            )}
          </div>
        )}

        {approved && canReview && (
          <div className="stack">
            <h3 style={{ fontSize: 16 }}>要放到哪裡</h3>
            <div className="out-dest">
              <strong>發社群</strong>
              <p>會在待審各建一篇貼文，你再決定時間。</p>
              <div className="chip-row">
                {(Object.keys(PLATFORM) as OutputPlatform[]).map((p) => (output.social.includes(p)
                  ? <Badge key={p} tone="success">{PLATFORM[p]} 已送</Badge>
                  : <button key={p} type="button" className="chip" aria-pressed={platforms.includes(p)} onClick={() => setPlatforms((l) => (l.includes(p) ? l.filter((x) => x !== p) : [...l, p]))}>{PLATFORM[p]}</button>
                ))}
              </div>
              <div className="chip-row" style={{ alignItems: 'center' }}>
                {output.social.length < 3 && <Button disabled={locked || !platforms.length} onClick={() => void act('social', { action: 'social', platforms }, '已送進待審。').then((ok) => { if (ok) setPlatforms([]); })}>{busy === 'social' ? '處理中…' : '送進待審'}</Button>}
                {output.social.length > 0 && <Link to={`/${output.brandSlug}/contents`}>去待審</Link>}
              </div>
            </div>
            {crew && (
              <div className="out-dest">
                <strong>公開工班頁</strong>
                {output.crewPage ? (
                  <>
                    <p>現在公開在 <a href={`/crews/${output.crewSlug}`} target="_blank" rel="noreferrer">{ALLIANCE_CREWS.find((c) => c.slug === output.crewSlug)?.name ?? '工班頁'}</a>。</p>
                    <div><Button variant="secondary" disabled={locked} onClick={() => void act('crew', { action: 'crew_page', on: false }, '已從公開頁拿掉。')}>從公開頁拿掉</Button></div>
                  </>
                ) : (
                  <div className="chip-row" style={{ alignItems: 'center' }}>
                    <select aria-label="放到哪個工班的頁面" className="chip" value={crewSlug} onChange={(e) => setCrewSlug(e.target.value)}>
                      <option value="">選工班</option>
                      {ALLIANCE_CREWS.map((c) => <option key={c.slug} value={c.slug}>{c.name}　{c.person}</option>)}
                    </select>
                    <Button variant="secondary" disabled={locked || !crewSlug} onClick={() => void act('crew', { action: 'crew_page', on: true, crewSlug }, '已放到公開工班頁。')}>放上去</Button>
                  </div>
                )}
              </div>
            )}
            <div className="out-dest">
              <strong>{crew ? '給工班下載' : '給別人下載'}</strong>
              {output.downloadPath ? (
                <>
                  <p style={{ overflowWrap: 'anywhere' }}><a href={output.downloadPath} target="_blank" rel="noreferrer">打開下載頁</a>。有連結就能下載，不用登入。</p>
                  <div className="chip-row">
                    <Button variant="secondary" onClick={() => void copyDownload()}>複製連結</Button>
                    <Button variant="ghost" disabled={locked} onClick={() => void act('download', { action: 'download', on: false }, '連結已關閉。')}>關閉連結</Button>
                  </div>
                </>
              ) : <div><Button variant="secondary" disabled={locked} onClick={() => void act('download', { action: 'download', on: true }, '下載連結做好了。')}>產生下載連結</Button></div>}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

function prettyLog(log: string): string {
  try { return JSON.stringify(JSON.parse(log), null, 1); } catch { return log; }
}
