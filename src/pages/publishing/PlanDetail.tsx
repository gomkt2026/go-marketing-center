import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/context/AuthContext';
import { ApiError, planApi, type PlanFields, type PostMediaItem } from '@/lib/api';
import { formatTaipei, fromTaipeiInput, toTaipeiInput } from '@/lib/time';
import { FORMAT_NAME, MODE_NAME, SOCIAL, stageOf } from '@/pages/publishing/plan-entry';
import { PLATFORM_NAME } from '@/pages/publishing/publish-entry';
import type { PlanEntry, PlanFormat, PlanMode } from '@/types';

const MODE_HINT: Record<PlanMode, string> = {
  go: '10 分鐘內開始寫文案和做圖，完成後送待審。',
  external: '開放給你連接的 AI 領取，做好後交回這一篇，再送待審。',
  existing: '從素材庫選或上傳圖片、影片，寫好文案就送待審。',
};
const VIDEO_KINDS = [['', '一般影片'], ['short_drama', '短劇'], ['pain_point_video', '痛點影片'], ['repair_weekly', '每週維修']];

/** 還沒核准的行程：看原因、改時間主題、刪除、選怎麼產內容。entry 是空的代表新增。 */
export function PlanDetail({ slug, entry, startAt, onClose, onDone }: {
  slug: string;
  entry: PlanEntry | null;
  /** 新增時預設的時間 */
  startAt: string;
  onClose: () => void;
  onDone: (message: string, at?: string) => void;
}) {
  const { user } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canEdit = user?.role !== 'viewer';
  const stage = entry && stageOf(entry);
  const working = entry?.stage === 'working';
  // 沒有行程資料的退回稿，是外部 AI 臨時送審的，只能等它重送或刪除
  const planned = !entry || entry.source === 'plan';
  const start = {
    title: entry?.title ?? '', when: toTaipeiInput(entry?.at ?? startAt), platforms: entry?.platforms ?? ['instagram', 'facebook'],
    format: entry?.format ?? 'image' as PlanFormat, note: entry?.note ?? '',
  };
  const [draft, setDraft] = useState(start);
  const [composing, setComposing] = useState(false);
  const [body, setBody] = useState(entry?.body ?? '');
  const [chosen, setChosen] = useState<PostMediaItem[]>([]);
  const [videoKind, setVideoKind] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const changed: PlanFields = {
    ...(draft.title !== start.title ? { title: draft.title } : {}),
    ...(draft.when !== start.when ? { at: fromTaipeiInput(draft.when) ?? '' } : {}),
    ...(draft.platforms.join() !== start.platforms.join() ? { platforms: draft.platforms } : {}),
    ...(draft.format !== start.format ? { format: draft.format } : {}),
    ...(draft.note !== start.note ? { note: draft.note } : {}),
  };
  const dirty = Object.keys(changed).length > 0;
  const at = fromTaipeiInput(draft.when);
  const late = !at || Date.parse(at) < Date.now();
  const needsMedia = draft.format === 'text' && draft.platforms.includes('instagram');
  const invalid = late || !draft.title.trim() || !draft.platforms.length || needsMedia;
  const fields = { title: draft.title, at: at ?? '', platforms: draft.platforms, format: draft.format, note: draft.note };

  const close = () => {
    const unsaved = (entry ? dirty : draft.title.trim() !== '') || (composing && (body !== (entry?.body ?? '') || chosen.length > 0));
    if (busy || (unsaved && !window.confirm('內容還沒儲存，要關掉嗎？'))) return;
    onClose();
  };

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失敗，請再試一次');
    } finally {
      setBusy(null);
    }
  }

  /** 撞期或主題重複時先問，使用者說要放才放 */
  async function withForce<T>(fn: (force: boolean) => Promise<T>): Promise<T | null> {
    try {
      return await fn(false);
    } catch (e) {
      if (!(e instanceof ApiError) || !e.data?.conflict) throw e;
      if (!window.confirm(`${e.message}。\n\n還是要這樣排嗎？`)) return null;
      return fn(true);
    }
  }

  const save = () => run('save', async () => {
    const saved = await withForce((force) => (
      entry ? planApi.update(slug, entry.id, { ...changed, force }) : planApi.create(slug, { ...fields, force })
    ));
    if (saved) onDone(entry ? '已儲存' : `已加到行程，${formatTaipei(at)}。接著選怎麼產內容`, at ?? undefined);
  });
  const adopt = (mode: PlanMode) => run(mode, async () => {
    if (!entry) return;
    const res = await planApi.adopt(slug, mode, { ids: [entry.id] });
    if (!res.adopted.length) throw new Error(res.skipped[0]?.reason ?? '這篇剛剛被更新了，請重新整理');
    onDone(mode === 'go' ? '已交給 Go，10 分鐘內開始，完成後會在待審' : '已開放給外部 AI 領取，交稿後會在待審');
  });
  const remove = () => {
    if (!entry || !window.confirm('要從行程刪除這篇嗎？')) return;
    void run('remove', async () => { await planApi.remove(slug, entry.id); onDone('已從行程刪除'); });
  };
  const takeBack = () => entry && run('back', async () => {
    await planApi.takeBack(slug, entry.id);
    onDone('已收回，可以重新選怎麼產內容');
  });
  const writeCopy = () => run('copy', async () => {
    const res = await planApi.writeCopy(slug, { ...fields, mediaNames: chosen.map((item) => item.name).join('、') });
    setBody([res.body, res.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ')].filter(Boolean).join('\n\n'));
  });
  const compose = () => run('compose', async () => {
    const content = { ...(entry ? { id: entry.id } : fields), body, hashtags: [], assetIds: chosen.map((item) => item.id), videoKind };
    const sent = await withForce((force) => planApi.compose(slug, { ...content, force }));
    if (sent) onDone(['已送待審，核准後才會照時間發布', ...(sent.notes ?? [])].join('。'), at ?? undefined);
  });

  const produce = canEdit && planned && !working;
  const hasVideo = chosen.some((item) => item.kind === 'video');

  return (
    <dialog
      ref={dialogRef}
      className="detail-dialog"
      aria-label={entry ? '行程明細' : '新增行程'}
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === dialogRef.current) close(); }}
    >
      <div className="detail-inner">
        <div className="detail-head">
          {entry && stage ? (
            <div className="chip-row">
              <Badge tone={stage.tone}>{stage.label}</Badge>
              {entry.format && <Badge>{FORMAT_NAME[entry.format]}</Badge>}
              {entry.mode && entry.stage !== 'suggested' && <Badge>{MODE_NAME[entry.mode]}</Badge>}
              {entry.origin === 'external' && <Badge>外部 AI 建議</Badge>}
            </div>
          ) : <h2>新增行程</h2>}
          <Button variant="ghost" onClick={close}>關閉</Button>
        </div>

        {entry?.error && <div className="notice-danger"><strong>上次沒有做好</strong><p>{entry.error}</p></div>}
        {entry?.feedback && <div className="notice-warn"><strong>審核意見</strong><p>{entry.feedback}</p></div>}
        {entry?.reason && <div><strong style={{ fontSize: 14 }}>為什麼建議這篇</strong><p style={{ fontSize: 14, lineHeight: 1.7 }}>{entry.reason}</p></div>}
        {(entry?.pillar || entry?.hook || entry?.cta) && (
          <dl className="detail-meta">
            {entry.pillar && <div><dt>內容支柱</dt><dd>{entry.pillar}</dd></div>}
            {entry.hook && <div><dt>第一句</dt><dd>{entry.hook}</dd></div>}
            {entry.cta && <div><dt>行動呼籲</dt><dd>{entry.cta}</dd></div>}
          </dl>
        )}

        {canEdit && planned ? (
          <>
            <label className="field">主題
              <input value={draft.title} maxLength={120} disabled={working} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            </label>
            <label className="field">發布時間（台灣）
              <input type="datetime-local" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} />
              {late && <small>這個時間已經過了，請改晚一點。</small>}
            </label>
            <div className="field">平台
              <div className="chip-row" role="group" aria-label="發布平台">
                {SOCIAL.map((p) => (
                  <button
                    key={p} type="button" className="chip" disabled={working} aria-pressed={draft.platforms.includes(p)}
                    onClick={() => setDraft({ ...draft, platforms: SOCIAL.filter((x) => (x === p) !== draft.platforms.includes(x)) })}
                  >{PLATFORM_NAME[p]}</button>
                ))}
              </div>
            </div>
            <div className="field">形式
              <div className="chip-row" role="group" aria-label="形式">
                {(Object.keys(FORMAT_NAME) as PlanFormat[]).map((f) => (
                  <button key={f} type="button" className="chip" disabled={working} aria-pressed={draft.format === f} onClick={() => setDraft({ ...draft, format: f })}>{FORMAT_NAME[f]}</button>
                ))}
              </div>
              {needsMedia && <small>Instagram 一定要有圖片或影片，請換形式或取消 Instagram。</small>}
            </div>
            <label className="field">補充說明（選填）
              <textarea rows={2} value={draft.note} maxLength={1000} disabled={working} placeholder="想強調的重點，AI 產內容時會看" onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
            </label>
          </>
        ) : entry && (
          <dl className="detail-meta">
            <div><dt>主題</dt><dd>{entry.title}</dd></div>
            <div><dt>預計時間</dt><dd>{formatTaipei(entry.at)}</dd></div>
            <div><dt>平台</dt><dd>{entry.platforms.map((p) => PLATFORM_NAME[p] ?? p).join('、')}</dd></div>
          </dl>
        )}

        {!planned && <p style={{ fontSize: 14 }}>這篇是外部 AI 送來的。它改好後用同一個編號重送，就會回到待審。</p>}
        {working && entry?.by === 'external' && <p style={{ fontSize: 14 }}>外部 AI 在 {formatTaipei(entry.claimedAt)} 領取。交稿後會出現在待審。</p>}
        {entry?.stage === 'assigned' && entry.mode === 'external' && (
          <p style={{ fontSize: 14 }}>到你連接的 AI 說：「看 Go 行程，領取可以做的工作，做好後交回。」</p>
        )}

        {error && <p role="alert" style={{ color: 'var(--color-danger-text)', fontSize: 14 }}>{error}</p>}

        {produce && entry && !composing && !dirty && (
          <section className="plan-modes" aria-label="怎麼產內容">
            <strong>{entry.stage === 'suggested' ? '採用這篇，內容怎麼來？' : '換個方式產內容'}</strong>
            {(['go', 'external', 'existing'] as PlanMode[]).map((mode) => {
              const noVideo = mode === 'go' && draft.format === 'video';
              return (
                <button key={mode} type="button" disabled={busy !== null || invalid || noVideo} onClick={() => (mode === 'existing' ? setComposing(true) : void adopt(mode))}>
                  <b>{busy === mode ? '處理中…' : MODE_NAME[mode]}</b>
                  <span>{noVideo ? 'Go 還不能做短影音，請選另外兩種。' : MODE_HINT[mode]}</span>
                </button>
              );
            })}
          </section>
        )}

        {produce && composing && (
          <section className="plan-compose" aria-label="使用現有素材">
            <MediaPicker slug={slug} chosen={chosen} onChange={setChosen} disabled={busy !== null} />
            {hasVideo && (
              <label className="field">影片類型
                <select value={videoKind} onChange={(e) => setVideoKind(e.target.value)}>
                  {VIDEO_KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            )}
            <label className="field">文案
              <textarea rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
            </label>
            <div className="review-buttons">
              <Button variant="secondary" disabled={busy !== null || !draft.title.trim()} onClick={() => void writeCopy()}>{busy === 'copy' ? '寫作中…' : body.trim() ? '請 AI 重寫' : '請 AI 寫文案'}</Button>
              <Button disabled={busy !== null || invalid || !body.trim() || (entry !== null && dirty)} onClick={() => void compose()}>{busy === 'compose' ? '送出中…' : '送待審'}</Button>
              <Button variant="ghost" disabled={busy !== null} onClick={() => setComposing(false)}>返回</Button>
            </div>
            {entry && dirty && <small>主題或時間改過，請先按「儲存修改」。</small>}
          </section>
        )}

        {canEdit && (!composing || (entry && dirty)) && (
          <div className="review-buttons detail-actions">
            {entry
              ? dirty && <Button disabled={busy !== null || invalid} onClick={() => void save()}>{busy === 'save' ? '儲存中…' : '儲存修改'}</Button>
              : <>
                <Button disabled={busy !== null || invalid} onClick={() => void save()}>{busy === 'save' ? '新增中…' : '加到行程'}</Button>
                <Button variant="secondary" disabled={busy !== null || invalid} onClick={() => setComposing(true)}>直接放素材和文案</Button>
              </>}
            {working && entry?.by === 'external' && <Button variant="secondary" disabled={busy !== null} onClick={() => void takeBack()}>收回這篇</Button>}
            {entry && <Button variant="danger" disabled={busy !== null} onClick={remove}>{busy === 'remove' ? '刪除中…' : '刪除'}</Button>}
          </div>
        )}
      </div>
    </dialog>
  );
}

