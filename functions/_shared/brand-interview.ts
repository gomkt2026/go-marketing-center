import type { Env } from './env';
import { getSql } from './db';
import { claudeChatJson, claudeChatTextWithUsage, parseClaudeJson, REASONING_MODEL } from './claude';
import type { ChatMessage } from './openai';
import { OpenAIError } from './openai';
import { runWithUsage } from './llm-usage';
import { buildBrandLibraryKey, putMedia } from './media';
import { ensureImagePromptTable } from './image-prompts';
import { rolesForBrand } from './product-help';

export type InterviewMode = 'create' | 'backfill' | 'tune';

export interface InterviewService {
  name: string;
  description?: string;
  price?: string;
}

export interface InterviewAudience {
  name: string;
  painPoints?: string[];
  lane?: 'b2b' | 'b2c';
}

/** 問答收集的品牌資料。欄位對應既有的品牌智慧資料表。 */
export interface BrandProfile {
  name?: string;
  tagline?: string;
  industry?: string;
  story?: string;
  services?: InterviewService[];
  priceRange?: string;
  serviceArea?: string;
  businessHours?: string;
  contact?: string;
  audiences?: InterviewAudience[];
  personality?: string;
  bannedTopics?: string[];
  facts?: string[];
  colors?: string[];
  logoUrl?: string;
  websiteUrl?: string;
  contentPillars?: { title: string; weight?: number }[];
  hashtags?: string[];
}

export interface InterviewMessage {
  role: 'assistant' | 'user';
  content: string;
  imageUrl?: string;
  at: string;
}

export interface InterviewRow {
  id: string;
  brandId: string;
  mode: InterviewMode;
  status: 'active' | 'committed' | 'abandoned';
  messages: InterviewMessage[];
  collected: BrandProfile;
  quickReplies: string[];
  createdAt: string;
  updatedAt: string;
}

interface BrandRow {
  id: string;
  slug: string;
  name: string;
}

/** 依序問的欄位；label 顯示在品牌卡與完成度。 */
export const INTERVIEW_FIELDS: { key: keyof BrandProfile; label: string; required: boolean }[] = [
  { key: 'name', label: '品牌名稱', required: true },
  { key: 'tagline', label: '一句話介紹', required: true },
  { key: 'industry', label: '產業與在做什麼', required: true },
  { key: 'story', label: '創立故事', required: false },
  { key: 'services', label: '主要服務', required: true },
  { key: 'priceRange', label: '價格帶', required: false },
  { key: 'serviceArea', label: '服務地區', required: false },
  { key: 'audiences', label: '主要客群與困擾', required: true },
  { key: 'personality', label: '品牌個性與語氣', required: true },
  { key: 'bannedTopics', label: '絕對不能講的話', required: false },
  { key: 'contact', label: '聯絡方式（文末行動呼籲）', required: true },
  { key: 'logoUrl', label: 'Logo', required: false },
  { key: 'colors', label: '色系', required: true },
  { key: 'websiteUrl', label: '官網網址', required: false },
];

const LEGACY_PROMPT_SLUGS = new Set(['homigo', 'taskgo', 'washgo', 'bbbox']);

function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return value != null;
}

export function missingFields(profile: BrandProfile): string[] {
  return INTERVIEW_FIELDS.filter((f) => !hasValue(profile[f.key])).map((f) => f.key);
}

export function completeness(profile: BrandProfile): number {
  const filled = INTERVIEW_FIELDS.filter((f) => hasValue(profile[f.key])).length;
  return Math.round((filled / INTERVIEW_FIELDS.length) * 100);
}

export function readyToCommit(profile: BrandProfile): boolean {
  return INTERVIEW_FIELDS.filter((f) => f.required).every((f) => hasValue(profile[f.key]));
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function list(value: unknown, max: number, itemMax = 200): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.map((v) => String(v ?? '').trim()).filter(Boolean).map((v) => v.slice(0, itemMax)).slice(0, max);
  return items.length ? items : undefined;
}

