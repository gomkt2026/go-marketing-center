/**
 * 官網 Studio 的共用 Renderer。只吃快照資料、不碰資料庫，
 * 預覽、/s/:brand 公開頁、自訂網域 Worker 都用這支輸出 HTML。
 */

export type SectionType =
  | 'hero' | 'services' | 'about' | 'features' | 'faq' | 'contact'
  | 'latest_posts' | 'events' | 'ai_chat' | 'press' | 'line_cta';

export interface SiteTheme {
  primary?: string;
  accent?: string;
  background?: string;
  text?: string;
  font?: string;
  logoUrl?: string;
}

export interface SnapshotSection { type: SectionType; props: Record<string, unknown> }

export interface SnapshotPage {
  path: string;
  title: string;
  seoTitle: string | null;
  seoDescription: string | null;
  sections: SnapshotSection[];
}

export interface SiteSnapshot {
  name: string;
  template: string;
  theme: SiteTheme;
  pages: SnapshotPage[];
}

export interface RenderData {
  posts: { slug: string; title: string; excerpt: string | null; coverUrl: string | null; publishedAt: string | null }[];
  events: { slug: string; title: string; eventDate: string | null; location: string | null }[];
  press: { outlet: string; headline: string; url: string | null; publishedOn: string | null }[];
  helpWidget: { brand: string; key: string; role: string; scriptUrl: string } | null;
  appOrigin: string;
}

export interface RenderOptions {
  /** 連結前綴，/s/homigo 或自訂網域時為空字串 */
  basePath: string;
  canonicalBase: string | null;
  preview?: boolean;
}

export const SECTION_LABEL: Record<SectionType, string> = {
  hero: '主視覺',
  services: '服務項目',
  about: '品牌故事',
  features: '特色',
  faq: '常見問題',
  contact: '聯絡我們',
  latest_posts: '最新文章（GO 自動）',
  events: '活動報名（GO 自動）',
  ai_chat: 'AI 客服（GO 自動）',
  press: '媒體報導（GO 自動）',
  line_cta: '加入 LINE',
};

