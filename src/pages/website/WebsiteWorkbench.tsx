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
  type SeoCheck,
  type WebsitePage,
  type WebsitePost,
  type WebsiteSection,
  type WebsiteWorkbench as Workbench,
} from '@/lib/api';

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

type FieldKind = 'text' | 'textarea' | 'number' | 'url' | 'toggle';
interface FieldDef { key: string; label: string; kind: FieldKind; placeholder?: string }
interface SectionDef { fields: FieldDef[]; list?: { key: string; label: string; fields: FieldDef[] }; note?: string }

const SECTION_DEFS: Record<string, SectionDef> = {
  hero: {
    fields: [
      { key: 'headline', label: '大標', kind: 'text' },
      { key: 'subheadline', label: '副標', kind: 'textarea' },
      { key: 'ctaLabel', label: '按鈕文字', kind: 'text', placeholder: '加入 LINE 詢問' },
      { key: 'ctaUrl', label: '按鈕連結', kind: 'url', placeholder: 'https:// 或 #contact' },
      { key: 'imageUrl', label: '主圖網址', kind: 'url' },
    ],
  },
  services: {
    fields: [{ key: 'title', label: '區塊標題', kind: 'text' }],
    list: { key: 'items', label: '服務', fields: [
      { key: 'name', label: '名稱', kind: 'text' },
      { key: 'description', label: '說明', kind: 'textarea' },
      { key: 'price', label: '價格', kind: 'text' },
    ] },
  },
  features: {
    fields: [{ key: 'title', label: '區塊標題', kind: 'text' }, { key: 'navLabel', label: '選單名稱（選填）', kind: 'text' }],
    list: { key: 'items', label: '特色', fields: [
      { key: 'name', label: '標題', kind: 'text' },
      { key: 'description', label: '說明', kind: 'textarea' },
    ] },
  },
  gallery: {
    fields: [{ key: 'title', label: '區塊標題', kind: 'text' }],
    list: { key: 'items', label: '照片', fields: [
      { key: 'imageUrl', label: '圖片網址（可從素材庫複製）', kind: 'url' },
      { key: 'caption', label: '說明（選填）', kind: 'text' },
    ] },
  },
  steps: {
    fields: [{ key: 'title', label: '區塊標題', kind: 'text' }],
    list: { key: 'items', label: '步驟', fields: [
      { key: 'name', label: '名稱', kind: 'text' },
      { key: 'description', label: '說明', kind: 'textarea' },
    ] },
  },
  about: { fields: [{ key: 'title', label: '區塊標題', kind: 'text' }, { key: 'body', label: '內文', kind: 'textarea' }] },
  faq: {
    fields: [{ key: 'title', label: '區塊標題', kind: 'text' }],
    list: { key: 'items', label: '問題', fields: [{ key: 'q', label: '問題', kind: 'text' }, { key: 'a', label: '回答', kind: 'textarea' }] },
  },
  contact: {
    fields: [
      { key: 'title', label: '區塊標題', kind: 'text' },
      { key: 'phone', label: '電話', kind: 'text' },
      { key: 'email', label: '信箱', kind: 'text' },
      { key: 'lineUrl', label: 'LINE 連結', kind: 'url' },
      { key: 'address', label: '地址／服務地區', kind: 'text' },
      { key: 'hours', label: '營業時間', kind: 'text' },
      { key: 'note', label: '備註', kind: 'text' },
      { key: 'showForm', label: '顯示留言表單（送進客服「待追蹤」並通知 LINE）', kind: 'toggle' },
    ],
  },
  latest_posts: { fields: [{ key: 'title', label: '區塊標題', kind: 'text' }, { key: 'limit', label: '顯示幾篇', kind: 'number' }], note: 'GO 的 SEO 長文發布後會自動出現。' },
  events: { fields: [{ key: 'title', label: '區塊標題', kind: 'text' }], note: '自動列出這個品牌「開放報名」的活動。' },
  press: { fields: [{ key: 'title', label: '區塊標題', kind: 'text' }], note: '自動列出品牌智慧裡已發布的媒體報導。' },
  ai_chat: { fields: [], note: '網站右下角會出現 AI 客服，答案來自品牌客服資料庫。' },
  line_cta: { fields: [{ key: 'title', label: '標題', kind: 'text' }, { key: 'text', label: '說明', kind: 'textarea' }, { key: 'lineUrl', label: 'LINE 連結', kind: 'url' }] },
};

