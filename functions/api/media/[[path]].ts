import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { error } from '../../_shared/response';
import { PRIVATE_PREFIX } from '../../_shared/voice-clip';
import { serveObject } from '../../_shared/media-serve';

// 讀取 R2 中的媒體檔案。key 為隨機 UUID,無需登入即可讀取。
async function serve(request: Request, env: Env, path: string | string[] | undefined): Promise<Response> {
  if (!env.MEDIA) return error('R2 bucket MEDIA 尚未綁定', 500);
  const key = Array.isArray(path) ? path.join('/') : String(path ?? '');
  if (!key) return error('缺少檔案路徑', 400);
  // 會議錄音、待審影片等內部檔案，只能走檢查過權限的 API
  if (key.replace(/^\/+/, '').startsWith(PRIVATE_PREFIX)) return error('找不到檔案', 404);
  return (await serveObject(request, env, key, { 'Cache-Control': 'public, max-age=86400' })) ?? error('找不到檔案', 404);
}

export const onRequestGet: PagesFunction<Env> = async (context) => serve(context.request as unknown as Request, context.env, context.params.path);

/** LINE 語音／部分客戶端會先 HEAD。不要落到 SPA 回 HTML。 */
export const onRequestHead: PagesFunction<Env> = async (context) => serve(context.request as unknown as Request, context.env, context.params.path);
