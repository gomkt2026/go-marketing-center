import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireReviewRole } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { chatCompleteJson, toClientError } from '../../../_shared/openai';
import { buildBrandContext } from '../../../_shared/prompts';

const FIELDS = ['nickname', 'characterTitle', 'temperament', 'catchphrase', 'focus'] as const;

/** 依品牌智慧擬一份 AI 人物草稿。只回傳，不儲存，使用者看過再按建立。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const allowed = requireReviewRole(auth);
  if (allowed !== true) return allowed;
  const sql = getSql(context.env);
  const rows = await sql`SELECT brand_id FROM ai_agents WHERE id = ${context.params.id as string}::uuid LIMIT 1`;
  const brandId = (rows[0] as { brand_id: string | null } | undefined)?.brand_id;
  if (!brandId) return error('找不到這個 AI 人物', 404);
  try {
    const ctx = await buildBrandContext(context.env, brandId);
    const draft = await chatCompleteJson<Record<string, unknown>>(context.env, {
      temperature: 0.8,
      maxTokens: 700,
      messages: [
        { role: 'system', content: '你幫台灣品牌設計一位會上節目聊天的小編。人物要像真的在這一行工作的人，不要像客服或吉祥物。用繁體中文。只能根據提供的品牌資料，不要編造數字或承諾。' },
        {
          role: 'user',
          content: `品牌資料：\n${JSON.stringify(ctx).slice(0, 9000)}\n\n回傳 JSON：{"nickname":"兩到三個字的暱稱","characterTitle":"他的職業或角色，10字內","temperament":"個性和說話方式，80字內","catchphrase":"一句口頭禪，15字內","focus":"他最在意什麼，60字內"}`,
        },
      ],
    });
    return json({ draft: Object.fromEntries(FIELDS.map((k) => [k, typeof draft[k] === 'string' ? (draft[k] as string).trim().slice(0, 300) : ''])) });
  } catch (e) {
    const mapped = toClientError(e, '產生 AI 人物');
    return error(mapped.message, mapped.status);
  }
};
