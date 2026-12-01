import type { Env } from './env';

/** AI Studio 裡做好的台灣工班聲線。額度用完要到 AI Studio 補預付。 */
const AHAO_GEMINI_VOICE = 'voice_qhg9z3um67ia';
const GEMINI_TTS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

export class GeminiTtsError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
    this.name = 'GeminiTtsError';
  }
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Interactions 的 SSE 裡，音訊是一段段 base64 PCM。轉成瀏覽器能直接排程的原始 PCM。 */
function pcmFromEventStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let finished = false;

  return new ReadableStream({
    async pull(controller) {
      while (!finished) {
        const newline = pending.indexOf('\n');
        if (newline === -1) {
          const { done, value } = await reader.read();
          if (done) {
            pending += decoder.decode();
            if (!pending.trim()) {
              finished = true;
              controller.close();
              return;
            }
            pending += '\n';
            continue;
          }
          pending += decoder.decode(value, { stream: true });
          continue;
        }
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let event: {
          event_type?: string;
          delta?: { type?: string; data?: string };
          error?: { message?: string };
        };
        try {
          event = JSON.parse(payload) as typeof event;
        } catch {
          continue;
        }
        if (event.event_type === 'error') {
          controller.error(new GeminiTtsError('聲音這次沒出來'));
          return;
        }
        if (event.delta?.type === 'audio' && event.delta.data) {
          controller.enqueue(decodeBase64(event.delta.data));
          return;
        }
      }
    },
    cancel() {
      void reader.cancel();
    },
  });
}

export async function openGeminiSpeech(env: Env, text: string): Promise<Response> {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw new GeminiTtsError('GEMINI_API_KEY 尚未設定', 500);
  const upstream = await fetch(GEMINI_TTS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      model: 'gemini-3.8-flash-tts',
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{ type: 'speech_metadata', style: '輕鬆，像在旁邊聊天' }],
        }],
      }],
      response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24000 },
      generation_config: {
        speech_config: [{ voice: AHAO_GEMINI_VOICE, language: 'cmn-TW' }],
      },
      stream: true,
    }),
  });
  if (upstream.status === 402) {
    throw new GeminiTtsError('聲音的預付額度用完了，到 AI Studio 補上才能再講', 402);
  }
  if (!upstream.ok || !upstream.body) {
    throw new GeminiTtsError('聲音這次沒出來', 502);
  }
  return new Response(pcmFromEventStream(upstream.body), {
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Audio-Sample-Rate': '24000',
      'Cache-Control': 'no-store',
    },
  });
}
