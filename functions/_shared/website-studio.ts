import type { Env } from './env';
import { getSql } from './db';
import { loadExistingProfile, type BrandProfile } from './brand-interview';
import { ensureSettings, rolesForBrand, withProductHelp } from './product-help';
import { DEFAULT_PUBLIC_BASE } from './media';
import {
  renderBlogIndex,
  renderNotFound,
  renderPage,
  renderPost,
  type RenderData,
  type RenderOptions,
  type SectionType,
  type SiteSnapshot,
  type SiteTheme,
} from './website-render';

export const SECTION_TYPES: SectionType[] = [
  'hero', 'services', 'about', 'features', 'faq', 'contact',
  'latest_posts', 'events', 'ai_chat', 'press', 'line_cta', 'gallery', 'steps',
];

export type ExternalLevel = 'L0' | 'L1' | 'L2' | 'L3';

export const EXTERNAL_LEVELS: Record<ExternalLevel, { label: string; detail: string }> = {
  L0: { label: '只記網址', detail: 'GO 只把官網網址放進貼文與品牌資料，不碰網站。' },
  L1: { label: 'SEO 健檢', detail: 'GO 定期讀首頁，檢查標題、描述、H1、結構化資料，給修改建議。' },
  L2: { label: '文章推送', detail: '官網開一支接收文章的 API（ingest），GO 產的 SEO 長文自動上架到 /blog。' },
  L3: { label: '區塊嵌入', detail: '官網貼一段 script，GO 的 AI 客服、活動報名、最新文章區塊直接出現在官網。' },
};

export interface WebsiteRow {
  id: string;
  brandId: string;
  name: string;
  kind: 'studio' | 'external';
  externalLevel: ExternalLevel | null;
  externalUrl: string | null;
  template: string;
  theme: SiteTheme;
  status: 'draft' | 'published' | 'archived';
  publishedVersionId: string | null;
  updatedAt: string;
}

export interface PageRow {
  id: string;
  path: string;
  title: string;
  seoTitle: string | null;
  seoDescription: string | null;
  sortOrder: number;
  sections: SectionRow[];
}

export interface SectionRow {
  id: string;
  type: SectionType;
  props: Record<string, unknown>;
  hidden: boolean;
  sortOrder: number;
}

function mapWebsite(r: Record<string, unknown>): WebsiteRow {
  return {
    id: String(r.id),
    brandId: String(r.brand_id),
    name: String(r.name),
    kind: r.kind === 'external' ? 'external' : 'studio',
    externalLevel: (r.external_level as ExternalLevel | null) ?? null,
    externalUrl: (r.external_url as string | null) ?? null,
    template: String(r.template ?? 'service'),
    theme: (r.theme && typeof r.theme === 'object' ? r.theme : {}) as SiteTheme,
    status: (r.status as WebsiteRow['status']) ?? 'draft',
    publishedVersionId: (r.published_version_id as string | null) ?? null,
    updatedAt: String(r.updated_at),
  };
}