/** 只留下認得的欄位，避免模型回傳的雜訊寫進資料庫。 */
export function sanitizeProfile(raw: unknown): BrandProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const services = Array.isArray(r.services)
    ? (r.services as Record<string, unknown>[])
      .map((s) => ({ name: text(s?.name, 80) ?? '', description: text(s?.description, 300), price: text(s?.price, 80) }))
      .filter((s) => s.name)
      .slice(0, 12)
    : undefined;
  const audiences = Array.isArray(r.audiences)
    ? (r.audiences as Record<string, unknown>[])
      .map((a) => ({
        name: text(a?.name, 80) ?? '',
        painPoints: list(a?.painPoints, 6, 120) ?? [],
        lane: a?.lane === 'b2b' ? 'b2b' as const : 'b2c' as const,
      }))
      .filter((a) => a.name)
      .slice(0, 4)
    : undefined;
  const pillars = Array.isArray(r.contentPillars)
    ? (r.contentPillars as Record<string, unknown>[])
      .map((p) => ({ title: text(p?.title, 60) ?? '', weight: Number.isFinite(Number(p?.weight)) ? Number(p?.weight) : undefined }))
      .filter((p) => p.title)
      .slice(0, 6)
    : undefined;
  const colors = list(r.colors, 5, 20)?.filter((c) => /^#[0-9a-f]{6}$/i.test(c));
  const profile: BrandProfile = {
    name: text(r.name, 80),
    tagline: text(r.tagline, 160),
    industry: text(r.industry, 400),
    story: text(r.story, 1200),
    services: services?.length ? services : undefined,
    priceRange: text(r.priceRange, 200),
    serviceArea: text(r.serviceArea, 200),
    businessHours: text(r.businessHours, 200),
    contact: text(r.contact, 200),
    audiences: audiences?.length ? audiences : undefined,
    personality: text(r.personality, 400),
    bannedTopics: list(r.bannedTopics, 10),
    facts: list(r.facts, 10),
    colors: colors?.length ? colors : undefined,
    logoUrl: text(r.logoUrl, 400),
    websiteUrl: text(r.websiteUrl, 300),
    contentPillars: pillars?.length ? pillars : undefined,
    hashtags: list(r.hashtags, 8, 40),
  };
  return Object.fromEntries(Object.entries(profile).filter(([, v]) => v !== undefined)) as BrandProfile;
}

function mergeProfile(base: BrandProfile, next: BrandProfile): BrandProfile {
  return { ...base, ...Object.fromEntries(Object.entries(next).filter(([, v]) => hasValue(v))) };
}

