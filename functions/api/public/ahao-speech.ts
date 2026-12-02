import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { error } from '../../_shared/response';
import { GeminiTtsError, openGeminiSpeech } from '../../_shared/gemini-tts';
import { openVoaiSpeech, VoaiTtsError } from '../../_shared/voai-tts';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let text = '';
  let lang: 'zh' | 'taigi' = 'zh';
  try {
    const body = await context.request.json() as { text?: unknown; lang?: unknown };
    text = String(body.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 360);
    lang = body.lang === 'taigi' ? 'taigi' : 'zh';
  } catch {
    return error('這句沒送出去', 400);
  }
  if (!text) return error('沒有可以念的句子', 400);
  try {
    try {
      return await openVoaiSpeech(context.env, text, lang);
    } catch (err) {
      if (lang !== 'zh') throw err;
      console.error('[ahao-speech] voai', err instanceof Error ? err.message : err);
      return await openGeminiSpeech(context.env, text);
    }
  } catch (err) {
    console.error('[ahao-speech]', err instanceof Error ? err.message : err);
    if (err instanceof GeminiTtsError || err instanceof VoaiTtsError) return error(err.message, err.status);
    return error('聲音這次沒出來', 502);
  }
};