export async function listWebsites(env: Env, brandId: string): Promise<WebsiteRow[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT * FROM websites WHERE brand_id = ${brandId}::uuid AND status <> 'archived'
    ORDER BY CASE kind WHEN 'studio' THEN 0 ELSE 1 END, created_at
  `;
  return (rows as Record<string, unknown>[]).map(mapWebsite);
}

export async function getWebsite(env: Env, brandId: string, websiteId: string): Promise<WebsiteRow | null> {
  const sql = getSql(env);
  const rows = await sql`SELECT * FROM websites WHERE id = ${websiteId}::uuid AND brand_id = ${brandId}::uuid`;
  return rows[0] ? mapWebsite(rows[0] as Record<string, unknown>) : null;
}

export async function loadPages(env: Env, websiteId: string): Promise<PageRow[]> {
  const sql = getSql(env);
  const [pages, sections] = await Promise.all([
    sql`SELECT * FROM website_pages WHERE website_id = ${websiteId}::uuid ORDER BY sort_order, path`,
    sql`SELECT * FROM website_sections WHERE website_id = ${websiteId}::uuid ORDER BY sort_order`,
  ]);
  const byPage = new Map<string, SectionRow[]>();
  for (const s of sections as Record<string, unknown>[]) {
    const list = byPage.get(String(s.page_id)) ?? [];
    list.push({
      id: String(s.id),
      type: String(s.type) as SectionType,
      props: (s.props ?? {}) as Record<string, unknown>,
      hidden: Boolean(s.hidden),
      sortOrder: Number(s.sort_order ?? 0),
    });
    byPage.set(String(s.page_id), list);
  }
  return (pages as Record<string, unknown>[]).map((p) => ({
    id: String(p.id),
    path: String(p.path),
    title: String(p.title),
    seoTitle: (p.seo_title as string | null) ?? null,
    seoDescription: (p.seo_description as string | null) ?? null,
    sortOrder: Number(p.sort_order ?? 0),
    sections: byPage.get(String(p.id)) ?? [],
  }));
}

function contactParts(contact: string | undefined) {
  const text = contact ?? '';
  return {
    phone: text.match(/0\d{1,3}[-\s]?\d{3,4}[-\s]?\d{3,4}/)?.[0] ?? '',
    email: text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? '',
    lineUrl: text.match(/https?:\/\/(lin\.ee|line\.me)\/[^\s，。]+/)?.[0] ?? '',
  };
}

type NewSection = { type: SectionType; props: Record<string, unknown> };

const CREW_TRADES = /修繕|水電|油漆|防水|抓漏|裝修|清洗|工程|營造/;

/** 工班版一頁式：服務對象、項目、施工紀錄、流程、常見問題、聯絡。只放品牌資料裡有的事實。 */
async function crewSections(env: Env, brandId: string, profile: BrandProfile, contact: ReturnType<typeof contactParts>): Promise<NewSection[]> {
  // TaskGo 施工紀錄卡的第二張是施工前後對照
  const cases = await getSql(env)`
    SELECT file_url FROM brand_assets
    WHERE brand_id = ${brandId}::uuid AND asset_type = 'image' AND name ~* '(card_02_detail|-02-detail)'
    ORDER BY created_at DESC LIMIT 6
  `.catch(() => []);
  const services = profile.services ?? [];
  const area = profile.serviceArea ?? '';
  const faq = [
    ...(area ? [{ q: '服務哪些地區？', a: `服務地區：${area}。` }] : []),
    ...(services.length ? [{ q: '可以處理哪些工項？', a: [services.map((s) => s.name).join('、'), services.find((s) => s.description)?.description].filter(Boolean).join('。') }] : []),
    { q: '怎麼預約現勘？', a: '在下面的聯絡表單留下姓名、電話和需求，我們會跟你聯絡。' },
  ];
  return [
    {
      type: 'hero',
      props: {
        headline: profile.tagline || profile.name || '一句話說清楚你在做什麼',
        subheadline: [profile.industry, area ? `服務地區：${area}` : ''].filter(Boolean).join('｜'),
        ctaLabel: '預約現勘', ctaUrl: '#contact', imageUrl: '',
      },
    },
    {
      type: 'features',
      props: {
        title: '你是哪一種需求？', navLabel: '服務對象',
        items: (profile.audiences ?? []).map((a) => ({ name: a.name, description: (a.painPoints ?? []).join('；') })),
      },
    },
    { type: 'services', props: { title: '服務項目', items: services.map((s) => ({ name: s.name, description: s.description ?? '', price: s.price ?? '' })) } },
    { type: 'gallery', props: { title: '施工紀錄', navLabel: '施工紀錄', items: (cases as { file_url: string }[]).map((c) => ({ imageUrl: c.file_url, caption: '' })) } },
    {
      type: 'steps',
      props: {
        title: '合作流程',
        items: [
          { name: '留下需求', description: '填表單，說明地點和狀況。' },
          { name: '安排現勘', description: '約時間到現場查看。' },
          { name: '確認報價', description: '看過現場後提供報價。' },
          { name: '施工回報', description: '施工中回報進度、留下照片。' },
          { name: '完工紀錄', description: '施工前後資料留存可查。' },
        ],
      },
    },
    { type: 'faq', props: { title: '常見問題', items: faq } },
    ...(profile.story ? [{ type: 'about' as const, props: { title: '品牌故事', body: profile.story } }] : []),
    { type: 'latest_posts', props: { title: '最新文章', limit: 3 } },
    {
      type: 'contact',
      props: {
        title: '聯絡我們', phone: contact.phone, email: contact.email, lineUrl: contact.lineUrl,
        address: area ? `服務地區：${area}` : '', hours: profile.businessHours ?? '', note: '',
      },
    },
  ];
}

/** 用品牌問答收集到的資料直接排一版首頁。 */
async function defaultSections(env: Env, brandId: string) {
  const profile = await loadExistingProfile(env, brandId);
  const contact = contactParts(profile.contact);
  const trades = `${profile.industry ?? ''} ${(profile.services ?? []).map((s) => s.name).join(' ')}`;
  // 沒有官網的修繕工班套工班版
  if (!profile.websiteUrl && CREW_TRADES.test(trades)) {
    return { profile, template: 'crew', home: await crewSections(env, brandId, profile, contact) };
  }
  const home: NewSection[] = [
    {
      type: 'hero',
      props: {
        headline: profile.tagline || profile.name || '一句話說清楚你在做什麼',
        subheadline: profile.industry ?? '',
        ctaLabel: contact.lineUrl ? '加入 LINE 詢問' : '聯絡我們',
        ctaUrl: contact.lineUrl || '#contact',
        imageUrl: '',
      },
    },
    {
      type: 'services',
      props: {
        title: '服務項目',
        items: (profile.services ?? []).map((s) => ({ name: s.name, description: s.description ?? '', price: s.price ?? '' })),
      },
    },
    { type: 'about', props: { title: '品牌故事', body: profile.story ?? '' } },
    { type: 'latest_posts', props: { title: '最新文章', limit: 3 } },
    { type: 'events', props: { title: '近期活動' } },
    {
      type: 'contact',
      props: {
        title: '聯絡我們',
        phone: contact.phone,
        email: contact.email,
        lineUrl: contact.lineUrl,
        address: profile.serviceArea ? `服務地區：${profile.serviceArea}` : '',
        hours: profile.businessHours ?? '',
        note: '',
      },
    },
    { type: 'ai_chat', props: {} },
  ];
  return { profile, template: 'service', home };
}

export async function createStudioSite(env: Env, brand: { id: string; name: string }, userId: string): Promise<WebsiteRow> {
  const sql = getSql(env);
  const existing = (await listWebsites(env, brand.id)).find((w) => w.kind === 'studio');
  if (existing) return existing;
  const { profile, template, home } = await defaultSections(env, brand.id);
  const theme: SiteTheme = {
    primary: profile.colors?.[0] ?? '#3A5A7C',
    accent: profile.colors?.[1] ?? profile.colors?.[0] ?? '#F5A623',
    background: '#FFFFFF',
    text: '#1F2328',
    font: 'sans',
    logoUrl: profile.logoUrl ?? undefined,
  };
  const siteRows = await sql`
    INSERT INTO websites (brand_id, name, kind, template, theme, status, created_by)
    VALUES (${brand.id}::uuid, ${profile.name || brand.name}, 'studio', ${template}, ${JSON.stringify(theme)}::jsonb, 'draft', ${userId}::uuid)
    RETURNING *
  `;
  const site = mapWebsite(siteRows[0] as Record<string, unknown>);
  const pageRows = await sql`
    INSERT INTO website_pages (website_id, path, title, seo_title, seo_description, sort_order)
    VALUES (
      ${site.id}::uuid, '/', '首頁',
      ${`${profile.name || brand.name}${profile.tagline ? `｜${profile.tagline}` : ''}`.slice(0, 60)},
      ${(profile.industry || profile.tagline || '').slice(0, 155) || null}, 0
    )
    RETURNING id
  `;
  const pageId = (pageRows[0] as { id: string }).id;
  for (const [i, s] of home.entries()) {
    await sql`
      INSERT INTO website_sections (website_id, page_id, type, sort_order, props)
      VALUES (${site.id}::uuid, ${pageId}::uuid, ${s.type}, ${i}, ${JSON.stringify(s.props)}::jsonb)
    `;
  }
  return site;
}

export async function upsertExternalSite(env: Env, brand: { id: string; name: string }, input: { url: string; level: ExternalLevel }): Promise<WebsiteRow> {
  const sql = getSql(env);
  const url = input.url.trim();
  if (url && !/^https?:\/\//i.test(url)) throw new Error('網址要用 http:// 或 https:// 開頭');
  const level: ExternalLevel = input.level in EXTERNAL_LEVELS ? input.level : 'L0';
  const existing = (await listWebsites(env, brand.id)).find((w) => w.kind === 'external');
  const rows = existing
    ? await sql`
        UPDATE websites SET external_url = ${url || null}, external_level = ${level}, updated_at = now()
        WHERE id = ${existing.id}::uuid RETURNING *
      `
    : await sql`
        INSERT INTO websites (brand_id, name, kind, external_level, external_url, status)
        VALUES (${brand.id}::uuid, ${`${brand.name} 官網`}, 'external', ${level}, ${url || null}, 'published')
        RETURNING *
      `;
  if (url) await sql`UPDATE brands SET website_url = coalesce(website_url, ${url}), updated_at = now() WHERE id = ${brand.id}::uuid`;
  return mapWebsite(rows[0] as Record<string, unknown>);
}

export async function updateSite(env: Env, site: WebsiteRow, patch: { name?: string; theme?: SiteTheme; template?: string }) {
  const sql = getSql(env);
  const theme = patch.theme ? { ...site.theme, ...patch.theme } : site.theme;
  await sql`
    UPDATE websites
    SET name = ${patch.name?.trim() || site.name}, theme = ${JSON.stringify(theme)}::jsonb,
        template = ${patch.template?.trim() || site.template}, updated_at = now()
    WHERE id = ${site.id}::uuid
  `;
}

export interface PageInput {
  id?: string | null;
  path: string;
  title: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  sections: { type: string; props?: Record<string, unknown>; hidden?: boolean }[];
}

function normalizePath(raw: string): string {
  const clean = `/${raw.trim().replace(/^\/+|\/+$/g, '')}`.toLowerCase();
  if (clean === '/') return '/';
  if (!/^\/[a-z0-9][a-z0-9/-]*$/.test(clean)) throw new Error('頁面網址只能用英文小寫、數字和 -');
  if (clean.startsWith('/blog') || clean.startsWith('/api')) throw new Error('/blog 與 /api 是保留網址');
  return clean;
}

export async function savePage(env: Env, site: WebsiteRow, input: PageInput): Promise<string> {
  const sql = getSql(env);
  const path = normalizePath(input.path || '/');
  const title = input.title.trim().slice(0, 60) || '未命名頁面';
  let pageId = input.id ?? null;
  if (pageId) {
    const rows = await sql`
      UPDATE website_pages
      SET path = ${path}, title = ${title}, seo_title = ${input.seoTitle?.trim().slice(0, 70) || null},
          seo_description = ${input.seoDescription?.trim().slice(0, 200) || null}, updated_at = now()
      WHERE id = ${pageId}::uuid AND website_id = ${site.id}::uuid
      RETURNING id
    `;
    if (!rows.length) throw new Error('找不到這個頁面');
  } else {
    const order = await sql`SELECT coalesce(max(sort_order), 0) + 1 AS n FROM website_pages WHERE website_id = ${site.id}::uuid`;
    const rows = await sql`
      INSERT INTO website_pages (website_id, path, title, seo_title, seo_description, sort_order)
      VALUES (${site.id}::uuid, ${path}, ${title}, ${input.seoTitle?.trim() || null}, ${input.seoDescription?.trim() || null},
              ${Number((order[0] as { n: number }).n)})
      RETURNING id
    `;
    pageId = (rows[0] as { id: string }).id;
  }
  await sql`DELETE FROM website_sections WHERE page_id = ${pageId}::uuid`;
  const sections = input.sections.filter((s) => (SECTION_TYPES as string[]).includes(s.type)).slice(0, 40);
  for (const [i, s] of sections.entries()) {
    await sql`
      INSERT INTO website_sections (website_id, page_id, type, sort_order, props, hidden)
      VALUES (${site.id}::uuid, ${pageId}::uuid, ${s.type}, ${i}, ${JSON.stringify(s.props ?? {})}::jsonb, ${Boolean(s.hidden)})
    `;
  }
  await sql`UPDATE websites SET updated_at = now() WHERE id = ${site.id}::uuid`;
  return pageId;
}

export async function deletePage(env: Env, site: WebsiteRow, pageId: string) {
  const sql = getSql(env);
  const rows = await sql`SELECT path FROM website_pages WHERE id = ${pageId}::uuid AND website_id = ${site.id}::uuid`;
  if ((rows[0] as { path: string } | undefined)?.path === '/') throw new Error('首頁不能刪除');
  await sql`DELETE FROM website_pages WHERE id = ${pageId}::uuid AND website_id = ${site.id}::uuid`;
}

export async function buildSnapshot(env: Env, site: WebsiteRow): Promise<SiteSnapshot> {
  const pages = await loadPages(env, site.id);
  return {
    name: site.name,
    template: site.template,
    theme: site.theme,
    pages: pages.map((p) => ({
      path: p.path,
      title: p.title,
      seoTitle: p.seoTitle,
      seoDescription: p.seoDescription,
      sections: p.sections.filter((s) => !s.hidden).map((s) => ({ type: s.type, props: s.props })),
    })),
  };
}

export async function publishSite(env: Env, site: WebsiteRow, userId: string, note?: string | null) {
  const sql = getSql(env);
  const snapshot = await buildSnapshot(env, site);
  if (!snapshot.pages.some((p) => p.path === '/')) throw new Error('要先有首頁才能發布');
  const next = await sql`SELECT coalesce(max(version_number), 0) + 1 AS n FROM website_versions WHERE website_id = ${site.id}::uuid`;
  const versionNumber = Number((next[0] as { n: number }).n);
  const rows = await sql`
    INSERT INTO website_versions (website_id, version_number, snapshot, note, published_by)
    VALUES (${site.id}::uuid, ${versionNumber}, ${JSON.stringify(snapshot)}::jsonb, ${note?.trim() || null}, ${userId}::uuid)
    RETURNING id
  `;
  await sql`
    UPDATE websites SET status = 'published', published_version_id = ${(rows[0] as { id: string }).id}::uuid, updated_at = now()
    WHERE id = ${site.id}::uuid
  `;
  return { versionNumber };
}

export async function listVersions(env: Env, websiteId: string) {
  const sql = getSql(env);
  const rows = await sql`
    SELECT v.id, v.version_number, v.note, v.published_at, u.display_name
    FROM website_versions v LEFT JOIN users u ON u.id = v.published_by
    WHERE v.website_id = ${websiteId}::uuid ORDER BY v.version_number DESC LIMIT 20
  `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    versionNumber: Number(r.version_number),
    note: (r.note as string | null) ?? null,
    publishedAt: String(r.published_at),
    publishedBy: (r.display_name as string | null) ?? null,
  }));
}

export async function restoreVersion(env: Env, site: WebsiteRow, versionId: string) {
  const sql = getSql(env);
  const rows = await sql`SELECT snapshot FROM website_versions WHERE id = ${versionId}::uuid AND website_id = ${site.id}::uuid`;
  const snapshot = (rows[0] as { snapshot: SiteSnapshot } | undefined)?.snapshot;
  if (!snapshot) throw new Error('找不到這個版本');
  await sql`DELETE FROM website_pages WHERE website_id = ${site.id}::uuid`;
  for (const [i, page] of snapshot.pages.entries()) {
    const pageRows = await sql`
      INSERT INTO website_pages (website_id, path, title, seo_title, seo_description, sort_order)
      VALUES (${site.id}::uuid, ${page.path}, ${page.title}, ${page.seoTitle}, ${page.seoDescription}, ${i})
      RETURNING id
    `;
    const pageId = (pageRows[0] as { id: string }).id;
    for (const [j, s] of page.sections.entries()) {
      await sql`
        INSERT INTO website_sections (website_id, page_id, type, sort_order, props)
        VALUES (${site.id}::uuid, ${pageId}::uuid, ${s.type}, ${j}, ${JSON.stringify(s.props)}::jsonb)
      `;
    }
  }
  await sql`
    UPDATE websites SET name = ${snapshot.name}, theme = ${JSON.stringify(snapshot.theme)}::jsonb, updated_at = now()
    WHERE id = ${site.id}::uuid
  `;
}

// ============================================================================
// 文章
// ============================================================================

export async function listPosts(env: Env, websiteId: string, publishedOnly = false) {
  const sql = getSql(env);
  const rows = publishedOnly
    ? await sql`
        SELECT * FROM website_posts WHERE website_id = ${websiteId}::uuid AND status = 'published'
        ORDER BY published_at DESC NULLS LAST LIMIT 60
      `
    : await sql`
        SELECT * FROM website_posts WHERE website_id = ${websiteId}::uuid
        ORDER BY coalesce(published_at, created_at) DESC LIMIT 100
      `;
  return (rows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    title: String(r.title),
    excerpt: (r.excerpt as string | null) ?? null,
    bodyMarkdown: String(r.body_markdown ?? ''),
    seoTitle: (r.seo_title as string | null) ?? null,
    seoDescription: (r.seo_description as string | null) ?? null,
    coverUrl: (r.cover_url as string | null) ?? null,
    contentId: (r.content_id as string | null) ?? null,
    status: String(r.status),
    publishedAt: (r.published_at as string | null) ?? null,
  }));
}

export function slugifyPost(title: string): string {
  const ascii = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return (ascii.length >= 4 ? ascii.slice(0, 60) : `post-${Date.now().toString(36)}`);
}

export async function savePost(env: Env, site: WebsiteRow, input: {
  id?: string | null;
  slug?: string | null;
  title: string;
  excerpt?: string | null;
  bodyMarkdown: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  coverUrl?: string | null;
  contentId?: string | null;
  status?: 'draft' | 'published' | 'unpublished';
}): Promise<string> {
  const sql = getSql(env);
  const title = input.title.trim().slice(0, 120);
  if (!title) throw new Error('文章標題是空的');
  const slug = (input.slug?.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || slugifyPost(title)).slice(0, 80);
  const status = input.status ?? 'published';
  if (input.id) {
    await sql`
      UPDATE website_posts
      SET slug = ${slug}, title = ${title}, excerpt = ${input.excerpt ?? null}, body_markdown = ${input.bodyMarkdown},
          seo_title = ${input.seoTitle ?? null}, seo_description = ${input.seoDescription ?? null},
          cover_url = ${input.coverUrl ?? null}, status = ${status},
          published_at = CASE WHEN ${status} = 'published' THEN coalesce(published_at, now()) ELSE published_at END,
          updated_at = now()
      WHERE id = ${input.id}::uuid AND website_id = ${site.id}::uuid
    `;
    return input.id;
  }
  const rows = await sql`
    INSERT INTO website_posts (website_id, slug, title, excerpt, body_markdown, seo_title, seo_description, cover_url, content_id, status, published_at)
    VALUES (
      ${site.id}::uuid, ${slug}, ${title}, ${input.excerpt ?? null}, ${input.bodyMarkdown},
      ${input.seoTitle ?? null}, ${input.seoDescription ?? null}, ${input.coverUrl ?? null}, ${input.contentId ?? null},
      ${status}, ${status === 'published' ? new Date().toISOString() : null}
    )
    ON CONFLICT (website_id, slug) DO UPDATE SET
      title = EXCLUDED.title, excerpt = EXCLUDED.excerpt, body_markdown = EXCLUDED.body_markdown,
      seo_title = EXCLUDED.seo_title, seo_description = EXCLUDED.seo_description, cover_url = EXCLUDED.cover_url,
      status = EXCLUDED.status, published_at = coalesce(website_posts.published_at, EXCLUDED.published_at), updated_at = now()
    RETURNING id
  `;
  return (rows[0] as { id: string }).id;
}

export async function deletePost(env: Env, site: WebsiteRow, postId: string) {
  const sql = getSql(env);
  await sql`DELETE FROM website_posts WHERE id = ${postId}::uuid AND website_id = ${site.id}::uuid`;
}

/** SEO 自動長文發布時，也寫一份到 Studio 官網。 */
export async function mirrorArticleToStudio(env: Env, brandId: string, article: {
  title: string;
  slug?: string | null;
  excerpt?: string | null;
  bodyMarkdown: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  coverUrl?: string | null;
  contentId?: string | null;
}): Promise<boolean> {
  const site = (await listWebsites(env, brandId)).find((w) => w.kind === 'studio' && w.status === 'published');
  if (!site) return false;
  await savePost(env, site, { ...article, status: 'published' });
  return true;
}

// ============================================================================
// 網域（Cloudflare for SaaS）
// ============================================================================

export interface DomainRow {
  id: string;
  hostname: string;
  isPrimary: boolean;
  verifyStatus: string;
  sslStatus: string;
  dnsRecords: { type: string; name: string; value: string }[];
  lastError: string | null;
  lastSyncedAt: string | null;
}

function mapDomain(r: Record<string, unknown>): DomainRow {
  return {
    id: String(r.id),
    hostname: String(r.hostname),
    isPrimary: Boolean(r.is_primary),
    verifyStatus: String(r.verify_status),
    sslStatus: String(r.ssl_status),
    dnsRecords: Array.isArray(r.dns_records) ? (r.dns_records as DomainRow['dnsRecords']) : [],
    lastError: (r.last_error as string | null) ?? null,
    lastSyncedAt: (r.last_synced_at as string | null) ?? null,
  };
}

export async function listDomains(env: Env, websiteId: string): Promise<DomainRow[]> {
  const sql = getSql(env);
  const rows = await sql`SELECT * FROM website_domains WHERE website_id = ${websiteId}::uuid ORDER BY is_primary DESC, created_at`;
  return (rows as Record<string, unknown>[]).map(mapDomain);
}

function cfConfigured(env: Env): boolean {
  return Boolean(env.CF_API_TOKEN && env.CF_ZONE_ID);
}

async function cfFetch(env: Env, path: string, init?: RequestInit): Promise<{ success: boolean; result?: Record<string, unknown>; errors?: { message: string }[] }> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.CF_ZONE_ID}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  return await res.json() as { success: boolean; result?: Record<string, unknown>; errors?: { message: string }[] };
}

function dnsFromCf(env: Env, hostname: string, result: Record<string, unknown> | undefined) {
  const records: { type: string; name: string; value: string }[] = [
    { type: 'CNAME', name: hostname, value: env.CF_SAAS_CNAME_TARGET || 'sites.go-marketing.app' },
  ];
  const ownership = result?.ownership_verification as { type?: string; name?: string; value?: string } | undefined;
  if (ownership?.name && ownership.value) records.push({ type: (ownership.type ?? 'txt').toUpperCase(), name: ownership.name, value: ownership.value });
  const ssl = result?.ssl as { validation_records?: { txt_name?: string; txt_value?: string }[] } | undefined;
  for (const v of ssl?.validation_records ?? []) {
    if (v.txt_name && v.txt_value) records.push({ type: 'TXT', name: v.txt_name, value: v.txt_value });
  }
  return records;
}

export async function addDomain(env: Env, site: WebsiteRow, hostnameRaw: string): Promise<DomainRow> {
  const hostname = hostnameRaw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/.test(hostname)) throw new Error('網域格式不正確，例如 www.example.com');
  const sql = getSql(env);
  let cfId: string | null = null;
  let lastError: string | null = null;
  let records = dnsFromCf(env, hostname, undefined);
  if (cfConfigured(env)) {
    const res = await cfFetch(env, '/custom_hostnames', {
      method: 'POST',
      body: JSON.stringify({ hostname, ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } } }),
    });
    if (res.success && res.result) {
      cfId = String(res.result.id);
      records = dnsFromCf(env, hostname, res.result);
    } else {
      lastError = res.errors?.map((e) => e.message).join('；') || 'Cloudflare 建立失敗';
    }
  } else {
    lastError = 'Cloudflare for SaaS 尚未設定（CF_API_TOKEN／CF_ZONE_ID），先記下網域，設定後按「重新檢查」。';
  }
  const existing = await listDomains(env, site.id);
  const rows = await sql`
    INSERT INTO website_domains (website_id, hostname, is_primary, cf_hostname_id, dns_records, last_error, last_synced_at)
    VALUES (${site.id}::uuid, ${hostname}, ${existing.length === 0}, ${cfId}, ${JSON.stringify(records)}::jsonb, ${lastError}, now())
    ON CONFLICT (hostname) DO NOTHING
    RETURNING *
  `;
  if (!rows.length) throw new Error('這個網域已經被別的網站使用');
  await allowWidgetOrigin(env, site.brandId, `https://${hostname}`);
  return mapDomain(rows[0] as Record<string, unknown>);
}

