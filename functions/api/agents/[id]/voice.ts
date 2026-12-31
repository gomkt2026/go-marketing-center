import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireReviewRole } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { error } from '../../../_shared/response';
import { VOICE_PRESETS } from '../../../_shared/brand-onboard';
import { isPremadeVoiceId, isVoiceIdFormat } from '../../../_shared/elevenlabs';
import { audioResponse, voiceClip } from '../../../_shared/voice-clip';

/** 試聽聲音。可用這個人物現在的聲音、系統男聲女聲，或 ElevenLabs 內建聲音。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  const id = context.params.id as string;
  const body = await context.request.json().catch(() => ({})) as { voice?: string; voiceId?: string; nickname?: string };
  const sql = getSql(context.env);
  const rows = await sql`
    SELECT a.persona, b.name FROM ai_agents a LEFT JOIN brands b ON b.id = a.brand_id WHERE a.id = ${id}::uuid LIMIT 1
  `;
  const row = rows[0] as { persona: { voiceId?: string; nickname?: string } | null; name: string | null } | undefined;
  if (!row) return error('找不到這個 AI 人物', 404);
  let voiceId: string | undefined;
  const requestedId = typeof body.voiceId === 'string' ? body.voiceId.trim() : '';
  if (requestedId) {
    if (!isVoiceIdFormat(requestedId)) return error('聲音編號不正確', 400);
    const presetIds = [VOICE_PRESETS.male.voiceId, VOICE_PRESETS.female.voiceId];
    const currentId = row.persona?.voiceId ?? '';
    if (requestedId !== currentId && !presetIds.includes(requestedId)) {
      try {
        if (!await isPremadeVoiceId(context.env, requestedId)) return error('只能試聽 ElevenLabs 內建聲音', 400);
      } catch (e) {
        console.error('[agent] 驗證試聽聲音失敗', e);
        return error('聲音清單暫時讀不到，請稍後再試', 502);
      }
    }
    voiceId = requestedId;
  } else {
    voiceId = body.voice === 'male' || body.voice === 'female' ? VOICE_PRESETS[body.voice].voiceId : row.persona?.voiceId;
  }
  if (!voiceId) return error('還沒有選聲音', 409);
  const name = String(body.nickname || row.persona?.nickname || '小編').trim().slice(0, 12);
  try {
    const clip = await voiceClip(context.env, { folder: `agents/${id}`, voiceId, text: `哈囉，我是${row.name ?? ''}的${name}，很高興跟你聊聊。` });
    return audioResponse(clip.bytes, clip.cached);
  } catch (e) {
    console.error('[agent] 試聽失敗', e);
    return error('聲音暫時做不出來，請稍後再試', 502);
  }
};
