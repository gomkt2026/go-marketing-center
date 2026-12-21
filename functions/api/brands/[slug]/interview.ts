import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { logActivity } from '../../../_shared/activity';
import { getSql } from '../../../_shared/db';
import { invalidateBrandHotCache } from '../../../_shared/cache';
import {
  INTERVIEW_FIELDS,
  commitInterview,
  completeness,
  getActiveInterview,
  getInterview,
  loadExistingProfile,
  missingFields,
  readyToCommit,
  replyInterview,
  startInterview,
  type BrandProfile,
  type InterviewMode,
  type InterviewRow,
} from '../../../_shared/brand-interview';

function view(interview: InterviewRow | null) {
  if (!interview || interview.messages.length === 0) return null;
  return {
    ...interview,
    progress: completeness(interview.collected),
    missing: missingFields(interview.collected),
    ready: readyToCommit(interview.collected),
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  try {
    const [interview, existing] = await Promise.all([
      getActiveInterview(context.env, brand.id),
      loadExistingProfile(context.env, brand.id),
    ]);
    return json({
      fields: INTERVIEW_FIELDS,
      interview: view(interview),
      existing,
      existingProgress: completeness(existing),
      existingMissing: missingFields(existing),
    });
  } catch (e) {
    console.error('[interview] load', e);
    return error('品牌問答載入失敗', 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能修改品牌智慧', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const body = await context.request.json().catch(() => ({})) as {
    action?: string;
    mode?: string;
    interviewId?: string;
    message?: string;
    imageDataUrl?: string;
    profile?: BrandProfile;
  };
  const brandRow = { id: brand.id, slug: brand.slug, name: brand.name };

  try {
    if (body.action === 'start') {
      const mode: InterviewMode = body.mode === 'backfill' || body.mode === 'tune' ? body.mode : 'create';
      const interview = await startInterview(context.env, brandRow, mode, auth.id);
      return json({ interview: view(interview) }, 201);
    }

    const interview = body.interviewId ? await getInterview(context.env, brand.id, body.interviewId) : null;
    if (!interview || interview.status !== 'active') return error('找不到進行中的問答，請重新開始', 404);

    if (body.action === 'reply') {
      const message = typeof body.message === 'string' ? body.message : '';
      const image = typeof body.imageDataUrl === 'string' ? body.imageDataUrl : undefined;
      if (!message.trim() && !image) return error('請輸入回答', 400);
      const next = await replyInterview(context.env, brandRow, interview, message, image);
      return json({ interview: view(next) });
    }

    if (body.action === 'commit') {
      if (auth.role === 'brand_editor') return error('品牌編輯不能發布品牌智慧，請品牌負責人確認', 403);
      const result = await commitInterview(context.env, brandRow, interview, body.profile ?? null, auth.id);
      await invalidateBrandHotCache(context.env, brand.slug, brand.id).catch(() => undefined);
      await logActivity(context.env, {
        actorType: 'user',
        actorUserId: auth.id,
        brandId: brand.id,
        action: 'brand_interview_committed',
        entityType: 'brand_version',
        entityId: result.versionId,
        afterState: { mode: interview.mode, versionNumber: result.versionNumber },
      }).catch(() => undefined);
      return json({ ok: true, ...result });
    }

    if (body.action === 'abandon') {
      const sql = getSql(context.env);
      await sql`UPDATE brand_interviews SET status = 'abandoned', updated_at = now() WHERE id = ${interview.id}::uuid`;
      return json({ ok: true });
    }

    return error('未知的動作', 400);
  } catch (e) {
    console.error('[interview]', body.action, e);
    return error(e instanceof Error ? e.message.slice(0, 200) : '品牌問答失敗', 500);
  }
};
