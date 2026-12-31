import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth, requireReviewRole } from '../../_shared/auth';
import { getSql } from '../../_shared/db';
import { json, error } from '../../_shared/response';
import { logActivity } from '../../_shared/activity';
import { writeAgentPersona } from '../../_shared/agent-persona';
import { VOICE_PRESETS } from '../../_shared/brand-onboard';
import { genderFromVoiceLabels, isPremadeVoiceId, isVoiceIdFormat, listPremadeVoices } from '../../_shared/elevenlabs';

// 更新 Agent 人設(僅覆寫提供的欄位,avatarUrl 由頭像生成端點管理)
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;

  const agentId = context.params.id as string;
  const body = await context.request.json().catch(() => ({})) as {
    nickname?: string;
    characterTitle?: string;
    temperament?: string;
    catchphrase?: string;
    focus?: string;
    /** 換成系統提供的男聲或女聲 */
    voice?: 'male' | 'female';
    /** 換成 ElevenLabs 內建預設聲音 */
    voiceId?: string;
    /** 對外人物的開關；關掉不影響寫稿 */
    enabled?: boolean;
  };

  const sql = getSql(context.env);
  const rows = await sql`SELECT id, brand_id, persona FROM ai_agents WHERE id = ${agentId}::uuid LIMIT 1`;
  if (!rows.length) return error('找不到 Agent', 404);
  const agent = rows[0] as { id: string; brand_id: string | null; persona: Record<string, unknown> | null };

  const persona = { ...(agent.persona ?? {}) } as Record<string, unknown>;
  for (const key of ['nickname', 'characterTitle', 'temperament', 'catchphrase', 'focus'] as const) {
    if (body[key] !== undefined) persona[key] = String(body[key]).trim().slice(0, 500);
  }
  if (body.voiceId !== undefined && (body.voice === 'male' || body.voice === 'female')) {
    return error('請只選一種聲音', 400);
  }
  if (body.voice === 'male' || body.voice === 'female') {
    persona.voiceGender = body.voice;
    persona.voiceId = VOICE_PRESETS[body.voice].voiceId;
  } else if (body.voiceId !== undefined) {
    const voiceId = String(body.voiceId).trim();
    if (!isVoiceIdFormat(voiceId)) return error('聲音編號不正確', 400);
    const preset = (Object.entries(VOICE_PRESETS) as Array<['male' | 'female', { voiceId: string }]>).find(([, item]) => item.voiceId === voiceId);
    if (preset) {
      persona.voiceGender = preset[0];
      persona.voiceId = preset[1].voiceId;
    } else {
      try {
        if (!await isPremadeVoiceId(context.env, voiceId)) return error('只能選 ElevenLabs 內建聲音', 400);
        const picked = (await listPremadeVoices(context.env)).find((voice) => voice.voiceId === voiceId);
        persona.voiceId = voiceId;
        const gender = genderFromVoiceLabels(picked?.labels);
        if (gender) persona.voiceGender = gender;
        else delete persona.voiceGender;
      } catch (e) {
        console.error('[agent] 驗證聲音失敗', e);
        return error('聲音清單暫時讀不到，請稍後再試', 502);
      }
    }
  }
  if (typeof body.enabled === 'boolean') {
    if (body.enabled && !persona.nickname) return error('請先填名字', 400);
    persona.publicPersona = body.enabled;
  }

  try {
    const updated = await writeAgentPersona(context.env, agentId, persona);

    if (agent.brand_id) {
      try {
        await logActivity(context.env, {
          brandId: agent.brand_id,
          actorType: 'user',
          actorUserId: auth.id,
          action: 'agent.persona_updated',
          entityType: 'ai_agent',
          entityId: agentId,
          afterState: persona,
        });
      } catch {
        // 人設已寫入,活動紀錄失敗不擋儲存
      }
    }

    const row = updated[0];
    return json({ agent: { id: row.id, displayName: row.display_name, persona: row.persona } });
  } catch (e) {
    return error(e instanceof Error ? e.message : '儲存失敗', 500);
  }
};
