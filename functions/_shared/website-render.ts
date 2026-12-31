/**
 * 官網 Studio 的共用 Renderer。只吃快照資料、不碰資料庫，
 * 預覽、/s/:brand 公開頁、自訂網域 Worker 都用這支輸出 HTML。
 */

export type SectionType =
  | 'hero' | 'services' | 'about' | 'features' | 'faq' | 'contact'
  | 'latest_posts' | 'events' | 'ai_chat' | 'press' | 'line_cta' | 'gallery' | 'steps';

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
  gallery: '實績照片',
  steps: '流程步驟',
};

/** 一頁式網站的錨點選單。區塊可用 navLabel 改名稱。 */
const NAV_LABEL: Partial<Record<SectionType, string>> = {
  about: '關於我們', features: '特色', services: '服務項目', gallery: '實績', steps: '合作流程',
  faq: '常見問題', press: '媒體報導', contact: '聯絡我們',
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

/** 上傳的圖是站內相對路徑；自訂網域和預覽要補上 GO 的網址才讀得到。 */
function asset(value: unknown, data: RenderData, opts: RenderOptions): string {
  const url = String(value ?? '').trim();
  if (!opts.basePath && /^\/(api\/media|brands)\//.test(url)) return esc(`${data.appOrigin}${url}`);
  return safeHref(url);
}

/** 分享圖和結構化資料一定要完整網址 */
function absolute(url: string | null | undefined, data: RenderData): string | undefined {
  if (!url) return undefined;
  return url.startsWith('/') ? `${data.appOrigin}${url}` : url;
}

function luminance(color: string): number {
  const hex = color.replace('#', '');
  const full = hex.length < 6 ? hex.slice(0, 3).replace(/./g, '$&$&') : hex.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 深色字或白字，挑在這個底色上看得清楚的。品牌色是黃色、淺綠時白字會看不見。 */
function textOn(color: string): string {
  return 1.05 / (luminance(color) + 0.05) >= 3 ? '#FFFFFF' : '#1F2328';
}

/** 按鈕色跟主色太接近時，放在主色底上會看不見 */
function blends(a: string, b: string): boolean {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05) < 1.25;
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

/** 聯絡表單：送進品牌客服的「待追蹤」。預覽時按鈕保持停用，不會建立資料。 */
function leadForm(data: RenderData, opts: RenderOptions, siteName: string): string {
  if (!data.helpWidget) return '';
  // /s/:brand 跟 API 同源；自訂網域只代理網頁，要送回 GO
  const endpoint = `${opts.basePath ? '' : data.appOrigin}/api/public/help/tickets`;
  const name = esc(siteName);
  return `<form class="lead-form" method="post" data-lead data-endpoint="${esc(endpoint)}" data-brand="${esc(data.helpWidget.brand)}" data-key="${esc(data.helpWidget.key)}"${opts.preview ? ' data-preview="1"' : ''}>
<h3>留下資料，我們聯絡你</h3>
<label>姓名（必填）<input name="name" required maxlength="80" autocomplete="name"></label>
<label>電話（必填）<input name="phone" type="tel" required maxlength="20" autocomplete="tel"></label>
<label>Email<input name="email" type="email" maxlength="200" autocomplete="email"></label>
<label>LINE ID<input name="lineId" maxlength="80"></label>
<label class="full">想詢問的事（必填）<textarea name="requestNote" required rows="4" maxlength="2000"></textarea></label>
<input class="trap" name="trap" tabindex="-1" autocomplete="off" aria-hidden="true">
<label class="full consent"><input type="checkbox" name="consent" required> 我同意${name}使用這些資料與我聯絡</label>
<details class="full"><summary>個人資料使用說明</summary><div><p>蒐集者：${name}。目的：回覆詢問與後續服務聯繫。項目：姓名、電話、Email、LINE ID、留言內容。利用期間、地區與方式：聯繫服務所需期間，於台灣及本網站系統服務商所在地，以電話、Email 或 LINE 聯絡。</p><p>你可以向我們要求查詢、更正、停止使用或刪除資料。不提供姓名與電話，我們就無法回覆你。</p></div></details>
<div class="full"><button class="btn" type="submit" disabled>送出</button>${opts.preview ? ' <span class="muted">預覽模式不會送出</span>' : ''}<p role="status"></p><noscript>這個表單需要開啟 JavaScript，也可以直接打電話給我們。</noscript></div>
</form>`;
}

const LEAD_SCRIPT = `<script>
document.querySelectorAll('form[data-lead]').forEach(function (f) {
  if (f.dataset.preview) return;
  var button = f.querySelector('button'), status = f.querySelector('[role=status]');
  button.disabled = false;
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var d = new FormData(f);
    button.disabled = true;
    status.textContent = '送出中…';
    fetch(f.dataset.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        form: 'website', brand: f.dataset.brand, key: f.dataset.key,
        name: d.get('name'), phone: d.get('phone'), email: d.get('email'), lineId: d.get('lineId'),
        requestNote: d.get('requestNote'), consent: d.get('consent') === 'on', trap: d.get('trap'),
        pagePath: location.pathname
      })
    }).then(function (res) {
      return res.json().then(function (body) {
        if (res.ok) f.reset();
        status.textContent = res.ok ? body.message : body.error;
      });
    }).catch(function () {
      status.textContent = '送出失敗，請稍後再試，或直接打電話給我們。';
    }).then(function () { button.disabled = false; });
  });
});
</script>`;

/** 主視覺用滿版大圖的版面。其他版面是左文右圖。 */
const COVER_HERO = new Set(['crew', 'trade', 'pro']);

function renderSection(section: SnapshotSection, data: RenderData, opts: RenderOptions, siteName: string, template: string): string {
  const p = section.props ?? {};
  const title = str(p, 'title');
  const heading = title ? `<h2>${esc(title)}</h2>` : '';
  switch (section.type) {
    case 'hero': {
      const cta = str(p, 'ctaLabel') && safeHref(p.ctaUrl)
        ? `<a class="btn" href="${safeHref(p.ctaUrl)}">${esc(p.ctaLabel)}</a>`
        : '';
      const src = asset(p.imageUrl, data, opts);
      const text = `<h1>${esc(p.headline)}</h1>${p.subheadline ? `<p class="lead">${esc(p.subheadline)}</p>` : ''}${cta}`;
      if (!src) return `<section class="hero solid"><div class="wrap"><div>${text}</div></div></section>`;
      if (COVER_HERO.has(template)) {
        return `<section class="hero cover"><img class="hero-bg" src="${src}" alt=""><div class="wrap"><div class="hero-text">${text}</div></div></section>`;
      }
      return `<section class="hero"><div class="wrap hero-grid"><div>${text}</div><img class="hero-img" src="${src}" alt="${esc(p.headline)}"></div></section>`;
    }
    case 'services':
    case 'features': {
      const items = list<{ name?: string; description?: string; price?: string; imageUrl?: string }>(p.items).filter((it) => it.name || it.description);
      if (!items.length) return '';
      return `<section class="sec-${section.type}"><div class="wrap">${heading}<div class="cards">${items.map((it) => `<div class="card">${asset(it.imageUrl, data, opts) ? `<img class="pic" src="${asset(it.imageUrl, data, opts)}" alt="" loading="lazy">` : ''}<h3>${esc(it.name)}</h3>${it.description ? `<p>${esc(it.description)}</p>` : ''}${it.price ? `<div class="price">${esc(it.price)}</div>` : ''}</div>`).join('')}</div></div></section>`;
    }
    case 'gallery': {
      const items = list<{ imageUrl?: string; caption?: string }>(p.items)
        .map((it) => ({ src: asset(it.imageUrl, data, opts), caption: it.caption }))
        .filter((it) => it.src);
      if (!items.length) return opts.preview ? `<section data-empty><div class="wrap">${heading}<p class="muted">（還沒有照片，沒放照片時正式網站不顯示這一區）</p></div></section>` : '';
      return `<section class="alt"><div class="wrap">${heading}<div class="gallery">${items.map((it) => `<figure><a href="${it.src}" target="_blank" rel="noopener"><img src="${it.src}" alt="${esc(it.caption || title || siteName)}" loading="lazy"></a>${it.caption ? `<figcaption>${esc(it.caption)}</figcaption>` : ''}</figure>`).join('')}</div></div></section>`;
    }
    case 'steps': {
      const items = list<{ name?: string; description?: string }>(p.items).filter((it) => it.name);
      if (!items.length) return '';
      return `<section><div class="wrap">${heading}<ol class="steps">${items.map((it) => `<li><h3>${esc(it.name)}</h3>${it.description ? `<p>${esc(it.description)}</p>` : ''}</li>`).join('')}</ol></div></section>`;
    }
    case 'about':
      if (!str(p, 'body')) return opts.preview ? `<section data-empty><div class="wrap narrow">${heading}<p class="muted">（還沒寫內容，正式網站不顯示這一區）</p></div></section>` : '';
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
      const form = p.showForm === false ? '' : leadForm(data, opts, siteName);
      return `<section class="alt" id="contact"><div class="wrap narrow">${heading || '<h2>聯絡我們</h2>'}<ul class="plain">${rows}</ul>${line}${form}</div></section>`;
    }
    case 'latest_posts': {
      const limit = Math.max(1, Math.min(12, Number(p.limit ?? 3) || 3));
      const posts = data.posts.slice(0, limit);
      if (!posts.length) return opts.preview ? `<section data-empty><div class="wrap">${heading}<p class="muted">（還沒有發布的文章，發布後會自動出現）</p></div></section>` : '';
      return `<section><div class="wrap">${heading || '<h2>最新文章</h2>'}<div class="cards">${posts.map((post) => `<a class="card post" href="${link(opts.basePath, `/blog/${post.slug}`)}">${post.coverUrl ? `<img src="${asset(post.coverUrl, data, opts)}" alt="${esc(post.title)}">` : ''}<h3>${esc(post.title)}</h3>${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}<span class="muted">${formatDate(post.publishedAt)}</span></a>`).join('')}</div><p><a href="${link(opts.basePath, '/blog')}">看全部文章 →</a></p></div></section>`;
    }
    case 'events': {
      if (!data.events.length) return opts.preview ? `<section data-empty><div class="wrap">${heading}<p class="muted">（目前沒有開放報名的活動）</p></div></section>` : '';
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
  return `:root{--p:${primary};--a:${accent};--bg:${bg};--t:${text};--pt:${textOn(primary)};--at:${textOn(accent)}}
*{box-sizing:border-box}body{margin:0;font-family:${font};color:var(--t);background:var(--bg);line-height:1.75}
a{color:var(--p)}img{max-width:100%}
.wrap{max-width:1120px;margin:0 auto;padding:0 20px}.narrow{max-width:760px}.center{text-align:center}
header.top{position:sticky;top:0;background:var(--bg);border-bottom:1px solid #0001;z-index:5}
header.top .wrap{display:flex;align-items:center;gap:16px;height:64px}
header.top .brand{display:flex;align-items:center;gap:10px;font-weight:800;color:var(--t);text-decoration:none;font-size:18px}
header.top .brand img{height:36px;width:auto}
header.top nav{margin-left:auto;display:flex;gap:18px;flex-wrap:wrap}header.top nav a{color:var(--t);text-decoration:none;font-size:15px}
section{padding:56px 0;scroll-margin-top:64px}section.alt{background:#0000000a}section.band{background:var(--p);color:var(--pt)}
h1{font-size:clamp(28px,5vw,46px);line-height:1.25;margin:0 0 16px}h2{font-size:clamp(22px,3.4vw,30px);margin:0 0 20px}h3{margin:0 0 8px;font-size:18px}
.hero{padding:72px 0;background:linear-gradient(180deg,#0000000a,transparent)}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:32px;align-items:center}
.hero-img{border-radius:16px;width:100%;object-fit:cover;max-height:420px}
.lead{font-size:18px;opacity:.85;margin:0 0 24px}
.hero.solid{background:var(--p);color:var(--pt)}.hero.solid h1{max-width:18em}${blends(primary, accent) ? '.hero.solid .btn{background:var(--pt);color:var(--p)}' : ''}
.hero.cover{position:relative;overflow:hidden;background:#111;color:#fff;padding:0}.hero-bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.hero.cover::after{content:"";position:absolute;inset:0;background:linear-gradient(90deg,#000000c7 0%,#0000008f 45%,#0000001f 100%)}
.hero.cover .wrap{position:relative;z-index:1;display:flex;align-items:center;min-height:480px;padding-top:64px;padding-bottom:64px}.hero-text{max-width:620px}
.card .pic{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px;margin-bottom:12px}
.t-crew .sec-features .card{border-top:4px solid var(--a)}
.t-info .hero:not(.solid){background:color-mix(in srgb,var(--p) 8%,var(--bg))}.t-info .sec-services{background:color-mix(in srgb,var(--p) 5%,var(--bg))}.t-info .sec-features .card{border:0;border-left:4px solid var(--a);border-radius:0 14px 14px 0;box-shadow:0 2px 12px #0000000f}
.t-trade .sec-services .cards{grid-template-columns:repeat(auto-fill,minmax(210px,1fr))}.t-trade .sec-services .pic{aspect-ratio:1}
.t-pro .hero.cover .wrap{min-height:560px}.t-pro h2{text-align:center}.t-pro .sec-features .card{border:0;border-top:1px solid #0002;border-radius:0;padding:20px 0;background:none}
.gallery{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.gallery figure{margin:0}.gallery img{display:block;width:100%;border-radius:12px}.gallery figcaption{font-size:14px;margin-top:6px}
.steps{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;counter-reset:step}
.steps li{counter-increment:step;border-top:3px solid var(--a);padding-top:12px}.steps li::before{content:counter(step);display:block;font-size:28px;font-weight:800;color:var(--a);line-height:1.3}
.btn{display:inline-block;background:var(--a);color:var(--at);padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:700}
.btn.light{background:#fff;color:var(--p)}.btn.small{padding:6px 14px;font-size:14px;margin-top:8px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
.card{display:block;border:1px solid #0002;border-radius:14px;padding:20px;background:#fff;color:var(--t);text-decoration:none}
.card.post img{border-radius:10px;margin-bottom:10px;aspect-ratio:16/9;object-fit:cover;width:100%}
.price{margin-top:8px;font-weight:700;color:var(--p)}.muted{opacity:.65;font-size:14px}
details{border-bottom:1px solid #0002;padding:14px 0}summary{cursor:pointer;font-weight:700}
ul.plain{list-style:none;padding:0}ul.plain li{padding:4px 0}ul.press{padding-left:18px}
.lead-form{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:28px}.lead-form h3,.lead-form .full{grid-column:1/-1}
.lead-form label{display:grid;gap:4px;font-size:14px}.lead-form input,.lead-form textarea{width:100%;padding:11px 12px;border:1px solid #0003;border-radius:10px;font:inherit;font-size:16px;background:#fff;color:#1F2328}
.lead-form label.consent{display:flex;gap:8px;align-items:flex-start}.lead-form .consent input{width:auto;margin-top:6px}
.lead-form button{border:0;cursor:pointer;font:inherit;font-weight:700}.lead-form button:disabled{opacity:.5;cursor:default}
.lead-form .trap{position:absolute;left:-9999px;width:1px;height:1px}
article.post{padding:48px 0}article.post .body{font-size:17px}article.post .body h2{margin-top:32px}
footer.foot{padding:32px 0;border-top:1px solid #0001;font-size:14px;opacity:.75}
.preview-bar{background:#F5B700;color:#222;text-align:center;font-size:13px;padding:6px}
@media(max-width:760px){.hero.cover .wrap,.t-pro .hero.cover .wrap{min-height:420px;align-items:flex-end;padding-bottom:36px}.hero.cover::after{background:linear-gradient(0deg,#000000d9 0%,#00000080 60%,#0000001f 100%)}.hero-grid,.lead-form{grid-template-columns:1fr}section{scroll-margin-top:104px}
header.top .wrap{flex-wrap:wrap;height:auto;padding-top:12px;padding-bottom:8px;gap:4px}header.top nav{width:100%;margin:0;flex-wrap:nowrap;overflow-x:auto;white-space:nowrap}header.top nav:empty{display:none}
.gallery{grid-auto-flow:column;grid-template-columns:none;grid-auto-columns:82%;overflow-x:auto;scroll-snap-type:x mandatory}.gallery figure{scroll-snap-align:start}}`;
}

function shell(snapshot: SiteSnapshot, data: RenderData, opts: RenderOptions, params: {
  title: string;
  description: string | null;
  path: string;
  body: string;
  ogImage?: string | null;
  jsonLd?: Record<string, unknown> | null;
  anchors?: { id: string; label: string }[];
}): string {
  const canonical = opts.canonicalBase ? `${opts.canonicalBase.replace(/\/$/, '')}${params.path === '/' ? '/' : params.path}` : null;
  const nav = [
    ...(params.anchors ?? []).map((a) => `<a href="#${a.id}">${esc(a.label)}</a>`),
    ...snapshot.pages
      .filter((pg) => pg.path !== '/')
      .map((pg) => `<a href="${link(opts.basePath, pg.path)}">${esc(pg.title)}</a>`),
  ].join('');
  const hasPosts = data.posts.length > 0;
  const logo = asset(snapshot.theme.logoUrl, data, opts);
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
${params.ogImage ? `<meta property="og:image" content="${esc(absolute(params.ogImage, data))}">` : ''}
${opts.preview ? '<meta name="robots" content="noindex">' : ''}
<style>${themeCss(snapshot.theme)}</style>${ld}</head><body class="t-${esc(snapshot.template)}">
${opts.preview ? '<div class="preview-bar">預覽模式：這是草稿，還沒發布</div>' : ''}
<header class="top"><div class="wrap"><a class="brand" href="${link(opts.basePath, '/')}">${logo ? `<img src="${logo}" alt="${esc(snapshot.name)}">` : ''}<span>${esc(snapshot.name)}</span></a><nav>${nav}${hasPosts ? `<a href="${link(opts.basePath, '/blog')}">文章</a>` : ''}</nav></div></header>
<main>${params.body}</main>
<footer class="foot"><div class="wrap">© ${new Date().getFullYear()} ${esc(snapshot.name)}</div></footer>
${params.body.includes('data-lead') ? LEAD_SCRIPT : ''}${widget}</body></html>`;
}

export function renderPage(snapshot: SiteSnapshot, path: string, data: RenderData, opts: RenderOptions): string | null {
  const page = snapshot.pages.find((pg) => pg.path === path);
  if (!page) return null;
  const onePage = snapshot.pages.length === 1;
  const anchors: { id: string; label: string }[] = [];
  const body = page.sections.map((s, i) => {
    const raw = renderSection(s, data, opts, snapshot.name, snapshot.template);
    // 工作台靠這個編號把預覽和左邊的編輯欄位對起來
    const html = opts.preview ? raw.replace('<section', `<section data-section="${i}"`) : raw;
    const label = str(s.props ?? {}, 'navLabel') || NAV_LABEL[s.type];
    const id = s.type === 'contact' ? 'contact' : `s-${s.type}`;
    if (!onePage || !html || html.includes(' data-empty') || !label || anchors.some((a) => a.id === id)) return html;
    anchors.push({ id, label });
    return s.type === 'contact' ? html : html.replace('<section', `<section id="${id}"`);
  }).join('\n');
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
      logo: absolute(snapshot.theme.logoUrl, data),
    }
    : null;
  return shell(snapshot, data, opts, {
    title: page.seoTitle || (path === '/' ? snapshot.name : `${page.title}｜${snapshot.name}`),
    description: page.seoDescription,
    path,
    body,
    anchors,
    ogImage: hero ? str(hero.props, 'imageUrl') || snapshot.theme.logoUrl : snapshot.theme.logoUrl,
    jsonLd,
  });
}

export function renderBlogIndex(snapshot: SiteSnapshot, data: RenderData, opts: RenderOptions): string {
  const body = `<section><div class="wrap"><h1>文章</h1><div class="cards">${data.posts.map((post) => `<a class="card post" href="${link(opts.basePath, `/blog/${post.slug}`)}">${post.coverUrl ? `<img src="${asset(post.coverUrl, data, opts)}" alt="${esc(post.title)}">` : ''}<h3>${esc(post.title)}</h3>${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}<span class="muted">${formatDate(post.publishedAt)}</span></a>`).join('') || '<p class="muted">還沒有文章。</p>'}</div></div></section>`;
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
  const body = `<article class="post"><div class="wrap narrow"><p class="muted"><a href="${link(opts.basePath, '/blog')}">← 文章</a>・${formatDate(post.publishedAt)}</p><h1>${esc(post.title)}</h1>${post.coverUrl ? `<img src="${asset(post.coverUrl, data, opts)}" alt="${esc(post.title)}" style="border-radius:14px;margin:12px 0 24px">` : ''}<div class="body">${markdownToHtml(post.bodyMarkdown)}</div></div></article>`;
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