function Field({ def, value, onChange, disabled }: { def: FieldDef; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  // 開關沒設定過就是開
  if (def.kind === 'toggle') {
    return (
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
        <input type="checkbox" checked={value !== false} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
        {def.label}
      </label>
    );
  }
  return (
    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
      <span style={{ color: 'var(--color-text-muted)' }}>{def.label}</span>
      {def.kind === 'textarea' ? (
        <textarea rows={3} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder={def.placeholder} style={inputStyle} disabled={disabled} />
      ) : (
        <input
          type={def.kind === 'number' ? 'number' : 'text'}
          value={String(value ?? '')}
          onChange={(e) => onChange(def.kind === 'number' ? Number(e.target.value) : e.target.value)}
          placeholder={def.placeholder}
          style={inputStyle}
          disabled={disabled}
        />
      )}
    </label>
  );
}

function SectionEditor({ section, label, onChange, onMove, onRemove, first, last, disabled }: {
  section: WebsiteSection;
  label: string;
  onChange: (s: WebsiteSection) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove: () => void;
  first: boolean;
  last: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const def = SECTION_DEFS[section.type] ?? { fields: [] };
  const items = def.list ? ((section.props[def.list.key] as Record<string, unknown>[] | undefined) ?? []) : [];
  const setProp = (key: string, value: unknown) => onChange({ ...section, props: { ...section.props, [key]: value } });
  const setItems = (next: Record<string, unknown>[]) => def.list && setProp(def.list.key, next);
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 10, padding: 12, opacity: section.hidden ? 0.55 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button type="button" onClick={() => setOpen(!open)} style={{ border: 'none', background: 'none', cursor: 'pointer', fontWeight: 700, fontSize: 14, padding: 0 }}>
          {open ? '▾' : '▸'} {label}
        </button>
        {section.hidden && <Badge>已隱藏</Badge>}
        {!disabled && (
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
            <Button variant="ghost" style={{ padding: '4px 8px' }} disabled={first} onClick={() => onMove(-1)}>↑</Button>
            <Button variant="ghost" style={{ padding: '4px 8px' }} disabled={last} onClick={() => onMove(1)}>↓</Button>
            <Button variant="ghost" style={{ padding: '4px 8px' }} onClick={() => onChange({ ...section, hidden: !section.hidden })}>{section.hidden ? '顯示' : '隱藏'}</Button>
            <Button variant="danger" style={{ padding: '4px 8px' }} onClick={onRemove}>刪除</Button>
          </div>
        )}
      </div>
      {open && (
        <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          {def.note && <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>{def.note}</p>}
          {def.fields.map((f) => <Field key={f.key} def={f} value={section.props[f.key]} onChange={(v) => setProp(f.key, v)} disabled={disabled} />)}
          {def.list && (
            <div style={{ display: 'grid', gap: 8 }}>
              {items.map((item, i) => (
                <div key={i} style={{ display: 'grid', gap: 6, padding: 10, background: 'var(--color-bg-soft, #F6F6F3)', borderRadius: 8 }}>
                  {def.list!.fields.map((f) => (
                    <Field key={f.key} def={f} value={item[f.key]} disabled={disabled} onChange={(v) => setItems(items.map((it, j) => (j === i ? { ...it, [f.key]: v } : it)))} />
                  ))}
                  {!disabled && <Button variant="ghost" onClick={() => setItems(items.filter((_, j) => j !== i))}>移除這個{def.list!.label}</Button>}
                </div>
              ))}
              {!disabled && <Button variant="secondary" onClick={() => setItems([...items, {}])}>＋ 新增{def.list.label}</Button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PageEditor({ slug, data, page, canEdit, onSaved, setNotice }: {
  slug: string;
  data: Workbench;
  page: WebsitePage | null;
  canEdit: boolean;
  onSaved: (next: Workbench) => void;
  setNotice: (msg: string) => void;
}) {
  const [draft, setDraft] = useState<WebsitePage>(() => page ?? { id: '', path: '/new-page', title: '新頁面', seoTitle: '', seoDescription: '', sortOrder: 99, sections: [] });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [addType, setAddType] = useState('services');
  useEffect(() => {
    setDraft(page ?? { id: '', path: '/new-page', title: '新頁面', seoTitle: '', seoDescription: '', sortOrder: 99, sections: [] });
    setDirty(false);
  }, [page?.id]);
  const labelOf = (type: string) => data.sectionTypes.find((t) => t.type === type)?.label ?? type;
  const update = (next: WebsitePage) => { setDraft(next); setDirty(true); };
  const setSections = (sections: WebsiteSection[]) => update({ ...draft, sections });

  const save = async () => {
    if (!data.studio) return;
    setBusy(true);
    try {
      const next = await websiteApi.savePage(slug, data.studio.id, {
        id: draft.id || null,
        path: draft.path,
        title: draft.title,
        seoTitle: draft.seoTitle,
        seoDescription: draft.seoDescription,
        sections: draft.sections.map((s) => ({ type: s.type, props: s.props, hidden: s.hidden })),
      });
      setDirty(false);
      onSaved(next);
      setNotice('已存草稿，按「發布」才會更新到網站上');
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div className="grid-2" style={{ gap: 10 }}>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          <span style={{ color: 'var(--color-text-muted)' }}>頁面名稱（選單上顯示）</span>
          <input value={draft.title} onChange={(e) => update({ ...draft, title: e.target.value })} style={inputStyle} disabled={!canEdit} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          <span style={{ color: 'var(--color-text-muted)' }}>網址</span>
          <input value={draft.path} onChange={(e) => update({ ...draft, path: e.target.value })} style={inputStyle} disabled={!canEdit || draft.path === '/' && Boolean(draft.id)} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          <span style={{ color: 'var(--color-text-muted)' }}>搜尋標題（10–60 字）</span>
          <input value={draft.seoTitle ?? ''} onChange={(e) => update({ ...draft, seoTitle: e.target.value })} style={inputStyle} disabled={!canEdit} />
        </label>
        <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>
          <span style={{ color: 'var(--color-text-muted)' }}>搜尋描述（40–160 字）</span>
          <input value={draft.seoDescription ?? ''} onChange={(e) => update({ ...draft, seoDescription: e.target.value })} style={inputStyle} disabled={!canEdit} />
        </label>
      </div>
      {draft.sections.map((s, i) => (
        <SectionEditor
          key={`${i}-${s.type}`}
          section={s}
          label={labelOf(s.type)}
          first={i === 0}
          last={i === draft.sections.length - 1}
          disabled={!canEdit}
          onChange={(next) => setSections(draft.sections.map((x, j) => (j === i ? next : x)))}
          onRemove={() => setSections(draft.sections.filter((_, j) => j !== i))}
          onMove={(dir) => {
            const list = [...draft.sections];
            const [moved] = list.splice(i, 1);
            list.splice(i + dir, 0, moved);
            setSections(list);
          }}
        />
      ))}
      {canEdit && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={addType} onChange={(e) => setAddType(e.target.value)} style={{ ...inputStyle, width: 'auto' }}>
            {data.sectionTypes.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
          </select>
          <Button variant="secondary" onClick={() => setSections([...draft.sections, { type: addType, props: {}, hidden: false }])}>＋ 加區塊</Button>
          <Button disabled={busy || !dirty} onClick={() => void save()} style={{ marginLeft: 'auto' }}>{busy ? '儲存中…' : dirty ? '存草稿' : '已儲存'}</Button>
        </div>
      )}
    </div>
  );
}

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
  const [pageId, setPageId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<SeoCheck[] | null>(null);
  const [externalUrl, setExternalUrl] = useState('');
  const [externalLevel, setExternalLevel] = useState<ExternalLevel>('L0');
  const [hostname, setHostname] = useState('');
  const [editingPost, setEditingPost] = useState<Partial<WebsitePost> | null>(null);
  const [publishNote, setPublishNote] = useState('');

  const apply = (next: Workbench) => {
    setData(next);
    setExternalUrl(next.external?.externalUrl ?? '');
    setExternalLevel(next.external?.externalLevel ?? 'L0');
  };

  useEffect(() => {
    if (!slug) return;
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
  const page = studio ? (data.pages.find((p) => p.id === pageId) ?? (pageId === 'new' ? null : data.pages[0] ?? null)) : null;
  const unpublishedChanges = studio && studio.status === 'published' && data.versions[0]
    ? new Date(studio.updatedAt).getTime() > new Date(data.versions[0].publishedAt).getTime() + 1000
    : false;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <PageHeader
        title="官網工作台"
        subtitle={`${brand.name} 的官網：用 GO 直接做一個（Studio），或接既有官網做 SEO 與文章推送。`}
        actions={studio ? (
          <>
            <a href={data.previewUrl} target="_blank" rel="noreferrer"><Button variant="secondary">預覽草稿</Button></a>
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
          <h3 style={{ fontSize: 16, margin: 0 }}>還沒有 GO 代管的官網</h3>
          <p style={{ fontSize: 14, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
            按一下，GO 會用品牌問答的資料（定位、服務、故事、聯絡方式、色系、Logo）排好一版首頁，
            並帶入最新文章、活動報名、AI 客服。改好再發布，之後可綁自己的網域。
            {data.external?.externalUrl ? ` 已有外部官網 ${data.external.externalUrl}，可以繼續用「網站設定」接它。` : ''}
          </p>
          {canEdit && (
            <div><Button disabled={busy} onClick={() => void run(() => websiteApi.createStudio(slug), '已產生草稿，改好按「發布」')}>{busy ? '產生中…' : '一鍵用品牌資料產生官網'}</Button></div>
          )}
        </Card>
      )}

      <Card style={{ padding: 0 }}>
        <div style={{ padding: '4px 16px 0' }}>
          <Tabs tabs={TABS} active={tab} onChange={(next) => { setTab(next); setSearchParams(next === 'edit' ? {} : { tab: next }, { replace: true }); }} />
        </div>
        <div style={{ padding: 16 }}>
          {tab === 'edit' && (
            studio ? (
              <div style={{ display: 'grid', gridTemplateColumns: '200px minmax(0,1fr)', gap: 16 }} className="grid-split">
                <div style={{ display: 'grid', gap: 6, alignContent: 'start' }}>
                  {data.pages.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPageId(p.id)}
                      style={{
                        textAlign: 'left', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', fontSize: 14,
                        border: '1px solid var(--color-border)',
                        background: page?.id === p.id ? 'var(--color-primary-soft)' : 'transparent',
                      }}
                    >
                      {p.title}<div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{p.path}</div>
                    </button>
                  ))}
                  {canEdit && <Button variant="ghost" onClick={() => setPageId('new')}>＋ 新增頁面</Button>}
                  {canEdit && page && page.path !== '/' && (
                    <Button variant="danger" disabled={busy} onClick={() => {
                      if (window.confirm(`刪除「${page.title}」？`)) void run(() => websiteApi.deletePage(slug, studio.id, page.id));
                      setPageId(null);
                    }}>刪除這頁</Button>
                  )}
                  <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
                    <Badge tone={studio.status === 'published' ? 'success' : 'default'}>{studio.status === 'published' ? `已發布 v${data.versions[0]?.versionNumber ?? 1}` : '草稿'}</Badge>
                    {unpublishedChanges && <span style={{ fontSize: 12, color: 'var(--color-accent)' }}>有改動還沒發布</span>}
                    {canPublish && (
                      <>
                        <input value={publishNote} onChange={(e) => setPublishNote(e.target.value)} placeholder="這次改了什麼（選填）" style={inputStyle} />
                        <Button disabled={busy} onClick={() => void run(async () => {
                          const next = await websiteApi.publish(slug, studio.id, publishNote);
                          setPublishNote('');
                          return next;
                        }, '已發布，網站已更新')}>發布</Button>
                      </>
                    )}
                  </div>
                </div>
                <PageEditor slug={slug} data={data} page={pageId === 'new' ? null : page} canEdit={canEdit} onSaved={(next) => { apply(next); if (pageId === 'new') setPageId(null); }} setNotice={setNotice} />
              </div>
            ) : <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>先在上方產生官網。</p>
          )}

          {tab === 'settings' && (
            <div style={{ display: 'grid', gap: 24 }}>
              {studio && (
                <Section title="GO 官網外觀">
                  <div className="grid-2" style={{ gap: 10 }}>
                    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>網站名稱
                      <input defaultValue={studio.name} id="site-name" style={inputStyle} disabled={!canEdit} />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>Logo 網址
                      <input defaultValue={studio.theme.logoUrl ?? ''} id="site-logo" style={inputStyle} disabled={!canEdit} />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>主色
                      <input type="color" defaultValue={studio.theme.primary ?? '#3A5A7C'} id="site-primary" disabled={!canEdit} />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>按鈕色
                      <input type="color" defaultValue={studio.theme.accent ?? '#F5A623'} id="site-accent" disabled={!canEdit} />
                    </label>
                    <label style={{ display: 'grid', gap: 4, fontSize: 13 }}>字體
                      <select defaultValue={studio.theme.font ?? 'sans'} id="site-font" style={inputStyle} disabled={!canEdit}>
                        <option value="sans">黑體（現代）</option>
                        <option value="serif">明體（質感）</option>
                      </select>
                    </label>
                  </div>
                  {canEdit && (
                    <div><Button disabled={busy} onClick={() => {
                      const val = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? '';
                      void run(() => websiteApi.updateSite(slug, studio.id, {
                        name: val('site-name'),
                        theme: { logoUrl: val('site-logo'), primary: val('site-primary'), accent: val('site-accent'), font: val('site-font') },
                      }), '已存草稿，發布後生效');
                    }}>儲存外觀</Button></div>
                  )}
                  {data.versions.length > 0 && (
                    <div style={{ display: 'grid', gap: 6 }}>
                      <strong style={{ fontSize: 14 }}>發布紀錄</strong>
                      {data.versions.map((v) => (
                        <div key={v.id} style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'center' }}>
                          <span>v{v.versionNumber}</span>
                          <span style={{ color: 'var(--color-text-muted)' }}>{new Date(v.publishedAt).toLocaleString('zh-TW', { hour12: false })}・{v.publishedBy ?? ''}</span>
                          <span style={{ flex: 1 }}>{v.note}</span>
                          {canEdit && <Button variant="ghost" style={{ padding: '2px 8px' }} onClick={() => {
                            if (window.confirm(`把草稿還原成 v${v.versionNumber}？`)) void run(() => websiteApi.restoreVersion(slug, studio.id, v.id), '已還原到草稿，確認後再發布');
                          }}>還原</Button>}
                        </div>
                      ))}
                    </div>
                  )}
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
