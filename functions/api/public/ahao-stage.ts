import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { json, error } from '../../_shared/response';
import { transcribeWithScribe } from '../../_shared/scribe';
import { ahaoPages, type AhaoLang, type AhaoScene } from '../../_shared/ahao-knowledge';
import { answerAhao, type AhaoTurn } from '../../_shared/ahao-stage';

const AUDIO_LIMIT = 1_500_000;

function sceneOf(value: unknown): AhaoScene | null {
  return value === 'alliance' || value === 'taskgo' ? value : null;
}

function langOf(value: unknown): AhaoLang | null {
  return value === 'zh' || value === 'taigi' ? value : null;
}

function readTurns(value: unknown): AhaoTurn[] {
  const raw = typeof value === 'string' ? value : value;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const turns: AhaoTurn[] = [];
  for (const item of parsed.slice(-6)) {
    if (!item || typeof item !== 'object') continue;
    const role = (item as { role?: unknown }).role;
    const text = String((item as { text?: unknown }).text ?? '').trim().slice(0, 180);
    if ((role !== 'user' && role !== 'assistant') || !text) continue;
    turns.push({ role, text });
  }
  return turns;
}

async function allow(env: Env, request: Request): Promise<boolean> {
  if (!env.CACHE) return true;
  try {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
    const bucket = Math.floor(Date.now() / 60_000);
    const key = `ahao-stage:${bucket}:${ip}`;
    const current = Number(await env.CACHE.get(key) ?? '0');
    if (current >= 24) return false;
    await env.CACHE.put(key, String(current + 1), { expirationTtl: 120 });
    return true;
  } catch (err) {
    console.error('[ahao-stage] rate', err);
    return true;
  }
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const scene = sceneOf(new URL(context.request.url).searchParams.get('scene'));
  if (!scene) return error('請選聯盟或匠管', 400);
  return json({
    scene,
    pages: ahaoPages(scene).map((page) => ({
      deck: page.deck,
      at: page.at,
      title: page.title,
      image: page.image,
      video: page.video,
    })),
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  if (!await allow(context.env, context.request)) {
    return error('問太快了，等一下再問', 429);
  }

  const contentType = context.request.headers.get('content-type') ?? '';
  let scene: AhaoScene | null = null;
  let lang: AhaoLang | null = null;
  let text = '';
  let turns: AhaoTurn[] = [];
  let audio: { bytes: Uint8Array; name: string; type: string } | null = null;

  try {
    if (contentType.includes('application/json')) {
      const body = await context.request.json() as Record<string, unknown>;
      scene = sceneOf(body.scene);
      lang = langOf(body.lang);
      text = String(body.text ?? '').trim();
      turns = readTurns(body.turns);
    } else if (contentType.includes('multipart/form-data')) {
      const form = await context.request.formData();
      scene = sceneOf(form.get('scene'));
      lang = langOf(form.get('lang'));
      text = String(form.get('text') ?? '').trim();
      turns = readTurns(form.get('turns'));
      const file = form.get('audio');
      if (file instanceof File && file.size > 0) {
        if (file.size > AUDIO_LIMIT) return error('錄音太長，講短一點', 400);
        audio = {
          bytes: new Uint8Array(await file.arrayBuffer()),
          name: file.name || 'question.webm',
          type: file.type || 'audio/webm',
        };
      }
    } else {
      return error('請用語音或文字問', 400);
    }
  } catch {
    return error('這次沒送成功，再問一次', 400);
  }

  if (!scene || !lang) return error('請選聯盟或匠管，以及國語或台語', 400);

  try {
    if (audio) {
      const transcript = await transcribeWithScribe(context.env, {
        fileBytes: audio.bytes,
        fileName: audio.name,
        mimeType: audio.type,
        languageCode: 'zh',
        fast: true,
      });
      text = transcript.text.trim();
    }
  } catch (err) {
    console.error('[ahao-stage] stt', err);
    return error('沒聽清楚，再講一次', 502);
  }

  if (!text) return error('沒聽清楚，再講一次', 400);
  if (text.length > 300) return error('問題太長，講短一點', 400);

  try {
    const reply = await answerAhao(context.env, { scene, lang, question: text, turns });
    return json({ heard: text, ...reply });
  } catch (err) {
    console.error('[ahao-stage] answer', err);
    return error('阿豪這次沒答出來，再問一次', 502);
  }
};
