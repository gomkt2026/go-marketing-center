import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getSql } from '../../../_shared/db';
import { getThreadsAccount, publishThreadsPost } from '../../../_shared/threads';
import { getMetaAccount, publishFacebookPost, publishFacebookVideo, publishInstagramPost, publishInstagramReel, composePostMessage, reelCoverSource } from '../../../_shared/meta';
import { resolvePublishableMedia, toPublicMediaUrl } from '../../../_shared/media';
import { loadGallery, publishMetaGallery } from '../../../_shared/post-gallery';
import { isThreadsSafetyBlocked } from '../../../_shared/social-safety';
import { logActivity } from '../../../_shared/activity';
import { json, error } from '../../../_shared/response';
import {
  loadWebsiteDestination, normalizeWebsiteSeoMeta, validateWebsitePayload,
  buildWebsitePayload, publishWebsiteArticle, isWebsiteSeoContent,
  applyWebsiteArticleMigration, isMissingWebsiteArticleSchema,   websiteCta,
  ensureWebsiteSeoMetaLengths, ensureWebsiteBody, reconcilePolicyCategory,
} from '../../../_shared/website-articles';
import { assertGoDirectSocialPublish } from '../../../_shared/buffer-schema';

const PLATFORM_LABELS: Record<string, string> = { threads: 'Threads', facebook: 'Facebook', instagram: 'Instagram', website: '官網' };