export function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(value: unknown): string {
  const url = String(value ?? '').trim();
  if (!url) return '';
  if (/^(https?:|mailto:|tel:|\/|#)/i.test(url)) return esc(url);
  return '';
}

function safeColor(value: unknown, fallback: string): string {
  const v = String(value ?? '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback;
}

function list<T = Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function str(props: Record<string, unknown>, key: string): string {
  const v = props[key];
  return typeof v === 'string' ? v : '';
}

function paragraphs(text: string): string {
  return text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}

function link(basePath: string, path: string): string {
  if (/^https?:/i.test(path)) return esc(path);
  const clean = path.startsWith('/') ? path : `/${path}`;
  return esc(`${basePath}${clean === '/' && basePath ? '' : clean}` || '/');
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: 'long', day: 'numeric' });
}

function renderSection(section: SnapshotSection, data: RenderData, opts: RenderOptions): string {
  const p = section.props ?? {};
  const title = str(p, 'title');
  const heading = title ? `<h2>${esc(title)}</h2>` : '';
  switch (section.type) {
    case 'hero': {
      const cta = str(p, 'ctaLabel') && safeHref(p.ctaUrl)
        ? `<a class="btn" href="${safeHref(p.ctaUrl)}">${esc(p.ctaLabel)}</a>`
        : '';
      const img = safeHref(p.imageUrl) ? `<img class="hero-img" src="${safeHref(p.imageUrl)}" alt="${esc(p.headline)}">` : '';
      return `<section class="hero"><div class="wrap hero-grid"><div><h1>${esc(p.headline)}</h1>${p.subheadline ? `<p class="lead">${esc(p.subheadline)}</p>` : ''}${cta}</div>${img}</div></section>`;
    }
    case 'services':
    case 'features': {
      const items = list<{ name?: string; description?: string; price?: string }>(p.items);
      if (!items.length) return '';
      return `<section><div class="wrap">${heading}<div class="cards">${items.map((it) => `<div class="card"><h3>${esc(it.name)}</h3>${it.description ? `<p>${esc(it.description)}</p>` : ''}${it.price ? `<div class="price">${esc(it.price)}</div>` : ''}</div>`).join('')}</div></div></section>`;
    }
    case 'about':
      return `<section><div class="wrap narrow">${heading}${paragraphs(str(p, 'body'))}</div></section>`;
    case 'faq': {
      const items = list<{ q?: string; a?: string }>(p.items).filter((i) => i.q);
      if (!items.length) return '';
      return `<section><div class="wrap narrow">${heading}${items.map((i) => `<details><summary>${esc(i.q)}</summary><div>${paragraphs(i.a ?? '')}</div></details>`).join('')}</div></section>`;
    }
    case 'contact': {
      const rows = [
        p.phone ? `<li>電話：<a href="tel:${esc(String(p.phone).replace(/[^\d+]/g, ''))}">${esc(p.phone)}</a></li>` : '',
        p.email ? `<li>信箱：<a href="mailto:${esc(p.email)}">${esc(p.email)}</a></li>` : '',
        p.address ? `<li>地址：${esc(p.address)}</li>` : '',
        p.hours ? `<li>營業時間：${esc(p.hours)}</li>` : '',
        p.note ? `<li>${esc(p.note)}</li>` : '',
      ].join('');
      const line = safeHref(p.lineUrl) ? `<a class="btn" href="${safeHref(p.lineUrl)}">加入 LINE 詢問</a>` : '';
      return `<section class="alt" id="contact"><div class="wrap narrow">${heading || '<h2>聯絡我們</h2>'}<ul class="plain">${rows}</ul>${line}</div></section>`;
    }
    case 'latest_posts': {
      const limit = Math.max(1, Math.min(12, Number(p.limit ?? 3) || 3));
      const posts = data.posts.slice(0, limit);
      if (!posts.length) return opts.preview ? `<section><div class="wrap">${heading}<p class="muted">（還沒有發布的文章，發布後會自動出現）</p></div></section>` : '';
      return `<section><div class="wrap">${heading || '<h2>最新文章</h2>'}<div class="cards">${posts.map((post) => `<a class="card post" href="${link(opts.basePath, `/blog/${post.slug}`)}">${post.coverUrl ? `<img src="${safeHref(post.coverUrl)}" alt="${esc(post.title)}">` : ''}<h3>${esc(post.title)}</h3>${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}<span class="muted">${formatDate(post.publishedAt)}</span></a>`).join('')}</div><p><a href="${link(opts.basePath, '/blog')}">看全部文章 →</a></p></div></section>`;
    }
    case 'events': {
      if (!data.events.length) return opts.preview ? `<section><div class="wrap">${heading}<p class="muted">（目前沒有開放報名的活動）</p></div></section>` : '';
      return `<section class="alt"><div class="wrap">${heading || '<h2>近期活動</h2>'}<div class="cards">${data.events.map((ev) => `<a class="card" href="${esc(`${data.appOrigin}/e/${ev.slug}`)}"><h3>${esc(ev.title)}</h3><p class="muted">${formatDate(ev.eventDate)}${ev.location ? `・${esc(ev.location)}` : ''}</p><span class="btn small">立即報名</span></a>`).join('')}</div></div></section>`;
    }
    case 'press': {
      if (!data.press.length) return '';
      return `<section><div class="wrap">${heading || '<h2>媒體報導</h2>'}<ul class="press">${data.press.map((pr) => `<li><strong>${esc(pr.outlet)}</strong> ${pr.url ? `<a href="${safeHref(pr.url)}" rel="noopener" target="_blank">${esc(pr.headline)}</a>` : esc(pr.headline)}</li>`).join('')}</ul></div></section>`;
    }
    case 'line_cta': {
      const href = safeHref(p.lineUrl);
      if (!href) return '';
      return `<section class="band"><div class="wrap narrow center"><h2>${esc(title || '加入 LINE 好友')}</h2>${p.text ? `<p>${esc(p.text)}</p>` : ''}<a class="btn light" href="${href}">加入 LINE</a></div></section>`;
    }
    case 'ai_chat':
      return '';
    default:
      return '';
  }
}

function themeCss(theme: SiteTheme): string {
  const primary = safeColor(theme.primary, '#3A5A7C');
  const accent = safeColor(theme.accent, primary);
  const bg = safeColor(theme.background, '#FFFFFF');
  const text = safeColor(theme.text, '#1F2328');
  const font = theme.font === 'serif'
    ? '"Noto Serif TC", serif'
    : '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif';
  return `:root{--p:${primary};--a:${accent};--bg:${bg};--t:${text}}
*{box-sizing:border-box}body{margin:0;font-family:${font};color:var(--t);background:var(--bg);line-height:1.75}
a{color:var(--p)}img{max-width:100%}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}.narrow{max-width:760px}.center{text-align:center}
header.top{position:sticky;top:0;background:var(--bg);border-bottom:1px solid #0001;z-index:5}
header.top .wrap{display:flex;align-items:center;gap:16px;height:64px}
header.top .brand{display:flex;align-items:center;gap:10px;font-weight:800;color:var(--t);text-decoration:none;font-size:18px}
header.top .brand img{height:36px;width:auto}
header.top nav{margin-left:auto;display:flex;gap:18px;flex-wrap:wrap}header.top nav a{color:var(--t);text-decoration:none;font-size:15px}
section{padding:56px 0}section.alt{background:#0000000a}section.band{background:var(--p);color:#fff}
h1{font-size:clamp(28px,5vw,46px);line-height:1.25;margin:0 0 16px}h2{font-size:clamp(22px,3.4vw,30px);margin:0 0 20px}h3{margin:0 0 8px;font-size:18px}
.hero{padding:72px 0;background:linear-gradient(180deg,#0000000a,transparent)}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:32px;align-items:center}
.hero-img{border-radius:16px;width:100%;object-fit:cover;max-height:420px}
.lead{font-size:18px;opacity:.85;margin:0 0 24px}
.btn{display:inline-block;background:var(--a);color:#fff;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700}
.btn.light{background:#fff;color:var(--p)}.btn.small{padding:6px 14px;font-size:14px;margin-top:8px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
.card{display:block;border:1px solid #0002;border-radius:14px;padding:20px;background:#fff;color:var(--t);text-decoration:none}
.card.post img{border-radius:10px;margin-bottom:10px;aspect-ratio:16/9;object-fit:cover;width:100%}
.price{margin-top:8px;font-weight:700;color:var(--p)}.muted{opacity:.65;font-size:14px}
details{border-bottom:1px solid #0002;padding:14px 0}summary{cursor:pointer;font-weight:700}
ul.plain{list-style:none;padding:0}ul.plain li{padding:4px 0}ul.press{padding-left:18px}
article.post{padding:48px 0}article.post .body{font-size:17px}article.post .body h2{margin-top:32px}
footer.foot{padding:32px 0;border-top:1px solid #0001;font-size:14px;opacity:.75}
.preview-bar{background:#F5B700;color:#222;text-align:center;font-size:13px;padding:6px}
@media(max-width:760px){.hero-grid{grid-template-columns:1fr}header.top nav{display:none}}`;
}

function shell(snapshot: SiteSnapshot, data: RenderData, opts: RenderOptions, params: {
  title: string;
  description: string | null;
  path: string;
  body: string;
  ogImage?: string | null;
  jsonLd?: Record<string, unknown> | null;
}): string {
  const canonical = opts.canonicalBase ? `${opts.canonicalBase.replace(/\/$/, '')}${params.path === '/' ? '/' : params.path}` : null;
  const nav = snapshot.pages
    .filter((pg) => pg.path !== '/')
    .map((pg) => `<a href="${link(opts.basePath, pg.path)}">${esc(pg.title)}</a>`)
    .join('');
  const hasPosts = data.posts.length > 0;
  const logo = safeHref(snapshot.theme.logoUrl);
  const widget = data.helpWidget && snapshot.pages.some((pg) => pg.sections.some((s) => s.type === 'ai_chat'))
    ? `<script src="${esc(data.helpWidget.scriptUrl)}" data-brand="${esc(data.helpWidget.brand)}" data-key="${esc(data.helpWidget.key)}" data-role="${esc(data.helpWidget.role)}" async></script>`
    : '';
  const ld = params.jsonLd ? `<script type="application/ld+json">${JSON.stringify(params.jsonLd).replace(/</g, '\\u003c')}</script>` : '';
  return `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(params.title)}</title>
${params.description ? `<meta name="description" content="${esc(params.description)}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
<meta property="og:title" content="${esc(params.title)}">
${params.description ? `<meta property="og:description" content="${esc(params.description)}">` : ''}
${params.ogImage ? `<meta property="og:image" content="${esc(params.ogImage)}">` : ''}
${opts.preview ? '<meta name="robots" content="noindex">' : ''}
<style>${themeCss(snapshot.theme)}</style>${ld}</head><body>
${opts.preview ? '<div class="preview-bar">預覽模式：這是草稿，還沒發布</div>' : ''}
<header class="top"><div class="wrap"><a class="brand" href="${link(opts.basePath, '/')}">${logo ? `<img src="${logo}" alt="${esc(snapshot.name)}">` : ''}<span>${esc(snapshot.name)}</span></a><nav>${nav}${hasPosts ? `<a href="${link(opts.basePath, '/blog')}">文章</a>` : ''}</nav></div></header>
<main>${params.body}</main>
<footer class="foot"><div class="wrap">© ${new Date().getFullYear()} ${esc(snapshot.name)}</div></footer>
${widget}</body></html>`;
}

export function renderPage(snapshot: SiteSnapshot, path: string, data: RenderData, opts: RenderOptions): string | null {
  const page = snapshot.pages.find((pg) => pg.path === path);
  if (!page) return null;
  const body = page.sections.map((s) => renderSection(s, data, opts)).join('\n');
  const hero = page.sections.find((s) => s.type === 'hero');
  const contact = snapshot.pages.flatMap((pg) => pg.sections).find((s) => s.type === 'contact');
  const jsonLd = path === '/'
    ? {
      '@context': 'https://schema.org',
      '@type': 'LocalBusiness',
      name: snapshot.name,
      description: page.seoDescription ?? undefined,
      telephone: contact ? str(contact.props, 'phone') || undefined : undefined,
      email: contact ? str(contact.props, 'email') || undefined : undefined,
      address: contact ? str(contact.props, 'address') || undefined : undefined,
      url: opts.canonicalBase ?? undefined,
      logo: snapshot.theme.logoUrl ?? undefined,
    }
    : null;
  return shell(snapshot, data, opts, {
    title: page.seoTitle || (path === '/' ? snapshot.name : `${page.title}｜${snapshot.name}`),
    description: page.seoDescription,
    path,
    body,
    ogImage: hero ? str(hero.props, 'imageUrl') || snapshot.theme.logoUrl : snapshot.theme.logoUrl,
    jsonLd,
  });
}

export function renderBlogIndex(snapshot: SiteSnapshot, data: RenderData, opts: RenderOptions): string {
  const body = `<section><div class="wrap"><h1>文章</h1><div class="cards">${data.posts.map((post) => `<a class="card post" href="${link(opts.basePath, `/blog/${post.slug}`)}">${post.coverUrl ? `<img src="${safeHref(post.coverUrl)}" alt="${esc(post.title)}">` : ''}<h3>${esc(post.title)}</h3>${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}<span class="muted">${formatDate(post.publishedAt)}</span></a>`).join('') || '<p class="muted">還沒有文章。</p>'}</div></div></section>`;
  return shell(snapshot, data, opts, { title: `文章｜${snapshot.name}`, description: `${snapshot.name} 的最新文章`, path: '/blog', body });
}

/** 極簡 Markdown：標題、段落、清單、粗體、連結。內容來自 GO 產的長文。 */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  let listOpen = false;
  let para: string[] = [];
  const inline = (s: string) => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    para = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const li = line.match(/^\s*[-*]\s+(.*)$/) ?? line.match(/^\s*\d+\.\s+(.*)$/);
    if (h) {
      flush();
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      const level = Math.min(4, Math.max(2, h[1].length + 1));
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
    } else if (li) {
      flush();
      if (!listOpen) { out.push('<ul>'); listOpen = true; }
      out.push(`<li>${inline(li[1])}</li>`);
    } else if (!line.trim()) {
      flush();
      if (listOpen) { out.push('</ul>'); listOpen = false; }
    } else {
      if (listOpen) { out.push('</ul>'); listOpen = false; }
      para.push(line);
    }
  }
  flush();
  if (listOpen) out.push('</ul>');
  return out.join('\n');
}

export function renderPost(snapshot: SiteSnapshot, post: {
  slug: string;
  title: string;
  excerpt: string | null;
  bodyMarkdown: string;
  seoTitle: string | null;
  seoDescription: string | null;
  coverUrl: string | null;
  publishedAt: string | null;
}, data: RenderData, opts: RenderOptions): string {
  const body = `<article class="post"><div class="wrap narrow"><p class="muted"><a href="${link(opts.basePath, '/blog')}">← 文章</a>・${formatDate(post.publishedAt)}</p><h1>${esc(post.title)}</h1>${post.coverUrl ? `<img src="${safeHref(post.coverUrl)}" alt="${esc(post.title)}" style="border-radius:14px;margin:12px 0 24px">` : ''}<div class="body">${markdownToHtml(post.bodyMarkdown)}</div></div></article>`;
  return shell(snapshot, data, opts, {
    title: post.seoTitle || `${post.title}｜${snapshot.name}`,
    description: post.seoDescription || post.excerpt,
    path: `/blog/${post.slug}`,
    body,
    ogImage: post.coverUrl,
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: post.title,
      datePublished: post.publishedAt ?? undefined,
      image: post.coverUrl ?? undefined,
      publisher: { '@type': 'Organization', name: snapshot.name },
    },
  });
}

export function renderNotFound(snapshot: SiteSnapshot | null, opts: RenderOptions): string {
  if (!snapshot) {
    return '<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><title>網站尚未發布</title></head><body style="font-family:system-ui;padding:48px;text-align:center"><h1>網站尚未發布</h1></body></html>';
  }
  const empty: RenderData = { posts: [], events: [], press: [], helpWidget: null, appOrigin: '' };
  return shell(snapshot, empty, opts, {
    title: `找不到頁面｜${snapshot.name}`,
    description: null,
    path: '/404',
    body: `<section><div class="wrap narrow center"><h1>找不到這個頁面</h1><p><a class="btn" href="${link(opts.basePath, '/')}">回首頁</a></p></div></section>`,
  });
}
