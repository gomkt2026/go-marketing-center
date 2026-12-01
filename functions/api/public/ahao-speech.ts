import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { error } from '../../_shared/response';
import { synthesizeSpeech } from '../../_shared/elevenlabs';
import { AHAO_VOICE_ID } from '../../_shared/ahao-stage';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let text = '';
  try {
    const body = await context.request.json() as { text?: unknown };
    text = String(body.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 180);
  } catch {
    return error('這句沒送出去', 400);
  }
  if (!text) return error('沒有可以念的句子', 400);
  try {
    const speech = await synthesizeSpeech(context.env, {
      text,
      voiceId: AHAO_VOICE_ID,
      speed: 1.15,
      stability: 0.55,
      similarityBoost: 0.86,
    });
    return new Response(speech, {
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[ahao-speech]', err);
    return error('聲音這次沒出來', 502);
  }
};
