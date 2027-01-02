import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { json, error } from '../../../_shared/response';
import { cacheDelete } from '../../../_shared/cache';
import { allBoardCacheKeys, getCurrentSeason, toGameMap, withGameSchema } from '../../../_shared/game';

const STATUSES = new Set(['ok', 'pending', 'rejected']);

/** 複核某位玩家在指定地圖的最佳成績。拒絕後會從公開榜拿掉。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin') return error('Forbidden', 403);

  let body: { playerId?: string; seasonId?: string | null; map?: string; status?: string; note?: string };
  try {
    body = await context.request.json() as typeof body;
  } catch {
    return error('Invalid JSON body', 400);
  }
  const playerId = String(body.playerId ?? '');
  const status = String(body.status ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(playerId) || !STATUSES.has(status)) return error('複核資料不完整', 400);
  const map = toGameMap(body.map);
  const seasonId = body.seasonId && body.seasonId !== 'all' ? String(body.seasonId) : null;
  const note = String(body.note ?? '').slice(0, 120);
  const sql = getSql(context.env);

  const rows = await withGameSchema(context.env, () => (seasonId
    ? sql`
      UPDATE game_scores SET review_status = ${status}, review_note = ${note}
      WHERE id = (
        SELECT id FROM game_scores
        WHERE player_id = ${playerId}::uuid AND season_id = ${seasonId}::uuid AND map = ${map}
        ORDER BY score DESC, created_at ASC LIMIT 1
      )
      RETURNING id
    `
    : sql`
      UPDATE game_scores SET review_status = ${status}, review_note = ${note}
      WHERE id = (
        SELECT id FROM game_scores
        WHERE player_id = ${playerId}::uuid AND season_id IS NULL AND map = ${map}
        ORDER BY score DESC, created_at ASC LIMIT 1
      )
      RETURNING id
    `));
  if (!rows.length) return error('找不到這筆成績', 404);
  const season = await getCurrentSeason(context.env);
  await cacheDelete(context.env, ...allBoardCacheKeys(season?.id ?? null));
  return json({ ok: true });
};
