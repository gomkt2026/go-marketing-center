import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { testWebhook, type NoticeKind } from '../../../_shared/bot-notify';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以測試通知', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const body = await context.request.json().catch(() => ({})) as { kind?: string; event?: string };
  const kind = body.kind === 'patrol' || body.kind === 'produce' || body.kind === 'video_produce' ? body.kind : 'review';
  const event = typeof body.event === 'string' && body.event.trim() ? body.event.trim().slice(0, 60) : 'test';
  const result = await testWebhook(context.env, brand.id, kind as NoticeKind, event);
  if (!result.ok) return error(result.error ?? '測試失敗', 400);
  return json({ ok: true });
};