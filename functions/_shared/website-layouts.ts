import type { Env } from './env';
import { getSql } from './db';
import type { BrandProfile } from './brand-interview';
import type { SectionType } from './website-render';

export type LayoutId = 'crew' | 'info' | 'trade' | 'pro';
export type LayoutSection = { type: SectionType; props: Record<string, unknown>; hidden?: boolean };

/** 四種一頁式版面。sections 是由上到下的順序，工作台的縮圖也照這個畫。 */
export const LAYOUTS: { id: LayoutId; label: string; fit: string; hero: 'cover' | 'split'; sections: SectionType[] }[] = [
  { id: 'crew', label: '工班版', fit: '修繕、水電、裝修、清潔', hero: 'cover', sections: ['hero', 'features', 'services', 'gallery', 'steps', 'faq', 'about', 'latest_posts', 'contact'] },
  { id: 'info', label: '資訊服務版', fit: '系統、軟體、數位服務', hero: 'split', sections: ['hero', 'features', 'services', 'about', 'faq', 'latest_posts', 'events', 'contact', 'ai_chat'] },
  { id: 'trade', label: '買賣業版', fit: '商品販售、批發、代理', hero: 'cover', sections: ['hero', 'services', 'steps', 'faq', 'about', 'latest_posts', 'events', 'contact', 'ai_chat'] },
  { id: 'pro', label: '顧問服務版', fit: '顧問、管理、設計、事務所', hero: 'cover', sections: ['hero', 'about', 'features', 'services', 'faq', 'latest_posts', 'events', 'contact', 'ai_chat'] },
];

export const isLayoutId = (value: unknown): value is LayoutId => LAYOUTS.some((l) => l.id === value);

/** 依品牌的產業和服務猜最適合的版面，人可以改。 */
export function recommendLayout(profile: BrandProfile): LayoutId {
  const text = `${profile.industry ?? ''} ${(profile.services ?? []).map((s) => s.name).join(' ')}`;
  if (/系統(?!櫃|家具|廚具)|軟體|SaaS|資訊服務|程式|網站|App/i.test(text)) return 'info';
  if (/修繕|水電|油漆|防水|抓漏|裝修|清洗|工程|營造/.test(text)) return 'crew';
  if (/買賣|批發|零售|商行|代理|經銷|販售|貿易|電商|選物/.test(text)) return 'trade';
  return 'pro';
}

function contactParts(contact: string | undefined) {
  const text = contact ?? '';
  return {
    phone: text.match(/0\d{1,3}[-\s]?\d{3,4}[-\s]?\d{3,4}/)?.[0] ?? '',
    email: text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/)?.[0] ?? '',
    lineUrl: text.match(/https?:\/\/(lin\.ee|line\.me)\/[^\s，。]+/)?.[0] ?? '',
  };
}

const WORDS: Record<LayoutId, {
  cta: string; audience: string; audienceNav: string; services: string; about: string;
  steps: { title: string; items: { name: string; description: string }[] }; how: { q: string; a: string }; what: string;
}> = {
  crew: {
    cta: '預約現勘', audience: '你是哪一種需求？', audienceNav: '服務對象', services: '服務項目', about: '品牌故事',
    steps: { title: '合作流程', items: [
      { name: '留下需求', description: '填表單，說明地點和狀況。' },
      { name: '安排現勘', description: '約時間到現場查看。' },
      { name: '確認報價', description: '看過現場後提供報價。' },
      { name: '施工回報', description: '施工中回報進度、留下照片。' },
      { name: '完工紀錄', description: '施工前後資料留存可查。' },
    ] },
    what: '可以處理哪些工項？',
    how: { q: '怎麼預約現勘？', a: '在下面的聯絡表單留下姓名、電話和需求，我們會跟你聯絡。' },
  },
  info: {
    cta: '預約展示', audience: '你遇到哪一種問題？', audienceNav: '解決問題', services: '服務項目', about: '關於我們',
    steps: { title: '導入流程', items: [
      { name: '了解需求', description: '先談現在怎麼做、卡在哪裡。' },
      { name: '安排展示', description: '用你的情境看一次實際操作。' },
      { name: '確認方案', description: '一起確認範圍和報價。' },
      { name: '開始使用', description: '完成設定和教學後上線。' },
    ] },
    what: '提供哪些服務？',
    how: { q: '怎麼預約展示？', a: '在下面的聯絡表單留下姓名、電話和想了解的事，我們會跟你約時間。' },
  },
  trade: {
    cta: '立即詢價', audience: '適合誰', audienceNav: '適合誰', services: '商品與服務', about: '關於我們',
    steps: { title: '訂購方式', items: [
      { name: '選商品', description: '看想要的品項和規格。' },
      { name: '留言詢價', description: '填表單，寫下品項和數量。' },
      { name: '確認訂單', description: '確認報價、付款和交貨方式。' },
      { name: '安排出貨', description: '告知到貨時間。' },
    ] },
    what: '有哪些商品和服務？',
    how: { q: '怎麼詢價？', a: '在下面的聯絡表單留下姓名、電話、品項和數量，我們會回覆報價。' },
  },
  pro: {
    cta: '預約諮詢', audience: '我們服務的對象', audienceNav: '服務對象', services: '服務項目', about: '關於我們',
    steps: { title: '合作流程', items: [
      { name: '初步諮詢', description: '先了解你的狀況和目標。' },
      { name: '提出建議', description: '整理做法、範圍和報價。' },
      { name: '確認合作', description: '雙方確認內容後開始。' },
      { name: '定期回報', description: '固定回報進度和下一步。' },
    ] },
    what: '提供哪些服務？',
    how: { q: '怎麼預約諮詢？', a: '在下面的聯絡表單留下姓名、電話和想談的事，我們會跟你聯絡。' },
  },
};

