import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { json } from '../../_shared/response';
import { crewPageVideos } from '../../_shared/video-outputs';

/** 公開工班頁的影片：只回已核准而且打開公開的。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const crew = new URL(context.request.url).searchParams.get('crew') ?? '';
  return json({ videos: crew ? await crewPageVideos(context.env, crew) : [] });
};
