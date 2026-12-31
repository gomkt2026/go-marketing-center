import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ApiError, planApi, websiteApi, type WebsiteImage } from '@/lib/api';

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`detail-dialog${wide ? ' wide' : ''}`}
      aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      <div className="detail-inner">
        <div className="detail-head"><h2>{title}</h2><Button variant="ghost" onClick={onClose}>關閉</Button></div>
        {children}
      </div>
    </dialog>
  );
}

/** 從素材庫選圖、上傳、或貼網址。photosOnly 的位置不列 AI 圖。 */
export function ImageDialog({ slug, websiteId, photosOnly, multiple, onPick, onClose }: {
  slug: string;
  websiteId: string;
  photosOnly?: boolean;
  multiple?: boolean;
  onPick: (urls: string[]) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<WebsiteImage[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    websiteApi.images(slug, websiteId).then((r) => setItems(r.items)).catch((e) => { setItems([]); setError(e instanceof ApiError ? e.message : '素材載入失敗'); });
  }, [slug, websiteId]);

  const take = (picked: string) => {
    if (!multiple) return onPick([picked]);
    return setChosen((list) => (list.includes(picked) ? list.filter((u) => u !== picked) : [...list, picked]));
  };
  const upload = async (files: File[]) => {
    setUploading(true);
    setError('');
    try {
      for (const file of files) {
        const item = await planApi.uploadMedia(slug, file);
        setItems((list) => [{ id: item.id, name: item.name, url: item.url, ai: false }, ...(list ?? [])]);
        if (multiple) setChosen((list) => [...list, item.url]);
        else { onPick([item.url]); return; }
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '上傳沒有成功，請再試一次');
    } finally {
      setUploading(false);
    }
  };
  const shown = (items ?? []).filter((i) => !photosOnly || !i.ai);
  const validUrl = /^https?:\/\/\S+$/.test(url.trim());
  return (
    <Dialog title={multiple ? '選照片（可以選多張）' : '選圖片'} onClose={onClose}>
      {photosOnly && <p className="muted">這裡請放真實照片。官網的 AI 圖不會列出來，其他圖請確認是實際拍的再用。</p>}
      <div className="field">
        <label className="media-upload">
          {uploading ? '上傳中…' : '上傳圖片'}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple={multiple}
            disabled={uploading}
            onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ''; if (files.length) void upload(files); }}
          />
        </label>
      </div>
      {error && <p role="alert" style={{ margin: 0, fontSize: 14, color: 'var(--color-danger-text)' }}>{error}</p>}
      {items === null ? <p className="muted">載入素材中…</p> : shown.length === 0 ? <p className="muted">素材庫還沒有圖片，先上傳一張。</p> : (
        <div className="media-grid site-media">
          {shown.map((item) => (
            <button key={item.id} type="button" aria-pressed={chosen.includes(item.url)} title={item.name} onClick={() => take(item.url)}>
              <img src={item.url} alt="" loading="lazy" />
              {chosen.includes(item.url) && <b>{chosen.indexOf(item.url) + 1}</b>}
              <span>{item.ai ? 'AI｜' : ''}{item.name.replace(/^官網 AI 圖｜/, '')}</span>
            </button>
          ))}
        </div>
      )}
      <form className="image-url" onSubmit={(e) => { e.preventDefault(); if (validUrl) onPick([url.trim()]); }}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="或貼上圖片網址 https://" aria-label="圖片網址" />
        <Button type="submit" variant="secondary" disabled={!validUrl}>使用網址</Button>
      </form>
      {multiple && <div><Button disabled={!chosen.length} onClick={() => onPick(chosen)}>{chosen.length ? `加入 ${chosen.length} 張` : '先選照片'}</Button></div>}
    </Dialog>
  );
}

export interface ImageJob { busy: boolean; error?: string }

export function ImageField({ label, value, slug, websiteId, onChange, disabled, contain, generate, job }: {
  label: string;
  value: string;
  slug: string;
  websiteId: string;
  onChange: (url: string) => void;
  disabled?: boolean;
  contain?: boolean;
  /** 有給才會出現「AI 產圖」；沒給的位置只收真實照片 */
  generate?: (hint: string) => void;
  job?: ImageJob;
}) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [hint, setHint] = useState('');
  return (
    <div className="image-field">
      <span className="image-label">{label}{job?.busy && <Badge tone="primary">產圖中</Badge>}</span>
      <div className="image-row">
        <div className={`image-thumb${contain ? ' contain' : ''}`}>{value ? <img src={value} alt={`目前的${label}`} /> : <span>還沒有圖</span>}</div>
        {!disabled && (
          <div className="image-actions">
            <Button variant="secondary" onClick={() => setOpen(true)}>{value ? '換一張' : '選圖片'}</Button>
            {generate && <Button variant="secondary" disabled={job?.busy} onClick={() => setAsking(!asking)}>{job?.busy ? '產圖中…' : 'AI 產圖'}</Button>}
            {value && <Button variant="ghost" onClick={() => onChange('')}>移除</Button>}
          </div>
        )}
      </div>
      {asking && !job?.busy && generate && (
        <form className="image-ask" onSubmit={(e) => { e.preventDefault(); setAsking(false); generate(hint); }}>
          <label>
            想要什麼畫面（選填）
            <textarea rows={2} maxLength={300} value={hint} onChange={(e) => setHint(e.target.value)} placeholder="例如：師傅蹲在廚房水槽下檢查水管，白天自然光" />
          </label>
          <p className="muted">AI 圖是情境示意，不要拿來當完工案例。每產一張都會用到 AI 額度。</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button type="submit">產一張</Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>取消</Button>
          </div>
        </form>
      )}
      {job?.busy && <p className="muted" role="status">正在產圖，可以先改別的地方，好了會自動放進來。</p>}
      {job?.error && <p role="alert" style={{ margin: 0, fontSize: 13, color: 'var(--color-danger-text)' }}>{job.error}</p>}
      {open && <ImageDialog slug={slug} websiteId={websiteId} photosOnly={!generate} onClose={() => setOpen(false)} onPick={([url]) => { onChange(url); setOpen(false); }} />}
    </div>
  );
}
