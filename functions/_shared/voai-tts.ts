import type { Env } from './env';

const VOAI_SPEECH_URL = 'https://connect.voai.ai/TTS/Speech';
/**
 * Mosa 的豪哥，48 歲男聲，國語、台語同一個人。
 * 帳號裡的男聲以這個最接近工班師傅，風格只有預設。
 */
const AHAO_SPEAKER = '豪哥';

export class VoaiTtsError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
    this.name = 'VoaiTtsError';
  }
}

function wavToPcm(bytes: Uint8Array): { pcm: Uint8Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 44 || String.fromCharCode(...bytes.slice(0, 4)) !== 'RIFF') {
    throw new VoaiTtsError('聲音這次沒念出來');
  }
  let offset = 12;
  let sampleRate = 24000;
  let bits = 16;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.slice(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      sampleRate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === 'data') {
      if (bits !== 16) throw new VoaiTtsError('聲音這次沒念出來');
      return { pcm: bytes.slice(offset + 8, offset + 8 + size), sampleRate };
    }
    offset += 8 + size + (size % 2);
  }
  throw new VoaiTtsError('聲音這次沒念出來');
}

/** 國語、台語都用豪哥。Mosa 不能串流，整段 wav 回來再拆成 PCM。 */
export async function openVoaiSpeech(env: Env, text: string, lang: 'zh' | 'taigi'): Promise<Response> {
  const apiKey = env.VOAI_API_KEY;
  if (!apiKey) throw new VoaiTtsError('VOAI_API_KEY 尚未設定', 500);
  const upstream = await fetch(VOAI_SPEECH_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'x-output-format': 'wav',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      version: 'Mosa',
      language: lang === 'taigi' ? 'nan-TW' : 'zh-TW',
      text,
      speaker: AHAO_SPEAKER,
      style: '預設',
      speed: 1,
    }),
  });
  if (!upstream.ok) {
    const body = await upstream.json().catch(() => ({})) as { msg?: string };
    const msg = String(body.msg || '');
    if (upstream.status === 401) throw new VoaiTtsError('聲音金鑰沒通過', 401);
    if (/額度|點數/.test(msg)) throw new VoaiTtsError('聲音點數用完了', 402);
    throw new VoaiTtsError(msg.slice(0, 80) || '聲音這次沒念出來', 502);
  }
  const { pcm, sampleRate } = wavToPcm(new Uint8Array(await upstream.arrayBuffer()));
  return new Response(pcm, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Audio-Sample-Rate': String(sampleRate),
      'Cache-Control': 'no-store',
    },
  });
}
