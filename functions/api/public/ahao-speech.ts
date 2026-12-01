import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { error } from '../../_shared/response';
import { GeminiTtsError, openGeminiSpeech } from '../../_shared/gemini-tts';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let text = '';
  try {
    const body = await context.request.json() as { text?: unknown };
    text = String(body.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  } catch {
    return error('這句沒送出去', 400);
  }
  if (!text) return error('沒有可以念的句子', 400);
  try {
    return await openGeminiSpeech(context.env, text);
  } catch (err) {
    console.error('[ahao-speech]', err instanceof Error ? err.message : err);
    if (err instanceof GeminiTtsError) return error(err.message, err.status);
    return error('聲音這次沒出來', 502);
  }
};
