import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import {
  ApiError,
  websiteApi,
  type LayoutId,
  type SiteTheme,
  type WebsitePage,
  type WebsiteSection,
  type WebsiteSite,
  type WebsiteWorkbench as Workbench,
} from '@/lib/api';
import { renderPage, type SectionType } from '../../../functions/_shared/website-render';
import { Dialog, ImageDialog, ImageField, type ImageJob } from './ImageField';
import { LayoutCards } from './LayoutPicker';
import { SitePreview } from './SitePreview';

type FieldKind = 'text' | 'textarea' | 'number' | 'url' | 'toggle' | 'image';
interface FieldDef { key: string; label: string; kind: FieldKind; placeholder?: string }
interface SectionDef { fields: FieldDef[]; list?: { key: string; label: string; fields: FieldDef[] }; note?: string }

const TITLE: FieldDef = { key: 'title', label: '區塊標題', kind: 'text' };
const SECTION_DEFS: Record<string, SectionDef> = {
  hero: {
    fields: [
      { key: 'headline', label: '大標', kind: 'textarea' },
      { key: 'subheadline', label: '副標', kind: 'textarea' },
      { key: 'imageUrl', label: '主圖', kind: 'image' },
      { key: 'ctaLabel', label: '按鈕文字', kind: 'text', placeholder: '預約現勘' },
      { key: 'ctaUrl', label: '按鈕連到哪裡（#contact 是聯絡區）', kind: 'url', placeholder: 'https:// 或 #contact' },
    ],
  },
  services: {
    fields: [TITLE],
    list: { key: 'items', label: '服務', fields: [
      { key: 'name', label: '名稱', kind: 'text' },
      { key: 'description', label: '說明', kind: 'textarea' },
      { key: 'price', label: '價格（選填）', kind: 'text' },
      { key: 'imageUrl', label: '圖片（選填）', kind: 'image' },
    ] },
  },
  features: {
    fields: [TITLE, { key: 'navLabel', label: '選單名稱（選填）', kind: 'text' }],
    list: { key: 'items', label: '項目', fields: [
      { key: 'name', label: '標題', kind: 'text' },
      { key: 'description', label: '說明', kind: 'textarea' },
      { key: 'imageUrl', label: '圖片（選填）', kind: 'image' },
    ] },
  },
  gallery: {
    fields: [TITLE],
    list: { key: 'items', label: '照片', fields: [
      { key: 'imageUrl', label: '照片', kind: 'image' },
      { key: 'caption', label: '說明（選填）', kind: 'text' },
    ] },
    note: '只放真實的施工或作品照片。',
  },
  steps: {
    fields: [TITLE],
    list: { key: 'items', label: '步驟', fields: [{ key: 'name', label: '名稱', kind: 'text' }, { key: 'description', label: '說明', kind: 'textarea' }] },
  },
  about: { fields: [TITLE, { key: 'body', label: '內文', kind: 'textarea' }] },
  faq: { fields: [TITLE], list: { key: 'items', label: '問題', fields: [{ key: 'q', label: '問題', kind: 'text' }, { key: 'a', label: '回答', kind: 'textarea' }] } },
  contact: {
    fields: [
      TITLE,
      { key: 'phone', label: '電話', kind: 'text' },
      { key: 'email', label: '信箱', kind: 'text' },
      { key: 'lineUrl', label: 'LINE 連結', kind: 'url' },
      { key: 'address', label: '地址／服務地區', kind: 'text' },
      { key: 'hours', label: '營業時間', kind: 'text' },
      { key: 'note', label: '備註', kind: 'text' },
      { key: 'showForm', label: '顯示留言表單（送進客服「待追蹤」並通知 LINE）', kind: 'toggle' },
    ],
  },
  latest_posts: { fields: [TITLE, { key: 'limit', label: '顯示幾篇', kind: 'number' }], note: 'GO 的 SEO 長文發布後會自動出現。' },
  events: { fields: [TITLE], note: '自動列出這個品牌「開放報名」的活動。' },
  press: { fields: [TITLE], note: '自動列出品牌智慧裡已發布的媒體報導。' },
  ai_chat: { fields: [], note: '正式網站右下角會出現 AI 客服，答案來自品牌客服資料庫。預覽不顯示。' },
  line_cta: { fields: [{ key: 'title', label: '標題', kind: 'text' }, { key: 'text', label: '說明', kind: 'textarea' }, { key: 'lineUrl', label: 'LINE 連結', kind: 'url' }] },
};