function mapInterview(row: Record<string, unknown>): InterviewRow {
  const collected = (row.collected ?? {}) as BrandProfile & { _quickReplies?: string[] };
  const { _quickReplies, ...profile } = collected;
  return {
    id: String(row.id),
    brandId: String(row.brand_id),
    mode: (row.mode as InterviewMode) ?? 'create',
    status: (row.status as InterviewRow['status']) ?? 'active',
    messages: (row.messages as InterviewMessage[]) ?? [],
    collected: profile,
    quickReplies: _quickReplies ?? [],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function getActiveInterview(env: Env, brandId: string): Promise<InterviewRow | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT * FROM brand_interviews
    WHERE brand_id = ${brandId}::uuid AND status = 'active'
    ORDER BY created_at DESC LIMIT 1
  `;
  return rows.length ? mapInterview(rows[0] as Record<string, unknown>) : null;
}

export async function getInterview(env: Env, brandId: string, id: string): Promise<InterviewRow | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT * FROM brand_interviews WHERE id = ${id}::uuid AND brand_id = ${brandId}::uuid LIMIT 1
  `;
  return rows.length ? mapInterview(rows[0] as Record<string, unknown>) : null;
}

/** 從現有的品牌智慧資料表反推出問答欄位，補資料模式從這裡開始問。 */
export async function loadExistingProfile(env: Env, brandId: string): Promise<BrandProfile> {
  const sql = getSql(env);
  const [brandRows, audienceRows, ruleRows, keywordRows, visualRows, exampleRows] = await Promise.all([
    sql`SELECT name, tagline, website_note, website_url, logo_url, primary_color FROM brands WHERE id = ${brandId}::uuid LIMIT 1`,
    sql`SELECT name, pain_points, lane FROM brand_audiences WHERE brand_id = ${brandId}::uuid ORDER BY sort_order LIMIT 4`,
    sql`SELECT rule_type, statement FROM brand_rules WHERE brand_id = ${brandId}::uuid ORDER BY sort_order LIMIT 30`,
    sql`SELECT category, value FROM brand_keywords WHERE brand_id = ${brandId}::uuid LIMIT 40`,
    sql`SELECT label, value, category FROM brand_visuals WHERE brand_id = ${brandId}::uuid ORDER BY sort_order LIMIT 10`,
    sql`SELECT category, title, body, weight_percent FROM brand_examples WHERE brand_id = ${brandId}::uuid LIMIT 20`,
  ]);
  const brand = brandRows[0] as {
    name: string; tagline: string | null; website_note: string | null; website_url: string | null;
    logo_url: string | null; primary_color: string | null;
  } | undefined;
  if (!brand) return {};
  const rules = ruleRows as { rule_type: string; statement: string }[];
  const keywords = keywordRows as { category: string; value: string }[];
  const visuals = visualRows as { label: string; value: string; category: string }[];
  const examples = exampleRows as { category: string; title: string; body: string | null; weight_percent: string | null }[];
  const colors = [
    ...(brand.primary_color ? [brand.primary_color] : []),
    ...visuals.filter((v) => v.category === 'color' && /^#[0-9a-f]{6}$/i.test(v.value)).map((v) => v.value),
  ];
  const services = examples.filter((e) => e.category === 'service').map((e) => ({ name: e.title, description: e.body ?? undefined }));
  const story = examples.find((e) => e.category === 'storytelling' && e.title === '創立故事')?.body ?? undefined;
  const marketing = rules.filter((r) => r.rule_type === 'marketing_rule').map((r) => r.statement);
  return sanitizeProfile({
    name: brand.name,
    tagline: brand.tagline,
    industry: brand.website_note,
    story,
    services,
    audiences: (audienceRows as { name: string; pain_points: unknown; lane: string | null }[]).map((a) => ({
      name: a.name,
      painPoints: Array.isArray(a.pain_points) ? a.pain_points : [],
      lane: a.lane,
    })),
    personality: marketing.find((m) => m.startsWith('品牌個性：'))?.replace('品牌個性：', ''),
    bannedTopics: rules.filter((r) => r.rule_type === 'negative_rule').map((r) => r.statement),
    facts: rules.filter((r) => r.rule_type === 'can_claim').map((r) => r.statement),
    contact: keywords.find((k) => k.category === 'cta')?.value,
    hashtags: keywords.filter((k) => k.category === 'hashtag').map((k) => k.value),
    colors: [...new Set(colors)],
    logoUrl: brand.logo_url,
    websiteUrl: brand.website_url,
    contentPillars: examples.filter((e) => e.category === 'content_pillar').map((e) => ({ title: e.title, weight: e.weight_percent ? Number(e.weight_percent) : undefined })),
    priceRange: examples.find((e) => e.category === 'fact' && e.title === '價格帶')?.body,
    serviceArea: examples.find((e) => e.category === 'fact' && e.title === '服務地區')?.body,
    businessHours: examples.find((e) => e.category === 'fact' && e.title === '營業時間')?.body,
  });
}

interface TurnResult {
  reply: string;
  collected: BrandProfile;
  quickReplies: string[];
  done: boolean;
}

function systemPrompt(brandName: string, mode: InterviewMode): string {
  const fields = INTERVIEW_FIELDS.map((f) => `- ${f.key}：${f.label}${f.required ? '（必要）' : ''}`).join('\n');
  const modeRule = mode === 'backfill'
    ? '這是「補資料模式」：品牌已經有一份資料（見 collected）。第一句話先用條列告訴對方「還缺哪幾項」（用中文欄位名稱，最多 6 項），說明大約幾題、幾分鐘，然後直接問第一題。已經完整的欄位不要重問；空白或太薄的欄位才正式提問。'
    : mode === 'tune'
      ? '這是「微調模式」：品牌資料已經建好。使用者會直接說要改什麼（例如語氣再活潑一點、新增一項服務），你只改他提到的欄位，改完用一句話說明改了哪裡。'
      : '這是「新建品牌」：從品牌名稱開始問。';
  return [
    `你是 GO 行銷中心的品牌顧問，正在用聊天的方式幫「${brandName}」建立品牌智慧。用台灣繁體中文、口語、親切，像真人顧問。`,
    modeRule,
    '規則：',
    '1. 一次只問一題，最多附一句簡短說明或例子。對方答得模糊就追問一次，還是答不出來就跳過，之後再回來。',
    '2. 只根據對方說的話整理，不可發明客戶數、營收、獎項、價格或保證成效。',
    '3. 對方上傳 Logo 圖片時，從圖片判斷 2 到 3 個主要色（#RRGGBB）放進 colors，並問對方要不要用這組色系。',
    '4. audiences 的 lane：對企業或店家說話是 b2b，對一般消費者是 b2c。',
    '5. 必要欄位都有了，就把 done 設成 true，回覆裡請對方檢查右邊的品牌卡，按「建立品牌智慧」。',
    '6. quickReplies 給 0 到 3 個對方可能會點的短回答（例如「跳過」「先這樣」），不要重複問題本身。',
    '7. 每次都回傳完整的 collected（包含之前收集的欄位），沒有新資訊的欄位維持原值。',
    '',
    '要收集的欄位：',
    fields,
    'services 是 [{"name","description","price"}]；audiences 是 [{"name","painPoints":[],"lane"}]；contentPillars 是 [{"title","weight"}]（品牌平常想聊的題材類型，weight 是佔比，加總約 100，可以依服務與客群自己建議 3 到 4 類，再請對方確認）。',
    'contact 是貼文最後要讀者做的事與聯絡方式，例如「預約請私訊或來電 02-1234-5678」。',
    '',
    '你「必須」只輸出一個 JSON 物件（不可只回一般對話文字）。格式：',
    '{"reply":"下一句要對使用者說的話","collected":{...},"quickReplies":["..."],"done":false}',
    'collected 要含先前已收集的欄位；reply 用繁中、口語。',
  ].join('\n');
}

type TurnJson = { reply?: string; collected?: unknown; quickReplies?: unknown; done?: boolean };

/** Sonnet 有時會回純文字；先解析，失敗再修復或至少把文字當 reply 顯示。 */
async function interviewTurnJson(
  env: Env,
  brandId: string,
  messages: ChatMessage[],
  model: string | undefined,
  timeoutMs: number,
): Promise<TurnJson> {
  const call = (msgs: ChatMessage[], m: string | undefined, ms: number, bill: boolean) =>
    runWithUsage({ brandId, feature: 'brand_interview' }, async () => {
      const { text } = await claudeChatTextWithUsage(env, {
        messages: msgs, model: m, maxTokens: 4096, timeoutMs: ms, jsonMode: true, bill,
      });
      return text;
    });

  const first = await call(messages, model, timeoutMs, true);
  let parsed = parseClaudeJson<TurnJson>(first);
  if (parsed?.reply) return parsed;

  const repairMessages: ChatMessage[] = [
    ...messages,
    { role: 'assistant', content: first.slice(0, 6000) },
    {
      role: 'user',
      content: '你上一則沒有照規定輸出 JSON。請「只」輸出一個 JSON 物件，含 reply、collected、quickReplies、done；collected 要合併對話裡已談到的欄位，不要發明數字或優惠。',
    },
  ];
  const repaired = await call(repairMessages, undefined, 24_000, true).catch(() => null);
  if (repaired) {
    parsed = parseClaudeJson<TurnJson>(repaired);
    if (parsed?.reply) return parsed;
  }

  const prose = first.trim();
  if (prose && !prose.startsWith('{')) {
    return { reply: prose.slice(0, 1200), quickReplies: [], done: false };
  }
  throw new OpenAIError(502, 'AI 暫時無法整理這則回答，請再按一次送出');
}

function historyMessages(messages: InterviewMessage[]) {
  return messages.slice(-24).map((m) => {
    if (m.role === 'user' && m.imageUrl?.startsWith('data:')) {
      return {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: m.content || '這是我的 Logo' },
          { type: 'image_url' as const, image_url: { url: m.imageUrl } },
        ],
      };
    }
    return { role: m.role, content: m.content || '（空白）' };
  });
}