export async function syncDomain(env: Env, site: WebsiteRow, domainId: string): Promise<DomainRow> {
  const sql = getSql(env);
  const rows = await sql`SELECT * FROM website_domains WHERE id = ${domainId}::uuid AND website_id = ${site.id}::uuid`;
  const domain = rows[0] as Record<string, unknown> | undefined;
  if (!domain) throw new Error('找不到這個網域');
  if (!cfConfigured(env)) {
    await sql`UPDATE website_domains SET last_synced_at = now() WHERE id = ${domainId}::uuid`;
    return mapDomain({ ...domain, last_synced_at: new Date().toISOString() });
  }
  let cfId = domain.cf_hostname_id as string | null;
  let result: Record<string, unknown> | undefined;
  let lastError: string | null = null;
  if (!cfId) {
    const created = await cfFetch(env, '/custom_hostnames', {
      method: 'POST',
      body: JSON.stringify({ hostname: domain.hostname, ssl: { method: 'http', type: 'dv' } }),
    });
    if (created.success && created.result) {
      cfId = String(created.result.id);
      result = created.result;
    } else {
      lastError = created.errors?.map((e) => e.message).join('；') || 'Cloudflare 建立失敗';
    }
  } else {
    const res = await cfFetch(env, `/custom_hostnames/${cfId}`);
    if (res.success) result = res.result;
    else lastError = res.errors?.map((e) => e.message).join('；') || 'Cloudflare 查詢失敗';
  }
  const verify = result ? String(result.status ?? 'pending') : String(domain.verify_status);
  const ssl = result ? String((result.ssl as { status?: string } | undefined)?.status ?? 'pending') : String(domain.ssl_status);
  const records = result ? dnsFromCf(env, String(domain.hostname), result) : (domain.dns_records as DomainRow['dnsRecords']);
  const updated = await sql`
    UPDATE website_domains
    SET cf_hostname_id = ${cfId}, verify_status = ${verify}, ssl_status = ${ssl},
        dns_records = ${JSON.stringify(records)}::jsonb, last_error = ${lastError}, last_synced_at = now(), updated_at = now()
    WHERE id = ${domainId}::uuid RETURNING *
  `;
  return mapDomain(updated[0] as Record<string, unknown>);
}

