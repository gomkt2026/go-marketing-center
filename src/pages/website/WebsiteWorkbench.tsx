import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Tabs } from '@/components/ui/Tabs';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { LoadingState } from '@/hooks/useAsyncData';
import {
  ApiError,
  websiteApi,
  type ExternalLevel,
  type LayoutId,
  type SeoCheck,
  type WebsitePost,
  type WebsiteWorkbench as Workbench,
} from '@/lib/api';
import { LayoutCards } from './LayoutPicker';
import { SiteEditor } from './SiteEditor';

const TABS = [
  { id: 'edit', label: '網站編輯' },
  { id: 'settings', label: '網站設定' },
  { id: 'domains', label: '網域' },
  { id: 'seo', label: 'SEO 健檢' },
  { id: 'posts', label: '文章' },
];

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '8px 10px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
};

function SeoList({ checks }: { checks: SeoCheck[] }) {
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {checks.map((c) => (
        <div key={c.id} style={{ display: 'flex', gap: 10, fontSize: 14 }}>
          <span>{c.ok ? '✅' : c.level === 'error' ? '❌' : c.level === 'warn' ? '⚠️' : '💡'}</span>
          <div>
            <div style={{ fontWeight: 700 }}>{c.label}</div>
            <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{c.detail}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function PostEditor({ post, onSave, onCancel }: { post: Partial<WebsitePost>; onSave: (p: Partial<WebsitePost> & { title: string; bodyMarkdown: string }) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(post);
  return (
    <div style={{ display: 'grid', gap: 8, border: '1px solid var(--color-border)', borderRadius: 10, padding: 12 }}>
      <input value={draft.title ?? ''} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="標題" style={inputStyle} />
      <input value={draft.slug ?? ''} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} placeholder="網址代碼（英文，空白自動產生）" style={inputStyle} />
      <input value={draft.excerpt ?? ''} onChange={(e) => setDraft({ ...draft, excerpt: e.target.value })} placeholder="摘要" style={inputStyle} />
      <input value={draft.coverUrl ?? ''} onChange={(e) => setDraft({ ...draft, coverUrl: e.target.value })} placeholder="封面圖網址" style={inputStyle} />
      <textarea rows={12} value={draft.bodyMarkdown ?? ''} onChange={(e) => setDraft({ ...draft, bodyMarkdown: e.target.value })} placeholder="內文（Markdown：## 小標、- 清單、**粗體**）" style={inputStyle} />
      <input value={draft.seoTitle ?? ''} onChange={(e) => setDraft({ ...draft, seoTitle: e.target.value })} placeholder="搜尋標題" style={inputStyle} />
      <input value={draft.seoDescription ?? ''} onChange={(e) => setDraft({ ...draft, seoDescription: e.target.value })} placeholder="搜尋描述" style={inputStyle} />
      <div style={{ display: 'flex', gap: 8 }}>
        <Button disabled={!draft.title?.trim() || !draft.bodyMarkdown?.trim()} onClick={() => onSave({ ...draft, title: draft.title ?? '', bodyMarkdown: draft.bodyMarkdown ?? '', status: 'published' })}>發布文章</Button>
        <Button variant="secondary" disabled={!draft.title?.trim()} onClick={() => onSave({ ...draft, title: draft.title ?? '', bodyMarkdown: draft.bodyMarkdown ?? '', status: 'draft' })}>存草稿</Button>
        <Button variant="ghost" onClick={onCancel}>取消</Button>
      </div>
    </div>
  );
}

function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h3 style={{ fontSize: 16, margin: 0 }}>{title}</h3>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>{actions}</div>
      </div>
      {children}
    </div>
  );
}

export function WebsiteWorkbench() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { user } = useAuth();
  const brand = slug ? brandBySlug(slug) : undefined;
  const canEdit = user?.role !== 'viewer';
  const canPublish = user?.role === 'super_admin' || user?.role === 'brand_manager';
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState(TABS.some((t) => t.id === searchParams.get('tab')) ? searchParams.get('tab')! : 'edit');
  const [data, setData] = useState<Workbench | null>(null);
  // 還原版本後整個編輯器要換成新內容
  const [epoch, setEpoch] = useState(0);
  const [layout, setLayout] = useState<LayoutId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<SeoCheck[] | null>(null);
  const [externalUrl, setExternalUrl] = useState('');
  const [externalLevel, setExternalLevel] = useState<ExternalLevel>('L0');
  const [hostname, setHostname] = useState('');
  const [editingPost, setEditingPost] = useState<Partial<WebsitePost> | null>(null);

  const apply = (next: Workbench) => {
    setData(next);
    setExternalUrl(next.external?.externalUrl ?? '');
    setExternalLevel(next.external?.externalLevel ?? 'L0');
  };

  useEffect(() => {
    if (!slug) return;
    setData(null);
    setLayout(null);
    websiteApi.load(slug).then(apply).catch((e) => setNotice(e instanceof ApiError ? e.message : '載入失敗'));
  }, [slug]);

  if (brandsLoading) return <LoadingState />;
  if (!brand || !slug) return <Navigate to="/" replace />;
  if (!data) return notice ? <p style={{ color: '#B85454' }}>{notice}</p> : <LoadingState />;

  const run = async (fn: () => Promise<Workbench | void>, okMsg?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const next = await fn();
      if (next) apply(next);
      if (okMsg) setNotice(okMsg);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  const studio = data.studio;
  const picked = layout ?? data.recommendedLayout;
  const ownSite = data.external?.externalUrl || brand.websiteUrl;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="官網工作台"
        subtitle={`${brand.name} 的官網：用 GO 做一頁式網站，或保留原本的官網，接 SEO 健檢和文章推送。`}
        actions={studio ? (
          <>
            <a href={data.previewUrl} target="_blank" rel="noreferrer" title="看的是最後一次存的草稿"><Button variant="secondary">整頁看草稿</Button></a>
            {studio.status === 'published' && <a href={data.publicUrl} target="_blank" rel="noreferrer"><Button variant="ghost">看正式網站</Button></a>}
          </>
        ) : undefined}
      />
      {notice && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--color-primary-soft)', fontSize: 14, display: 'flex' }}>
          <span style={{ flex: 1 }}>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} style={{ border: 'none', background: 'none', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      {!studio && (
        <Card style={{ display: 'grid', gap: 10 }}>
          <h3 style={{ fontSize: 16, margin: 0 }}>{ownSite ? '這個品牌已經有官網' : '選一個版面開始'}</h3>
          <p style={{ fontSize: 14, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            {ownSite
              ? `${ownSite} 會繼續保留，在下面的「網站設定」可以接 SEO 健檢和文章推送。`
              : 'GO 會用品牌智慧的資料排好一頁式網站草稿，不會直接公開。之後還能換版面，改過的內容會保留。'}
          </p>
          {canEdit && (() => {
            const choose = (
              <div style={{ display: 'grid', gap: 14 }}>
                <LayoutCards layouts={data.layouts} value={picked} recommended={data.recommendedLayout} disabled={busy} onPick={setLayout} />
                <div><Button disabled={busy || !picked} onClick={() => void run(() => websiteApi.createStudio(slug, picked!), '草稿做好了。點右邊的預覽就能修改，改好再發布')}>{busy ? '產生中…' : `用${data.layouts.find((l) => l.id === picked)?.label ?? '這個版面'}產生草稿`}</Button></div>
              </div>
            );
            return ownSite ? <details><summary style={{ cursor: 'pointer', fontSize: 14 }}>另外用 GO 做一個一頁式網站</summary><div style={{ marginTop: 12 }}>{choose}</div></details> : choose;
          })()}
        </Card>
      )}

      <Card style={{ padding: 0 }}>
        <div style={{ padding: '4px 16px 0' }}>
          <Tabs tabs={TABS} active={tab} onChange={(next) => { setTab(next); setSearchParams(next === 'edit' ? {} : { tab: next }, { replace: true }); }} />
        </div>
        <div style={{ padding: 16 }}>
          {/* 切到其他分頁時只藏起來，還沒存的修改才不會不見 */}
          {studio && (
            <div style={{ display: tab === 'edit' ? undefined : 'none' }}>
              <SiteEditor key={`${studio.id}-${epoch}`} slug={slug} data={data} studio={studio} canEdit={canEdit} canPublish={canPublish} onData={apply} setNotice={setNotice} />
            </div>
          )}
          {!studio && tab === 'edit' && <p style={{ fontSize: 14, color: 'var(--color-text-muted)', margin: 0 }}>還沒有 GO 官網草稿，產生後在這裡編輯。</p>}

          {tab === 'settings' && (
            <div style={{ display: 'grid', gap: 24 }}>
              {studio && data.versions.length > 0 && (
                <Section title="發布紀錄">
                  <div style={{ display: 'grid', gap: 6 }}>
                    {data.versions.map((v) => (
                      <div key={v.id} style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'center' }}>
                        <span>v{v.versionNumber}</span>
                        <span style={{ color: 'var(--color-text-muted)' }}>{new Date(v.publishedAt).toLocaleString('zh-TW', { hour12: false })}・{v.publishedBy ?? ''}</span>
                        <span style={{ flex: 1 }}>{v.note}</span>
                        {canEdit && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => {
                          if (window.confirm(`把草稿還原成 v${v.versionNumber}？目前草稿的修改會被蓋掉。`)) void run(async () => { const next = await websiteApi.restoreVersion(slug, studio.id, v.id); setEpoch((n) => n + 1); return next; }, '已還原到草稿，確認後再發布');
                        }}>還原</Button>}
                      </div>
                    ))}
                  </div>
                </Section>
              )}
              <Section title="既有外部官網">
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
                  外部官網 GO 改不了它的版面。依你能開放的程度選等級，GO 就做到那一層：
                </p>
                <div style={{ display: 'grid', gap: 6 }}>
                  {(Object.keys(data.externalLevels) as ExternalLevel[]).map((lv) => (
                    <label key={lv} style={{ display: 'flex', gap: 8, fontSize: 14, alignItems: 'flex-start' }}>
                      <input type="radio" name="ext-level" checked={externalLevel === lv} onChange={() => setExternalLevel(lv)} disabled={!canEdit} />
                      <span><strong>{lv} {data.externalLevels[lv].label}</strong><span style={{ color: 'var(--color-text-muted)', marginLeft: 6 }}>{data.externalLevels[lv].detail}</span></span>
                    </label>
                  ))}
                </div>
                <input value={externalUrl} onChange={(e) => setExternalUrl(e.target.value)} placeholder="https://www.example.com" style={inputStyle} disabled={!canEdit} />
                {externalLevel === 'L2' && (
                  <p style={{ fontSize: 13, margin: 0 }}>
                    文章推送的 ingest 網址與金鑰在 <Link to={`/${slug}/intelligence?tab=core`}>品牌智慧 → 品牌核心</Link> 設定；長文在 <Link to={`/${slug}/seo`}>SEO 長文</Link> 產。
                  </p>
                )}
                {externalLevel === 'L3' && (
                  <p style={{ fontSize: 13, margin: 0 }}>
                    AI 客服嵌入碼在 <Link to={`/${slug}/help`}>客服資料庫 → 嵌入設定</Link>。
                  </p>
                )}
                {canEdit && <div><Button disabled={busy} onClick={() => void run(() => websiteApi.setExternal(slug, externalUrl, externalLevel), '已儲存外部官網設定')}>儲存</Button></div>}
              </Section>
            </div>
          )}

          {tab === 'domains' && (
            studio ? (
              <Section title="自訂網域">
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
                  沒綁網域前，正式網址是 <a href={data.publicUrl} target="_blank" rel="noreferrer">{data.publicUrl}</a>。
                  綁自己的網域：加進來後，到網域商照下面的 DNS 紀錄設定，再按「重新檢查」。
                  {!data.cloudflareReady && ' （Cloudflare for SaaS 還沒設定，網域會先記下來，設定好後重新檢查即可。）'}
                </p>
                {canPublish && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="www.example.com" style={inputStyle} />
                    <Button disabled={busy || !hostname.trim()} onClick={() => void run(async () => {
                      const next = await websiteApi.addDomain(slug, studio.id, hostname);
                      setHostname('');
                      return next;
                    })}>加入網域</Button>
                  </div>
                )}
                {data.domains.map((d) => (
                  <div key={d.id} style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <strong>{d.hostname}</strong>
                      {d.isPrimary && <Badge tone="primary">主網域</Badge>}
                      <Badge tone={d.verifyStatus === 'active' ? 'success' : 'accent'}>驗證：{d.verifyStatus}</Badge>
                      <Badge tone={d.sslStatus === 'active' ? 'success' : 'accent'}>SSL：{d.sslStatus}</Badge>
                      <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                        <Button variant="secondary" disabled={busy} onClick={() => void run(() => websiteApi.syncDomain(slug, studio.id, d.id))}>重新檢查</Button>
                        {!d.isPrimary && <Button variant="ghost" disabled={busy} onClick={() => void run(() => websiteApi.primaryDomain(slug, studio.id, d.id))}>設為主網域</Button>}
                        {canPublish && <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm(`移除 ${d.hostname}？`)) void run(() => websiteApi.removeDomain(slug, studio.id, d.id)); }}>移除</Button>}
                      </div>
                    </div>
                    <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
                      <thead><tr style={{ textAlign: 'left', color: 'var(--color-text-muted)' }}><th>類型</th><th>名稱</th><th>值</th></tr></thead>
                      <tbody>
                        {d.dnsRecords.map((r, i) => (
                          <tr key={i}><td style={{ padding: 4 }}>{r.type}</td><td style={{ padding: 4, wordBreak: 'break-all' }}>{r.name}</td><td style={{ padding: 4, wordBreak: 'break-all' }}><code>{r.value}</code></td></tr>
                        ))}
                      </tbody>
                    </table>
                    {d.lastError && <div style={{ fontSize: 12, color: 'var(--color-accent)' }}>{d.lastError}</div>}
                  </div>
                ))}
              </Section>
            ) : <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>外部官網的網域由原本的主機商管理。用 GO 產生官網後才能在這裡綁網域。</p>
          )}

          {tab === 'seo' && (
            <Section
              title="SEO 健檢"
              actions={(
                <>
                  {studio && <Button disabled={busy} onClick={() => void run(async () => { setChecks((await websiteApi.seoCheck(slug, studio.id)).checks); })}>檢查 GO 官網</Button>}
                  {data.external?.externalUrl && <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { setChecks((await websiteApi.seoCheckExternal(slug, data.external!.externalUrl!)).checks); })}>檢查外部官網</Button>}
                </>
              )}
            >
              {checks ? <SeoList checks={checks} /> : <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>按右上角開始檢查。</p>}
              <p style={{ fontSize: 13, margin: 0 }}>
                要讓網站被搜到，最有效的是持續發文：<Link to={`/${slug}/seo`}>到 SEO 長文產文</Link>，發布後會自動上到官網。
              </p>
            </Section>
          )}

          {tab === 'posts' && (
            <Section
              title="官網文章"
              actions={(
                <>
                  <Link to={`/${slug}/seo`}><Button variant="secondary">用 AI 產 SEO 長文</Button></Link>
                  {studio && canEdit && <Button onClick={() => setEditingPost({})}>＋ 手寫一篇</Button>}
                </>
              )}
            >
              {!studio && <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>外部官網的文章透過 ingest 推送，紀錄在「SEO 長文」。</p>}
              {studio && editingPost && (
                <PostEditor
                  post={editingPost}
                  onCancel={() => setEditingPost(null)}
                  onSave={(p) => void run(async () => {
                    const next = await websiteApi.savePost(slug, studio.id, p);
                    setEditingPost(null);
                    return next;
                  }, p.status === 'published' ? '文章已上線' : '已存草稿')}
                />
              )}
              {studio && data.posts.length === 0 && !editingPost && <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>還沒有文章。按上方新增，或在 SEO 長文產生後核准發布。</p>}
              {studio && data.posts.map((p) => (
                <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, borderBottom: '1px solid var(--color-border)', padding: '8px 0' }}>
                  <Badge tone={p.status === 'published' ? 'success' : 'default'}>{p.status === 'published' ? '已上線' : p.status === 'draft' ? '草稿' : '已下架'}</Badge>
                  <span style={{ flex: 1 }}>{p.title}</span>
                  <span style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>/blog/{p.slug}</span>
                  {canEdit && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => setEditingPost(p)}>編輯</Button>}
                  {canEdit && p.status === 'published' && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => void run(() => websiteApi.savePost(slug, studio.id, { ...p, status: 'unpublished' }))}>下架</Button>}
                  {canEdit && <Button variant="danger" style={{ padding: '2px 8px' }} onClick={() => { if (window.confirm(`刪除「${p.title}」？`)) void run(() => websiteApi.deletePost(slug, studio.id, p.id)); }}>刪除</Button>}
                </div>
              ))}
            </Section>
          )}
        </div>
      </Card>
    </div>
  );
}
