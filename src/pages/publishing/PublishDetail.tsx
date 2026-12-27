import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/lib/api';
import { formatTaipei, fromTaipeiInput, toTaipeiInput } from '@/lib/time';
import { METHOD_LABEL, PLATFORM_NAME, problemText, statusOf, titleOf } from '@/pages/publishing/publish-entry';
import type { PublishEntry } from '@/types';

/** 行程表和發布紀錄共用的明細。還沒發出或失敗的可以改文案、改時間、取消、重新發布。 */
export function PublishDetail({ entry, onClose, onDone }: {
  entry: PublishEntry;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { user } = useAuth();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canManage = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const editable = canManage && (entry.status === 'scheduled' || entry.status === 'failed');
  const failed = entry.status === 'failed';
  // 執行端送來的稿只有文案；Threads 發文時不帶主題標籤
  const hasTitle = Boolean(entry.contentId);
  const hasTags = hasTitle && entry.platform !== 'threads' && entry.platform !== 'website';
  const start = {
    title: entry.title ?? '',
    body: entry.body ?? '',
    tags: (entry.hashtags ?? []).map((h) => `#${h.replace(/^#/, '')}`).join(' '),
    when: entry.scheduledAt ? toTaipeiInput(entry.scheduledAt) : '',
  };
  const [draft, setDraft] = useState(start);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const changed = {
    title: hasTitle && draft.title !== start.title,
    body: draft.body !== start.body,
    tags: hasTags && draft.tags !== start.tags,
    when: draft.when !== start.when,
  };
  const dirty = editable && Object.values(changed).some(Boolean);
  const at = fromTaipeiInput(draft.when);
  const late = changed.when && (!at || Date.parse(at) < Date.now());
  const empty = !draft.body.trim() || (hasTitle && !draft.title.trim());
  const status = statusOf(entry);

  const close = () => {
    if (busy || (dirty && !window.confirm('修改還沒儲存，要關掉嗎？'))) return;
    onClose();
  };

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setError(null);
    try {
      onDone(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失敗，請再試一次');
      setBusy(null);
    }
  }

  const save = () => run('save', async () => {
    await api.updateScheduledPost(entry.brandSlug, entry.id, {
      ...(changed.title ? { title: draft.title } : {}),
      ...(changed.body ? { body: draft.body } : {}),
      ...(changed.tags ? { hashtags: draft.tags } : {}),
      ...(changed.when && at ? { scheduledAt: at } : {}),
    });
    return changed.when ? `已儲存，改到 ${formatTaipei(at)} 發出` : failed ? '已儲存，還沒重新發布' : '已儲存';
  });
  const retry = () => run('retry', async () => {
    await api.retrySchedule(entry.brandSlug, entry.id);
    return '已重新排入，幾分鐘內會發出';
  });
  const cancel = () => {
    if (!window.confirm(hasTitle ? '要取消這篇排程嗎？稿子會回到待審，不會發出。' : '要取消這篇排程嗎？取消後不會發出。')) return;
    void run('cancel', async () => {
      const res = await api.unscheduleJob(entry.brandSlug, entry.id);
      return res.status === 'pending_review' ? '已取消排程，稿子回到待審' : '已取消這篇排程';
    });
  };

  return (
    <dialog
      ref={dialogRef}
      className="detail-dialog"
      aria-label="貼文明細"
      onCancel={(e) => { e.preventDefault(); close(); }}
      onClick={(e) => { if (e.target === dialogRef.current) close(); }}
    >
      <div className="detail-inner">
        <div className="detail-head">
          <div className="chip-row">
            <Badge tone={status.tone}>{status.label}</Badge>
            <Badge>{PLATFORM_NAME[entry.platform] ?? entry.platform}</Badge>
            <Badge>{METHOD_LABEL[entry.method]}</Badge>
          </div>
          <Button variant="ghost" onClick={close}>關閉</Button>
        </div>

        {(!editable || !hasTitle) && <h2>{titleOf(entry)}</h2>}

        <dl className="detail-meta">
          <div><dt>品牌</dt><dd>{entry.brandName}</dd></div>
          {entry.publishedAt
            ? <div><dt>{entry.status === 'cancelled' ? '下架時間' : '發布時間'}</dt><dd>{formatTaipei(entry.publishedAt)}</dd></div>
            : entry.scheduledAt && <div><dt>預計時間</dt><dd>{formatTaipei(entry.scheduledAt)}</dd></div>}
          {entry.status === 'published' && <div><dt>發布人</dt><dd>{entry.publishedByName ?? '照排程自動發布'}</dd></div>}
        </dl>

        {entry.url && <p><a href={entry.url} target="_blank" rel="noreferrer">打開已發布的內容</a></p>}

        {failed && (
          <div className="notice-danger">
            <strong>沒有發出去</strong>
            <p>{entry.problem ? problemText(entry.problem) : '平台沒有回傳原因。'}</p>
          </div>
        )}
        {entry.status === 'scheduled' && entry.problem && (
          <div className="notice-warn"><strong>還沒送進 Buffer，會自動再試</strong><p>{problemText(entry.problem)}</p></div>
        )}

        {entry.mediaUrl && (
          <div className="review-media">
            {entry.mediaKind === 'video'
              ? <video src={entry.mediaUrl} controls playsInline preload="metadata" />
              : <img src={entry.mediaUrl} alt="這篇的配圖" />}
          </div>
        )}

        {editable ? (
          <>
            {hasTitle && (
              <label className="field">標題
                <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
              </label>
            )}
            <label className="field">文案
              <textarea rows={9} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} />
            </label>
            {hasTags && (
              <label className="field">主題標籤
                <input value={draft.tags} placeholder="用空白隔開" onChange={(e) => setDraft({ ...draft, tags: e.target.value })} />
              </label>
            )}
            {entry.replyBody && <div className="review-body"><p><small>第二則串文</small>{'\n'}{entry.replyBody}</p></div>}
            <label className="field">發文時間
              <input type="datetime-local" value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} />
              {late && <small>這個時間已經過了，請改晚一點。</small>}
            </label>
          </>
        ) : (
          <div className="review-body">
            <p>{entry.body || '這筆沒有內文。'}</p>
            {entry.replyBody && <p className="review-reply"><small>第二則串文</small>{entry.replyBody}</p>}
            {start.tags && <p style={{ color: 'var(--color-primary)' }}>{start.tags}</p>}
          </div>
        )}

        {error && <p role="alert" style={{ color: 'var(--color-danger-text)', fontSize: 14 }}>{error}</p>}

        {editable && (
          <div className="review-buttons detail-actions">
            {failed && !dirty && (
              <Button disabled={busy !== null} onClick={() => void retry()}>{busy === 'retry' ? '處理中…' : '重新發布'}</Button>
            )}
            {(!failed || dirty) && (
              <Button disabled={busy !== null || !dirty || late || empty} onClick={() => void save()}>{busy === 'save' ? '儲存中…' : '儲存修改'}</Button>
            )}
            <Button variant="danger" disabled={busy !== null} onClick={cancel}>{busy === 'cancel' ? '取消中…' : '取消排程'}</Button>
            {entry.contentId && entry.status === 'scheduled' && (
              <small>要換圖或請 AI 重寫：先取消排程，再到<Link to={`/${entry.brandSlug}/contents`}>待審</Link>按「請修改」。</small>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}