// 已批准的內容透過官方 API 直接發布(支援 Threads / FB / IG / 官網 website)
export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;

  const contentId = context.params.id as string;
  const sql = getSql(context.env);

  const contentRows = await sql`SELECT * FROM contents WHERE id = ${contentId}::uuid LIMIT 1`;
  if (!contentRows.length) return error('找不到內容', 404);
  const content = contentRows[0] as {
    brand_id: string; target_platform: string | null; status: string; title: string;
    content_type: string;
    source_market_signal_id: string | null;
    generation_prompt_meta: { replyBody?: string; topicTag?: string } | null;
  };

  const isWebsite = isWebsiteSeoContent(content);
  const platform = isWebsite ? 'website' : content.target_platform;
  if (!isWebsite && platform !== 'threads' && platform !== 'facebook' && platform !== 'instagram') {
    return error('此內容的目標平台不支援 API 發布', 400);
  }
  if (!isWebsite) {
    const blocked = await assertGoDirectSocialPublish(context.env, content.brand_id);
    if (blocked) return error(blocked, 409);
  }
  if (isWebsite) {
    if (!['approved', 'published'].includes(content.status)) {
      return error('內容需先批准才能發布到官網', 400);
    }
  } else if (!['approved', 'scheduled'].includes(content.status)) {
    return error('內容需先批准才能發布', 400);
  }

  const versionRows = await sql`
    SELECT id, body, hashtags, cta, seo_meta FROM content_versions
    WHERE content_id = ${contentId}::uuid ORDER BY version_number DESC LIMIT 1
  `;
  if (!versionRows.length) return error('內容沒有版本', 400);
  const version = versionRows[0] as {
    id: string; body: string; hashtags: string[] | null; cta: string | null; seo_meta: Record<string, unknown> | null;
  };

  if (isWebsite) {
    const dest = await loadWebsiteDestination(context.env, content.brand_id);
    if (!dest) return error('找不到品牌目的地', 404);
    const seoMeta = reconcilePolicyCategory(ensureWebsiteSeoMetaLengths(normalizeWebsiteSeoMeta({
      ...(version.seo_meta ?? {}),
      title: (version.seo_meta as { seo_title?: string; title?: string } | null)?.seo_title
        || (version.seo_meta as { title?: string } | null)?.title
        || content.title,
    }, dest.slug), content.title, version.body || '', dest.slug), content.source_market_signal_id);
    const bodyMd = ensureWebsiteBody(version.body || '', {
      slug: dest.slug,
      topic: content.title || seoMeta.primary_keyword || '這件事',
      angle: seoMeta.answer_box,
      primaryKeyword: seoMeta.primary_keyword,
      relatedTerms: seoMeta.related_terms,
      audience: seoMeta.audience,
    });
    const cta = websiteCta(dest.slug, seoMeta.audience);
    const payloadErrors = validateWebsitePayload({
      slug: dest.slug,
      title: content.title,
      description: seoMeta.description || seoMeta.seo_description,
      seoMeta,
      bodyMd,
      cta,
    });
    if (payloadErrors.length) {
      return error(`尚未符合官網長文契約:${payloadErrors.join('；')}`, 400);
    }
    const payload = buildWebsitePayload({
      contentId,
      title: content.title,
      bodyMd,
      cta,
      seoMeta,
    });
    let published: { public_url: string; slug: string };
    try {
      const result = await publishWebsiteArticle(context.env, dest, payload);
      published = { public_url: result.article.public_url, slug: result.article.slug };
    } catch (e) {
      return error(e instanceof Error ? e.message : '官網發布失敗', 502);
    }
    seoMeta.public_url = published.public_url;
    await sql`
      UPDATE content_versions SET body = ${bodyMd}, seo_meta = ${JSON.stringify(seoMeta)}, cta = ${cta}
      WHERE id = ${version.id}::uuid
    `;
    let jobRows;
    try {
      jobRows = await sql`
        INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, published_at, published_by, external_post_id)
        VALUES (${contentId}::uuid, ${version.id}::uuid, 'website', 'published',
                now(), ${auth.id}::uuid, ${published.public_url})
        RETURNING id
      `;
    } catch (e) {
      if (!isMissingWebsiteArticleSchema(e)) throw e;
      await applyWebsiteArticleMigration(context.env);
      jobRows = await sql`
        INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, published_at, published_by, external_post_id)
        VALUES (${contentId}::uuid, ${version.id}::uuid, 'website', 'published',
                now(), ${auth.id}::uuid, ${published.public_url})
        RETURNING id
      `;
    }
    const jobId = (jobRows[0] as { id: string }).id;
    await sql`
      INSERT INTO publishing_logs (publishing_job_id, event, detail)
      VALUES (${jobId}::uuid, 'published', ${`官網長文已發布 ${published.public_url}`})
    `;
    await sql`UPDATE contents SET status = 'published', target_platform = 'website', updated_at = now() WHERE id = ${contentId}::uuid`;
    await logActivity(context.env, {
      brandId: content.brand_id,
      actorType: 'user',
      actorUserId: auth.id,
      action: 'publishing.published',
      entityType: 'publishing_job',
      entityId: jobId,
      afterState: { viaApi: true, platform: 'website', permalink: published.public_url },
    });
    return json({ ok: true, jobId, platform: 'website', permalink: published.public_url, postId: published.slug }, 201);
  }

  // 最新版本配圖 / 短影音(轉成公開絕對網址,Meta 伺服器才抓得到)
  const assetRows = await sql`
    SELECT file_url, asset_type, metadata FROM content_assets
    WHERE content_version_id = ${version.id}::uuid AND asset_type IN ('image', 'video')
    ORDER BY created_at DESC
  `;
  const imageRow = (assetRows as { file_url: string; asset_type: string; metadata: unknown }[]).find((a) => a.asset_type === 'image');
  const videoRow = (assetRows as { file_url: string; asset_type: string; metadata: unknown }[]).find((a) => a.asset_type === 'video');
  const preparedImage = await resolvePublishableMedia(context.env, imageRow?.file_url ?? null, 'shared');
  if (preparedImage.rehosted && preparedImage.storedPath && imageRow?.file_url) {
    await sql`
      UPDATE content_assets SET file_url = ${preparedImage.storedPath}
      WHERE content_version_id = ${version.id}::uuid AND asset_type = 'image' AND file_url = ${imageRow.file_url}
    `;
  }
  const imageUrl = preparedImage.publicUrl;
  const videoUrl = toPublicMediaUrl(context.env, videoRow?.file_url ?? null);
  const gallery = await loadGallery(context.env, version.id, platform ?? '');
  if (gallery?.problem) return error(gallery.problem, 400);

  let published: { postId: string; permalink: string | null };
  try {
    if (platform === 'threads') {
      const account = await getThreadsAccount(context.env, content.brand_id);
      if (!account) return error('品牌尚未連接 Threads 帳號(社群帳號頁需填入有效 token)', 400);
      published = await publishThreadsPost(account, {
        text: version.body,
        ...(gallery ? { media: gallery.media } : { imageUrl, videoUrl }),
        replyText: content.generation_prompt_meta?.replyBody,
        topicTag: content.generation_prompt_meta?.topicTag,
      });
    } else {
      const account = await getMetaAccount(context.env, content.brand_id, platform);
      if (!account) return error(`品牌尚未連接 ${PLATFORM_LABELS[platform]} 帳號(社群帳號頁需填入平台 ID 與有效 token)`, 400);
      const message = composePostMessage(version.body, version.hashtags);
      if (gallery) {
        published = await publishMetaGallery(account, platform as 'facebook' | 'instagram', message, gallery.media);
      } else if (platform === 'instagram') {
        if (videoUrl) {
          const coverUrl = toPublicMediaUrl(context.env, reelCoverSource(videoRow?.file_url, videoRow?.metadata));
          published = await publishInstagramReel(account, { caption: message, videoUrl, coverUrl });
        } else if (imageUrl) {
          published = await publishInstagramPost(account, { caption: message, imageUrl });
        } else {
          return error('IG API 發布必須有配圖或短影音', 400);
        }
      } else {
        published = videoUrl
          ? await publishFacebookVideo(account, { message, videoUrl })
          : await publishFacebookPost(account, { message, imageUrl });
      }
    }
  } catch (e) {
    if (isThreadsSafetyBlocked(e)) return error(e.message, 409);
    return error(e instanceof Error ? e.message : `${PLATFORM_LABELS[platform]} 發布失敗`, 502);
  }

  const jobRows = await sql`
    INSERT INTO publishing_jobs (content_id, content_version_id, platform, status, published_at, published_by, external_post_id)
    VALUES (${contentId}::uuid, ${version.id}::uuid, ${platform}, 'published',
            now(), ${auth.id}::uuid, ${published.postId})
    RETURNING id
  `;
  const jobId = (jobRows[0] as { id: string }).id;

  await sql`
    INSERT INTO publishing_logs (publishing_job_id, event, detail)
    VALUES (${jobId}::uuid, 'published', 'API 發布(內容中心批准後一鍵發布)')
  `;
  await sql`UPDATE contents SET status = 'published', updated_at = now() WHERE id = ${contentId}::uuid`;

  await logActivity(context.env, {
    brandId: content.brand_id,
    actorType: 'user',
    actorUserId: auth.id,
    action: 'publishing.published',
    entityType: 'publishing_job',
    entityId: jobId,
    afterState: { viaApi: true, platform, permalink: published.permalink },
  });

  return json({ ok: true, jobId, platform, permalink: published.permalink, postId: published.postId }, 201);
};
