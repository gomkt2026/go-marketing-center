import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { forbidden } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { logActivity } from '../../_shared/activity';
import { cacheDelete, cacheKeys } from '../../_shared/cache';
import {
  approveOutput, canUpload, deleteOutput, editOutput, loadOutput, outputCaller, outputWriteProblem, publicOutput,
  requireReviewer, returnOutput, sendToSocial, setCrewPage, setDownload, type OutputInput,
} from '../../_shared/video-outputs';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  const row = await loadOutput(context.env, context.params.id as string, caller.user);
  return row instanceof Response ? row : json({ output: publicOutput(row) });
};

/** 改名稱、文案、工班、剪輯紀錄 */
export const onRequestPut: PagesFunction<Env> = async (context) => {
  const caller = await outputCaller(context.request as unknown as Request, context.env);
  if (caller instanceof Response) return caller;
  if (!canUpload(caller.user)) return forbidden('這個帳號只能看，不能修改');
  const id = context.params.id as string;
  const row = await loadOutput(context.env, id, caller.user);
  if (row instanceof Response) return row;
  const check = await outputWriteProblem(context.env, caller, row.brand_id, row);
  if ('error' in check) return error(check.error, 403);
  try {
    await editOutput(context.env, row, await context.request.json().catch(() => ({})) as OutputInput);
  } catch (e) {
    return error(e instanceof Error ? e.message : '沒有存成功', 400);
  }
  const next = await loadOutput(context.env, id, caller.user);
  return next instanceof Response ? next : json({ output: publicOutput(next) });
};

/** 審核與去向。金鑰不能用這一支。 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireReviewer(context.request as unknown as Request, context.env);
  if (auth instanceof Response) return auth;
  const id = context.params.id as string;
  const row = await loadOutput(context.env, id, auth);
  if (row instanceof Response) return row;
  const body = await context.request.json().catch(() => ({})) as {
    action?: string; revision?: number; reason?: string; platforms?: unknown; on?: boolean; crewSlug?: string;
  };
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';
  try {
    if (body.action === 'approve') await approveOutput(context.env, row, auth, Number(body.revision));
    else if (body.action === 'changes' || body.action === 'declined') await returnOutput(context.env, row, auth, body.action, reason);
    else if (body.action === 'social') await sendToSocial(context.env, row, body.platforms);
    else if (body.action === 'crew_page') await setCrewPage(context.env, row, body.on === true, String(body.crewSlug ?? ''));
    else if (body.action === 'download') await setDownload(context.env, row, body.on === true);
    else return error('不支援這個動作', 400);
  } catch (e) {
    return error(e instanceof Error ? e.message : '沒有成功，請再試一次', 409);
  }
  await cacheDelete(context.env, cacheKeys.workspace(row.brand_slug));
  await logActivity(context.env, {
    brandId: row.brand_id, actorType: 'user', actorUserId: auth.id,
    action: `video_output.${body.action}`, entityType: 'video_job', entityId: id, afterState: { title: row.title, reason: reason || undefined },
  }).catch(() => undefined);
  const next = await loadOutput(context.env, id, auth);
  return next instanceof Response ? next : json({ output: publicOutput(next) });
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const auth = await requireReviewer(context.request as unknown as Request, context.env);
  if (auth instanceof Response) return auth;
  const row = await loadOutput(context.env, context.params.id as string, auth);
  if (row instanceof Response) return row;
  try {
    await deleteOutput(context.env, row);
    await cacheDelete(context.env, cacheKeys.workspace(row.brand_slug));
    return json({ ok: true });
  } catch (e) {
    return error(e instanceof Error ? e.message : '刪除失敗', 409);
  }
};
