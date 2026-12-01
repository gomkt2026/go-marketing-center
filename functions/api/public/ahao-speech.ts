import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { error } from '../../_shared/response';
import { openSpeechStream } from '../../_shared/elevenlabs';
import { AHAO_VOICE_ID } from '../../_shared/ahao-stage';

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
    return await openSpeechStream(context.env, {
      text,
      voiceId: AHAO_VOICE_ID,
      speed: 1.05,
      stability: 0.5,
      similarityBoost: 0.82,
    });
  } catch (err) {
    console.error('[ahao-speech]', err);
    return error('聲音這次沒出來', 502);
  }
};
