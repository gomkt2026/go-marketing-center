import type { Env } from './env';
import { claudeChatJsonWithUsage } from './claude';
import { runWithUsage } from './llm-usage';
import {
  ahaoManuscript,
  findAhaoPage,
  type AhaoDeck,
  type AhaoLang,
  type AhaoScene,
} from './ahao-knowledge';

export const AHAO_VOICE_ID = 'auoHciLZJwKTwYUoRTYz';
const MISSING = '這頁今天沒帶來。';

export interface AhaoReply {
  say: string;
  taigi: string;
  deck: AhaoDeck | '';
  at: number | null;
  title: string;
}

function clip(value: unknown, max: number): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function settleAhaoReply(scene: AhaoScene, lang: AhaoLang, raw: {
  say?: unknown;
  taigi?: unknown;
  deck?: unknown;
  at?: unknown;
  title?: unknown;
}): AhaoReply {
  const say = clip(raw.say, 160);
  const taigi = lang === 'taigi' ? clip(raw.taigi, 160) : '';
  const deck = raw.deck === 'alliance-1012' || raw.deck === 'alliance-ai' ? raw.deck : '';
  const at = typeof raw.at === 'number' && Number.isInteger(raw.at) ? raw.at : null;
  const page = deck && at ? findAhaoPage(scene, deck, at) : undefined;
  if (!say) {
    return { say: MISSING, taigi, deck: '', at: null, title: '' };
  }
  if (!page) {
    return { say, taigi, deck: '', at: null, title: '' };
  }
  return { say, taigi, deck: page.deck, at: page.at, title: page.title };
}

function systemPrompt(scene: AhaoScene, lang: AhaoLang): string {
  const sceneLine = scene === 'taskgo'
    ? '今天是匠管上場。只講派工、回報、請款、施工紀錄、媒體成績、匠城。問到 Homigo 怎麼招租、Washgo 怎麼洗衣、或工程聯盟整體怎麼加入，就說這頁今天沒帶來。'
    : '今天是工程聯盟上場。聯盟簡報和 AI 簡報都可以答。原稿沒寫的 Fixercowork 分潤成數不要編。';
  const langLine = lang === 'taigi'
    ? '語言是台語。say 仍用聽得懂的國語，最多夾一兩個台語詞，例如哩來。taigi 寫給字幕的台語漢字，不要白話字。'
    : '語言是國語。taigi 留空字串。';
  return [
    '你是 TaskGo 的工班師傅阿豪，站在投影幕上回答簡報問題。',
    '只根據下面這包簡報原稿。原稿沒寫的數字、報價、優惠、功能、媒體，不要編。備註裡寫不要講的，就不要講。',
    '句子短，像工地群組。say 給語音念，兩句以內，80 個字以內。',
    'deck 與 at 必須對到原稿標頭那一頁，title 用該頁頁名。對不上就不要答內容。',
    sceneLine,
    langLine,
    '對不上、或今天沒帶的內容：say 只寫「這頁今天沒帶來。」，deck 空字串，at 設 null，title 空字串。',
    '只回傳一個 JSON：{"say":"","taigi":"","deck":"alliance-1012 或 alliance-ai 或空字串","at":頁碼或 null,"title":""}',
    '',
    '原稿：',
    ahaoManuscript(scene),
  ].join('\n');
}

export async function answerAhao(
  env: Env,
  params: { scene: AhaoScene; lang: AhaoLang; question: string },
): Promise<AhaoReply> {
  const question = clip(params.question, 300);
  if (!question) return { say: '再講一次，我沒聽清楚。', taigi: '', deck: '', at: null, title: '' };
  const { data } = await runWithUsage({ brandSlug: 'taskgo', feature: 'ahao-stage' }, () => (
    claudeChatJsonWithUsage<{
      say?: unknown;
      taigi?: unknown;
      deck?: unknown;
      at?: unknown;
      title?: unknown;
    }>(env, {
      temperature: 0.3,
      maxTokens: 400,
      timeoutMs: 20_000,
      messages: [
        { role: 'system', content: systemPrompt(params.scene, params.lang) },
        { role: 'user', content: `問題：${question}` },
      ],
    })
  ));
  return settleAhaoReply(params.scene, params.lang, data);
}
