import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { api, pendingApi, videoOutputsApi, type PublishOptions } from '@/lib/api';
import { ThreadsDesk } from '@/pages/publishing/ThreadsDesk';
import { OutputReview } from '@/pages/content/OutputReview';
import { ReviewDetail } from '@/pages/content/ReviewDetail';
import { fromContent, fromOutput, fromPending, kindLabel, PLATFORM_LABEL, type ReviewItem } from '@/pages/content/review-items';

type Filter = 'all' | 'posts' | 'website' | 'video' | 'patrol';
type View = 'review' | 'approved' | 'archived';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'posts', label: '貼文' },
  { id: 'website', label: '官網文章' },
  { id: 'video', label: '影片成品' },
  { id: 'patrol', label: '留言回覆' },
];
const VIEWS: { id: View; label: string }[] = [
  { id: 'review', label: '待審' },
  { id: 'approved', label: '已核准' },
  { id: 'archived', label: '已封存' },
];
const EMPTY: Record<View, string> = {
  review: '目前沒有待審的稿。有新稿時會出現在這裡。',
  approved: '還沒有已核准的稿。',
  archived: '沒有封存的稿。',
};

interface Loaded { items: ReviewItem[]; publish: PublishOptions | null; missing: string[] }

function kindOf(item: ReviewItem): Filter {
  return item.output ? 'video' : item.website ? 'website' : 'posts';
}

/** 待審有三個來源：Go 的稿、送審的稿（外部 AI、行程）、剪好的影片。所有品牌都一樣，整理成同一種格式。 */
async function loadItems(slug: string, view: View): Promise<Loaded> {
  if (view !== 'review') {
    const res = await api.contents(slug, { status: view });
    return { items: res.contents.map(fromContent), publish: res.publish ?? null, missing: [] };
  }
  const [contents, pending, outputs] = await Promise.allSettled([
    api.contents(slug, { status: view }), pendingApi.list(slug), videoOutputsApi.list(slug),
  ]);
  if (contents.status === 'rejected' && pending.status === 'rejected') throw contents.reason;
  const items = [
    ...(contents.status === 'fulfilled' ? contents.value.contents.map(fromContent) : []),
    ...(pending.status === 'fulfilled' ? pending.value.items.map(fromPending) : []),
    ...(outputs.status === 'fulfilled' ? outputs.value.outputs.filter((o) => o.status === 'pending').map(fromOutput) : []),
  ];
  return {
    items: items.sort((a, b) => b.at - a.at),
    publish: (contents.status === 'fulfilled' ? contents.value.publish : null)
      ?? (pending.status === 'fulfilled' ? pending.value.publish : null) ?? null,
    missing: [
      ...(contents.status === 'rejected' ? ['Go 產的稿'] : []),
      ...(pending.status === 'rejected' ? ['送審的稿'] : []),
      ...(outputs.status === 'rejected' ? ['影片成品'] : []),
    ],
  };
}

export function ReviewCenter() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  return <ReviewBoard key={slug} slug={slug} brandName={brand.name} hasIngestKey={Boolean(brand.hasIngestKey)} />;
}

