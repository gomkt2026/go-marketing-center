import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../../../_shared/env';
import { requireAuth } from '../../../../../_shared/auth';
import { getSql } from '../../../../../_shared/db';
import { error } from '../../../../../_shared/response';
import { audioResponse, voiceClip } from '../../../../../_shared/voice-clip';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 使用者按「播放」才會呼叫。會議權限由上層 _middleware 檢查，音檔不走公開網址。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const meetingId = context.params.id as string;
  const messageId = context.params.messageId as string;
  if (!UUID_RE.test(messageId)) return error('找不到這句話', 404);
  const sql = getSql(context.env);
  const rows = await sql`
    SELECT mm.content, mm.metadata, a.persona, a.display_name
    FROM meeting_messages mm
    LEFT JOIN ai_agents a ON a.id = mm.sender_agent_id
    WHERE mm.id = ${messageId}::uuid AND mm.meeting_id = ${meetingId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as { content: string; metadata: { emotion?: string } | null; persona: { voiceId?: string; nickname?: string } | null; display_name: string | null } | undefined;
  if (!row) return error('找不到這句話', 404);
  const voiceId = row.persona?.voiceId;
  if (!voiceId) return error(row.persona ? `${row.persona.nickname ?? row.display_name} 還沒有聲音，請到「品牌 › AI 人物」選一個` : '這句是你自己說的，沒有配音', 409);
  try {
    const clip = await voiceClip(context.env, { folder: `meetings/${meetingId}`, text: row.content.slice(0, 1000), voiceId, emotion: row.metadata?.emotion });
    return audioResponse(clip.bytes, clip.cached);
  } catch (e) {
    console.error('[meeting] 語音合成失敗', e);
    return error('聲音暫時做不出來，請稍後再按一次。會議內容不受影響。', 502);
  }
};