async function runTurn(
  env: Env,
  brand: BrandRow,
  mode: InterviewMode,
  collected: BrandProfile,
  messages: InterviewMessage[],
): Promise<TurnResult> {
  const missing = missingFields(collected);
  const state = [
    `目前已收集（collected）：${JSON.stringify(collected)}`,
    `還沒有資料的欄位：${missing.join('、') || '無'}`,
  ].join('\n');
  const convo = historyMessages(messages);
  if (!convo.length || convo[convo.length - 1].role !== 'user') {
    convo.push({ role: 'user', content: mode === 'backfill' ? '開始補資料' : mode === 'tune' ? '我想調整品牌資料' : '開始建立品牌' });
  }
  const missingLabels = INTERVIEW_FIELDS.filter((f) => missing.includes(f.key)).map((f) => f.label);
  const turnMessages: ChatMessage[] = [
    { role: 'system', content: `${systemPrompt(brand.name, mode)}\n\n${state}\n還缺的欄位（中文）：${missingLabels.join('、') || '無'}` },
    ...convo,
  ];
  const raw = await interviewTurnJson(env, brand.id, turnMessages, env.ANTHROPIC_REASONING_MODEL ?? REASONING_MODEL, 40_000)
    .catch(() => interviewTurnJson(env, brand.id, turnMessages, undefined, 28_000));
  const next = mergeProfile(collected, sanitizeProfile(raw.collected));
  return {
    reply: text(raw.reply, 1200) ?? '可以再多說一點嗎？',
    collected: next,
    quickReplies: list(raw.quickReplies, 3, 30) ?? [],
    done: Boolean(raw.done) && readyToCommit(next),
  };
}