export async function removeDomain(env: Env, site: WebsiteRow, domainId: string) {
  const sql = getSql(env);
  const rows = await sql`
    DELETE FROM website_domains WHERE id = ${domainId}::uuid AND website_id = ${site.id}::uuid RETURNING cf_hostname_id
  `;
  const cfId = (rows[0] as { cf_hostname_id: string | null } | undefined)?.cf_hostname_id;
  if (cfId && cfConfigured(env)) await cfFetch(env, `/custom_hostnames/${cfId}`, { method: 'DELETE' }).catch(() => undefined);
}

export async function setPrimaryDomain(env: Env, site: WebsiteRow, domainId: string) {
  const sql = getSql(env);
  await sql`UPDATE website_domains SET is_primary = (id = ${domainId}::uuid) WHERE website_id = ${site.id}::uuid`;
}

/** 品牌已設 AI 客服來源白名單時，才把新網域加進去；沒設白名單代表不限制，不要改動。 */
async function allowWidgetOrigin(env: Env, brandId: string, origin: string) {
  try {
    const sql = getSql(env);
    const existing = await sql`SELECT count(*)::int AS n FROM product_help_origins WHERE brand_id = ${brandId}::uuid`;
    if (Number((existing[0] as { n: number }).n) === 0) return;
    await sql`
      INSERT INTO product_help_origins (brand_id, origin) VALUES (${brandId}::uuid, ${origin})
      ON CONFLICT (brand_id, origin) DO NOTHING
    `;
  } catch (e) {
    console.error('[website] 客服白名單更新失敗', e);
  }
}

