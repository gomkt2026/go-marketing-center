import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import {
  bindBufferChannels,
  clearBufferApiKey,
  getBufferSettingsPublic,
  refreshBufferChannels,
  saveBufferApiKey,
  listAvailableBufferChannels,
} from '../../../_shared/buffer-settings';
import { listBufferQueue, refillBufferQueue } from '../../../_shared/buffer-publish';
import { getPublishChannelSwitchPreview, switchPublishChannel } from '../../../_shared/publish-channel';
import { cacheDelete, cacheKeys } from '../../../_shared/cache';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const settings = await getBufferSettingsPublic(context.env, brand.id);
  const queue = await listBufferQueue(context.env, brand.id);
  const switchPreview = await getPublishChannelSwitchPreview(context.env, brand.id);
  return json({ settings, queue, switchPreview });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以改 Buffer 設定', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('品牌不存在', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const body = await context.request.json().catch(() => ({})) as {
    action?: string;
    apiKey?: string;
    channelIds?: string[];
    publishChannel?: 'go' | 'buffer';
    reschedule?: boolean;
  };
  try {
    if (body.action === 'save_key') {
      const settings = await saveBufferApiKey(context.env, brand.id, body.apiKey ?? '');
      return json({ settings });
    }
    if (body.action === 'list_channels') {
      return json({ channels: await listAvailableBufferChannels(context.env, brand.id) });
    }
    if (body.action === 'refresh') {
      const settings = await refreshBufferChannels(context.env, brand.id);
      return json({ settings });
    }
    if (body.action === 'bind_channels' && Array.isArray(body.channelIds)) {
      const settings = await bindBufferChannels(context.env, brand.id, body.channelIds.map(String));
      return json({ settings });
    }
    if (body.action === 'clear_key') {
      const settings = await clearBufferApiKey(context.env, brand.id);
      return json({ settings });
    }
    if (body.action === 'switch_channel' && (body.publishChannel === 'go' || body.publishChannel === 'buffer')) {
      const { settings, moved } = await switchPublishChannel(
        context.env, brand.id, body.publishChannel, auth.id, body.reschedule === true,
      );
      if (body.publishChannel === 'buffer' && moved) {
        context.waitUntil(refillBufferQueue(context.env, brand.id).catch(() => 0));
      }
      await cacheDelete(context.env, cacheKeys.workspace(context.params.slug as string));
      return json({ settings, moved, switchPreview: await getPublishChannelSwitchPreview(context.env, brand.id) });
    }
    if (body.action === 'refill') {
      const pushed = await refillBufferQueue(context.env, brand.id);
      return json({ pushed, queue: await listBufferQueue(context.env, brand.id) });
    }
    return error('不支援的動作', 400);
  } catch (e) {
    return error(e instanceof Error ? e.message : 'Buffer 設定失敗', 400);
  }
};
