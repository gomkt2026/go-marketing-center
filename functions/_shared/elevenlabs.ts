import type { Env } from './env';
import type { MeetingEmotion } from './meeting-ai';
import { cacheGet, cacheSet } from './cache';

// ElevenLabs Text-to-Dialogue(eleven_v3):多說話人對話語音合成
// 官方限制:單次請求最多 10 個 voice_id,總字數建議 <= 2000 字元
// 文件:https://elevenlabs.io/docs/api-reference/text-to-dialogue

const ELEVENLABS_BASE = 'https://api.elevenlabs.io/v1';

/** Homigo 小咪。與 db/migrations/005_podcast.sql 的 voiceId 一致。 */
export const HOMIGO_XIAOMI_VOICE_ID = '1AKkSX7KMPHIWuz76m0n';

/** 單次 Text-to-Dialogue 請求的總字數上限(官方建議 2000,保留緩衝) */
export const DIALOGUE_CHAR_LIMIT = 1800;

export class ElevenLabsError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ElevenLabsError';
  }
}

function requireApiKey(env: Env): string {
  if (!env.ELEVENLABS_API_KEY) {
    throw new ElevenLabsError(500, 'ELEVENLABS_API_KEY 尚未設定,請先執行 wrangler pages secret put ELEVENLABS_API_KEY');
  }
  return env.ELEVENLABS_API_KEY;
}

/**
 * 情緒 → ElevenLabs v3 inline audio tag 對照表。
 * 沿用 meeting-ai.ts 的 MEETING_EMOTIONS 情緒系統;v3 的 audio tag 以英文效果最穩定。
 * neutral 不加 tag,讓模型自然依上下文判斷。
 */
const EMOTION_AUDIO_TAG: Record<MeetingEmotion, string> = {
  neutral: '',
  happy: '[happy]',
  excited: '[excited]',
  annoyed: '[annoyed]',
  angry: '[angry]',
  worried: '[worried]',
  laughing: '[laughs]',
  proud: '[proud]',
  sad: '[sad]',
  confident: '[confident]',
  determined: '[determined]',
  surprised: '[surprised]',
  moved: '[emotional]',
};

/** 台詞前面加上情緒 audio tag(neutral 或未知情緒則原樣回傳) */
export function applyEmotionTag(text: string, emotion?: string): string {
  const tag = emotion ? EMOTION_AUDIO_TAG[emotion as MeetingEmotion] ?? '' : '';
  return tag ? `${tag} ${text}` : text;
}

export interface DialogueInput {
  /** 台詞內容(可含 [laughs] 等 inline audio tag) */
  text: string;
  /** 這句台詞使用的 ElevenLabs voice_id */
  voiceId: string;
}

/**
 * 呼叫 Text-to-Dialogue,把一段多人對話合成為一支音檔,回傳 mp3 bytes。
 * 呼叫端需自行確保 inputs 總字數不超過 DIALOGUE_CHAR_LIMIT。
 */