function ReviewBoard({ slug, brandName, hasIngestKey }: { slug: string; brandName: string; hasIngestKey: boolean }) {
  const { user } = useAuth();
  const canReview = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const [params, setParams] = useSearchParams();
  const queue = params.get('queue');
  const filter: Filter = queue === 'posts' || queue === 'website' || queue === 'video' || queue === 'patrol' ? queue : 'all';
  const wantedId = params.get('id');

  const [view, setView] = useState<View>('review');
  const [platform, setPlatform] = useState('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(wantedId);
  const [opened, setOpened] = useState(Boolean(wantedId)); // 手機：清單和內容一次只看一個
  const [notice, setNotice] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);

  const { data, error, loading, reload } = useAsyncData(() => loadItems(slug, view), [slug, view]);

  const items = useMemo(() => (data?.items ?? []).filter((item) => (
    (filter === 'all' || kindOf(item) === filter)
    && (filter === 'website' || filter === 'video' || platform === 'all' || item.platforms.includes(platform))
    && (!query.trim() || item.title.includes(query.trim()))
  )), [data, filter, platform, query]);
  const selected = items.find((item) => item.id === selectedId) ?? items[0] ?? null;

  const count = (id: Filter) => (data?.items ?? []).filter((item) => id === 'all' || kindOf(item) === id).length;

  useEffect(() => { setChecked([]); setTidying(false); }, [view, filter]);

  function pick(id: string) {
    setSelectedId(id);
    setOpened(true);
    setNotice(null);
    detailRef.current?.scrollIntoView({ block: 'start' });
  }

  /** 處理完一篇就接著看下一篇，不用再回清單點。 */
  function done(message: string, stay = false) {
    if (!stay && selected) {
      const at = items.findIndex((item) => item.id === selected.id);
      setSelectedId((items[at + 1] ?? items[at - 1])?.id ?? null);
      if (items.length <= 1) setOpened(false);
    }
    setNotice(message);
    reload();
  }

  async function run(fn: () => Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    try {
      const message = await fn();
      if (message) { setNotice(message); reload(); }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '操作失敗，請再試一次');
    } finally {
      setBusy(false);
    }
  }

  const archive = (ids: string[]) => run(async () => {
    await api.contentsArchive(slug, { action: view === 'archived' ? 'restore' : 'archive', ids });
    setChecked([]);
    return view === 'archived' ? `已還原 ${ids.length} 篇` : `已封存 ${ids.length} 篇，可在「已封存」還原`;
  });

  const cleanup = () => run(async () => {
    const { cleanupCount } = await api.contentsArchivePreview(slug);
    if (!cleanupCount) return '沒有超過 7 天的舊稿。';
    if (!window.confirm(`要封存 ${cleanupCount} 篇超過 7 天或舊來源的待審稿嗎？之後可以還原。`)) return null;
    await api.contentsArchive(slug, { action: 'cleanup' });
    return `已封存 ${cleanupCount} 篇舊稿`;
  });

  const newArticle = (topic?: string) => run(async () => {
    const res = await api.generateSeoFromTopic(slug, topic ? { topic } : undefined);
    setView('review');
    setSelectedId(res.contentId);
    return `已寫好「${res.title}」，請審核`;
  });

  // Homigo 的新稿由 AI 執行端送來，不在這裡請 Go 寫
  const agentWrites = slug === 'homigo' && view === 'review';
  /** 封存只適用 Go 產的稿；送審的稿和影片要按「不採用」。 */
  const canTidy = (item: ReviewItem) => !item.pending && !item.output;

  return (
    <div>
      <PageHeader title={`${brandName} 待審`} subtitle="看過內容再決定。核准後，會照這個品牌目前的發文方式排程。" />

      <div className="review-filters">
        <div className="chip-row" role="group" aria-label="內容類型">
          {FILTERS.map((f) => (f.id === 'patrol' && slug === 'homigo' ? (
            <Link key={f.id} className="chip" to={`/${slug}/thread-replies`}>{f.label}</Link>
          ) : (
            <button
              key={f.id}
              type="button"
              className="chip"
              aria-pressed={filter === f.id}
              onClick={() => { setParams(f.id === 'all' ? {} : { queue: f.id }); setOpened(false); setNotice(null); }}
            >
              {f.label}{f.id !== 'patrol' && data ? ` ${count(f.id)}` : ''}
            </button>
          )))}
        </div>
        {filter !== 'patrol' && (
          <div className="review-tools">
            <select aria-label="狀態" value={view} onChange={(e) => { setView(e.target.value as View); setSelectedId(null); setOpened(false); }}>
              {VIEWS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
            {filter !== 'website' && filter !== 'video' && (
              <select aria-label="平台" value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="all">全部平台</option>
                {['facebook', 'instagram', 'threads'].map((p) => <option key={p} value={p}>{PLATFORM_LABEL[p]}</option>)}
              </select>
            )}
            <input aria-label="搜尋標題" placeholder="搜尋標題" value={query} onChange={(e) => setQuery(e.target.value)} />
            {canReview && view !== 'approved' && items.some(canTidy) && (
              <Button variant="ghost" onClick={() => { setTidying((v) => !v); setChecked([]); }}>{tidying ? '結束整理' : '整理'}</Button>
            )}
          </div>
        )}
      </div>

      {notice && <p role="status" className="review-notice">{notice}</p>}
      {filter !== 'patrol' && data && data.missing.length > 0 && (
        <div className="notice-warn" role="alert" style={{ marginBottom: 14 }}>
          <strong>{data.missing.join('、')}沒有載入</strong>
          <p>下面的清單不完整。<button type="button" className="link-button" onClick={reload}>重新載入</button></p>
        </div>
      )}

      {filter === 'patrol' ? <ThreadsDesk section="patrol" embedded /> : (
        <>
          {tidying && (
            <div className="review-tidy">
              <span>勾選要{view === 'archived' ? '還原' : '封存'}的稿</span>
              <Button variant="secondary" disabled={busy || !checked.length} onClick={() => void archive(checked)}>
                {view === 'archived' ? '還原' : '封存'} {checked.length} 篇
              </Button>
              {view === 'review' && <Button variant="ghost" disabled={busy} onClick={() => void cleanup()}>封存 7 天前的舊稿</Button>}
            </div>
          )}
          {error && !data ? <ErrorState message={error} onRetry={reload} /> : !data ? <LoadingState /> : (
            <div className="review-layout" data-opened={opened && selected ? 'true' : undefined}>
              <div className="review-list">
                {items.map((item) => (
                  <div key={item.id} className="review-row" data-active={item.id === selected?.id ? 'true' : undefined}>
                    {tidying && canTidy(item) && (
                      <input
                        type="checkbox"
                        aria-label={`選取 ${item.title}`}
                        checked={checked.includes(item.id)}
                        onChange={(e) => setChecked((prev) => (e.target.checked ? [...prev, item.id] : prev.filter((id) => id !== item.id)))}
                      />
                    )}
                    <button type="button" aria-current={item.id === selected?.id} onClick={() => pick(item.id)}>
                      <strong>{item.title}</strong>
                      <span>
                        {kindLabel(item.website ? [] : item.platforms, item.output ? 'video' : item.pending ? 'submitted' : 'content')}
                        {item.status === 'needs_revision' ? ' · 等修改' : item.status === 'published' ? ' · 已發布' : ''}
                      </span>
                      <span>{item.createdLabel}</span>
                    </button>
                  </div>
                ))}
                {!items.length && (
                  <Card>
                    <p style={{ fontSize: 14 }}>{data.items.length ? '沒有符合篩選的稿。' : EMPTY[view]}</p>
                  </Card>
                )}
              </div>
              <div className="review-detail" ref={detailRef}>
                {selected?.output ? (
                  <OutputReview
                    key={selected.id}
                    slug={slug}
                    output={selected.output}
                    canReview={canReview}
                    refreshing={loading}
                    onBack={() => setOpened(false)}
                    onDone={done}
                  />
                ) : selected ? (
                  <ReviewDetail
                    key={selected.id}
                    slug={slug}
                    item={selected}
                    publish={data.publish}
                    canReview={canReview}
                    hasIngestKey={hasIngestKey}
                    refreshing={loading}
                    onBack={() => setOpened(false)}
                    onDone={done}
                  />
                ) : null}
              </div>
            </div>
          )}
          {canReview && filter === 'website' && !agentWrites && <NewArticle slug={slug} busy={busy} onCreate={(topic) => void newArticle(topic)} />}
          {canReview && agentWrites && (
            <details className="fold" style={{ marginTop: 16 }}>
              <summary>測試審核流程<span>建立一篇不會對外發文的測試稿</span></summary>
              <div className="fold-body">
                <div>
                  <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await pendingApi.createTest(slug); return '已建立測試稿'; })}>建立測試稿</Button>
                </div>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

function NewArticle({ slug, busy, onCreate }: { slug: string; busy: boolean; onCreate: (topic?: string) => void }) {
  const { data } = useAsyncData(() => api.seoTopics(slug), [slug]);
  const topics = (data?.recommended ?? data?.topics ?? []).filter((t) => (t.coverage ?? 'open') === 'open').slice(0, 3);
  return (
    <details className="fold" style={{ marginTop: 16 }}>
      <summary>寫一篇新的官網文章<span>AI 寫好後會放進待審</span></summary>
      <div className="fold-body">
        {topics.length > 0 && (
          <div style={{ display: 'grid', gap: 8 }}>
            <p style={{ fontSize: 13 }}>還沒寫過的題目：</p>
            {topics.map((t) => <div key={t.topic}><Button variant="secondary" disabled={busy} onClick={() => onCreate(t.topic)}>{t.topic}</Button></div>)}
          </div>
        )}
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
          <Button disabled={busy} onClick={() => onCreate()}>{busy ? '撰寫中，請留在這頁…' : '由 AI 選題撰寫'}</Button>
          <Link to={`/${slug}/seo`} style={{ fontSize: 14 }}>看官網 SEO 報告</Link>
        </div>
      </div>
    </details>
  );
}