async function saveInterview(
  env: Env,
  id: string,
  messages: InterviewMessage[],
  collected: BrandProfile,
  quickReplies: string[],
): Promise<void> {
  const sql = getSql(env);
  // 圖片 base64 只在當輪餵給模型，存檔時換成 R2 網址，避免 jsonb 過大
  const stored = messages.map((m) => (m.imageUrl?.startsWith('data:') ? { ...m, imageUrl: collected.logoUrl } : m));
  await sql`
    UPDATE brand_interviews
    SET messages = ${JSON.stringify(stored)}::jsonb,
        collected = ${JSON.stringify({ ...collected, _quickReplies: quickReplies })}::jsonb,
        updated_at = now()
    WHERE id = ${id}::uuid
  `;
}

export async function startInterview(
  env: Env,
  brand: BrandRow,
  mode: InterviewMode,
  actorUserId: string,
): Promise<InterviewRow> {
  const sql = getSql(env);
  await sql`
    UPDATE brand_interviews SET status = 'abandoned', updated_at = now()
    WHERE brand_id = ${brand.id}::uuid AND status = 'active'
  `;
  const seed = mode === 'create' ? sanitizeProfile({ name: brand.name }) : await loadExistingProfile(env, brand.id);
  // 先問到第一題才建紀錄，AI 失敗時不會留下沒有訊息的空問答
  const turn = await runTurn(env, brand, mode, seed, []);
  const rows = await sql`
    INSERT INTO brand_interviews (brand_id, mode, collected, created_by)
    VALUES (${brand.id}::uuid, ${mode}, ${JSON.stringify(seed)}::jsonb, ${actorUserId}::uuid)
    RETURNING *
  `;
  const interview = mapInterview(rows[0] as Record<string, unknown>);
  const messages: InterviewMessage[] = [{ role: 'assistant', content: turn.reply, at: new Date().toISOString() }];
  await saveInterview(env, interview.id, messages, turn.collected, turn.quickReplies);
  return { ...interview, messages, collected: turn.collected, quickReplies: turn.quickReplies };
}

