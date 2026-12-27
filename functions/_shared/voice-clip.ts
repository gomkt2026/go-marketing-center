import type { Env } from './env';
import { getMediaBytes, putMedia } from './media';
import { synthesizeDialogue, applyEmotionTag } from './elevenlabs';

/** 這個前綴的檔案不能從公開的 /api/media 讀，只能走檢查過權限的 API。 */
export const PRIVATE_PREFIX = 'private/';

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...bytes].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 同一句話、同一個聲音只合成一次；文字或聲音改過才會重做。 */
export async function voiceClip(
  env: Env,
  params: { folder: string; text: string; voiceId: string; emotion?: string },
): Promise<{ bytes: Uint8Array; cached: boolean }> {
  const line = applyEmotionTag(params.text, params.emotion);
  const key = `${PRIVATE_PREFIX}voice/${params.folder}/${await digest(`${params.voiceId}\n${line}`)}.mp3`;
  const saved = await getMediaBytes(env, key);
  if (saved?.length) return { bytes: saved, cached: true };
  const bytes = await synthesizeDialogue(env, { inputs: [{ text: line, voiceId: params.voiceId }] });
  await putMedia(env, key, bytes, 'audio/mpeg');
  return { bytes, cached: false };
}

export function audioResponse(bytes: Uint8Array, cached: boolean): Response {
  return new Response(bytes as unknown as BodyInit, {
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store', 'X-Voice-Cached': cached ? '1' : '0' },
  });
}