function MediaPicker({ slug, chosen, onChange, disabled }: {
  slug: string; chosen: PostMediaItem[]; onChange: (items: PostMediaItem[]) => void; disabled: boolean;
}) {
  const [items, setItems] = useState<PostMediaItem[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    planApi.media(slug).then((res) => { if (!gone) setItems(res.items); })
      .catch((e: unknown) => { if (!gone) { setItems([]); setError(e instanceof Error ? e.message : '素材讀不到'); } });
    return () => { gone = true; };
  }, [slug]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setError(null);
    const added: PostMediaItem[] = [];
    try {
      for (const file of Array.from(files)) added.push(await planApi.uploadMedia(slug, file));
    } catch (e) {
      setError(e instanceof Error ? e.message : '上傳沒有成功');
    } finally {
      setItems((list) => [...added, ...(list ?? [])]);
      onChange([...chosen, ...added]);
      setUploading(false);
    }
  };

  return (
    <div className="field">圖片和影片
      <small>點選的順序就是貼文裡的順序。純文字可以不選。</small>
      <label className="media-upload">
        <input type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm" disabled={disabled || uploading} onChange={(e) => { void upload(e.target.files); e.target.value = ''; }} />
        <span>{uploading ? '上傳中，請不要關掉…' : '上傳圖片或影片'}</span>
      </label>
      {error && <small role="alert" style={{ color: 'var(--color-danger-text)' }}>{error}</small>}
      {!items ? <small>載入素材…</small> : !items.length ? <small>素材庫還沒有圖片或影片。</small> : (
        <div className="media-grid">
          {items.map((item) => {
            const order = chosen.findIndex((x) => x.id === item.id);
            return (
              <button
                key={item.id} type="button" aria-pressed={order !== -1} aria-label={`${item.kind === 'video' ? '影片' : '圖片'}：${item.name}`} disabled={disabled}
                onClick={() => onChange(order === -1 ? [...chosen, item] : chosen.filter((x) => x.id !== item.id))}
              >
                {item.kind === 'video' ? <video src={`${item.url}#t=0.1`} preload="metadata" muted playsInline /> : <img src={item.url} alt="" loading="lazy" />}
                {order !== -1 && <b>{order + 1}</b>}
                <span>{item.kind === 'video' ? '影片 · ' : ''}{item.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
