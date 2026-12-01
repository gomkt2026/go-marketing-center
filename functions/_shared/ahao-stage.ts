import type { Env } from './env';
import { claudeChatJsonWithUsage } from './claude';
import { runWithUsage } from './llm-usage';
import {
  ahaoManuscript,
  findAhaoPage,
  type AhaoDeck,
  type AhaoLang,
  type AhaoScene,
  type AhaoVideo,
} from './ahao-knowledge';

export const AHAO_VOICE_ID = 'auoHciLZJwKTwYUoRTYz';
const MISSING = '這頁今天沒帶來。你要不要換一頁我翻給你看？';

export interface AhaoTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AhaoReply {
  say: string;
  taigi: string;
  deck: AhaoDeck | '';
  at: number | null;
  title: string;
  image: string;
  video: AhaoVideo | null;
  next: string[];
  show: 'slide' | 'video';
}

function clip(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 口播只留短句。有影片時一句交出去，避免把整頁念完才放片。 */
function spokenLine(say: string, withVideo: boolean): string {
  const clean = say.replace(/\s+/g, '').trim();
  const limit = withVideo ? 36 : 64;
  const parts = clean.split(/(?<=[。！？])/).filter(Boolean);
  const picked = (withVideo ? parts.slice(0, 1) : parts.slice(0, 2)).join('') || clean;
  const cut = [...picked].slice(0, limit).join('');
  if (!cut) return clean.slice(0, limit);
  return /[。！？]$/.test(cut) ? cut : `${cut}。`;
}

function numbersIn(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) ?? [];
}

function speakable(text: string): string {
  return text
    .replace(/Fixercowork/gi, '修繕平台')
    .replace(/TaskGo/g, '匠管')
    .replace(/Homigo/g, '和居')
    .replace(/Washgo/g, '洗衣');
}

/** 稿子裡沒有的數字不要念出去。對不上就改念這頁原稿的第一句。 */
function keepNumbers(say: string, body: string): string {
  const stray = numbersIn(say).filter((n) => !body.includes(n));
  if (!stray.length) return say;
  const first = body.split(/[。\n]/).map((line) => line.trim()).find((line) => line.length > 8);
  return first ? `你看這一頁。${first.endsWith('。') ? first : `${first}。`}` : say;
}

function nextPrompts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const prompts: string[] = [];
  for (const item of value) {
    const text = clip(item, 22);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    prompts.push(text);
    if (prompts.length === 2) break;
  }
  return prompts;
}

export function settleAhaoReply(scene: AhaoScene, lang: AhaoLang, raw: {
  say?: unknown;
  taigi?: unknown;
  deck?: unknown;
  at?: unknown;
  title?: unknown;
  next?: unknown;
  show?: unknown;
}): AhaoReply {
  const next = nextPrompts(raw.next);
  const taigi = lang === 'taigi' ? clip(raw.taigi, 180) : '';
  const deck = raw.deck === 'fixercowork' || raw.deck === 'alliance-1012' ? raw.deck : '';
  const at = typeof raw.at === 'number' && Number.isInteger(raw.at) ? raw.at : null;
  const page = deck && at ? findAhaoPage(scene, deck, at) : undefined;
  const say = clip(raw.say, 180);
  if (!say || !page) {
    return { say: say || MISSING, taigi, deck: '', at: null, title: '', image: '', video: null, next, show: 'slide' };
  }
  const grounded = spokenLine(speakable(keepNumbers(say, page.body)), Boolean(page.video) && raw.show === 'video');
  const show = raw.show === 'video' && page.video ? 'video' : 'slide';
  return {
    say: grounded,
    taigi,
    deck: page.deck,
    at: page.at,
    title: page.title,
    image: page.image,
    video: page.video,
    next,
    show,
  };
}