// ============================================================================
// SEO 健檢
// ============================================================================

export interface SeoCheck { id: string; label: string; ok: boolean; detail: string; level: 'error' | 'warn' | 'info' }

function zhLen(text: string | null | undefined): number {
  return (text ?? '').trim().length;
}

export async function seoCheckStudio(env: Env, site: WebsiteRow): Promise<SeoCheck[]> {
  const pages = await loadPages(env, site.id);
  const posts = await listPosts(env, site.id, true);
  const domains = await listDomains(env, site.id);
  const checks: SeoCheck[] = [];
  for (const page of pages) {
    const t = zhLen(page.seoTitle);
    const d = zhLen(page.seoDescription);
    checks.push({
      id: `title:${page.path}`, label: `${page.title} 的搜尋標題`, ok: t >= 10 && t <= 60, level: 'error',
      detail: t ? `${t} 字（建議 10–60 字）` : '還沒填，Google 會自己抓',
    });
    checks.push({
      id: `desc:${page.path}`, label: `${page.title} 的搜尋描述`, ok: d >= 40 && d <= 160, level: 'warn',
      detail: d ? `${d} 字（建議 40–160 字）` : '還沒填',
    });
    if (page.path === '/') {
      const hero = page.sections.find((s) => s.type === 'hero' && !s.hidden);
      checks.push({ id: 'h1', label: '首頁大標（H1）', ok: Boolean(hero && String(hero.props.headline ?? '').trim()), level: 'error', detail: hero ? '有主視覺大標' : '首頁沒有主視覺區塊' });
      const contact = pages.flatMap((p) => p.sections).find((s) => s.type === 'contact' && !s.hidden);
      checks.push({ id: 'contact', label: '聯絡資訊（在地搜尋）', ok: Boolean(contact && (contact.props.phone || contact.props.email)), level: 'warn', detail: contact ? '有聯絡區塊' : '沒有聯絡區塊，Google 商家比對會比較弱' });
    }
  }
  checks.push({ id: 'posts', label: '持續有文章', ok: posts.length >= 3, level: 'info', detail: `已發布 ${posts.length} 篇。GO 的 SEO 長文發布後會自動放進 /blog。` });
  checks.push({ id: 'domain', label: '自訂網域', ok: domains.some((d) => d.verifyStatus === 'active'), level: 'warn', detail: domains.length ? domains.map((d) => `${d.hostname}：${d.verifyStatus}`).join('、') : '還沒綁網域，目前只能用 GO 的預覽網址' });
  checks.push({ id: 'published', label: '網站已發布', ok: site.status === 'published', level: 'error', detail: site.status === 'published' ? '已發布' : '還是草稿' });
  return checks;
}

