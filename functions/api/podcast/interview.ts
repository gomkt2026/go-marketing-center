import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { canAccessBrand, requireAuth } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { createInterviewEpisode, getPodcastGuest } from '../../_shared/podcast';
import { getBrandBySlug } from '../../_shared/queries';
import { getSql } from '../../_shared/db';

// POST /api/podcast/interview:用指定來賓生成一集訪談逐字稿(不合成語音)
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const body = await context.request.json().catch(() => ({})) as { guestId?: string; brandSlug?: string };
  if (!body.guestId) return error('缺少 guestId', 400);
  if (!body.brandSlug) return error('請指定訪談所屬品牌', 400);

  const brand = await getBrandBySlug(context.env, body.brandSlug);
  if (!brand) return error('品牌不存在', 404);
  if (!canAccessBrand(auth, brand.id)) return error('沒有這個品牌的權限', 403);
  if (!brand.organizationId) return error('這個品牌還沒歸屬組織', 400);

  try {
    const guest = await getPodcastGuest(context.env, body.guestId);
    if (!guest.organizationId) return error('這位來賓還沒歸屬組織', 400);
    if (guest.organizationId !== brand.organizationId) return error('來賓不屬於這個品牌的組織', 403);

    const result = await createInterviewEpisode(context.env, body.guestId, brand.id);
    const sql = getSql(context.env);
    const saved = await sql`
      SELECT organization_id FROM podcast_episodes WHERE id = ${result.episodeId}::uuid LIMIT 1
    `;
    const orgId = (saved[0] as { organization_id?: string | null } | undefined)?.organization_id;
    if (!orgId || orgId !== brand.organizationId) {
      return error('訪談已建立，但所屬組織沒有寫入', 500);
    }
    return json(result, 201);
  } catch (e) {
    return error(`生成訪談集失敗:${e instanceof Error ? e.message : '未知錯誤'}`, 502);
  }
};