export async function synthesizeDialogue(
  env: Env,
  params: {
    inputs: DialogueInput[];
    /** ISO 639-1 語言碼;預設不送,讓模型自動偵測(v3 對 language_code 支援有限) */
    languageCode?: string;
    /** 0 有情緒有變化 / 0.5 均衡 / 1 最穩定,預設 0.5 */
    stability?: number;
  },
): Promise<Uint8Array> {
  const apiKey = requireApiKey(env);
  if (!params.inputs.length) throw new ElevenLabsError(400, 'inputs 不可為空');

  const res = await fetch(`${ELEVENLABS_BASE}/text-to-dialogue?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey },
    body: JSON.stringify({
      model_id: 'eleven_v3',
      ...(params.languageCode ? { language_code: params.languageCode } : {}),
      inputs: params.inputs.map((i) => ({ text: i.text, voice_id: i.voiceId })),
      settings: { stability: params.stability ?? 0.5 },
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ElevenLabsError(res.status, `ElevenLabs text-to-dialogue 失敗 (${res.status}): ${text.slice(0, 300)}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * 單人 TTS。人脈 Bot 用語音回工班，預設 Homigo 小咪。
 */
export async function synthesizeSpeech(
  env: Env,
  params: {
    text: string;
    voiceId?: string;
    languageCode?: string;
  },
): Promise<Uint8Array> {
  const apiKey = requireApiKey(env);
  const voiceId = params.voiceId || HOMIGO_XIAOMI_VOICE_ID;
  const res = await fetch(`${ELEVENLABS_BASE}/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey },
    body: JSON.stringify({
      text: params.text,
      model_id: 'eleven_multilingual_v2',
      ...(params.languageCode ? { language_code: params.languageCode } : {}),
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ElevenLabsError(res.status, `ElevenLabs text-to-speech 失敗 (${res.status}): ${text.slice(0, 300)}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

// ============================================================================
// Instant Voice Cloning(訪談來賓用)
// 文件:https://elevenlabs.io/docs/api-reference/voices/ivc/create
// ============================================================================

/**
 * 用一段聲音樣本建立 Instant Voice Clone,回傳新的 voice_id。
 * 樣本建議至少 1 分鐘、環境安靜;requiresVerification 為 true 時,
 * 該聲音可能需要到 ElevenLabs 後台驗證後才能用於 TTS。
 */
export async function cloneVoice(
  env: Env,
  params: {
    name: string;
    description?: string;
    fileBytes: Uint8Array;
    fileName: string;
    mimeType: string;
  },
): Promise<{ voiceId: string; requiresVerification: boolean }> {
  const apiKey = requireApiKey(env);

  const form = new FormData();
  form.append('name', params.name);
  if (params.description) form.append('description', params.description);
  form.append('files', new Blob([params.fileBytes as unknown as ArrayBuffer], { type: params.mimeType }), params.fileName);

  const res = await fetch(`${ELEVENLABS_BASE}/voices/add`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ElevenLabsError(res.status, `ElevenLabs voice clone 失敗 (${res.status}): ${text.slice(0, 300)}`);
  }
  const data = await res.json() as { voice_id: string; requires_verification?: boolean };
  return { voiceId: data.voice_id, requiresVerification: !!data.requires_verification };
}

export interface PremadeVoice {
  voiceId: string;
  name: string;
  labels: Record<string, string>;
}

const PREMADE_CACHE_KEY = 'elevenlabs:premade-voices:v1';
const PREMADE_CACHE_TTL = 12 * 60 * 60;
const CHINESE_HINT = /chinese|mandarin|taiwan|cantonese|\bzh\b|中文|國語|台灣|臺灣/i;
const VOICE_ID_RE = /^[A-Za-z0-9]{10,40}$/;

interface RawVoice {
  voice_id?: string;
  name?: string;
  category?: string;
  labels?: Record<string, unknown> | null;
  verified_languages?: Array<{ language?: string; accent?: string; locale?: string }> | null;
}

function normalizeLabels(raw: RawVoice): Record<string, string> {
  const labels: Record<string, string> = {};
  if (raw.labels && typeof raw.labels === 'object') {
    for (const [key, value] of Object.entries(raw.labels)) {
      if (typeof value === 'string' && value.trim()) labels[key] = value.trim();
    }
  }
  const langs = (raw.verified_languages ?? [])
    .map((item) => [item.language, item.accent, item.locale].filter(Boolean).join(' '))
    .filter(Boolean);
  if (langs.length && !labels.language) labels.language = langs.join(', ');
  return labels;
}

function isPremade(row: RawVoice): boolean {
  return (row.category ?? '').toLowerCase() === 'premade' && Boolean(row.voice_id);
}

function toPremade(row: RawVoice): PremadeVoice {
  return {
    voiceId: row.voice_id as string,
    name: (row.name ?? row.voice_id ?? '').trim() || (row.voice_id as string),
    labels: normalizeLabels(row),
  };
}

function chineseScore(voice: PremadeVoice): number {
  const blob = [voice.name, ...Object.values(voice.labels)].join(' ');
  return CHINESE_HINT.test(blob) ? 0 : 1;
}

async function fetchPremadeFromV1(apiKey: string): Promise<PremadeVoice[] | null> {
  const res = await fetch(`${ELEVENLABS_BASE}/voices`, { headers: { 'xi-api-key': apiKey } });
  if (!res.ok) return null;
  const data = await res.json() as { voices?: RawVoice[] };
  return (data.voices ?? []).filter(isPremade).map(toPremade);
}

async function fetchPremadeFromV2(apiKey: string): Promise<PremadeVoice[]> {
  const voices: PremadeVoice[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < 10; page++) {
    const url = new URL('https://api.elevenlabs.io/v2/voices');
    url.searchParams.set('category', 'premade');
    url.searchParams.set('page_size', '100');
    url.searchParams.set('include_total_count', 'false');
    if (pageToken) url.searchParams.set('next_page_token', pageToken);
    const res = await fetch(url, { headers: { 'xi-api-key': apiKey } });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ElevenLabsError(res.status, `ElevenLabs 聲音清單失敗 (${res.status}): ${text.slice(0, 300)}`);
    }
    const data = await res.json() as { voices?: RawVoice[]; has_more?: boolean; next_page_token?: string | null };
    voices.push(...(data.voices ?? []).filter(isPremade).map(toPremade));
    if (!data.has_more || !data.next_page_token) break;
    pageToken = data.next_page_token;
  }
  return voices;
}

/** 帳號內建預設聲音。不含 clone／來賓聲音。中文相關標籤排前面。 */
export async function listPremadeVoices(env: Env): Promise<PremadeVoice[]> {
  const cached = await cacheGet<PremadeVoice[]>(env, PREMADE_CACHE_KEY);
  if (cached?.length) return cached;
  const apiKey = requireApiKey(env);
  const fromV1 = await fetchPremadeFromV1(apiKey).catch(() => null);
  const voices = fromV1?.length ? fromV1 : await fetchPremadeFromV2(apiKey);
  voices.sort((a, b) => chineseScore(a) - chineseScore(b) || a.name.localeCompare(b.name, 'en'));
  if (voices.length) await cacheSet(env, PREMADE_CACHE_KEY, voices, PREMADE_CACHE_TTL);
  return voices;
}

export function isVoiceIdFormat(voiceId: string): boolean {
  return VOICE_ID_RE.test(voiceId);
}

export async function isPremadeVoiceId(env: Env, voiceId: string): Promise<boolean> {
  if (!isVoiceIdFormat(voiceId)) return false;
  const voices = await listPremadeVoices(env);
  return voices.some((voice) => voice.voiceId === voiceId);
}

export function genderFromVoiceLabels(labels: Record<string, string> | undefined): 'male' | 'female' | undefined {
  const gender = labels?.gender?.trim().toLowerCase();
  if (gender === 'male' || gender === 'female') return gender;
  return undefined;
}

/** 刪除 cloned voice(刪除來賓時呼叫,避免聲音殘留在 ElevenLabs 帳號) */
export async function deleteVoice(env: Env, voiceId: string): Promise<void> {
  const apiKey = requireApiKey(env);
  const res = await fetch(`${ELEVENLABS_BASE}/voices/${voiceId}`, {
    method: 'DELETE',
    headers: { 'xi-api-key': apiKey },
  });
  // 404 視為已刪除,不擋流程
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '');
    throw new ElevenLabsError(res.status, `ElevenLabs 刪除 voice 失敗 (${res.status}): ${text.slice(0, 300)}`);
  }
}