export async function seoCheckExternal(url: string): Promise<SeoCheck[]> {
  const checks: SeoCheck[] = [];
  let html = '';
  let status = 0;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'GoMarketingSEO/1.0 (+https://go-marketing-center.pages.dev)' }, redirect: 'follow' });
    status = res.status;
    html = (await res.text()).slice(0, 400_000);
  } catch (e) {
    return [{ id: 'fetch', label: '讀取官網', ok: false, level: 'error', detail: `讀不到：${e instanceof Error ? e.message : String(e)}` }];
  }
  const pick = (re: RegExp) => html.match(re)?.[1]?.trim() ?? '';
  const title = pick(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const desc = pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) || pick(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const h1s = html.match(/<h1[\s>]/gi)?.length ?? 0;
  checks.push({ id: 'status', label: '首頁可以開', ok: status >= 200 && status < 400, level: 'error', detail: `HTTP ${status}` });
  checks.push({ id: 'https', label: '使用 HTTPS', ok: url.startsWith('https://'), level: 'error', detail: url.startsWith('https://') ? '有' : '沒有，Google 會降分' });
  checks.push({ id: 'title', label: '搜尋標題', ok: zhLen(title) >= 10 && zhLen(title) <= 60, level: 'error', detail: title ? `「${title.slice(0, 60)}」${zhLen(title)} 字` : '沒有 <title>' });
  checks.push({ id: 'desc', label: '搜尋描述', ok: zhLen(desc) >= 40 && zhLen(desc) <= 160, level: 'warn', detail: desc ? `${zhLen(desc)} 字` : '沒有 meta description' });
  checks.push({ id: 'h1', label: '首頁只有一個大標（H1）', ok: h1s === 1, level: 'warn', detail: `找到 ${h1s} 個 H1` });
  checks.push({ id: 'viewport', label: '手機版設定', ok: /name=["']viewport["']/i.test(html), level: 'error', detail: /name=["']viewport["']/i.test(html) ? '有' : '沒有 viewport，手機排名會差' });
  checks.push({ id: 'canonical', label: 'Canonical 網址', ok: /rel=["']canonical["']/i.test(html), level: 'info', detail: /rel=["']canonical["']/i.test(html) ? '有' : '沒有，重複內容容易分散排名' });
  checks.push({ id: 'og', label: '社群分享圖（og:image）', ok: /property=["']og:image["']/i.test(html), level: 'info', detail: /property=["']og:image["']/i.test(html) ? '有' : '沒有，分享到 FB／LINE 不會出現圖' });
  checks.push({ id: 'ld', label: '結構化資料', ok: /application\/ld\+json/i.test(html), level: 'info', detail: /application\/ld\+json/i.test(html) ? '有' : '沒有 JSON-LD，在地搜尋比較吃虧' });
  checks.push({ id: 'lang', label: '語系標記', ok: /<html[^>]+lang=/i.test(html), level: 'info', detail: /<html[^>]+lang=/i.test(html) ? '有' : '沒有 lang 屬性' });
  return checks;
}

// ============================================================================
// 公開輸出
// ============================================================================

async function renderData(env: Env, brand: { id: string; slug: string }, websiteId: string): Promise<RenderData> {
  const sql = getSql(env);
  const appOrigin = (env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE).replace(/\/$/, '');
  const [posts, events, press] = await Promise.all([
    listPosts(env, websiteId, true),
    sql`
      SELECT slug, title, event_date, location FROM events
      WHERE brand_id = ${brand.id}::uuid AND status = 'open' AND (event_date IS NULL OR event_date >= now() - interval '1 day')
      ORDER BY event_date ASC NULLS LAST LIMIT 6
    `.catch(() => []),
    sql`
      SELECT outlet, headline, article_url, published_on FROM press_coverages
      WHERE brand_id = ${brand.id}::uuid AND status = 'published' AND is_primary
      ORDER BY published_on DESC NULLS LAST LIMIT 8
    `.catch(() => []),
  ]);
  let helpWidget: RenderData['helpWidget'] = null;
  try {
    const settings = await withProductHelp(env, () => ensureSettings(env, brand.id));
    helpWidget = {
      brand: brand.slug,
      key: settings.widgetKey,
      role: rolesForBrand(brand.slug)[0]?.id ?? 'user',
      scriptUrl: `${appOrigin}/api/public/help/widget`,
    };
  } catch { /* 沒有客服設定就不掛 */ }
  return {
    posts: posts.map((p) => ({ slug: p.slug, title: p.title, excerpt: p.excerpt, coverUrl: p.coverUrl, publishedAt: p.publishedAt })),
    events: (events as Record<string, unknown>[]).map((e) => ({
      slug: String(e.slug), title: String(e.title), eventDate: (e.event_date as string | null) ?? null, location: (e.location as string | null) ?? null,
    })),
    press: (press as Record<string, unknown>[]).map((p) => ({
      outlet: String(p.outlet), headline: String(p.headline), url: (p.article_url as string | null) ?? null, publishedOn: (p.published_on as string | null) ?? null,
    })),
    helpWidget,
    appOrigin,
  };
}

export interface ResolvedSite {
  brand: { id: string; slug: string };
  site: WebsiteRow;
  snapshot: SiteSnapshot | null;
  canonicalBase: string | null;
}

export async function resolveByHost(env: Env, host: string): Promise<ResolvedSite | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT w.*, b.slug AS brand_slug, v.snapshot
    FROM website_domains d
    JOIN websites w ON w.id = d.website_id
    JOIN brands b ON b.id = w.brand_id
    LEFT JOIN website_versions v ON v.id = w.published_version_id
    WHERE d.hostname = ${host.toLowerCase()} AND w.kind = 'studio'
    LIMIT 1
  `;
  const r = rows[0] as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    brand: { id: String(r.brand_id), slug: String(r.brand_slug) },
    site: mapWebsite(r),
    snapshot: (r.snapshot as SiteSnapshot | null) ?? null,
    canonicalBase: `https://${host.toLowerCase()}`,
  };
}

export async function resolveByBrandSlug(env: Env, slug: string): Promise<ResolvedSite | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT w.*, b.slug AS brand_slug, v.snapshot,
      (SELECT hostname FROM website_domains d WHERE d.website_id = w.id AND d.verify_status = 'active'
        ORDER BY d.is_primary DESC LIMIT 1) AS primary_host
    FROM websites w
    JOIN brands b ON b.id = w.brand_id
    LEFT JOIN website_versions v ON v.id = w.published_version_id
    WHERE b.slug = ${slug} AND w.kind = 'studio' AND w.status <> 'archived'
    LIMIT 1
  `;
  const r = rows[0] as Record<string, unknown> | undefined;
  if (!r) return null;
  return {
    brand: { id: String(r.brand_id), slug: String(r.brand_slug) },
    site: mapWebsite(r),
    snapshot: (r.snapshot as SiteSnapshot | null) ?? null,
    canonicalBase: r.primary_host ? `https://${String(r.primary_host)}` : null,
  };
}

/** 回傳 HTML 與狀態碼。preview=true 時讀草稿（目前資料庫內容），不讀已發布快照。 */
export async function renderSitePath(env: Env, resolved: ResolvedSite, path: string, opts: { basePath: string; preview?: boolean }): Promise<{ status: number; html: string }> {
  const snapshot = opts.preview ? await buildSnapshot(env, resolved.site) : resolved.snapshot;
  const renderOpts: RenderOptions = { basePath: opts.basePath, canonicalBase: resolved.canonicalBase, preview: opts.preview };
  if (!snapshot) return { status: 404, html: renderNotFound(null, renderOpts) };
  const clean = path === '' ? '/' : path.replace(/\/+$/, '') || '/';
  const sql = getSql(env);
  const redirect = await sql`
    SELECT to_path, status_code FROM website_redirects WHERE website_id = ${resolved.site.id}::uuid AND from_path = ${clean} LIMIT 1
  `.catch(() => []);
  if (redirect[0]) {
    const to = String((redirect[0] as { to_path: string }).to_path);
    return { status: Number((redirect[0] as { status_code: number }).status_code) || 301, html: `${opts.basePath}${to}` };
  }
  const data = await renderData(env, resolved.brand, resolved.site.id);
  if (clean === '/blog') return { status: 200, html: renderBlogIndex(snapshot, data, renderOpts) };
  const postMatch = clean.match(/^\/blog\/([a-z0-9-]+)$/);
  if (postMatch) {
    const rows = await sql`
      SELECT * FROM website_posts WHERE website_id = ${resolved.site.id}::uuid AND slug = ${postMatch[1]}
        AND (status = 'published' OR ${Boolean(opts.preview)})
      LIMIT 1
    `;
    const p = rows[0] as Record<string, unknown> | undefined;
    if (!p) return { status: 404, html: renderNotFound(snapshot, renderOpts) };
    return {
      status: 200,
      html: renderPost(snapshot, {
        slug: String(p.slug),
        title: String(p.title),
        excerpt: (p.excerpt as string | null) ?? null,
        bodyMarkdown: String(p.body_markdown ?? ''),
        seoTitle: (p.seo_title as string | null) ?? null,
        seoDescription: (p.seo_description as string | null) ?? null,
        coverUrl: (p.cover_url as string | null) ?? null,
        publishedAt: (p.published_at as string | null) ?? null,
      }, data, renderOpts),
    };
  }
  const html = renderPage(snapshot, clean, data, renderOpts);
  if (!html) return { status: 404, html: renderNotFound(snapshot, renderOpts) };
  return { status: 200, html };
}

export async function sitemapXml(env: Env, resolved: ResolvedSite, origin: string): Promise<string> {
  const snapshot = resolved.snapshot;
  const posts = await listPosts(env, resolved.site.id, true);
  const urls = [
    ...(snapshot?.pages ?? []).map((p) => `${origin}${p.path === '/' ? '/' : p.path}`),
    ...(posts.length ? [`${origin}/blog`] : []),
    ...posts.map((p) => `${origin}/blog/${p.slug}`),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u.replace(/&/g, '&amp;')}</loc></url>`).join('')}</urlset>`;
}