/** 實績、商品、團隊照只收真實照片，跟後端的 canGenerate 一致 */
const canGenerate = (template: string, type: string) => type === 'hero' || type === 'features' || (type === 'services' && template !== 'trade');

interface Draft { name: string; theme: SiteTheme; template: string; pages: WebsitePage[] }
type Panel = 'content' | 'look' | 'seo';

const newId = () => `new-${Math.random().toString(36).slice(2)}`;
const withIds = (sections: WebsiteSection[]) => sections.map((s) => ({ ...s, id: s.id ?? newId() }));
const draftOf = (studio: WebsiteSite, pages: WebsitePage[]): Draft => ({
  name: studio.name, theme: studio.theme, template: studio.template, pages: pages.map((p) => ({ ...p, sections: withIds(p.sections) })),
});

function Text({ def, value, onChange, disabled }: { def: FieldDef; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  // 開關沒設定過就是開
  if (def.kind === 'toggle') {
    return (
      <label className="check-field">
        <input type="checkbox" checked={value !== false} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
        {def.label}
      </label>
    );
  }
  return (
    <label className="site-field">
      <span>{def.label}</span>
      {def.kind === 'textarea' ? (
        <textarea rows={def.key === 'body' ? 7 : 2} value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} placeholder={def.placeholder} disabled={disabled} />
      ) : (
        <input
          type={def.kind === 'number' ? 'number' : 'text'}
          value={String(value ?? '')}
          onChange={(e) => onChange(def.kind === 'number' ? Number(e.target.value) : e.target.value)}
          placeholder={def.placeholder}
          disabled={disabled}
        />
      )}
    </label>
  );
}

