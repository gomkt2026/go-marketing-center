import type { Env } from './env';
import type { ChatContentPart, ChatMessage } from './openai';
import { OpenAIError } from './openai';
import { noteLlmCall } from './llm-usage';

const ANTHROPIC_API = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
/** 發文文案用 Haiku，夠寫繁中社群貼文 */
const DEFAULT_MODEL = 'claude-haiku-5-5';
/** 品牌問答、客服這類要理解上下文的對話用 Sonnet。 */
export const REASONING_MODEL = 'claude-sonnet-5-5';

/** 只有 4.6 以前的模型收 temperature；4.7 起非預設值會回 400。 */
function isLegacyModel(model: string): boolean {
  return /^claude-(haiku|sonnet|opus)-4-[0-6](\b|-)/.test(model);
}

/**
 * 5.x 預設會先思考，思考也算進 max_tokens，會拖慢回應、吃掉輸出額度。
 * 這裡只要一次回 JSON，關掉事前思考。Sonnet 不收 disabled，要用 between_tools。
 */
function modernModelOptions(model: string): Record<string, unknown> {
  if (/^claude-(haiku|sonnet|opus|fable)-5-6/.test(model) || /^claude-fable-/.test(model)) {
    return { output_config: { effort: 'medium' } };
  }
  if (/^claude-haiku-/.test(model)) {
    return { thinking: { type: 'disabled' }, output_config: { effort: 'low' } };
  }
  return { thinking: { type: 'between_tools' }, output_config: { effort: 'medium' } };
}

type ClaudeBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'url'; url: string } | { type: 'base64'; media_type: string; data: string } };

function toClaudeContent(content: ChatMessage['content']): string | ClaudeBlock[] {
  if (typeof content === 'string') return content;
  return content.map((part: ChatContentPart): ClaudeBlock => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    const url = part.image_url.url;
    const dataUrl = url.match(/^data:([^;]+);base64,(.+)$/);
    if (dataUrl) {
      return { type: 'image', source: { type: 'base64', media_type: dataUrl[1], data: dataUrl[2] } };
    }
    return { type: 'image', source: { type: 'url', url } };
  });
}

function extractJson(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced?.[1] ?? trimmed).trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start >= 0 && end > start) return body.slice(start, end + 1);
  return body;
}

export interface ClaudeUsage {
  inputTokens: number;
  outputTokens: number;
}

/** 發文文案。失敗拋 OpenAIError，讓呼叫端可以改走 OpenAI。 */
export async function claudeChatJson<T>(
  env: Env,
  params: { messages: ChatMessage[]; temperature?: number; maxTokens?: number; timeoutMs?: number; model?: string },
): Promise<T> {
  const { data } = await claudeChatJsonWithUsage<T>(env, params);
  return data;
}

export async function claudeChatTextWithUsage(
  env: Env,
  params: {
    messages: ChatMessage[];
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    bill?: boolean;
    model?: string;
    /** 要 JSON 時在 system 尾端加強制格式說明 */
    jsonMode?: boolean;
  },
): Promise<{ text: string; usage: ClaudeUsage; model: string }> {
  const model = params.model ?? env.ANTHROPIC_TEXT_MODEL ?? DEFAULT_MODEL;
  if (!env.ANTHROPIC_API_KEY) {
    throw new OpenAIError(500, 'ANTHROPIC_API_KEY 尚未設定');
  }
  const system = params.messages
    .filter((m) => m.role === 'system')
    .map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')))
    .filter(Boolean)
    .join('\n\n');
  const messages = params.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: toClaudeContent(m.content) }));

  const res = await fetch(ANTHROPIC_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model,
      max_tokens: params.maxTokens ?? 4096,
      ...(isLegacyModel(model) ? { temperature: params.temperature ?? 0.8 } : modernModelOptions(model)),
      ...(system
        ? {
          system: params.jsonMode
            ? `${system}\n\n你只能回傳一個 JSON 物件本體，不要 markdown、不要說明文字、不要前言。`
            : system,
        }
        : {}),
      messages,
    }),
    signal: params.timeoutMs ? AbortSignal.timeout(params.timeoutMs) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new OpenAIError(res.status, `Claude chat 失敗 (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = await res.json() as {
    content?: Array<{ type?: string; text?: string }>;
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  const text = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim();
  if (!text) throw new OpenAIError(502, 'Claude 回傳空內容');
  const usage = {
    inputTokens: data.usage?.input_tokens ?? 0,
    outputTokens: data.usage?.output_tokens ?? 0,
  };
  if (params.bill !== false) {
    await noteLlmCall(env, {
      provider: 'anthropic',
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    });
  }
  return { text, usage, model };
}

/** 嘗試從模型輸出抽出 JSON；失敗回 null。 */
export function parseClaudeJson<T>(raw: string): T | null {
  try {
    return JSON.parse(extractJson(raw)) as T;
  } catch {
    return null;
  }
}

/** 晨會計費用。模型仍是 Haiku，不改走更貴的模型。 */
export async function claudeChatJsonWithUsage<T>(
  env: Env,
  params: { messages: ChatMessage[]; temperature?: number; maxTokens?: number; timeoutMs?: number; bill?: boolean; model?: string },
): Promise<{ data: T; usage: ClaudeUsage }> {
  const { text, usage } = await claudeChatTextWithUsage(env, { ...params, jsonMode: true });
  const parsed = parseClaudeJson<T>(text);
  if (!parsed) {
    throw new OpenAIError(502, `Claude 回傳非合法 JSON: ${text.slice(0, 200)}`);
  }
  return { data: parsed, usage };
}
