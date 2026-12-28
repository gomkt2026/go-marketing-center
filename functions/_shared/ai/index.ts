import type { Env } from '../env';
import { getSql } from '../db';
import { claudeChatJson } from '../claude';
import { chatCompleteJson, type ChatMessage } from '../openai';
import { AI_PURPOSES, DEFAULT_PURPOSE_MODEL, catalogEntry, imageCatalogEntry, isImagePurpose, type AiPurpose } from './models';

let schemaReady = false;

async function ensureAiSettings(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS ai_model_settings (
      purpose TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by UUID
    )
  `;
  for (const purpose of AI_PURPOSES) {
    const def = DEFAULT_PURPOSE_MODEL[purpose];
    await sql`
      INSERT INTO ai_model_settings (purpose, provider, model)
      VALUES (${purpose}, ${def.provider}, ${def.model})
      ON CONFLICT (purpose) DO NOTHING
    `;
  }
  schemaReady = true;
}

export async function loadAiSettings(env: Env): Promise<Array<{ purpose: AiPurpose; provider: string; model: string }>> {
  await ensureAiSettings(env);
  const sql = getSql(env);
  const rows = await sql`SELECT purpose, provider, model FROM ai_model_settings ORDER BY purpose`;
  return (rows as Array<{ purpose: AiPurpose; provider: string; model: string }>);
}

export async function saveAiSetting(
  env: Env,
  purpose: AiPurpose,
  model: string,
  userId?: string,
): Promise<{ purpose: AiPurpose; provider: string; model: string }> {
  const entry = isImagePurpose(purpose) ? imageCatalogEntry(model) : catalogEntry(model);
  if (!entry) throw new Error(isImagePurpose(purpose) ? '這個用途要選產圖模型' : '這個用途要選文字模型');
  await ensureAiSettings(env);
  const sql = getSql(env);
  await sql`
    INSERT INTO ai_model_settings (purpose, provider, model, updated_by, updated_at)
    VALUES (${purpose}, ${entry.provider}, ${entry.id}, ${userId ?? null}::uuid, now())
    ON CONFLICT (purpose) DO UPDATE SET
      provider = EXCLUDED.provider,
      model = EXCLUDED.model,
      updated_by = EXCLUDED.updated_by,
      updated_at = now()
  `;
  return { purpose, provider: entry.provider, model: entry.id };
}

export async function resolvePurposeModel(env: Env, purpose: AiPurpose): Promise<{ provider: string; model: string }> {
  try {
    await ensureAiSettings(env);
    const sql = getSql(env);
    const rows = await sql`SELECT provider, model FROM ai_model_settings WHERE purpose = ${purpose} LIMIT 1`;
    if (rows[0]) return rows[0] as { provider: string; model: string };
  } catch (e) {
    console.error('[ai] 讀取模型設定失敗，改用預設', e);
  }
  return DEFAULT_PURPOSE_MODEL[purpose];
}

export async function aiChatJson<T>(
  env: Env,
  purpose: AiPurpose,
  params: { messages: ChatMessage[]; temperature?: number; maxTokens?: number; timeoutMs?: number },
): Promise<T> {
  const chosen = await resolvePurposeModel(env, purpose);
  if (chosen.provider === 'anthropic' && env.ANTHROPIC_API_KEY) {
    try {
      return await claudeChatJson<T>(env, { ...params, model: chosen.model });
    } catch (e) {
      console.error(`[ai] ${purpose} Claude 失敗，改走 OpenAI`, e instanceof Error ? e.message : e);
    }
  }
  return chatCompleteJson<T>(env, params);
}

export async function testAiModel(env: Env, model: string): Promise<{ ok: boolean; detail: string }> {
  const image = imageCatalogEntry(model);
  if (image) {
    if (!env.OPENAI_API_KEY) return { ok: false, detail: '尚未設定 OPENAI_API_KEY' };
    // 只確認帳號用得到這個模型，不真的產圖，免得花錢
    const res = await fetch(`https://api.openai.com/v1/models/${image.id}`, {
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    return res?.ok ? { ok: true, detail: `${image.label} 可使用` } : { ok: false, detail: `${image.label} 目前不能用（${res?.status ?? '連不上'}）` };
  }
  const entry = catalogEntry(model);
  if (!entry) return { ok: false, detail: '不支援這個模型' };
  try {
    if (entry.provider === 'anthropic') {
      if (!env.ANTHROPIC_API_KEY) return { ok: false, detail: '尚未設定 ANTHROPIC_API_KEY' };
      await claudeChatJson(env, {
        model: entry.id,
        maxTokens: 40,
        timeoutMs: 20_000,
        messages: [{ role: 'user', content: '只回 JSON：{"ok":true}' }],
      });
    } else {
      if (!env.OPENAI_API_KEY) return { ok: false, detail: '尚未設定 OPENAI_API_KEY' };
      await chatCompleteJson(env, {
        model: entry.id,
        maxTokens: 40,
        timeoutMs: 20_000,
        messages: [{ role: 'user', content: '只回 JSON：{"ok":true}' }],
      });
    }
    return { ok: true, detail: `${entry.label} 可連線` };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : '連線失敗' };
  }
}
