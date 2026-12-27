import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { createInterviewEpisode } from '../../_shared/podcast';

// POST /api/podcast/interview:用指定來賓生成一集訪談逐字稿(不合成語音)
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const body = await context.request.json().catch(() => ({})) as { guestId?: string; brandSlug?: string };
  if (!body.guestId) return error('缺少 guestId', 400);
  const { getBrandBySlug } = await import('../../_shared/queries');
  const brand = body.brandSlug ? await getBrandBySlug(context.env, body.brandSlug) : null;
  const brandId = brand?.id ?? auth.brandIds[0] ?? null;
  if (!brandId) return error('請指定訪談所屬品牌', 400);

  try {
    const result = await createInterviewEpisode(context.env, body.guestId, brandId);
    const sql = (await import('../../_shared/db')).getSql(context.env);
    await sql`
      UPDATE podcast_episodes SET organization_id = (SELECT organization_id FROM brands WHERE id = ${brandId}::uuid)
      WHERE id = ${result.episodeId}::uuid
    `.catch(() => undefined);
    return json(result, 201);
  } catch (e) {
    return error(`生成訪談集失敗:${e instanceof Error ? e.message : '未知錯誤'}`, 502);
  }
};