/** 用品牌資料排好一個版面。只放品牌資料裡有的事實，沒有的留空，不編年資、件數、滿意度。 */
export async function buildLayout(env: Env, brandId: string, profile: BrandProfile, layout: LayoutId): Promise<LayoutSection[]> {
  // TaskGo 施工紀錄卡的第二張是施工前後對照
  const cases = layout === 'crew' ? await getSql(env)`
    SELECT file_url FROM brand_assets
    WHERE brand_id = ${brandId}::uuid AND asset_type = 'image' AND asset_status = 'active' AND name ~* '(card_02_detail|-02-detail)'
    ORDER BY created_at DESC LIMIT 6
  `.catch(() => []) : [];
  const w = WORDS[layout];
  const services = profile.services ?? [];
  const area = profile.serviceArea ?? '';
  const contact = contactParts(profile.contact);
  const useLine = layout !== 'crew' && Boolean(contact.lineUrl);
  const props: Partial<Record<SectionType, Record<string, unknown>>> = {
    hero: {
      headline: profile.tagline || profile.name || '一句話說清楚你在做什麼',
      subheadline: [profile.industry, area ? `服務地區：${area}` : ''].filter(Boolean).join('｜'),
      ctaLabel: useLine ? '加入 LINE 詢問' : w.cta, ctaUrl: useLine ? contact.lineUrl : '#contact', imageUrl: '',
    },
    features: {
      title: w.audience, navLabel: w.audienceNav,
      items: (profile.audiences ?? []).map((a) => ({ name: a.name, description: (a.painPoints ?? []).join('；') })),
    },
    services: { title: w.services, navLabel: '', items: services.map((s) => ({ name: s.name, description: s.description ?? '', price: s.price ?? '' })) },
    gallery: { title: '施工紀錄', navLabel: '施工紀錄', items: (cases as { file_url: string }[]).map((c) => ({ imageUrl: c.file_url, caption: '' })) },
    steps: { title: w.steps.title, navLabel: '', items: w.steps.items },
    faq: {
      title: '常見問題',
      items: [
        ...(area ? [{ q: '服務哪些地區？', a: `服務地區：${area}。` }] : []),
        ...(services.length ? [{ q: w.what, a: [services.map((s) => s.name).join('、'), services.find((s) => s.description)?.description].filter(Boolean).join('。') }] : []),
        w.how,
      ],
    },
    about: { title: w.about, body: profile.story ?? '' },
    latest_posts: { title: '最新文章', limit: 3 },
    events: { title: '近期活動' },
    contact: {
      title: '聯絡我們', phone: contact.phone, email: contact.email, lineUrl: contact.lineUrl,
      address: area ? `服務地區：${area}` : '', hours: profile.businessHours ?? '', note: '',
    },
  };
  return LAYOUTS.find((l) => l.id === layout)!.sections
    .map((type) => ({ type, props: props[type] ?? {} }));
}

/** jsonb 存回來的欄位順序會變，比內容時要先排序 */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined && v !== '').sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * 換版面但保留改過的內容：
 * 沒動過的欄位換成新版面的用詞，改過的照舊。區塊可能隱藏著跨過好幾個版面，所以跟任一版面的預設相同都算沒動過。
 * 新版面用不到的區塊只是隱藏，換回來會再出現；自己加的區塊照樣顯示。
 */
export function mergeLayout(current: LayoutSection[], before: LayoutSection[], next: LayoutSection[], all: LayoutSection[][]): LayoutSection[] {
  const rest = [...current];
  const inBefore = (type: SectionType) => before.some((s) => s.type === type);
  const merged: LayoutSection[] = next.map((target) => {
    const at = rest.findIndex((s) => s.type === target.type);
    if (at < 0) return target;
    const [mine] = rest.splice(at, 1);
    const defaults = all.flatMap((layout) => layout.filter((s) => s.type === target.type));
    const props: Record<string, unknown> = { ...target.props };
    for (const [key, value] of Object.entries(mine.props)) {
      if (!defaults.some((s) => stable(s.props[key] ?? '') === stable(value))) props[key] = value;
    }
    return { type: target.type, props, hidden: inBefore(target.type) ? Boolean(mine.hidden) : false };
  });
  const extra = rest.map((s) => ({ ...s, hidden: inBefore(s.type) ? true : Boolean(s.hidden) }));
  const at = merged.findIndex((s) => s.type === 'contact');
  merged.splice(at < 0 ? merged.length : at, 0, ...extra);
  return merged;
}
