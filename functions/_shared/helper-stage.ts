import type { Env } from './env';
import { claudeChatJsonWithUsage } from './claude';
import { runWithUsage } from './llm-usage';
import {
  sinyiClip,
  sinyiFacts,
  sinyiManuscript,
  sinyiNarration,
  sinyiSlide,
  type SinyiClip,
} from '../../src/data/sinyi-deck';

export type HelperLang = 'zh' | 'taigi';

export interface HelperTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface HelperReply {
  say: string;
  taigi: string;
  at: number | null;
  title: string;
  image: string;
  video: SinyiClip | null;
  next: string[];
}

const MISSING = '這份沒有帶到。你要不要換一頁，或點一支系統影片？';

function clip(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

function keepNumbers(say: string, body: string): string {
  const stray = new Set(numbersIn(say).filter((n) => !body.includes(n)));
  if (!stray.size) return say;
  const kept = say.split(/(?<=[。！？])/).map((part) => part.trim()).filter((part) => (
    part && !numbersIn(part).some((n) => stray.has(n))
  ));
  if (kept.length) return kept.join('');
  const first = body.split(/[。\n]/).map((line) => line.trim()).find((line) => line.length > 8);
  return first ? `你看這一頁。${first.endsWith('。') ? first : `${first}。`}` : say;
}

function spokenLine(say: string): string {
  const clean = say.replace(/\s+/g, '').trim();
  const parts = clean.split(/(?<=[。！？])/).filter(Boolean);
  const picked = parts.slice(0, 4).join('') || clean;
  const cut = [...picked].slice(0, 220).join('');
  if (!cut) return clean.slice(0, 220);
  return /[。！？]$/.test(cut) ? cut : `${cut}。`;
}

function nextPrompts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const prompts: string[] = [];
  for (const item of value) {
    const text = clip(item, 18);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    prompts.push(text);
    if (prompts.length === 2) break;
  }
  return prompts;
}

function imageOf(at: number): string {
  return `/briefings/sinyi-202612/slides/s-${String(at).padStart(2, '0')}.jpg`;
}

export function settleHelperReply(lang: HelperLang, raw: {
  say?: unknown;
  taigi?: unknown;
  at?: unknown;
  video?: unknown;
  next?: unknown;
}): HelperReply {
  const next = nextPrompts(raw.next);
  const at = typeof raw.at === 'number' && Number.isInteger(raw.at) ? raw.at : null;
  const slide = at ? sinyiSlide(at) : undefined;
  const say = clip(raw.say, 280);
  if (!say || !slide || !at) {
    return { say: say || MISSING, taigi: '', at: null, title: '', image: '', video: null, next };
  }
  const named = sinyiClip(typeof raw.video === 'string' ? raw.video : '');
  const video = named ?? sinyiClip(slide.video);
  const narration = sinyiNarration(at, video?.id ?? null);
  const grounded = spokenLine(keepNumbers(say, `${sinyiFacts(at)}\n${narration.say}`));
  const taigi = lang === 'taigi' ? spokenLine(clip(raw.taigi, 280) || narration.taigi) : '';
  return {
    say: grounded,
    taigi,
    at,
    title: slide.title,
    image: imageOf(at),
    video,
    next,
  };
}

function systemPrompt(lang: HelperLang): string {
  const langLine = lang === 'taigi'
    ? [
      '語言是台語。say 用聽得懂的國語。',
      'taigi 是要念出來的台語，用台語漢字，長度跟 say 差不多，不要白話字，不要把國語逐字換掉。',
      '數字、日期、電話、九五折必須跟原稿一樣。',
    ].join('\n')
    : '語言是國語。taigi 留空字串。';
  return [
    '你是簡報小幫手，站在給信義房屋的這份簡報旁邊。先接住對方那句，再指著這一頁把原稿講清楚。',
    'say 寫三到四句、大約 140 字。開頭用「你看」。不要用「根據簡報」「意思是」「答案是」，也不要列清單。',
    '簡報頁一定要對上。問到系統怎麼操作時，video 填目錄裡那支影片的 id，讓簡報和影片一起放。沒有對得上的影片，video 留空字串。',
    '只講原稿寫過的事實。影片只是把那一頁演一遍，不要把影片畫面裡沒寫進原稿的數字、金額、件數念出來。',
    '不要報案件量、報價、物件數、年費、席次、客戶數、粉絲數、資本額。不要承諾分潤或導入天數。',
    '不要說三個產品已經合成一個品牌。Homigo 是匠管與達觀共同推動。洗楽不是匠管自營。坂茂不在租屋鏈。',
    '「沒有 IT 背景的師傅也能用得安心」是潘子維的話。匠城出任務小遊戲不要提。九五折不是每一家都有。',
    '聯絡只有 Service@inforcraft.com.tw 和 0972-395-117。',
    '對不上的內容：say 寫「這份沒有帶到。你要不要換一頁，或點一支系統影片？」at 設 null，video 空字串。',
    'next 給兩個 18 字以內、原稿裡真的有的下一句。',
    langLine,
    '只回傳一個 JSON：{"say":"","taigi":"","at":頁碼或 null,"video":"目錄 id 或空字串","next":["",""]}',
    '',
    '原稿：',
    sinyiManuscript(),
  ].join('\n');
}

export async function answerHelper(
  env: Env,
  params: { lang: HelperLang; question: string; turns?: HelperTurn[] },
): Promise<HelperReply> {
  const question = clip(params.question, 300);
  if (!question) {
    return { say: '再講一次，我沒聽清楚。', taigi: '', at: null, title: '', image: '', video: null, next: [] };
  }
  const history = (params.turns ?? []).slice(-6).map((turn) => ({
    role: turn.role,
    content: clip(turn.text, 240),
  })).filter((turn) => turn.content);
  const { data } = await runWithUsage({ brandSlug: 'taskgo', feature: 'helper-stage' }, () => (
    claudeChatJsonWithUsage<{
      say?: unknown;
      taigi?: unknown;
      at?: unknown;
      video?: unknown;
      next?: unknown;
    }>(env, {
      temperature: 0.3,
      maxTokens: 700,
      timeoutMs: 25_000,
      messages: [
        { role: 'system', content: systemPrompt(params.lang) },
        ...history,
        { role: 'user', content: question },
      ],
    })
  ));
  return settleHelperReply(params.lang, data);
}
