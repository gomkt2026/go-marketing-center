import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { forbidden } from '../../../_shared/auth';
import { json, error } from '../../../_shared/response';
import { cacheDelete, cacheKeys } from '../../../_shared/cache';
import { serveObject } from '../../../_shared/media-serve';
import { canUpload, loadOutput, outputCaller, outputWriteProblem, publicOutput, putOutputFile } from '../../../_shared/video-outputs';

const kindOf = (value: unknown) => (value === 'video' || value === 'cover' ? value : null);

/** 看影片或封面。待審的檔案在內部資料夾，只能從這裡看。 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const kind = kindOf(context.params.file);
  if (!kind) return error('找不到檔案', 404);
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  const row = await loadOutput(context.env, context.params.id as string, caller.user);
  if (row instanceof Response) return row;
  const key = kind === 'video' ? row.edit_pack.videoKey : row.edit_pack.coverKey;
  const file = key ? await serveObject(context.request as unknown as Request, context.env, key, { 'Cache-Control': 'private, max-age=300' }) : null;
  return file ?? error('找不到檔案', 404);
};

/** 內容就是檔案本身，不用 multipart。大檔直接串流，不佔記憶體。 */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const kind = kindOf(context.params.file);
  if (!kind) return error('找不到檔案', 404);
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  if (!canUpload(caller.user)) return forbidden('這個帳號只能看，不能上傳');
  const id = context.params.id as string;
  const row = await loadOutput(context.env, id, caller.user);
  if (row instanceof Response) return row;
  const check = await outputWriteProblem(context.env, caller, row.brand_id, row);
  if ('error' in check) return error(check.error, 403);
  try {
    await putOutputFile(context.env, row, kind, context.request as unknown as Request);
  } catch (e) {
    return error(e instanceof Error ? e.message : '上傳失敗', 400);
  }
  await cacheDelete(context.env, cacheKeys.workspace(row.brand_slug));
  const next = await loadOutput(context.env, id, caller.user);
  return next instanceof Response ? next : json({ output: publicOutput(next) });
};