export function SiteEditor({ slug, data, studio, canEdit, canPublish, onData, setNotice }: {
  slug: string;
  data: Workbench;
  studio: WebsiteSite;
  canEdit: boolean;
  canPublish: boolean;
  onData: (next: Workbench) => void;
  setNotice: (msg: string | null) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(studio, data.pages));
  const [saved, setSaved] = useState(() => JSON.stringify(draft));
  const latest = useRef(draft);
  latest.current = draft;
  const [undo, setUndo] = useState<{ label: string; draft: Draft } | null>(null);
  const [pageId, setPageId] = useState(() => (draft.pages.find((p) => p.path === '/') ?? draft.pages[0])?.id ?? '');
  const [openId, setOpenId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>('content');
  const [view, setView] = useState<'edit' | 'preview'>('edit');
  const [dialog, setDialog] = useState<'layout' | 'publish' | { gallery: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'publish' | 'layout' | null>(null);
  const [note, setNote] = useState('');
  const [addType, setAddType] = useState('gallery');
  const [jobs, setJobs] = useState<Record<string, ImageJob>>({});
  const listRef = useRef<HTMLDivElement>(null);

  const dirty = useMemo(() => JSON.stringify(draft) !== saved, [draft, saved]);
  const page = draft.pages.find((p) => p.id === pageId) ?? draft.pages[0];
  const layout = data.layouts.find((l) => l.id === draft.template);
  const labelOf = (type: string) => (data.sectionTypes.find((t) => t.type === type)?.label ?? type).replace('（GO 自動）', '');

  /** 給 label 就能復原（刪除、換版面、換圖）；一般打字不佔用復原 */
  const edit = useCallback((next: Draft, label?: string) => {
    setUndo(label ? { label, draft: latest.current } : null);
    latest.current = next;
    setDraft(next);
  }, []);
  const setPage = (next: WebsitePage, label?: string) => edit({ ...draft, pages: draft.pages.map((p) => (p.id === next.id ? next : p)) }, label);
  const setSection = (next: WebsiteSection, label?: string) => setPage({ ...page, sections: page.sections.map((s) => (s.id === next.id ? next : s)) }, label);

  // 還沒存就離開會提醒。站內連結和切換品牌不會觸發瀏覽器的離開提示，所以另外攔
  useEffect(() => {
    if (!dirty) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element;
      const link = target.closest?.('a[href]') as HTMLAnchorElement | null;
      const leaves = link ? link.target !== '_blank' && link.origin === window.location.origin && !e.metaKey && !e.ctrlKey : Boolean(target.closest?.('.brand-switcher-menu button'));
      if (!leaves) return;
      if (!window.confirm('官網有修改還沒存，離開就會不見。確定離開？')) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => { window.removeEventListener('beforeunload', onUnload); document.removeEventListener('click', onClick, true); };
  }, [dirty]);

  // 預覽跟正式站用同一支 renderer，直接在瀏覽器畫，不用等存檔
  const visible = useMemo(() => page.sections.filter((s) => !s.hidden), [page.sections]);
  const html = useMemo(() => (data.previewData ? renderPage({
    name: draft.name,
    template: draft.template,
    theme: draft.theme,
    pages: draft.pages.map((p) => ({
      path: p.path, title: p.title, seoTitle: p.seoTitle, seoDescription: p.seoDescription,
      sections: p.sections.filter((s) => !s.hidden).map((s) => ({ type: s.type as SectionType, props: s.props })),
    })),
  }, page.path, data.previewData, { basePath: '', canonicalBase: null, preview: true }) ?? '' : ''), [draft, page.path, data.previewData]);
  const empty = useMemo(() => new Set(visible.filter((s, i) => {
    if (s.type === 'ai_chat') return false;
    const tag = html.match(new RegExp(`<section[^>]*data-section="${i}"[^>]*>`))?.[0];
    return !tag || tag.includes('data-empty');
  }).map((s) => s.id)), [visible, html]);
  const activeIndex = visible.findIndex((s) => s.id === openId);

  const openSection = (id: string | undefined) => {
    if (!id) return;
    setPanel('content');
    setView('edit');
    setOpenId(id);
    window.setTimeout(() => listRef.current?.querySelector(`[data-row="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  };

  /** 只送有改的頁面。存檔途中又打的字會保留，仍算還沒存 */
  const save = async (): Promise<Workbench> => {
    const sent = latest.current;
    const before = JSON.parse(saved) as Draft;
    const pages = sent.pages.filter((p) => JSON.stringify(p) !== JSON.stringify(before.pages.find((b) => b.id === p.id)));
    const next = await websiteApi.saveDraft(slug, studio.id, { name: sent.name, theme: sent.theme, template: sent.template }, pages);
    setSaved(JSON.stringify(sent));
    onData(next);
    return next;
  };
  const run = async (kind: 'save' | 'publish' | 'layout', fn: () => Promise<string | void>) => {
    setBusy(kind);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
    } catch (e) {
      setNotice(e instanceof ApiError ? e.message : '沒有成功，請再試一次');
    } finally {
      setBusy(null);
    }
  };
  const publish = () => run('publish', async () => {
    if (dirty) await save();
    onData(await websiteApi.publish(slug, studio.id, note));
    setNote('');
    setDialog(null);
    return `已發布，網站已更新：${data.publicUrl}`;
  });
  const changeLayout = (to: LayoutId) => run('layout', async () => {
    const home = latest.current.pages.find((p) => p.path === '/') ?? latest.current.pages[0];
    const res = await websiteApi.layoutDraft(slug, studio.id, latest.current.template, to, home.sections);
    const now = latest.current;
    edit({ ...now, template: to, pages: now.pages.map((p) => (p.id === home.id ? { ...p, sections: withIds(res.sections) } : p)) },
      `已換成${data.layouts.find((l) => l.id === to)?.label ?? '新版面'}，你改過的內容都保留`);
    setPageId(home.id);
    setOpenId(null);
    setDialog(null);
  });

  const generate = async (section: WebsiteSection, item: number | null, hint: string) => {
    const key = `${section.id}:${item ?? ''}`;
    const listKey = SECTION_DEFS[section.type]?.list?.key;
    const subject = String(item === null ? section.props.headline ?? '' : (section.props[listKey!] as Record<string, unknown>[])[item]?.name ?? '');
    setJobs((j) => ({ ...j, [key]: { busy: true } }));
    try {
      const { item: image } = await websiteApi.generateImage(slug, studio.id, { template: latest.current.template, section: section.type, subject, hint });
      const now = latest.current;
      let placed = false;
      const pages = now.pages.map((p) => ({ ...p, sections: p.sections.map((s) => {
        if (s.id !== section.id) return s;
        if (item === null) { placed = true; return { ...s, props: { ...s.props, imageUrl: image.url } }; }
        const items = [...((s.props[listKey!] as Record<string, unknown>[] | undefined) ?? [])];
        if (!items[item]) return s;
        placed = true;
        items[item] = { ...items[item], imageUrl: image.url };
        return { ...s, props: { ...s.props, [listKey!]: items } };
      }) }));
      if (placed) edit({ ...now, pages }, `圖片好了，已放進「${labelOf(section.type)}」`);
      else setNotice('圖片好了，但原本的位置已經不在，可以按「選圖片」從素材庫找到它');
      setJobs((j) => ({ ...j, [key]: { busy: false } }));
    } catch (e) {
      setJobs((j) => ({ ...j, [key]: { busy: false, error: e instanceof ApiError ? e.message : '產圖沒有成功，請再試一次' } }));
    }
  };

  const field = (section: WebsiteSection, def: FieldDef, value: unknown, item: number | null, onChange: (v: unknown, label?: string) => void) => (def.kind === 'image' ? (
    <ImageField
      key={def.key}
      label={def.label}
      value={String(value ?? '')}
      slug={slug}
      websiteId={studio.id}
      disabled={!canEdit}
      onChange={(url) => onChange(url, url ? '已換圖片' : '已移除圖片')}
      generate={canGenerate(draft.template, section.type) ? (hint) => void generate(section, item, hint) : undefined}
      job={jobs[`${section.id}:${item ?? ''}`]}
    />
  ) : <Text key={def.key} def={def} value={value} onChange={onChange} disabled={!canEdit} />);

  const sectionBody = (section: WebsiteSection) => {
    const def = SECTION_DEFS[section.type] ?? { fields: [] };
    const listDef = def.list;
    const items = listDef ? ((section.props[listDef.key] as Record<string, unknown>[] | undefined) ?? []) : [];
    const setProp = (key: string, value: unknown, label?: string) => setSection({ ...section, props: { ...section.props, [key]: value } }, label);
    const drawing = Object.entries(jobs).some(([key, job]) => job.busy && key.startsWith(`${section.id}:`));
    return (
      <div className="site-row-body">
        {def.note && <p className="muted">{def.note}</p>}
        {def.fields.map((f) => field(section, f, section.props[f.key], null, (v, label) => setProp(f.key, v, label)))}
        {listDef && items.map((item, i) => (
          <div key={i} className="site-item">
            <div className="site-item-head">
              <strong>{listDef.label} {i + 1}</strong>
              {canEdit && <button type="button" className="text-btn" disabled={drawing} onClick={() => setProp(listDef.key, items.filter((_, j) => j !== i), `已移除${listDef.label} ${i + 1}`)}>移除</button>}
            </div>
            {listDef.fields.map((f) => field(section, f, item[f.key], i, (v, label) => setProp(listDef.key, items.map((it, j) => (j === i ? { ...it, [f.key]: v } : it)), label)))}
          </div>
        ))}
        {listDef && canEdit && (
          <Button variant="secondary" onClick={() => (section.type === 'gallery' ? setDialog({ gallery: section.id! }) : setProp(listDef.key, [...items, {}]))}>
            ＋ {section.type === 'gallery' ? '加照片' : `新增${listDef.label}`}
          </Button>
        )}
        {canEdit && (
          <div className="site-row-foot">
            <Button variant="ghost" onClick={() => setSection({ ...section, hidden: !section.hidden })}>{section.hidden ? '在網站上顯示' : '先隱藏這區'}</Button>
            <Button variant="danger" onClick={() => { setPage({ ...page, sections: page.sections.filter((s) => s.id !== section.id) }, `已刪除「${labelOf(section.type)}」`); setOpenId(null); }}>刪除這區</Button>
          </div>
        )}
      </div>
    );
  };

  const move = (i: number, dir: -1 | 1) => {
    const list = [...page.sections];
    const [moved] = list.splice(i, 1);
    list.splice(i + dir, 0, moved);
    setPage({ ...page, sections: list });
  };

  const published = studio.status === 'published';
  const behind = published && data.versions[0] && new Date(studio.updatedAt).getTime() > new Date(data.versions[0].publishedAt).getTime();
  const status = dirty ? { tone: 'accent' as const, text: '有修改還沒存' }
    : !published ? { tone: 'default' as const, text: '草稿已存，還沒公開' }
      : behind ? { tone: 'accent' as const, text: '草稿已存，還沒發布' }
        : { tone: 'success' as const, text: `已發布 v${data.versions[0]?.versionNumber ?? 1}` };
  const contact = page.sections.find((s) => s.type === 'contact' && !s.hidden)?.props;
  const warnings = [
    ...(empty.size ? [`沒有內容、不會顯示：${visible.filter((s) => empty.has(s.id)).map((s) => labelOf(s.type)).join('、')}`] : []),
    ...(!contact ? ['沒有聯絡區，客人找不到你'] : !contact.phone && !contact.email && !contact.lineUrl
      ? [contact.showForm === false ? '沒有電話、信箱、LINE，也沒有留言表單' : '沒有電話、信箱、LINE，客人只能用表單留言'] : []),
    ...(page.sections.some((s) => s.type === 'hero' && !s.hidden && !s.props.imageUrl) ? ['主視覺還沒有圖片，會顯示品牌色底'] : []),
  ];
  const seo = [
    { key: 'seoTitle' as const, label: '搜尋標題', hint: '10–60 字', min: 10, max: 60 },
    { key: 'seoDescription' as const, label: '搜尋描述', hint: '40–160 字', min: 40, max: 160 },
  ];
  const setTheme = (patch: SiteTheme, label?: string) => edit({ ...draft, theme: { ...draft.theme, ...patch } }, label);

  return (
    <div className="site-studio" data-view={view}>
      <div className="site-bar">
        <span className="site-bar-group">
          <span className="muted">版面</span><strong>{layout?.label ?? '基本版（舊）'}</strong>
          {canEdit && <Button variant="secondary" onClick={() => setDialog('layout')}>換版面</Button>}
        </span>
        <span className="site-bar-group site-bar-end">
          <Badge tone={status.tone}>{status.text}</Badge>
          {canEdit && <Button variant="secondary" disabled={!dirty || busy !== null} onClick={() => void run('save', async () => { await save(); })}>{busy === 'save' ? '儲存中…' : '存草稿'}</Button>}
          {canPublish ? <Button disabled={busy !== null} onClick={() => setDialog('publish')}>發布</Button> : canEdit && <span className="muted">發布由品牌負責人處理</span>}
        </span>
      </div>
      {undo && (
        <div className="site-undo" role="status">
          <span>{undo.label}</span>
          <button type="button" className="text-btn" onClick={() => { latest.current = undo.draft; setDraft(undo.draft); setUndo(null); }}>復原</button>
        </div>
      )}
      <div className="seg site-view" role="group" aria-label="切換編輯和預覽">
        <button type="button" aria-pressed={view === 'edit'} onClick={() => setView('edit')}>編輯</button>
        <button type="button" aria-pressed={view === 'preview'} onClick={() => setView('preview')}>預覽</button>
      </div>

      <div className="site-cols">
        <div className="site-edit">
          {draft.pages.length > 1 && (
            <div className="chip-row">
              {draft.pages.map((p) => <button key={p.id} type="button" className="chip" aria-pressed={p.id === page.id} onClick={() => { setPageId(p.id); setOpenId(null); }}>{p.title}</button>)}
              {canEdit && page.path !== '/' && (
                <button type="button" className="text-btn" disabled={dirty} title={dirty ? '先存草稿再刪除' : undefined} onClick={() => {
                  if (!window.confirm(`刪除「${page.title}」這一頁？`)) return;
                  void run('save', async () => {
                    onData(await websiteApi.deletePage(slug, studio.id, page.id));
                    const next = { ...latest.current, pages: latest.current.pages.filter((p) => p.id !== page.id) };
                    setDraft(next); setSaved(JSON.stringify(next)); setUndo(null); setPageId(next.pages[0]?.id ?? '');
                  });
                }}>刪除這頁</button>
              )}
            </div>
          )}
          <div className="seg" role="group" aria-label="編輯項目">
            {([['content', '內容'], ['look', '外觀'], ['seo', '搜尋']] as [Panel, string][]).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={panel === id} onClick={() => setPanel(id)}>{label}</button>
            ))}
          </div>

          {panel === 'content' && (
            <div ref={listRef} className="site-rows">
              {page.sections.map((s, i) => {
                const open = s.id === openId;
                return (
                  <div key={s.id} data-row={s.id} className={`site-row${open ? ' open' : ''}${s.hidden ? ' off' : ''}`}>
                    <div className="site-row-head">
                      <button type="button" className="site-row-name" aria-expanded={open} onClick={() => setOpenId(open ? null : s.id!)}>
                        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                        <span><strong>{labelOf(s.type)}</strong>{String(s.props.title ?? s.props.headline ?? '') && <small>{String(s.props.title ?? s.props.headline)}</small>}</span>
                      </button>
                      {s.hidden ? <Badge>已隱藏</Badge> : empty.has(s.id) && <Badge tone="accent">沒內容，不顯示</Badge>}
                      {canEdit && (
                        <span className="site-row-move">
                          <button type="button" aria-label={`${labelOf(s.type)}往上移`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                          <button type="button" aria-label={`${labelOf(s.type)}往下移`} disabled={i === page.sections.length - 1} onClick={() => move(i, 1)}>↓</button>
                        </span>
                      )}
                    </div>
                    {open && sectionBody(s)}
                  </div>
                );
              })}
              {canEdit && (
                <div className="site-add">
                  <select value={addType} onChange={(e) => setAddType(e.target.value)} aria-label="要加的區塊">
                    {data.sectionTypes.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
                  </select>
                  <Button variant="secondary" onClick={() => {
                    const added: WebsiteSection = { id: newId(), type: addType, props: {}, hidden: false };
                    const at = page.sections.findIndex((s) => s.type === 'contact');
                    const list = [...page.sections];
                    list.splice(at < 0 ? list.length : at, 0, added);
                    setPage({ ...page, sections: list });
                    openSection(added.id);
                  }}>＋ 加區塊</Button>
                </div>
              )}
            </div>
          )}

          {panel === 'look' && (
            <div className="site-form">
              <label className="site-field"><span>網站名稱</span><input value={draft.name} disabled={!canEdit} onChange={(e) => edit({ ...draft, name: e.target.value })} /></label>
              <ImageField label="Logo" contain value={draft.theme.logoUrl ?? ''} slug={slug} websiteId={studio.id} disabled={!canEdit} onChange={(url) => setTheme({ logoUrl: url }, url ? '已換 Logo' : '已移除 Logo')} />
              <div className="site-colors">
                {([['primary', '主色', '#3A5A7C'], ['accent', '按鈕色', '#F5A623']] as const).map(([key, label, fallback]) => (
                  <label key={key} className="site-field"><span>{label}</span><input type="color" value={draft.theme[key] ?? fallback} disabled={!canEdit} onChange={(e) => setTheme({ [key]: e.target.value })} /></label>
                ))}
              </div>
              <label className="site-field"><span>字體</span>
                <select value={draft.theme.font ?? 'sans'} disabled={!canEdit} onChange={(e) => setTheme({ font: e.target.value })}>
                  <option value="sans">黑體（現代）</option>
                  <option value="serif">明體（質感）</option>
                </select>
              </label>
            </div>
          )}

          {panel === 'seo' && (
            <div className="site-form">
              <p className="muted">這是 Google 搜尋和分享到 LINE、Facebook 時看到的文字，不會出現在網頁畫面上。</p>
              {seo.map((f) => {
                const value = page[f.key] ?? '';
                const ok = value.length >= f.min && value.length <= f.max;
                return (
                  <label key={f.key} className="site-field">
                    <span>{f.label}（建議 {f.hint}，現在 {value.length} 字{ok ? '' : '，還不在建議範圍'}）</span>
                    <textarea rows={f.key === 'seoTitle' ? 2 : 4} value={value} disabled={!canEdit} onChange={(e) => setPage({ ...page, [f.key]: e.target.value })} />
                  </label>
                );
              })}
            </div>
          )}
        </div>
        <SitePreview html={html} active={panel === 'content' && activeIndex >= 0 ? activeIndex : null} onPick={(i) => openSection(visible[i]?.id)} />
      </div>

      {dialog === 'layout' && (
        <Dialog title="換版面" wide onClose={() => setDialog(null)}>
          <p className="muted">你改過的文字和圖片都會保留。換了先看預覽，按「存草稿」才算數。</p>
          <LayoutCards layouts={data.layouts} value={draft.template} primary={draft.theme.primary} accent={draft.theme.accent} disabled={busy !== null} onPick={(id) => (id === draft.template ? setDialog(null) : void changeLayout(id))} />
          {busy === 'layout' && <p className="muted" role="status">正在換版面…</p>}
        </Dialog>
      )}
      {dialog === 'publish' && (
        <Dialog title="發布網站" onClose={() => setDialog(null)}>
          <p style={{ margin: 0, fontSize: 14 }}>發布後，所有人都能在 <strong style={{ overflowWrap: 'anywhere' }}>{data.publicUrl}</strong> 看到這個版本。{dirty && '還沒存的修改會先存好再發布。'}</p>
          {warnings.length > 0 && <div className="notice-warn"><strong>發布前看一下</strong><ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
          <label className="site-field"><span>這次改了什麼（選填）</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button disabled={busy !== null} onClick={() => void publish()}>{busy === 'publish' ? '發布中…' : '確認發布'}</Button>
            <Button variant="ghost" onClick={() => setDialog(null)}>先不要</Button>
          </div>
        </Dialog>
      )}
      {dialog && typeof dialog === 'object' && (
        <ImageDialog slug={slug} websiteId={studio.id} photosOnly multiple onClose={() => setDialog(null)} onPick={(urls) => {
          const section = page.sections.find((s) => s.id === dialog.gallery);
          if (section) setSection({ ...section, props: { ...section.props, items: [...((section.props.items as unknown[] | undefined) ?? []), ...urls.map((imageUrl) => ({ imageUrl, caption: '' }))] } });
          setDialog(null);
        }} />
      )}
    </div>
  );
}
