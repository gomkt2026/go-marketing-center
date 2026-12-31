import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth, requireReviewRole } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { ElevenLabsError, listPremadeVoices } from '../../_shared/elevenlabs';

/** GET /api/elevenlabs/voices：列出帳號內建預設聲音，供 AI 人物挑選。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  if (!context.env.ELEVENLABS_API_KEY) return error('ElevenLabs 尚未設定，請先設定 ELEVENLABS_API_KEY', 503);
  try {
    return json({ voices: await listPremadeVoices(context.env) });
  } catch (e) {
    console.error('[elevenlabs] 聲音清單失敗', e);
    if (e instanceof ElevenLabsError && (e.status === 401 || e.status === 403)) {
      return error('ElevenLabs API Key 無效，請檢查 ELEVENLABS_API_KEY', 401);
    }
    return error('聲音清單暫時讀不到，請稍後再試', 502);
  }
};