function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; mime: string; ext: string } | null {
  const match = dataUrl.match(/^data:(image\/(png|jpeg|jpg|webp|gif|svg\+xml));base64,(.+)$/);
  if (!match) return null;
  const binary = atob(match[3]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const ext = match[2] === 'jpeg' ? 'jpg' : match[2] === 'svg+xml' ? 'svg' : match[2];
  return { bytes, mime: match[1], ext };
}

export async function replyInterview(
  env: Env,
  brand: BrandRow,
  interview: InterviewRow,
  message: string,
  imageDataUrl?: string,
): Promise<InterviewRow> {
  let collected = interview.collected;
  let imageUrl: string | undefined;
  if (imageDataUrl) {
    const decoded = decodeDataUrl(imageDataUrl);
    if (!decoded) throw new Error('Logo 請上傳 PNG、JPG、WebP 或 SVG');
    if (decoded.bytes.length > 4 * 1024 * 1024) throw new Error('Logo 檔案請小於 4MB');
    const url = await putMedia(env, buildBrandLibraryKey(brand.slug, decoded.ext), decoded.bytes, decoded.mime);
    collected = { ...collected, logoUrl: url };
    // SVG 模型看不懂，只存檔不送圖
    imageUrl = decoded.ext === 'svg' ? undefined : imageDataUrl;
  }
  const userMessage: InterviewMessage = {
    role: 'user',
    content: message.trim().slice(0, 2000) || (imageDataUrl ? '這是我的 Logo' : ''),
    imageUrl,
    at: new Date().toISOString(),
  };
  const messages = [...interview.messages, userMessage];
  const turn = await runTurn(env, brand, interview.mode, collected, messages);
  const nextMessages: InterviewMessage[] = [...messages, { role: 'assistant', content: turn.reply, at: new Date().toISOString() }];
  await saveInterview(env, interview.id, nextMessages, turn.collected, turn.quickReplies);
  return {
    ...interview,
    messages: nextMessages.map((m) => (m.imageUrl?.startsWith('data:') ? { ...m, imageUrl: turn.collected.logoUrl } : m)),
    collected: turn.collected,
    quickReplies: turn.quickReplies,
  };
}

function profileMarkdown(p: BrandProfile): string {
  const lines = [`# ${p.name ?? ''}`, '', p.tagline ?? '', ''];
  if (p.industry) lines.push('## 在做什麼', p.industry, '');
  if (p.story) lines.push('## 創立故事', p.story, '');
  if (p.services?.length) {
    lines.push('## 主要服務');
    for (const s of p.services) lines.push(`- ${s.name}${s.price ? `（${s.price}）` : ''}${s.description ? `：${s.description}` : ''}`);
    lines.push('');
  }
  const facts = [
    p.priceRange ? `價格帶：${p.priceRange}` : '',
    p.serviceArea ? `服務地區：${p.serviceArea}` : '',
    p.businessHours ? `營業時間：${p.businessHours}` : '',
    p.contact ? `聯絡方式：${p.contact}` : '',
  ].filter(Boolean);
  if (facts.length) lines.push('## 基本資訊', ...facts.map((f) => `- ${f}`), '');
  if (p.audiences?.length) {
    lines.push('## 客群');
    for (const a of p.audiences) lines.push(`- ${a.name}${a.painPoints?.length ? `：${a.painPoints.join('、')}` : ''}`);
    lines.push('');
  }
  if (p.personality) lines.push('## 品牌個性', p.personality, '');
  if (p.bannedTopics?.length) lines.push('## 不能講的話', ...p.bannedTopics.map((b) => `- ${b}`), '');
  return lines.join('\n').trim();
}

async function generateImagePrompts(env: Env, brandId: string, p: BrandProfile): Promise<Record<string, string> | null> {
  try {
    const raw = await runWithUsage({ brandId, feature: 'brand_interview_image_prompt' }, () => claudeChatJson<{
      design_style?: string; photo_style?: string; copy_spec?: string;
    }>(env, {
      model: env.ANTHROPIC_REASONING_MODEL ?? REASONING_MODEL,
      temperature: 0.4,
      maxTokens: 1800,
      messages: [
        {
          role: 'system',
          content: [
            'You write image-generation style guides for a Taiwanese brand\'s social posts (FB / IG / Threads).',
            'design_style and photo_style must be in English. copy_spec is in Traditional Chinese and tells the copywriter how to describe the scene in "imagePrompt".',
            'Use the brand colors as hex codes. Always forbid letters, captions, fake UI text, watermarks and logos in the generated image (the logo is stamped later).',
            'Leave clear empty space for a later Traditional Chinese headline. People are Taiwanese, natural, not stock-photo smiles.',
            'Return JSON: {"design_style":"...","photo_style":"...","copy_spec":"..."}',
          ].join(' '),
        },
        { role: 'user', content: JSON.stringify({
          name: p.name, tagline: p.tagline, industry: p.industry, services: p.services,
          audiences: p.audiences, personality: p.personality, colors: p.colors,
        }) },
      ],
    }));
    const out: Record<string, string> = {};
    for (const slot of ['design_style', 'photo_style', 'copy_spec'] as const) {
      const value = text(raw[slot], 2400);
      if (value) out[slot] = value;
    }
    return Object.keys(out).length ? out : null;
  } catch (e) {
    console.error('[interview] 產圖風格產生失敗', e);
    return null;
  }
}

async function generateFaq(env: Env, brandId: string, p: BrandProfile): Promise<string | null> {
  try {
    const raw = await runWithUsage({ brandId, feature: 'brand_interview_faq' }, () => claudeChatJson<{
      faqs?: { q?: string; a?: string }[];
    }>(env, {
      model: env.ANTHROPIC_REASONING_MODEL ?? REASONING_MODEL,
      temperature: 0.3,
      maxTokens: 2000,
      messages: [
        {
          role: 'system',
          content: '你是客服主管。只根據提供的品牌資料寫 5 到 8 題常見問題，答案要短、可以直接回給客人。資料沒寫的不要編（例如沒有價格就說「請私訊詢問報價」）。回傳 JSON：{"faqs":[{"q":"","a":""}]}',
        },
        { role: 'user', content: profileMarkdown(p) },
      ],
    }));
    const faqs = (raw.faqs ?? []).filter((f) => f.q?.trim() && f.a?.trim()).slice(0, 10);
    if (!faqs.length) return null;
    return faqs.map((f) => `Q：${f.q!.trim()}\nA：${f.a!.trim()}`).join('\n\n');
  } catch (e) {
    console.error('[interview] 常見問題產生失敗', e);
    return null;
  }
}

export interface CommitResult {
  versionId: string;
  versionNumber: number;
  imagePromptsUpdated: boolean;
  faqDocumentId: string | null;
}

/** 把問答結果寫進既有的品牌智慧資料表，並發布新版本。只覆蓋問答有資料的區塊。 */
export async function commitInterview(
  env: Env,
  brand: BrandRow,
  interview: InterviewRow,
  profileOverride: BrandProfile | null,
  actorUserId: string,
): Promise<CommitResult> {
  const p = profileOverride ? mergeProfile(interview.collected, sanitizeProfile(profileOverride)) : interview.collected;
  if (!readyToCommit(p)) {
    const labels = INTERVIEW_FIELDS.filter((f) => f.required && !hasValue(p[f.key])).map((f) => f.label);
    throw new Error(`還缺：${labels.join('、')}`);
  }
  const sql = getSql(env);
  const versionRows = await sql`
    SELECT coalesce(max(version_number), 0)::int AS n FROM brand_versions WHERE brand_id = ${brand.id}::uuid
  `;
  const versionNumber = Number((versionRows[0] as { n: number }).n) + 1;
  const summary = interview.mode === 'backfill' ? '品牌問答補資料' : interview.mode === 'tune' ? '品牌問答微調' : '品牌問答建立';
  const inserted = await sql`
    INSERT INTO brand_versions (
      brand_id, version_number, status, summary_of_changes, compiled_markdown,
      confidence_score, published_by, published_at
    )
    VALUES (
      ${brand.id}::uuid, ${versionNumber}, 'published', ${summary}, ${profileMarkdown(p)},
      0.8, ${actorUserId}::uuid, now()
    )
    RETURNING id
  `;
  const versionId = String((inserted[0] as { id: string }).id);
  const primaryColor = p.colors?.[0] ?? null;

  await sql`
    UPDATE brands SET
      name = coalesce(${p.name ?? null}, name),
      tagline = coalesce(${p.tagline ?? null}, tagline),
      website_note = coalesce(${p.industry ?? null}, website_note),
      website_url = coalesce(${p.websiteUrl ?? null}, website_url),
      logo_url = coalesce(${p.logoUrl ?? null}, logo_url),
      primary_color = coalesce(${primaryColor}, primary_color),
      current_version_id = ${versionId}::uuid,
      interview_completed_at = now()
    WHERE id = ${brand.id}::uuid
  `;

  if (p.audiences?.length) {
    await sql`DELETE FROM brand_personas WHERE brand_id = ${brand.id}::uuid`;
    await sql`DELETE FROM brand_audiences WHERE brand_id = ${brand.id}::uuid`;
    for (let i = 0; i < p.audiences.length; i += 1) {
      const a = p.audiences[i];
      const lane = a.lane === 'b2b' ? 'b2b' : 'b2c';
      const pains = JSON.stringify(a.painPoints ?? []);
      await sql`
        INSERT INTO brand_audiences (brand_id, brand_version_id, name, pain_points, appeal_angle, sort_order, lane)
        VALUES (${brand.id}::uuid, ${versionId}::uuid, ${a.name}, ${pains}::jsonb, ${p.tagline ?? null}, ${i + 1}, ${lane})
      `;
      await sql`
        INSERT INTO brand_personas (brand_id, brand_version_id, code, name, profile, pain_points, appeal_angle, lane, sort_order)
        VALUES (${brand.id}::uuid, ${versionId}::uuid, ${`P${i + 1}`}, ${a.name}, ${p.industry ?? null}, ${pains}::jsonb, ${p.tagline ?? null}, ${lane}, ${i + 1})
      `;
    }
  }

  const rules: { type: string; statement: string }[] = [
    { type: 'cannot_claim', statement: '不可發明客戶數、市佔、營收、滿意度或保證成效' },
    ...(p.facts ?? []).map((f) => ({ type: 'can_claim', statement: f })),
    ...(p.services ?? []).map((s) => ({ type: 'can_claim', statement: `提供${s.name}${s.description ? `：${s.description}` : ''}` })),
    ...(p.bannedTopics ?? []).map((b) => ({ type: 'negative_rule', statement: b })),
    ...(p.personality ? [{ type: 'marketing_rule', statement: `品牌個性：${p.personality}` }] : []),
    ...(p.contact ? [{ type: 'marketing_rule', statement: `行動呼籲用：${p.contact}` }] : []),
  ];
  await sql`DELETE FROM brand_rules WHERE brand_id = ${brand.id}::uuid`;
  for (let i = 0; i < rules.length; i += 1) {
    await sql`
      INSERT INTO brand_rules (brand_id, brand_version_id, rule_type, statement, verification, sort_order)
      VALUES (${brand.id}::uuid, ${versionId}::uuid, ${rules[i].type}::brand_rule_type, ${rules[i].statement.slice(0, 400)}, 'claimed', ${i + 1})
    `;
  }

  const keywordCategories = ['key_message', ...(p.hashtags?.length ? ['hashtag'] : []), ...(p.contact ? ['cta', 'website_cta'] : [])];
  await sql`DELETE FROM brand_keywords WHERE brand_id = ${brand.id}::uuid AND category = ANY(${keywordCategories}::text[])`;
  const keywords: [string, string][] = [
    ...(p.tagline ? [['key_message', p.tagline] as [string, string]] : []),
    ...(p.hashtags ?? []).map((h) => ['hashtag', h.startsWith('#') ? h : `#${h}`] as [string, string]),
    ...(p.contact ? [['cta', p.contact], ['website_cta', p.contact]] as [string, string][] : []),
  ];
  for (const [category, value] of keywords) {
    await sql`
      INSERT INTO brand_keywords (brand_id, brand_version_id, category, value)
      VALUES (${brand.id}::uuid, ${versionId}::uuid, ${category}, ${value})
    `;
  }

  if (p.colors?.length) {
    await sql`DELETE FROM brand_visuals WHERE brand_id = ${brand.id}::uuid AND category = 'color'`;
    for (let i = 0; i < p.colors.length; i += 1) {
      await sql`
        INSERT INTO brand_visuals (brand_id, brand_version_id, label, value, category, sort_order)
        VALUES (${brand.id}::uuid, ${versionId}::uuid, ${i === 0 ? '主色' : `輔助色 ${i}`}, ${p.colors[i]}, 'color', ${i + 1})
      `;
    }
  }

  const exampleRows: { category: string; title: string; body: string | null; weight: number | null }[] = [
    ...(p.services ?? []).map((s) => ({ category: 'service', title: s.name, body: [s.description, s.price].filter(Boolean).join('｜') || null, weight: null })),
    ...(p.story ? [{ category: 'storytelling', title: '創立故事', body: p.story, weight: null }] : []),
    ...(p.priceRange ? [{ category: 'fact', title: '價格帶', body: p.priceRange, weight: null }] : []),
    ...(p.serviceArea ? [{ category: 'fact', title: '服務地區', body: p.serviceArea, weight: null }] : []),
    ...(p.businessHours ? [{ category: 'fact', title: '營業時間', body: p.businessHours, weight: null }] : []),
    ...(p.contentPillars ?? []).map((c) => ({ category: 'content_pillar', title: c.title, body: null, weight: c.weight ?? null })),
  ];
  const replaced = [...new Set(exampleRows.map((e) => e.category))];
  if (replaced.length) {
    await sql`
      DELETE FROM brand_examples
      WHERE brand_id = ${brand.id}::uuid AND category = ANY(${replaced}::text[])
        AND (category <> 'storytelling' OR title = '創立故事')
    `;
    for (const e of exampleRows) {
      await sql`
        INSERT INTO brand_examples (brand_id, brand_version_id, category, title, body, weight_percent, metadata)
        VALUES (${brand.id}::uuid, ${versionId}::uuid, ${e.category}, ${e.title}, ${e.body}, ${e.weight}, '{"source":"interview"}'::jsonb)
      `;
    }
  }

  if (p.personality) {
    await sql`
      UPDATE brand_channels
      SET tone_of_voice = ${`品牌個性：${p.personality}`.slice(0, 240)}, brand_version_id = ${versionId}::uuid
      WHERE brand_id = ${brand.id}::uuid AND platform::text IN ('facebook', 'instagram', 'threads')
    `;
  }

  // 舊四品牌的產圖風格是逐張調過的，不自動覆蓋
  let imagePromptsUpdated = false;
  if (!LEGACY_PROMPT_SLUGS.has(brand.slug)) {
    const prompts = await generateImagePrompts(env, brand.id, p);
    if (prompts) {
      await ensureImagePromptTable(env);
      for (const [slot, prompt] of Object.entries(prompts)) {
        await sql`
          INSERT INTO brand_image_prompts (brand_id, slot, prompt)
          VALUES (${brand.id}::uuid, ${slot}, ${prompt})
          ON CONFLICT (brand_id, slot) DO UPDATE SET prompt = EXCLUDED.prompt, updated_at = now()
        `;
      }
      imagePromptsUpdated = true;
    }
  }

  let faqDocumentId: string | null = null;
  const faq = await generateFaq(env, brand.id, p);
  if (faq) {
    const doc = await sql`
      INSERT INTO cs_knowledge_documents (brand_id, title, mime_type, extracted_text, extract_status, publish_status, uploaded_by)
      VALUES (${brand.id}::uuid, ${`常見問題（品牌問答 v${versionNumber}）`}, 'text/plain', ${faq}, 'ready', 'draft', ${actorUserId}::uuid)
      RETURNING id
    `;
    faqDocumentId = String((doc[0] as { id: string }).id);
    for (const role of rolesForBrand(brand.slug)) {
      await sql`
        INSERT INTO cs_knowledge_document_roles (document_id, role)
        VALUES (${faqDocumentId}::uuid, ${role.id})
        ON CONFLICT DO NOTHING
      `;
    }
  }

  await sql`
    UPDATE brand_interviews
    SET status = 'committed', committed_at = now(), committed_version_id = ${versionId}::uuid,
        collected = ${JSON.stringify(p)}::jsonb, updated_at = now()
    WHERE id = ${interview.id}::uuid
  `;
  return { versionId, versionNumber, imagePromptsUpdated, faqDocumentId };
}
