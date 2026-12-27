import { useState, type FormEvent } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { briefingCatalog, slideImage } from '@/data/briefings';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { BrandDocument } from '@/types';
import { CompanyProfileCard } from './CompanyProfileCard';

/** 簡報：組織共用的，和這個品牌自己上傳的。 */
export function BrandBriefings() {
  const { brand: slug = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = brandBySlug(slug);
  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  const view = params.get('view') === 'org' ? 'org' : 'brand';
  const orgName = brand.organizationName ?? '組織';

  return (
    <div className="stack">
      <PageHeader title="簡報" subtitle={view === 'org' ? `${orgName} 底下的品牌共用這些簡報和影片。` : `${brand.name} 自己的公司介紹、產品簡報和傳單。`} />
      <div className="chip-row">
        <button type="button" className="chip" aria-pressed={view === 'brand'} onClick={() => setParams({}, { replace: true })}>品牌簡報</button>
        <button type="button" className="chip" aria-pressed={view === 'org'} onClick={() => setParams({ view: 'org' }, { replace: true })}>組織簡報</button>
      </div>
      {view === 'org'
        ? <OrgBriefings has={brand.organizationSlug === 'jiangguan'} orgName={orgName} />
        : <BrandFiles key={slug} slug={slug} name={brand.name} />}
    </div>
  );
}

function CopyLink({ path }: { path: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'fail'>('idle');
  return (
    <Button
      variant="ghost"
      onClick={() => {
        void navigator.clipboard.writeText(new URL(path, window.location.origin).href).then(() => setState('done'), () => setState('fail'));
        window.setTimeout(() => setState('idle'), 2000);
      }}
    >
      {state === 'done' ? '已複製' : state === 'fail' ? '複製失敗' : '複製連結'}
    </Button>
  );
}

function OrgBriefings({ has, orgName }: { has: boolean; orgName: string }) {
  if (!has) return <Card><p>{orgName} 目前沒有共用的簡報。自己品牌的簡報可以放在「品牌簡報」。</p></Card>;
  const { decks, films, shorts } = briefingCatalog('zh');
  const videos = [...films, ...shorts];
  return (
    <>
      <p style={{ fontSize: 14 }}>這些都是公開的，不用登入，有連結就能看。<a href="/briefings" target="_blank" rel="noreferrer">看公開頁</a></p>
      <div className="brief-grid">
        {decks.map((deck) => (
          <Card key={deck.slug}>
            <img className="brief-cover" src={slideImage(deck.slug, 0)} alt="" loading="lazy" />
            <div className="chip-row">
              <Badge tone="success">公開</Badge>
              {deck.slug === 'fixercowork' && <Badge tone="accent">待確認是否繼續公開</Badge>}
            </div>
            <h2 style={{ fontSize: 17, margin: '8px 0 4px' }}>{deck.title}</h2>
            <p style={{ fontSize: 14 }}>{deck.summary}</p>
            <p style={{ fontSize: 13, marginTop: 4 }}>{deck.slides.length} 頁，更新 {deck.updated}</p>
            <div className="chip-row" style={{ marginTop: 12 }}>
              <a className="chip" href={`/briefings/${deck.slug}/play`} target="_blank" rel="noreferrer">打開簡報</a>
              <CopyLink path={`/briefings/${deck.slug}/play`} />
            </div>
          </Card>
        ))}
      </div>
      <Card>
        <h2 style={{ fontSize: 17, marginBottom: 10 }}>影片</h2>
        <ul className="brief-list">
          {videos.map((film) => (
            <li key={film.slug}>
              <div>
                <a href={`/briefings/watch/${film.slug}`} target="_blank" rel="noreferrer">{film.title}</a>
                <small>{film.duration}　{film.summary}</small>
              </div>
              <CopyLink path={`/briefings/watch/${film.slug}`} />
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function isBriefing(doc: BrandDocument): boolean {
  if (!doc.fileUrl?.startsWith('/api/media/') && !doc.fileName) return false;
  return ['presentation', 'pdf', 'dm', 'image'].includes(doc.sourceType);
}

function BrandFiles({ slug, name }: { slug: string; name: string }) {
  const docs = useAsyncData(() => api.listBrandDocuments(slug), [slug]);
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const files = (docs.data?.documents ?? []).filter(isBriefing);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try { setNotice(await fn()); docs.reload(); } catch (e) { setError(e instanceof Error ? e.message : '沒有成功，請再試一次'); } finally { setBusy(false); }
  }
  function upload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    if (file.size > 40 * 1024 * 1024) { setError('檔案超過 40MB，請先壓縮再上傳'); return; }
    void run(async () => {
      await api.uploadBrandDocument(slug, {
        file,
        sourceType: /\.(pdf|pptx?)$/i.test(file.name) ? 'presentation' : 'dm',
        title: title.trim() || file.name.replace(/\.[^.]+$/, ''),
      });
      setTitle('');
      setFile(null);
      setFileKey((n) => n + 1);
      return '已上傳';
    });
  }
  const remove = (doc: BrandDocument) => {
    if (!window.confirm(`要刪除「${doc.title}」嗎？分享出去的連結也會失效。`)) return;
    void run(async () => { await api.deleteBrandDocument(slug, doc.id); return '已刪除'; });
  };

  return (
    <>
      {notice && <p role="status" className="review-notice">{notice}</p>}
      {error && <p role="alert" className="notice-danger">{error}</p>}
      <Card>
        <h2 style={{ fontSize: 17, marginBottom: 6 }}>{name} 的簡報</h2>
        <p style={{ fontSize: 14, marginBottom: 12 }}>有連結的人都看得到檔案，不用登入。不適合外流的資料先不要放。</p>
        {docs.loading && !docs.data && <LoadingState />}
        {docs.error && <ErrorState message={docs.error} onRetry={docs.reload} />}
        {docs.data && !files.length && <p>還沒有簡報，從下面上傳第一份。</p>}
        <ul className="brief-list">
          {files.map((doc) => (
            <li key={doc.id}>
              <div>
                {doc.fileUrl ? <a href={doc.fileUrl} target="_blank" rel="noreferrer">{doc.title}</a> : <strong>{doc.title}</strong>}
                <small>{doc.sourceType === 'presentation' || doc.sourceType === 'pdf' ? '簡報' : '傳單／圖檔'}{doc.fileName ? `　${doc.fileName}` : ''}</small>
              </div>
              <div className="chip-row">
                {doc.fileUrl && <CopyLink path={doc.fileUrl} />}
                <Button variant="ghost" disabled={busy} onClick={() => remove(doc)}>刪除</Button>
              </div>
            </li>
          ))}
        </ul>
        <p style={{ fontSize: 14, marginTop: 12 }}>要用簡報寫貼文或產出 LINE 訊息，到 <Link to={`/${slug}/intelligence?tab=collateral`}>品牌智慧 › EDM／簡報</Link>。</p>
      </Card>
      <Card>
        <form className="stack" onSubmit={upload}>
          <h2 style={{ fontSize: 17 }}>上傳簡報</h2>
          <label className="field">檔案
            <input key={fileKey} type="file" accept=".pdf,.ppt,.pptx,.jpg,.jpeg,.png,.webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <small>PDF、PPT、PPTX 或圖片，40MB 以內。AI 會整理重點，寫這個品牌的文案時會參考。</small>
          </label>
          <label className="field">標題（可不填）
            <input value={title} maxLength={120} placeholder="例如：2026 產品簡報" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div><Button type="submit" disabled={!file || busy}>{busy ? '處理中…' : '上傳'}</Button></div>
        </form>
      </Card>
      {slug === 'bbbox' && <CompanyProfileCard slug={slug} />}
    </>
  );
}
