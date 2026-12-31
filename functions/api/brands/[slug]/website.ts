import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth, requireBrandAccess } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import { DEFAULT_PUBLIC_BASE } from '../../../_shared/media';
import {
  EXTERNAL_LEVELS,
  SECTION_TYPES,
  addDomain,
  createStudioSite,
  deletePage,
  deletePost,
  getWebsite,
  listDomains,
  listPosts,
  listVersions,
  layoutDraft,
  listWebsites,
  loadPages,
  publishSite,
  recommendedLayout,
  removeDomain,
  renderData,
  restoreVersion,
  savePage,
  savePost,
  seoCheckExternal,
  seoCheckStudio,
  setPrimaryDomain,
  syncDomain,
  updateSite,
  upsertExternalSite,
  type ExternalLevel,
  type PageInput,
} from '../../../_shared/website-studio';
import { SECTION_LABEL } from '../../../_shared/website-render';
import { LAYOUTS, isLayoutId, type LayoutSection } from '../../../_shared/website-layouts';
import { generateWebsiteImage, listWebsiteImages } from '../../../_shared/website-images';
import { toClientError } from '../../../_shared/openai';

async function snapshotFor(env: Env, brand: { id: string; slug: string }) {
  const websites = await listWebsites(env, brand.id);
  const studio = websites.find((w) => w.kind === 'studio') ?? null;
  const external = websites.find((w) => w.kind === 'external') ?? null;
  const appOrigin = (env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE).replace(/\/$/, '');
  const [pages, domains, posts, versions, previewData] = studio
    ? await Promise.all([
      loadPages(env, studio.id),
      listDomains(env, studio.id),
      listPosts(env, studio.id),
      listVersions(env, studio.id),
      renderData(env, brand, studio.id),
    ])
    : [[], [], [], [], null];
  return {
    studio,
    external,
    pages,
    domains,
    posts,
    versions,
    /** 工作台用這份資料在瀏覽器即時畫草稿 */
    previewData,
    layouts: LAYOUTS,
    recommendedLayout: studio ? null : await recommendedLayout(env, brand.id),
    previewUrl: `${appOrigin}/api/brands/${brand.slug}/website-preview`,
    publicUrl: `${appOrigin}/s/${brand.slug}`,
    cnameTarget: env.CF_SAAS_CNAME_TARGET || null,
    cloudflareReady: Boolean(env.CF_API_TOKEN && env.CF_ZONE_ID),
    sectionTypes: SECTION_TYPES.map((t) => ({ type: t, label: SECTION_LABEL[t] })),
    externalLevels: EXTERNAL_LEVELS,
  };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  try {
    return json(await snapshotFor(context.env, brand));
  } catch (e) {
    console.error('[website] load', e);
    return error('官網工作台載入失敗', 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role === 'viewer') return error('唯讀帳號不能改官網', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const access = requireBrandAccess(auth, brand.id);
  if (access !== true) return access;
  const env = context.env;
  const body = await context.request.json().catch(() => ({})) as Record<string, unknown> & { action?: string };
  const action = body.action ?? '';

  try {
    if (action === 'create_studio') {
      await createStudioSite(env, brand, auth.id, isLayoutId(body.layout) ? body.layout : undefined);
      return json(await snapshotFor(env, brand));
    }
    if (action === 'set_external') {
      await upsertExternalSite(env, brand, {
        url: String(body.url ?? ''),
        level: (String(body.level ?? 'L0') as ExternalLevel),
      });
      return json(await snapshotFor(env, brand));
    }
    if (action === 'seo_check_external') {
      const url = String(body.url ?? '');
      if (!/^https?:\/\//.test(url)) return error('請輸入完整網址', 400);
      return json({ checks: await seoCheckExternal(url) });
    }

    const site = typeof body.websiteId === 'string' ? await getWebsite(env, brand.id, body.websiteId) : null;
    if (!site) return error('找不到這個網站', 404);

    switch (action) {
      case 'layout_draft': {
        if (!isLayoutId(body.layout) || !Array.isArray(body.sections)) return error('找不到這個版面', 400);
        return json({ sections: await layoutDraft(env, brand.id, String(body.from ?? site.template), body.layout, body.sections as LayoutSection[]) });
      }
      case 'list_images':
        return json({ items: await listWebsiteImages(env, brand.id) });
      case 'generate_image':
        try {
          return json(await generateWebsiteImage(env, brand, {
            template: String(body.template ?? site.template),
            section: String(body.section ?? ''),
            subject: String(body.subject ?? ''),
            hint: String(body.hint ?? ''),
            userId: auth.id,
          }));
        } catch (e) {
          console.error('[website] 產圖失敗', e);
          const mapped = toClientError(e, '產圖');
          return error(mapped.message.includes('{') ? '產圖沒有成功，請過一會再試一次' : mapped.message, mapped.status);
        }
      case 'save_draft': {
        const pages = (Array.isArray(body.pages) ? body.pages : []) as PageInput[];
        if (pages.some((p) => !p || !p.id || typeof p.title !== 'string' || !Array.isArray(p.sections))) return error('頁面資料不完整', 400);
        const look = (body.site ?? {}) as { name?: unknown; theme?: unknown; template?: unknown };
        for (const p of pages) await savePage(env, site, p);
        await updateSite(env, site, {
          name: typeof look.name === 'string' ? look.name : undefined,
          theme: look.theme && typeof look.theme === 'object' ? look.theme as Record<string, string> : undefined,
          template: typeof look.template === 'string' ? look.template : undefined,
        });
        break;
      }
      case 'update_site':
        await updateSite(env, site, {
          name: typeof body.name === 'string' ? body.name : undefined,
          theme: body.theme && typeof body.theme === 'object' ? body.theme as Record<string, string> : undefined,
          template: typeof body.template === 'string' ? body.template : undefined,
        });
        break;
      case 'save_page': {
        const page = body.page as PageInput | undefined;
        if (!page || !Array.isArray(page.sections)) return error('頁面資料不完整', 400);
        await savePage(env, site, page);
        break;
      }
      case 'delete_page':
        await deletePage(env, site, String(body.pageId ?? ''));
        break;
      case 'publish': {
        if (auth.role === 'brand_editor') return error('品牌編輯不能發布官網，請品牌負責人確認', 403);
        const res = await publishSite(env, site, auth.id, typeof body.note === 'string' ? body.note : null);
        return json({ ...(await snapshotFor(env, brand)), published: res.versionNumber });
      }
      case 'restore_version':
        await restoreVersion(env, site, String(body.versionId ?? ''));
        break;
      case 'add_domain':
        if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以綁網域', 403);
        await addDomain(env, site, String(body.hostname ?? ''));
        break;
      case 'sync_domain':
        await syncDomain(env, site, String(body.domainId ?? ''));
        break;
      case 'remove_domain':
        if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以移除網域', 403);
        await removeDomain(env, site, String(body.domainId ?? ''));
        break;
      case 'primary_domain':
        await setPrimaryDomain(env, site, String(body.domainId ?? ''));
        break;
      case 'save_post': {
        const post = body.post as Parameters<typeof savePost>[2] | undefined;
        if (!post || typeof post.title !== 'string' || typeof post.bodyMarkdown !== 'string') return error('文章資料不完整', 400);
        await savePost(env, site, post);
        break;
      }
      case 'delete_post':
        await deletePost(env, site, String(body.postId ?? ''));
        break;
      case 'seo_check':
        return json({ checks: await seoCheckStudio(env, site) });
      default:
        return error('未知的動作', 400);
    }
    return json(await snapshotFor(env, brand));
  } catch (e) {
    console.error('[website]', action, e);
    return error(e instanceof Error ? e.message.slice(0, 200) : '官網操作失敗', 400);
  }
};