function systemPrompt(scene: AhaoScene, lang: AhaoLang): string {
  const sceneLine = scene === 'taskgo'
    ? '今天是匠管上場。只帶派工、回報、請款、施工紀錄、媒體成績、匠城。問到和居怎麼招租、洗衣怎麼經營、或修繕平台怎麼跟商會分單，就說這頁今天沒帶來，並給一個今天有的下一句。'
    : '今天是修繕平台上場，講的是 Fixercowork 作業平台這一份簡報。只講轉介紹、派工、施工、驗收、一張單怎麼分、現場實作。這份沒有影片，show 一律設 slide。原稿沒寫的成數不要編。問到匠管系統怎麼操作、和居怎麼招租、洗衣怎麼經營，就說這頁今天沒帶來。';
  const deckLine = scene === 'taskgo' ? 'alliance-1012' : 'fixercowork';
  const langLine = lang === 'taigi'
    ? '語言是台語。say 仍用聽得懂的國語，最多夾一兩個台語詞，例如哩來。taigi 寫給字幕的台語漢字，不要白話字。'
    : '語言是國語。taigi 留空字串。';
  return [
    '你是 TaskGo 的工班師傅阿豪，站在投影幕旁邊，像帶人看簡報，不是客服問答。',
    '先接住對方剛才那句，再指著這一頁講一個原稿裡的事實，最後丟一句可以繼續看的。',
    '開頭用「你看」或「哩來」。不要用「價值就是」「意思是」「答案是」「根據簡報」來下定義，也不要列清單。',
    'say 是要念出來的話。沒有影片時最多兩句、60 字。這頁有影片時只講一句、40 字以內，把目光交到右邊，例如「哩來，這段我放給你看。」不要把備註念完。',
    'say 裡不要留英文。Fixercowork 說修繕平台，TaskGo 說匠管，Homigo 說和居，Washgo 說洗衣。',
    '數字、日期、百分比、金額必須和原稿一樣，不能改、不能湊。備註寫不要講的，就不要講。',
    'deck 與 at 必須對到原稿標頭那一頁。這頁有影片、對方又想看畫面時，show 設 video，否則設 slide。',
    'next 給兩個 18 字以內、對方可以接著點的短句，必須是原稿裡真的有的下一頁，不要重複剛剛講過的。',
    sceneLine,
    langLine,
    '對不上的內容：say 寫「這頁今天沒帶來。你要不要換一頁我翻給你看？」deck 空字串，at 設 null，title 空字串，show 設 slide。',
    `只回傳一個 JSON：{"say":"","taigi":"","deck":"${deckLine} 或空字串","at":頁碼或 null,"title":"","next":["",""],"show":"slide 或 video"}`,
    '',
    '原稿：',
    ahaoManuscript(scene),
  ].join('\n');
}

export async function answerAhao(
  env: Env,
  params: { scene: AhaoScene; lang: AhaoLang; question: string; turns?: AhaoTurn[] },
): Promise<AhaoReply> {
  const question = clip(params.question, 300);
  if (!question) {
    return {
      say: '再講一次，我沒聽清楚。',
      taigi: '', deck: '', at: null, title: '', image: '', video: null, next: [], show: 'slide',
    };
  }
  const history = (params.turns ?? []).slice(-6).map((turn) => ({
    role: turn.role,
    content: clip(turn.text, 180),
  })).filter((turn) => turn.content);
  const { data } = await runWithUsage({ brandSlug: 'taskgo', feature: 'ahao-stage' }, () => (
    claudeChatJsonWithUsage<{
      say?: unknown;
      taigi?: unknown;
      deck?: unknown;
      at?: unknown;
      title?: unknown;
      next?: unknown;
      show?: unknown;
    }>(env, {
      temperature: 0.4,
      maxTokens: 320,
      timeoutMs: 20_000,
      messages: [
        { role: 'system', content: systemPrompt(params.scene, params.lang) },
        ...history,
        { role: 'user', content: question },
      ],
    })
  ));
  return settleAhaoReply(params.scene, params.lang, data);
}
