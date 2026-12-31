import type { User, AIAgent } from '@/types';
import type { RenderData } from '../../functions/_shared/website-render';

export class ApiError extends Error {
  constructor(public status: number, message: string, public data?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
  }
}

const DEFAULT_TIMEOUT_MS = 25_000;
const WORKSPACE_TIMEOUT_MS = 40_000;
/** 官網長文要等模型寫完 700 字以上，25 秒會被瀏覽器先中斷 */
const SEO_ARTICLE_TIMEOUT_MS = 100_000;

type RequestOpts = RequestInit & { timeoutMs?: number; retryOn5xx?: boolean; timeoutMessage?: string };

async function requestOnce<T>(path: string, init: RequestOpts | undefined, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...init?.headers },
      ...init,
      signal: init?.signal ?? ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (data as { error?: string }).error
        || (res.status >= 500 ? `伺服器錯誤（${res.status}），請再試一次` : res.statusText)
        || `請求失敗（${res.status}）`;
      throw new ApiError(res.status, msg, data as Record<string, unknown>);
    }
    return data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new ApiError(0, init?.timeoutMessage ?? '連線逾時，請再試一次');
    }
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
}

async function request<T>(path: string, init?: RequestOpts): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const timeoutMs = init?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retry = init?.retryOn5xx ?? method === 'GET';
  try {
    return await requestOnce<T>(path, init, timeoutMs);
  } catch (e) {
    if (retry && e instanceof ApiError && e.status >= 500) {
      return requestOnce<T>(path, init, timeoutMs);
    }
    throw e;
  }
}

/** 需要登入才能聽的聲音。合成可能要十幾秒，所以不套一般的逾時。 */
async function requestAudio(path: string, body: unknown, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(path, {
    method: 'POST', credentials: 'include', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { error?: string };
    throw new ApiError(res.status, data.error ?? '聲音播不出來');
  }
  return res.blob();
}

type SocialPlatform = 'facebook' | 'instagram' | 'threads';
const SOCIAL_PLATFORMS: SocialPlatform[] = ['facebook', 'instagram', 'threads'];

/** 每個平台各自打一次 API,避免單次 Worker 把 Neon / OpenAI subrequest 打爆 */
async function generateAcrossPlatforms<C, F extends { platform: string; error: string }>(
  platforms: string[] | undefined,
  call: (platform: SocialPlatform) => Promise<{ created: C[]; failures: F[] }>,
): Promise<{ created: C[]; failures: F[] }> {
  const list = (platforms?.length ? platforms : SOCIAL_PLATFORMS)
    .filter((p): p is SocialPlatform => (SOCIAL_PLATFORMS as string[]).includes(p));
  const created: C[] = [];
  const failures: F[] = [];
  for (const platform of list) {
    try {
      const res = await call(platform);
      created.push(...res.created);
      failures.push(...res.failures);
    } catch (e) {
      failures.push({ platform, error: e instanceof Error ? e.message : '生成失敗' } as F);
    }
  }
  if (!created.length) {
    throw new ApiError(502, `全部平台生成失敗:${failures.map((f) => `${f.platform}: ${f.error}`).join(';')}`);
  }
  return { created, failures };
}

export const api = {
  health: () => request<{ ok: boolean }>('/api/health'),

  login: (username: string, password: string) =>
    request<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  me: () => request<{ user: User | null }>('/api/auth/me'),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  brands: () => request<{ brands: import('@/types').Brand[] }>('/api/brands'),

  createBrand: (body: {
    name: string;
    slug: string;
    tagline?: string;
    primaryColor?: string;
    industry: string;
    audience?: string;
    websiteUrl?: string;
    blogBaseUrl?: string;
    ingestBaseUrl?: string;
    cta?: string;
    editorNickname?: string;
    voiceGender?: 'male' | 'female';
    organizationId?: string;
  }) =>
    request<{
      brand: import('@/types').Brand;
      brandId: string;
      slug: string;
      name: string;
      seoTopicCount: number;
    }>('/api/brands', { method: 'POST', body: JSON.stringify(body) }),

  brand: (slug: string) =>
    request<{ brand: import('@/types').Brand; version: import('@/types').BrandVersion | null }>(`/api/brands/${slug}`),

  updateBrand: (slug: string, body: {
    websiteUrl?: string | null;
    websiteNote?: string | null;
    blogBaseUrl?: string | null;
    ingestBaseUrl?: string | null;
    ingestKey?: string | null;
  }) =>
    request<{ brand: import('@/types').Brand }>(`/api/brands/${slug}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  compileBrandIntelligence: (slug: string) =>
    request<{ personaCount: number; documentCount: number; usedWebsite: boolean }>(
      `/api/brands/${slug}/intelligence/compile`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  brandIntelligence: (slug: string) =>
    request<{
      rules: import('@/types').BrandRule[];
      audiences: import('@/types').BrandAudience[];
      personas: import('@/types').BrandPersona[];
      channels: import('@/types').BrandChannel[];
      visuals: import('@/types').BrandVisual[];
      keywords: import('@/types').BrandKeyword[];
      examples: import('@/types').BrandExample[];
      documents: import('@/types').BrandDocument[];
      histories: import('@/types').BrandHistory[];
      assets: import('@/types').BrandAsset[];
      pressCoverages: import('@/types').PressCoverage[];
      pressReleases: import('@/types').PressRelease[];
      imagePrompts?: import('@/types').BrandImagePrompt[];
      versions?: import('@/types').BrandVersion[];
    }>(`/api/brands/${slug}/intelligence`),

  brandVersions: (slug: string) =>
    request<{
      versions: import('@/types').BrandVersion[];
      draft: import('@/types').BrandVersion | null;
      published: import('@/types').BrandVersion | null;
    }>(`/api/brands/${slug}/versions`),

  createBrandDraft: (slug: string) =>
    request<{
      draft: import('@/types').BrandVersion;
      published: import('@/types').BrandVersion | null;
      versions: import('@/types').BrandVersion[];
    }>(`/api/brands/${slug}/versions`, {
      method: 'POST',
      body: JSON.stringify({ action: 'draft' }),
    }),

  publishBrandVersion: (slug: string, note?: string) =>
    request<{
      published: import('@/types').BrandVersion;
      draft: null;
      versions: import('@/types').BrandVersion[];
    }>(`/api/brands/${slug}/versions`, {
      method: 'POST',
      body: JSON.stringify({ action: 'publish', note }),
    }),

  saveBrandKnowledge: (slug: string, body: {
    section: 'core' | 'audience' | 'persona' | 'channel' | 'rule' | 'visual' | 'keyword' | 'example';
    action: 'update' | 'create' | 'delete';
    id?: string;
    payload?: Record<string, unknown>;
  }) =>
    request<{
      item: Record<string, unknown> | null;
      draft: import('@/types').BrandVersion;
      versions: import('@/types').BrandVersion[];
    }>(`/api/brands/${slug}/knowledge`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  brandImagePrompts: (slug: string) =>
    request<{ prompts: import('@/types').BrandImagePrompt[] }>(`/api/brands/${slug}/image-prompts`),

  saveBrandImagePrompt: (slug: string, body: { slot: import('@/types').BrandImagePromptSlot; prompt?: string; reset?: boolean }) =>
    request<{ prompts: import('@/types').BrandImagePrompt[]; draft?: import('@/types').BrandVersion | null }>(`/api/brands/${slug}/image-prompts`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  // -- 品牌智慧圖片素材庫(系統截圖會做成 B 端痛點海報;實拍可直接當配圖) --------
  brandAssets: (slug: string, params?: {
    q?: string; imageCategory?: string; role?: string; feature?: string; status?: string;
  }) => {
    const query = new URLSearchParams();
    if (params?.q) query.set('q', params.q);
    if (params?.imageCategory) query.set('imageCategory', params.imageCategory);
    if (params?.role) query.set('role', params.role);
    if (params?.feature) query.set('feature', params.feature);
    if (params?.status) query.set('status', params.status);
    const suffix = query.toString() ? `?${query}` : '';
    return request<{ assets: import('@/types').BrandAsset[]; taxonomy: import('@/types').BrandAssetTaxonomy }>(
      `/api/brands/${slug}/assets${suffix}`,
    );
  },

  uploadBrandAsset: async (slug: string, params: {
    file: File;
    name?: string;
    caption?: string;
    imageCategory?: string;
    assetRole?: string;
    feature?: string;
    usageContext?: string;
    assetStatus?: string;
  }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.name) form.append('name', params.name);
    if (params.caption) form.append('caption', params.caption);
    if (params.imageCategory) form.append('imageCategory', params.imageCategory);
    if (params.assetRole) form.append('assetRole', params.assetRole);
    if (params.feature) form.append('feature', params.feature);
    if (params.usageContext) form.append('usageContext', params.usageContext);
    if (params.assetStatus) form.append('assetStatus', params.assetStatus);
    const res = await fetch(`/api/brands/${slug}/assets`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { asset: import('@/types').BrandAsset; taxonomy?: import('@/types').BrandAssetTaxonomy };
  },

  updateBrandAsset: (slug: string, assetId: string, body: {
    name?: string;
    caption?: string | null;
    imageCategory?: string | null;
    assetRole?: string | null;
    feature?: string | null;
    usageContext?: string | null;
    assetStatus?: string;
  }) =>
    request<{ asset: import('@/types').BrandAsset }>(`/api/brands/${slug}/assets/${assetId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteBrandAsset: (slug: string, assetId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/assets/${assetId}`, { method: 'DELETE' }),

  generatePostFromAsset: (slug: string, assetId: string, platform?: 'facebook' | 'instagram' | 'threads') =>
    request<{ contentId: string; platform: string }>(`/api/brands/${slug}/assets/${assetId}/generate-post`, {
      method: 'POST',
      body: JSON.stringify({ platform: platform ?? 'threads' }),
    }),

  generateSeoFromAsset: (slug: string, assetId: string) =>
    request<{ contentId: string; title: string; topic: string }>(`/api/brands/${slug}/assets/${assetId}/generate-seo`, {
      method: 'POST',
      body: JSON.stringify({}),
      timeoutMs: SEO_ARTICLE_TIMEOUT_MS,
    }),

  helpDocuments: (slug: string) =>
    request<{ documents: import('@/types').CsKnowledgeDocument[] }>(`/api/brands/${slug}/help/documents`),

  uploadHelpDocument: async (slug: string, params: { file: File; title?: string; roles: string[]; pagePaths?: string }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.title) form.append('title', params.title);
    form.append('roles', params.roles.join(','));
    if (params.pagePaths) form.append('pagePaths', params.pagePaths);
    const res = await fetch(`/api/brands/${slug}/help/documents`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { document: import('@/types').CsKnowledgeDocument; extractError: string | null };
  },

  updateHelpDocument: (slug: string, id: string, body: {
    title?: string; extractedText?: string; roles?: string[]; pagePaths?: string[]; publishStatus?: import('@/types').HelpPublishStatus;
  }) =>
    request<{ document: import('@/types').CsKnowledgeDocument }>(`/api/brands/${slug}/help/documents/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  deleteHelpDocument: (slug: string, id: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/help/documents/${id}`, { method: 'DELETE' }),

  seedHelpDocuments: (slug: string) =>
    request<{ ok: boolean; upserted: string[]; created: number; updated: number; origins: string[] }>(
      `/api/brands/${slug}/help/seed`,
      { method: 'POST', body: JSON.stringify({}) },
    ),

  helpChat: (slug: string, body: { role: string; message: string; sessionId?: string; pagePath?: string }) =>
    request<import('@/types').HelpChatResult>(`/api/brands/${slug}/help/chat`, {
      method: 'POST', body: JSON.stringify(body),
    }),

  helpTickets: (slug: string, status?: string) =>
    request<{ tickets: import('@/types').HelpTicket[]; newCount: number }>(
      `/api/brands/${slug}/help/tickets${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),

  updateHelpTicket: (slug: string, id: string, body: { status?: import('@/types').HelpTicketStatus; followupNote?: string; staffReply?: string }) =>
    request<{ ticket: import('@/types').HelpTicket }>(`/api/brands/${slug}/help/tickets/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  learnHelpTicket: (slug: string, id: string) =>
    request<{ ok: boolean; documentId: string; publishStatus: string }>(`/api/brands/${slug}/help/tickets/${id}/learn`, {
      method: 'POST', body: JSON.stringify({}),
    }),

  helpProductMcp: (slug: string) =>
    request<{
      configured: boolean;
      connected: boolean;
      usingCache: boolean;
      version: string | null;
      lastCheckedAt: string | null;
      lastOkAt: string | null;
      lastError: string | null;
      url: string;
      keySet: boolean;
      source: string;
      docs: Array<{ role: string; surface: string; featureId: string; title: string; pagePath: string | null; version: string; updatedAt: string }>;
    }>(`/api/brands/${slug}/help/product-mcp`),

  saveHelpProductMcp: (slug: string, body: { url?: string; key?: string; sync?: boolean; test?: boolean }) =>
    request<{
      configured: boolean;
      connected: boolean;
      usingCache: boolean;
      version: string | null;
      lastCheckedAt: string | null;
      lastOkAt: string | null;
      lastError: string | null;
      url: string;
      keySet: boolean;
      source: string;
      docs: Array<{ role: string; surface: string; featureId: string; title: string; pagePath: string | null; version: string; updatedAt: string }>;
    }>(`/api/brands/${slug}/help/product-mcp`, { method: 'POST', body: JSON.stringify(body) }),

  helpSettings: (slug: string) =>
    request<{
      settings: import('@/types').HelpSettings;
      roles: import('@/types').HelpRoleOption[];
      brand: { name: string; slug: string; primaryColor: string | null };
      sessions: import('@/types').HelpSessionPreview[];
    }>(`/api/brands/${slug}/help/settings`),

  updateHelpSettings: (slug: string, body: { welcomeByRole?: Record<string, string>; origins?: string[]; rotateKey?: boolean }) =>
    request<{ settings: import('@/types').HelpSettings }>(`/api/brands/${slug}/help/settings`, {
      method: 'PUT', body: JSON.stringify(body),
    }),

  brandWorkspace: (slug: string) =>
    request<import('@/types').BrandWorkspacePayload>(`/api/brands/${slug}/workspace`, {
      timeoutMs: WORKSPACE_TIMEOUT_MS,
    }),

  brandUsage: (slug: string) =>
    request<import('@/types').BrandUsage>(`/api/brands/${slug}/usage`),

  adminUsage: () => request<import('@/types').AdminUsage>('/api/admin/usage'),

  createPressCoverage: (slug: string, body: {
    outlet: string; headline: string; articleUrl?: string; publishedOn?: string;
    storyKey?: string; summary?: string; keyQuotes?: string[]; claimableFacts?: string[];
    isPrimary?: boolean; relatedBrandSlugs?: string[]; status?: string;
  }) =>
    request<{ coverage: import('@/types').PressCoverage }>(`/api/brands/${slug}/press-coverages`, {
      method: 'POST', body: JSON.stringify(body),
    }),

  parsePressCoverage: (slug: string, url: string) =>
    request<{ parsed: import('@/types').ParsedPressCoverage }>(`/api/brands/${slug}/press-coverages/parse`, {
      method: 'POST', body: JSON.stringify({ url }),
    }),

  discoverPressCoverages: (slug: string) =>
    request<{ items: import('@/types').DiscoveredPressItem[] }>(`/api/brands/${slug}/press-coverages/discover`, {
      method: 'POST', body: JSON.stringify({}),
    }),

  convertPressCoverage: (slug: string, body: {
    url?: string; outlet?: string; headline?: string; articleUrl?: string; publishedOn?: string;
    summary?: string; keyQuotes?: string[]; claimableFacts?: string[]; storyKey?: string; status?: string;
  }) =>
    request<{ coverage: import('@/types').PressCoverage; parseNotes?: string[]; alreadyExists?: boolean }>(
      `/api/brands/${slug}/press-coverages/convert`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  migratePress: () =>
    request<{ ok: boolean; steps: string[] }>('/api/admin/migrate-press', {
      method: 'POST', body: JSON.stringify({}),
    }),

  migrateHotpathIndexes: () =>
    request<{ ok: boolean; indexes: string[] }>('/api/admin/migrate-hotpath-indexes', {
      method: 'POST', body: JSON.stringify({}),
    }),

  perfStatus: () =>
    request<{
      hyperdrive: boolean; kvCache: boolean; brandJobsQueue: boolean; databaseUrl: boolean;
      notes: Record<string, string>;
    }>('/api/admin/perf-status'),

  companyProfile: (slug: string) =>
    request<{ profile: {
      companyName: string; showroom: string; phone: string; mobile: string;
      line: string; website: string; note: string;
    } }>(`/api/brands/${slug}/company-profile`),

  saveCompanyProfile: (slug: string, profile: {
    companyName: string; showroom: string; phone: string; mobile: string;
    line: string; website: string; note: string;
  }) =>
    request<{ profile: typeof profile }>(`/api/brands/${slug}/company-profile`, {
      method: 'PUT', body: JSON.stringify(profile),
    }),

  listBrandDocuments: (slug: string) =>
    request<{ documents: import('@/types').BrandDocument[] }>(`/api/brands/${slug}/documents`),

  uploadBrandDocument: async (slug: string, params: {
    file: File; sourceType: 'dm' | 'presentation'; title?: string; notes?: string;
  }) => {
    const form = new FormData();
    form.append('file', params.file);
    form.append('sourceType', params.sourceType);
    if (params.title) form.append('title', params.title);
    if (params.notes) form.append('notes', params.notes);
    const res = await fetch(`/api/brands/${slug}/documents`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { document: import('@/types').BrandDocument };
  },

  deleteBrandDocument: (slug: string, id: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/documents/${id}`, { method: 'DELETE' }),

  generateFromBrandDocument: (slug: string, id: string, platforms?: Array<'facebook' | 'instagram' | 'threads'>) =>
    generateAcrossPlatforms(platforms, (platform) =>
      request<{ created: { contentId: string; platform: string }[]; failures: { platform: string; error: string }[] }>(
        `/api/brands/${slug}/documents/${id}/generate`,
        { method: 'POST', body: JSON.stringify({ platforms: [platform] }) },
      ),
    ),

  composeCustomerLineMessage: (slug: string, body?: { documentIds?: string[]; customerHint?: string }) =>
    request<{
      message: string;
      files: { id: string; title: string; kind: string; url: string }[];
      websiteUrl: string | null;
      websiteNote: string | null;
    }>(`/api/brands/${slug}/documents/line-message`, {
      method: 'POST', body: JSON.stringify(body ?? {}),
    }),

  migrateDocuments: () =>
    request<{ ok: boolean; steps: string[] }>('/api/admin/migrate-documents', {
      method: 'POST', body: JSON.stringify({}),
    }),

  updatePressCoverage: (slug: string, id: string, body: Record<string, unknown>) =>
    request<{ coverage: import('@/types').PressCoverage }>(`/api/brands/${slug}/press-coverages/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  approvePressCoverage: (slug: string, id: string, body?: {
    isPrimary?: boolean; storyKey?: string; summary?: string;
    keyQuotes?: string[]; claimableFacts?: string[]; dismiss?: boolean;
  }) =>
    request<{ coverage: import('@/types').PressCoverage }>(`/api/brands/${slug}/press-coverages/${id}/approve`, {
      method: 'POST', body: JSON.stringify(body ?? {}),
    }),

  generateFromPressCoverage: (slug: string, id: string, platforms?: Array<'facebook' | 'instagram' | 'threads'>) =>
    generateAcrossPlatforms(platforms, (platform) =>
      request<{ created: { contentId: string; platform: string }[]; failures: { platform: string; error: string }[] }>(
        `/api/brands/${slug}/press-coverages/${id}/generate`, { method: 'POST', body: JSON.stringify({ platforms: [platform] }) },
      ),
    ),

  generateArticleFromPressCoverage: (slug: string, id: string) =>
    request<{ contentId: string; title: string }>(
      `/api/brands/${slug}/press-coverages/${id}/generate-article`, { method: 'POST', body: JSON.stringify({}) },
    ),

  createPressRelease: (slug: string, body: { title: string; body: string; embargoOn?: string }) =>
    request<{ release: import('@/types').PressRelease }>(`/api/brands/${slug}/press-releases`, {
      method: 'POST', body: JSON.stringify(body),
    }),

  updatePressRelease: (slug: string, id: string, body: { title?: string; body?: string; embargoOn?: string | null }) =>
    request<{ release: import('@/types').PressRelease }>(`/api/brands/${slug}/press-releases/${id}`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  reviewPressRelease: (slug: string, id: string, action: 'submit' | 'approve' | 'return' | 'finalize', note?: string) =>
    request<{ release: import('@/types').PressRelease }>(`/api/brands/${slug}/press-releases/${id}/review`, {
      method: 'POST', body: JSON.stringify({ action, note }),
    }),

  generateFromPressRelease: (slug: string, id: string, platforms?: Array<'facebook' | 'instagram' | 'threads'>) =>
    generateAcrossPlatforms(platforms, (platform) =>
      request<{ created: { contentId: string; platform: string }[]; failures: { platform: string; error: string }[] }>(
        `/api/brands/${slug}/press-releases/${id}/generate`, { method: 'POST', body: JSON.stringify({ platforms: [platform] }) },
      ),
    ),

  generateArticleFromPressRelease: (slug: string, id: string) =>
    request<{ contentId: string; title: string }>(
      `/api/brands/${slug}/press-releases/${id}/generate-article`, { method: 'POST', body: JSON.stringify({}) },
    ),

  marketSignals: (slug: string) =>
    request<{ signals: import('@/types').MarketSignal[] }>(`/api/brands/${slug}/market-signals`),

  refreshMarketSignals: (slug: string) =>
    request<{ inserted: number; message: string }>(`/api/brands/${slug}/market-signals`, { method: 'POST' }),

  globeConfig: () =>
    request<{ cesiumIonToken: string; hasCesium: boolean; provider: string }>('/api/geo/globe-config'),

  nearbyPlaces: (lat: number, lng: number) =>
    request<{
      pois: import('@/types').NearbyPoi[];
      source: string;
      radiusM: number;
      disclaimer: string;
      error?: string;
    }>(`/api/geo/nearby?lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`),

  campaigns: (slug: string) =>
    request<{ campaigns: import('@/types').Campaign[] }>(`/api/brands/${slug}/campaigns`),

  createCampaign: (slug: string, body: { title: string; objective?: string }) =>
    request<{ campaign: import('@/types').Campaign }>(`/api/brands/${slug}/campaigns`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  contents: (slug: string, params?: { status?: string; platform?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.platform && params.platform !== 'all') qs.set('platform', params.platform);
    if (params?.q) qs.set('q', params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      contents: import('@/types').ContentListItem[];
      counts?: Record<string, number>;
      platformCounts?: Record<string, number>;
      publish?: PublishOptions | null;
    }>(`/api/brands/${slug}/contents${suffix}`, { timeoutMs: WORKSPACE_TIMEOUT_MS });
  },

  contentsArchivePreview: (slug: string) =>
    request<{ cleanupCount: number }>(`/api/brands/${slug}/contents-archive`),

  contentsArchive: (slug: string, body: { action: 'archive' | 'restore' | 'cleanup'; ids?: string[] }) =>
    request<{ ok: boolean; archived?: number; restored?: number }>(`/api/brands/${slug}/contents-archive`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  contentDetail: (contentId: string) =>
    request<{ content: import('@/types').Content }>(`/api/contents/${contentId}`),

  seoTopics: (slug: string) =>
    request<{
      topics: import('@/types').SeoTopic[];
      recommended?: import('@/types').SeoTopic[];
      maxRecommended?: number;
    }>(`/api/brands/${slug}/seo-articles`),

  discoverSeoTopics: (slug: string) =>
    request<{
      topics: import('@/types').SeoTopic[];
      recommended: import('@/types').SeoTopic[];
      discovered: import('@/types').SeoTopic[];
      siteTitles: string[];
      maxRecommended: number;
    }>(`/api/brands/${slug}/seo-articles`, {
      method: 'POST',
      body: JSON.stringify({ action: 'discover' }),
      timeoutMs: SEO_ARTICLE_TIMEOUT_MS,
    }),

  generateSeoFromTopic: (slug: string, body?: { topic?: string; instruction?: string }) =>
    request<{ contentId: string; title: string; topic: string }>(`/api/brands/${slug}/seo-articles`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
      timeoutMs: SEO_ARTICLE_TIMEOUT_MS,
    }),

  seoReport: (slug: string) =>
    request<import('@/types').SeoReportPayload>(`/api/brands/${slug}/seo`),

  runSeoAudit: (slug: string) =>
    request<import('@/types').SeoReportPayload>(`/api/brands/${slug}/seo`, { method: 'POST' }),

  reviewContent: (contentId: string, body: { action: string; comment?: string; contentVersionId?: string; scheduledAt?: string }) =>
    request<{ ok: boolean; status: string; scheduledAt?: string | null; sendLabel?: string }>(`/api/contents/${contentId}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  publishing: (slug: string, params: Record<string, string> = {}) =>
    request<{ items: import('@/types').PublishEntry[]; total: number; hasMore: boolean }>(
      `/api/brands/${slug}/publishing?${new URLSearchParams(params)}`,
      { timeoutMs: WORKSPACE_TIMEOUT_MS },
    ),

  schedule: (slug: string, params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      items: import('@/types').PublishEntry[]; plan?: import('@/types').PlanEntry[]; unscheduled?: number;
      weeklyRun?: { at: string; ok: boolean; created: number | null; summary: string | null } | null; from: string; to: string;
      weeklyPlanCount?: number; dailyPostCap?: number; replyDailyLimit?: number;
      production?: ProductionInfo; reassignTo?: Array<{ id: string; name: string; kind: string }>;
    }>(
      `/api/brands/${slug}/schedule${suffix}`,
      { timeoutMs: WORKSPACE_TIMEOUT_MS },
    );
  },

  retrySchedule: (slug: string, jobId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ jobId }),
    }),

  dismissFailedJob: (slug: string, jobId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ action: 'dismiss', jobId }),
    }),

  updateScheduledPost: (slug: string, jobId: string, payload: { title?: string; body?: string; hashtags?: string; scheduledAt?: string }) =>
    request<{ ok: boolean; status: string }>(`/api/brands/${slug}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ action: 'update', jobId, ...payload }),
    }),

  unscheduleJob: (slug: string, jobId: string) =>
    request<{ ok: boolean; status: string }>(`/api/brands/${slug}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ action: 'unschedule', jobId }),
      timeoutMs: 60_000,
    }),

  postingSlots: (slug: string) =>
    request<{
      slots: import('@/types').PostingSlot[];
      frequency: Record<string, string>;
    }>(`/api/brands/${slug}/posting-slots`),

  savePostingSlots: (slug: string, slots: Array<{
    platform: 'facebook' | 'instagram' | 'threads';
    hourTw: number;
    slotKind: import('@/types').PostingSlotKind;
    mediaKind?: 'text' | 'image' | 'video';
    enabled?: boolean;
  }>) =>
    request<{
      slots: import('@/types').PostingSlot[];
      frequency: Record<string, string>;
    }>(`/api/brands/${slug}/posting-slots`, {
      method: 'PUT',
      body: JSON.stringify({ slots }),
    }),

  mcpKeys: () =>
    request<{ keys: { id: string; name: string; keyPrefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }[] }>('/api/settings/mcp-keys'),

  createMcpKey: (name: string) =>
    request<{ token: string; key: { id: string; name: string; keyPrefix: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string } }>(
      '/api/settings/mcp-keys',
      { method: 'POST', body: JSON.stringify({ name }) },
    ),

  createReviewKey: (slug: string, name: string) =>
    request<{ token: string; organization: { slug: string | null; name: string | null } }>(`/api/brands/${slug}/review-key`, {
      method: 'POST', body: JSON.stringify({ name }),
    }),

  createPatrolKey: (slug: string, name: string) =>
    request<{ token: string; organization: { slug: string | null; name: string | null } }>(`/api/brands/${slug}/patrol-key`, {
      method: 'POST', body: JSON.stringify({ name }),
    }),

  testBotWebhook: (slug: string, kind: 'review' | 'patrol' | 'produce' | 'video_produce') =>
    request<{ ok: boolean }>(`/api/brands/${slug}/bot-test`, { method: 'POST', body: JSON.stringify({ kind }) }),

  revokeMcpKey: (id: string) =>
    request<{ ok: boolean }>(`/api/settings/mcp-keys/${id}`, { method: 'DELETE' }),

  lineBinding: () =>
    request<import('@/types').LineBindingStatus>('/api/settings/line-bind'),

  createLineBindCode: () =>
    request<{ code: string; expiresAt: string }>('/api/settings/line-bind', { method: 'POST' }),

  updateLineBinding: (body: { notifyReview?: boolean; notifyFailed?: boolean; unbind?: boolean }) =>
    request<import('@/types').LineBindingStatus>('/api/settings/line-bind', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  lineSpaces: () =>
    request<{ spaces: import('@/types').LineOpsSpace[] }>('/api/settings/line-spaces'),

  updateLineSpace: (id: string, body: { brandId: string | null }) =>
    request<{ space: import('@/types').LineOpsSpace; spaces: import('@/types').LineOpsSpace[] }>(
      `/api/settings/line-spaces/${id}`,
      { method: 'PUT', body: JSON.stringify(body) },
    ),

  analytics: (slug: string) =>
    request<import('@/types').AnalyticsPayload>(`/api/brands/${slug}/analytics`),

  syncAnalytics: (slug: string, jobId?: string) =>
    request<{ attempted: number; synced: number; failed: number; skipped: number; remaining: number; results: { jobId: string; ok: boolean; error?: string }[] }>(
      `/api/brands/${slug}/analytics/sync`,
      { method: 'POST', body: JSON.stringify(jobId ? { jobId } : {}) },
    ),

  saveAnalyticsReport: (slug: string, body: {
    jobId: string; impressions?: number; clicks?: number; comments?: number; shares?: number; saves?: number; likes?: number;
  }) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/analytics/reports`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  requestAnalyticsLearn: (slug: string) =>
    request<{ brandId: string; created: number; skipped: string | null }>(`/api/brands/${slug}/analytics/learn`, {
      method: 'POST',
    }),

  learning: (slug: string) =>
    request<{ records: import('@/types').LearningRecord[] }>(`/api/brands/${slug}/learning`),

  decideLearning: (slug: string, id: string, body: { action: 'approve' | 'dismiss'; insight?: string }) =>
    request<{ record: import('@/types').LearningRecord }>(`/api/brands/${slug}/learning/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  dashboard: () =>
    request<{
      brands: import('@/types').Brand[];
      pendingProposals: { id: string; title: string; brandId?: string; collaborationId?: string }[];
      pendingContents: { id: string; title: string; brandId: string; targetPlatform?: string | null }[];
      marketSignals: import('@/types').MarketSignal[];
      recentActivity: import('@/types').ActivityLog[];
      actionLabels: Record<string, string>;
      brandStats: {
        brandId: string;
        activeCampaigns: number;
        pendingContents: number;
        seoScore: number | null;
        seoAuditedAt: string | null;
        seoP0: number;
        todayPublished?: number;
        todayFailed?: number;
        published7d?: number;
        failed7d?: number;
        impressions7d?: number;
      }[];
      weekSeries?: Array<{ label: string; published: number; failed: number }>;
    }>('/api/dashboard', { timeoutMs: WORKSPACE_TIMEOUT_MS }),

  proposals: () =>
    request<{ proposals: import('@/types').Proposal[]; decisions: import('@/types').Decision[] }>('/api/proposals'),

  decideProposal: (id: string, body: { action: 'approve' | 'reject' | 'return'; chosenOptionId?: string; note?: string }) =>
    request<{ ok: boolean; status: string }>(`/api/proposals/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  meetings: () => request<{ meetings: import('@/types').Meeting[] }>('/api/meetings'),

  meeting: (id: string) =>
    request<{
      meeting: import('@/types').Meeting;
      messages: import('@/types').MeetingMessage[];
      summary: import('@/types').MeetingSummary | null;
    }>(`/api/meetings/${id}`),

  postMeetingMessage: (id: string, content: string) =>
    request<{ message: import('@/types').MeetingMessage; aiReplies?: number; aiError?: string | null }>(`/api/meetings/${id}`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  createMeeting: (body: { title?: string; topic: string; agentIds: string[]; allowCrossOrg?: boolean; mode: 'standard' | 'live_editors' }) =>
    request<{ meeting: import('@/types').Meeting; aiError?: string | null }>('/api/meetings', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  editMeetingMessage: (id: string, messageId: string, content: string) =>
    request<{ ok: boolean; content: string }>(`/api/meetings/${id}/messages/${messageId}`, { method: 'PUT', body: JSON.stringify({ content }) }),

  deleteMeetingMessage: (id: string, messageId: string) =>
    request<{ ok: boolean }>(`/api/meetings/${id}/messages/${messageId}`, { method: 'DELETE' }),

  meetingMessageAudio: (id: string, messageId: string, signal?: AbortSignal) =>
    requestAudio(`/api/meetings/${id}/messages/${messageId}/audio`, {}, signal),

  meetingToPodcast: (id: string) =>
    request<{ episodeId: string; existed: boolean }>(`/api/meetings/${id}/podcast`, { method: 'POST' }),

  concludeMeeting: (id: string) =>
    request<{
      summary: string;
      suggestedRules: { brandSlug: string; ruleType: string; statement: string; conditionNote?: string }[];
      postPlan: import('@/types').MeetingPostPlanItem[];
      learnings: { brandSlug: string; insight: string }[];
    }>(`/api/meetings/${id}/conclude`, { method: 'POST' }),

  advanceMeeting: (id: string) =>
    request<{
      message: import('@/types').MeetingMessage | null;
      agent: { id: string; displayName: string; nickname?: string; avatarUrl?: string | null } | null;
      done?: boolean;
    }>(`/api/meetings/${id}/advance`, { method: 'POST' }),

  executeMeetingPlan: (id: string) =>
    request<{
      created: { brandSlug: string; platform: string; contentId: string; title: string }[];
      failures: { brandSlug: string; platform: string; error: string }[];
    }>(`/api/meetings/${id}/execute-plan`, { method: 'POST' }),

  agents: () => request<{ agents: import('@/types').AgentWithPersona[] }>('/api/agents'),

  editorDesk: (slug: string) =>
    request<import('@/types').EditorDeskPayload>(`/api/brands/${slug}/editor`),

  editorStartSession: (slug: string) =>
    request<{
      sessionId: string;
      editor: import('@/types').BrandEditorPersona;
      firstMessage: string;
      voiceEnabled: boolean;
      signedUrl: string | null;
      conversationToken: string | null;
      convaiAgentId: string | null;
      dynamicVariables: Record<string, string>;
    }>(`/api/brands/${slug}/editor/session`, { method: 'POST', body: JSON.stringify({}) }),

  editorGetSession: (slug: string, sessionId: string) =>
    request<{
      session: { id: string; status: string; elevenlabsConversationId: string | null };
      messages: import('@/types').EditorChatMessage[];
    }>(`/api/brands/${slug}/editor/session?sessionId=${encodeURIComponent(sessionId)}`),

  editorPatchSession: (slug: string, body: {
    sessionId: string; elevenlabsConversationId?: string; pinnedContext?: unknown; status?: 'active' | 'ended';
  }) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/editor/session`, {
      method: 'PATCH', body: JSON.stringify(body),
    }),

  editorChat: (slug: string, body: {
    sessionId: string; message: string; pinned?: { type?: string; id?: string; label?: string } | null;
  }) =>
    request<{
      reply: string;
      toolResult: import('@/types').EditorToolResult | null;
      messages: import('@/types').EditorChatMessage[];
    }>(`/api/brands/${slug}/editor/chat`, { method: 'POST', body: JSON.stringify(body) }),

  editorTool: (slug: string, body: Record<string, unknown>) =>
    request<import('@/types').EditorToolResult>(`/api/brands/${slug}/editor/tools`, {
      method: 'POST', body: JSON.stringify(body),
    }),

  editorMessage: (slug: string, body: {
    sessionId: string; role: 'user' | 'assistant' | 'tool'; content: string; toolName?: string; toolPayload?: unknown;
  }) =>
    request<{ ok: boolean; messages: import('@/types').EditorChatMessage[] }>(
      `/api/brands/${slug}/editor/messages`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  createAgent: (brandSlug: string) => request<{ id: string }>('/api/agents', { method: 'POST', body: JSON.stringify({ brandSlug }) }),

  draftAgentPersona: (id: string) =>
    request<{ draft: { nickname: string; characterTitle: string; temperament: string; catchphrase: string; focus: string } }>(`/api/agents/${id}/draft`, { method: 'POST' }),

  agentVoicePreview: (id: string, body: { voice?: 'male' | 'female'; voiceId?: string; nickname?: string }, signal?: AbortSignal) =>
    requestAudio(`/api/agents/${id}/voice`, body, signal),

  listElevenLabsVoices: () =>
    request<{ voices: Array<{ voiceId: string; name: string; labels: Record<string, string> }> }>('/api/elevenlabs/voices', { timeoutMs: 40_000 }),

  updateAgentPersona: (id: string, body: {
    nickname?: string; characterTitle?: string; temperament?: string; catchphrase?: string; focus?: string;
    voice?: 'male' | 'female'; voiceId?: string; enabled?: boolean;
  }) =>
    request<{ agent: { id: string; displayName: string; persona: import('@/types').AgentPersona } }>(`/api/agents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  generateAgentAvatar: (id: string) =>
    request<{ avatarUrl: string }>(`/api/agents/${id}/avatar`, {
      method: 'POST',
      timeoutMs: 90_000,
      timeoutMessage: '頭像還在畫，請稍等後重新整理頁面，看頭像有沒有更新。',
    }),

  collaborations: () =>
    request<{ collaborations: (import('@/types').Collaboration & { latestBrief?: import('@/types').CollaborationBrief | null })[] }>('/api/collaborations'),

  activity: (brandId?: string) =>
    request<{ activity: import('@/types').ActivityLog[]; actionLabels: Record<string, string> }>(
      `/api/activity${brandId ? `?brandId=${brandId}` : ''}`,
    ),

  meta: () => request<{ users: User[]; agents: AIAgent[] }>('/api/meta'),

  adminUsers: () => request<{ users: User[] }>('/api/admin/users'),

  createAdminUser: (body: {
    displayName: string; username: string; password: string; email?: string; role: User['role']; brandIds: string[];
  }) =>
    request<{ user: User }>('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),

  updateAdminUser: (id: string, body: {
    displayName?: string; username?: string; password?: string; email?: string;
    role?: User['role']; brandIds?: string[]; isActive?: boolean;
  }) =>
    request<{ user: User }>(`/api/admin/users/${id}`, { method: 'PUT', body: JSON.stringify(body) }),

  trending: (brand: string) =>
    request<{
      trends: { title: string; url: string | null; snippet: string | null }[];
      news: import('@/types').TrendingItem[];
      community: import('@/types').TrendingItem[];
      keywords: { text: string; weight: number }[];
      generatedAt: string;
    }>(`/api/trending?brand=${encodeURIComponent(brand)}`),

  updateMarketSignal: (id: string, status: string) =>
    request<{ signal: import('@/types').MarketSignal }>(`/api/market-signals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),

  // -- AI 內容生成 ----------------------------------------------------------
  generateFromSignal: (signalId: string, body?: { platforms?: string[]; instruction?: string }) =>
    generateAcrossPlatforms(body?.platforms, (platform) =>
      request<{
        created: { contentId: string; platform: string; score: number; imageUrl: string | null; imageError: string | null }[];
        failures: { platform: string; error: string }[];
      }>(`/api/market-signals/${signalId}/generate`, {
        method: 'POST',
        body: JSON.stringify({ ...body, platforms: [platform] }),
      }),
    ),

  regenerateContent: (contentId: string, body?: { instruction?: string }) =>
    request<{ ok: boolean; versionNumber: number; predictedEngagementScore: number; imageUrl: string | null; imageError: string | null }>(
      `/api/contents/${contentId}/regenerate`,
      { method: 'POST', body: JSON.stringify(body ?? {}), timeoutMs: SEO_ARTICLE_TIMEOUT_MS },
    ),

  // -- 社群帳號串接 ----------------------------------------------------------
  socialAccounts: (slug: string) =>
    request<{
      accounts: import('@/types').SocialAccount[];
      threads?: import('@/types').ThreadsConnectionMeta;
    }>(`/api/brands/${slug}/social-accounts`),

  saveSocialAccount: (slug: string, body: {
    platform: string; accountId?: string; createNew?: boolean; accountName?: string; externalId?: string;
    accessToken?: string; clearToken?: boolean; notes?: string; autoPublish?: boolean;
    autoReply?: boolean; replyDailyCap?: number; replyHourlyCap?: number;
    paused?: boolean; dailyActionBudget?: number | null;
  }) =>
    request<{ account: import('@/types').SocialAccount }>(`/api/brands/${slug}/social-accounts`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  revokeSocialAccount: (slug: string, accountId: string, remove = false) =>
    request<{ ok: boolean }>(
      `/api/brands/${slug}/social-accounts?accountId=${encodeURIComponent(accountId)}${remove ? '&remove=1' : ''}`,
      { method: 'DELETE' },
    ),

  setPrimarySocialAccount: (slug: string, accountId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/social-accounts/primary`, {
      method: 'POST',
      body: JSON.stringify({ accountId }),
    }),

  socialAccountRequests: (slug: string, accountId: string) =>
    request<{ requests: import('@/types').SocialApiRequest[] }>(
      `/api/brands/${slug}/social-accounts/requests?accountId=${encodeURIComponent(accountId)}`,
    ),

  threadsOAuthStartUrl: (slug: string) => `/api/brands/${slug}/threads-oauth/start`,

  socialSafetyPolicy: () =>
    request<{ policy: import('@/types').SocialSafetyPolicy; canEdit: boolean }>('/api/settings/social-safety'),

  saveSocialSafetyPolicy: (body: Partial<Pick<import('@/types').SocialSafetyPolicy,
    'orgPaused' | 'dailyActionBudget' | 'duplicateWindowHours' | 'authorCooldownSeconds'>>) =>
    request<{ policy: import('@/types').SocialSafetyPolicy; canEdit: boolean }>('/api/settings/social-safety', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  // -- Threads 熱門貼文回覆佇列 ----------------------------------------------
  threadReplies: (slug: string, status = 'pending') =>
    request<{
      targets: import('@/types').ThreadsReplyTarget[];
      replied1h: number;
      replied24h: number;
      replyHourlyCap: number;
      replyDailyCap: number;
      autoReply: boolean;
      hasThreadsAccount: boolean;
      threadsUsername: string | null;
      canSearchPublic: boolean | null;
      autoReplyReady: boolean;
      museReplyReady?: boolean;
      canPatrol?: boolean;
      /** 海巡 AI 的通知有沒有接好 */
      patrolNoticeReady?: boolean;
      patrolTimes?: string[];
      patrolDailyCount?: number;
      patrolKeywords?: string[];
      patrolSearchDriver?: 'go' | 'agent';
      usedToday?: number;
      dailyLimit?: number;
      nextAt?: string | null;
      hint?: string;
      blockReason: string | null;
      searchHits?: import('@/types').ThreadsKeywordHit[];
      scanKeywords?: string[];
      replyGuide?: import('@/types').ThreadsReplyGuide;
      lastScan?: {
        at: string; detail: string;
        canSearchPublic?: boolean | null;
        publicCount?: number | null;
        queued?: number | null;
        keywords?: string[];
        hits?: import('@/types').ThreadsKeywordHit[];
      } | null;
    }>(
      `/api/brands/${slug}/thread-replies?status=${status}`,
    ),

  threadRepliesWatch: (slug: string, ids: string[]) =>
    request<{
      items: {
        id: string;
        status: import('@/types').ThreadsReplyStatus;
        replyPermalink?: string | null;
        errorMessage?: string | null;
        repliedAt?: string | null;
      }[];
    }>(
      `/api/brands/${slug}/thread-replies?watch=${ids.map(encodeURIComponent).join(',')}`,
    ),

  threadsDesk: (slug: string) =>
    request<import('@/types').ThreadsDeskData>(`/api/brands/${slug}/threads-desk`, {
      timeoutMs: WORKSPACE_TIMEOUT_MS,
    }),

  actThreadsDesk: (slug: string, body: {
    action: 'save' | 'approve' | 'publish_now' | 'skip' | 'cancel' | 'retry' | 'generate_slot'
      | 'scan' | 'set_auto_reply' | 'set_auto_publish' | 'reply_approve' | 'reply_skip';
    contentId?: string;
    jobId?: string;
    hour?: number;
    body?: string;
    replyBody?: string;
    replyId?: string;
    replyText?: string;
    revision?: number;
    autoReply?: boolean;
    autoPublish?: boolean;
  }) =>
    request<{
      ok: boolean;
      status: string;
      detail?: string;
      contentId?: string;
      jobId?: string;
      when?: string;
      permalink?: string | null;
      queued?: number;
      published?: number;
      autoReply?: boolean;
      autoPublish?: boolean;
    }>(`/api/brands/${slug}/threads-desk`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  actThreadReply: (slug: string, body: {
    id?: string;
    action: 'approve' | 'skip' | 'send' | 'scan' | 'set-auto-reply' | 'demo-reply' | 'generate-reply' | 'save-patrol';
    replyText?: string;
    revision?: number;
    autoReply?: boolean;
    canPatrol?: boolean;
    patrolTimes?: string[];
    patrolDailyCount?: number;
    patrolKeywords?: string[];
    replyDailyCap?: number;
    replyHourlyCap?: number;
    patrolSearchDriver?: 'go' | 'agent';
    threadsAccountName?: string;
    postId?: string;
    permalink?: string | null;
    username?: string | null;
    text?: string | null;
    keyword?: string;
  }) =>
    request<{
      ok: boolean; status: string; permalink?: string | null; detail?: string;
      canSearchPublic?: boolean; autoReply?: boolean; queued?: number; published?: number;
      searchHits?: import('@/types').ThreadsKeywordHit[];
      scanKeywords?: string[];
      replyText?: string;
      replyPostId?: string | null;
      logic?: string;
      drafts?: import('@/types').ThreadsReplyDraft[];
    }>(`/api/brands/${slug}/thread-replies`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  testSocialAccount: (slug: string, platform: string, accountId?: string) =>
    request<{ ok: boolean; status: string; detail: string; scopes?: string[] | null }>(`/api/brands/${slug}/social-accounts/test`, {
      method: 'POST',
      body: JSON.stringify({ platform, accountId }),
    }),

  // -- Collaboration 範圍的社群帳號(目前僅 Go 生態系共用 X 帳號) --------------
  collaborationSocialAccounts: (collaborationId: string) =>
    request<{ accounts: import('@/types').SocialAccount[] }>(`/api/collaborations/${collaborationId}/social-accounts`),

  saveCollaborationSocialAccount: (collaborationId: string, body: {
    platform: string; accountName?: string; externalId?: string;
    accessToken?: string; refreshToken?: string; clearToken?: boolean; notes?: string; autoPublish?: boolean;
  }) =>
    request<{ account: import('@/types').SocialAccount }>(`/api/collaborations/${collaborationId}/social-accounts`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  testCollaborationSocialAccount: (collaborationId: string, platform: string) =>
    request<{ ok: boolean; status: string; detail: string }>(`/api/collaborations/${collaborationId}/social-accounts/test`, {
      method: 'POST',
      body: JSON.stringify({ platform }),
    }),

  // -- Collaboration 範圍的行程表(目前僅 Go 生態系共用 X 帳號) --------------
  collaborationSchedule: (collaborationId: string, params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ items: import('@/types').CollaborationScheduleItem[]; from: string; to: string }>(
      `/api/collaborations/${collaborationId}/schedule${suffix}`,
    );
  },

  retryCollaborationSchedule: (collaborationId: string, jobId: string) =>
    request<{ ok: boolean }>(`/api/collaborations/${collaborationId}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ action: 'retry', jobId }),
    }),

  approveCollaborationContent: (collaborationId: string, contentId: string) =>
    request<{ ok: boolean; jobId: string }>(`/api/collaborations/${collaborationId}/schedule`, {
      method: 'POST',
      body: JSON.stringify({ action: 'approve_publish', contentId }),
    }),

  manualPublishContent: (contentId: string, body?: { externalPostUrl?: string }) =>
    request<{ ok: boolean; jobId: string }>(`/api/contents/${contentId}/manual-publish`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  apiPublishContent: (contentId: string) =>
    request<{ ok: boolean; jobId: string; permalink: string | null; postId: string }>(
      `/api/contents/${contentId}/api-publish`,
      { method: 'POST' },
    ),

  unpublishWebsiteArticle: (contentId: string) =>
    request<{ ok: boolean }>(`/api/contents/${contentId}/website-unpublish`, { method: 'POST' }),

  testWebsiteIngest: (slug: string) =>
    request<{ ok: boolean; message: string }>(`/api/brands/${slug}/website-ingest-test`, { method: 'POST' }),

  createBrandRule: (body: {
    brandId: string;
    ruleType: string;
    statement: string;
    conditionNote?: string;
    verification?: string;
  }) =>
    request<{ rule: import('@/types').BrandRule }>('/api/brand-rules', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateBrandRule: (id: string, body: Partial<{ statement: string; conditionNote: string; verification: string }>) =>
    request<{ rule: import('@/types').BrandRule }>(`/api/brand-rules/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteBrandRule: (id: string) =>
    request<{ ok: boolean }>(`/api/brand-rules/${id}`, { method: 'DELETE' }),

  // -- 活動報名與報到(管理端,需登入) --------------------------------------
  events: (slug: string) =>
    request<{ events: import('@/types').EventRecord[] }>(`/api/brands/${slug}/events`),

  createEvent: (slug: string, body: {
    title: string; description?: string; location?: string; eventDate?: string;
    price?: number; priceLabel?: string; lineAddFriendUrl?: string;
  }) =>
    request<{ event: import('@/types').EventRecord }>(`/api/brands/${slug}/events`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  eventDetail: (id: string) =>
    request<{
      event: import('@/types').EventRecord;
      sessions: import('@/types').EventSession[];
      referrers: import('@/types').EventReferrer[];
    }>(`/api/events/${id}`),

  deleteEvent: (id: string) =>
    request<{ ok: boolean }>(`/api/events/${id}`, { method: 'DELETE' }),

  updateEvent: (id: string, body: Partial<{
    title: string; description: string; location: string; eventDate: string;
    status: import('@/types').EventStatus; formFields: import('@/types').EventFormField[];
    price: number; priceLabel: string; lineAddFriendUrl: string;
    sessions: { id?: string; label: string; startsAt?: string; capacity?: number | null; sortOrder?: number }[];
  }>) =>
    request<{ event: import('@/types').EventRecord }>(`/api/events/${id}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  duplicateEvent: (id: string, body?: {
    title?: string; location?: string; eventDate?: string;
    status?: import('@/types').EventStatus;
  }) =>
    request<{ event: import('@/types').EventRecord }>(`/api/events/${id}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  uploadEventEdm: async (eventId: string, params: { file: File; label?: string; replaceId?: string }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.label) form.append('label', params.label);
    if (params.replaceId) form.append('replaceId', params.replaceId);
    const res = await fetch(`/api/events/${eventId}/edms`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { event: import('@/types').EventRecord };
  },

  updateEventEdms: (eventId: string, edmImages: import('@/types').EventEdmImage[]) =>
    request<{ event: import('@/types').EventRecord }>(`/api/events/${eventId}/edms`, {
      method: 'PUT',
      body: JSON.stringify({ edmImages }),
    }),

  updateRegistration: (eventId: string, registrationId: string, body: Partial<{
    status: import('@/types').EventRegistrationStatus;
    name: string; phone: string; sessionId: string | null;
  }>) =>
    request<{ registration: import('@/types').EventRegistration }>(
      `/api/events/${eventId}/registrations/${registrationId}`,
      { method: 'PUT', body: JSON.stringify(body) },
    ),

  eventReferrers: (eventId: string) =>
    request<{ referrers: import('@/types').EventReferrer[] }>(`/api/events/${eventId}/referrers`),

  createEventReferrer: (eventId: string, body: {
    name: string; commissionType: import('@/types').EventReferrerCommissionType; commissionValue: number;
  }) =>
    request<{ referrer: import('@/types').EventReferrer }>(`/api/events/${eventId}/referrers`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateEventReferrer: (eventId: string, referrerId: string, body: Partial<{
    name: string; commissionType: import('@/types').EventReferrerCommissionType;
    commissionValue: number; isActive: boolean;
  }>) =>
    request<{ referrer: import('@/types').EventReferrer }>(`/api/events/${eventId}/referrers/${referrerId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  deleteEventReferrer: (eventId: string, referrerId: string) =>
    request<{ ok: boolean }>(`/api/events/${eventId}/referrers/${referrerId}`, { method: 'DELETE' }),

  eventRegistrations: (eventId: string, search?: string) =>
    request<{ registrations: import('@/types').EventRegistration[] }>(
      `/api/events/${eventId}/registrations${search ? `?search=${encodeURIComponent(search)}` : ''}`,
    ),

  checkinRegistration: (eventId: string, registrationId: string, action: 'check_in' | 'undo') =>
    request<{ registration: import('@/types').EventRegistration }>(
      `/api/events/${eventId}/registrations/${registrationId}/checkin`,
      { method: 'POST', body: JSON.stringify({ action }) },
    ),

  eventStats: (eventId: string) =>
    request<import('@/types').EventStats>(`/api/events/${eventId}/stats`),

  eventExportUrl: (eventId: string) => `/api/events/${eventId}/export`,

  // -- Podcast(三小編熱門話題節目) ------------------------------------------
  podcastEpisodes: (status?: string, show?: 'trio' | 'bbbox' | 'meeting') => {
    const query = new URLSearchParams();
    if (status) query.set('status', status);
    if (show) query.set('show', show);
    const qs = query.toString();
    return request<{ episodes: import('@/types').PodcastEpisode[] }>(
      `/api/podcast${qs ? `?${qs}` : ''}`,
    );
  },

  createPodcastEpisode: (body?: { show?: 'bbbox'; guestHost?: string }) =>
    request<{ episodeId: string; title: string; topicCount: number; lineCount: number; totalChars: number }>(
      '/api/podcast',
      { method: 'POST', body: JSON.stringify(body ?? {}) },
    ),

  podcastEpisode: (id: string) =>
    request<{
      episode: import('@/types').PodcastEpisode;
      segments: import('@/types').PodcastSegment[];
      agents: import('@/types').PodcastAgentInfo[];
      progress: { total: number; completed: number };
    }>(`/api/podcast/${id}`),

  synthesizePodcastSegment: (id: string) =>
    request<{ done: boolean; completed: number; total: number; label: string | null; audioUrl: string | null }>(
      `/api/podcast/${id}/synthesize`,
      { method: 'POST' },
    ),

  reviewPodcastEpisode: (id: string, action: 'approve' | 'reject' | 'archive') =>
    request<{ id: string; status: string }>(`/api/podcast/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  // -- Podcast 訪談來賓 --------------------------------------------------------
  podcastGuests: (brandSlug?: string) =>
    request<{ guests: import('@/types').PodcastGuest[] }>(`/api/podcast/guests${brandSlug ? `?brandSlug=${encodeURIComponent(brandSlug)}` : ''}`),

  createPodcastGuest: async (params: { name: string; title: string; bio: string; audio: File; brandSlug: string }) => {
    const form = new FormData();
    form.append('name', params.name);
    form.append('title', params.title);
    form.append('bio', params.bio);
    form.append('consentConfirmed', 'true');
    form.append('brandSlug', params.brandSlug);
    form.append('audio', params.audio);
    const res = await fetch('/api/podcast/guests', { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { guest: import('@/types').PodcastGuest };
  },

  deletePodcastGuest: (id: string) =>
    request<{ ok: boolean }>(`/api/podcast/guests/${id}`, { method: 'DELETE' }),

  createInterviewEpisode: (guestId: string, brandSlug: string) =>
    request<{ episodeId: string; title: string; topicCount: number; lineCount: number; totalChars: number }>(
      '/api/podcast/interview',
      { method: 'POST', body: JSON.stringify({ guestId, brandSlug }) },
    ),

  podcastTheme: () => request<{ url: string | null }>('/api/podcast/theme'),

  uploadPodcastTheme: async (file: File) => {
    const res = await fetch('/api/podcast/theme', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': file.type || 'audio/mpeg' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { url: string };
  },

  deletePodcastTheme: () => request<{ ok: boolean }>('/api/podcast/theme', { method: 'DELETE' }),

  // -- 短影音(Podcast 切杯 / 長影片精華) ------------------------------------
  createPodcastClips: (episodeId: string, consentScribe: boolean) =>
    request<{ job: import('@/types').VideoJob }>(`/api/podcast/${episodeId}/clips`, {
      method: 'POST',
      body: JSON.stringify({ consentScribe }),
    }),

  videoJobs: (params?: { brand?: string; episodeId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.brand) qs.set('brand', params.brand);
    if (params?.episodeId) qs.set('episodeId', params.episodeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ jobs: import('@/types').VideoJob[] }>(`/api/video-jobs${suffix}`);
  },

  videoJob: (id: string) =>
    request<{
      job: import('@/types').VideoJob;
      urls: { previewUrl: string | null; finalUrl: string | null; sourceMediaUrl: string | null };
    }>(`/api/video-jobs/${id}`),

  approveVideoStrategy: (id: string, body: {
    candidateId: string; title?: string; cta?: string; subtitleStyle?: 'large' | 'standard';
  }) =>
    request<{ job: import('@/types').VideoJob }>(`/api/video-jobs/${id}/approve-strategy`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  approveVideoPreview: (id: string) =>
    request<{ job: import('@/types').VideoJob }>(`/api/video-jobs/${id}/approve-preview`, { method: 'POST' }),

  adjustVideoJob: (id: string, body: {
    action: 'retitle' | 'cta' | 'subtitle_large' | 'subtitle_standard' | 'pick_candidate';
    value?: string;
  }) =>
    request<{ job: import('@/types').VideoJob }>(`/api/video-jobs/${id}/adjust`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  rejectVideoJob: (id: string, reason?: string) =>
    request<{ job: import('@/types').VideoJob }>(`/api/video-jobs/${id}`, {
      method: 'POST',
      body: JSON.stringify({ action: 'reject', reason }),
    }),

  uploadVideoRender: async (id: string, kind: 'preview' | 'final', file: File) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', file);
    const res = await fetch(`/api/video-jobs/${id}/render-result`, {
      method: 'POST', credentials: 'include', body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { job: import('@/types').VideoJob };
  },

  promoteVideoJob: (id: string, platform: 'instagram' | 'threads' | 'facebook') =>
    request<{ contentId: string; job: import('@/types').VideoJob }>(`/api/video-jobs/${id}/promote`, {
      method: 'POST',
      body: JSON.stringify({ platform }),
    }),

  brandShorts: (slug: string) =>
    request<{ jobs: import('@/types').VideoJob[] }>(`/api/brands/${slug}/shorts`),

  createBrandShortScripts: (slug: string, body: { text: string; title?: string; replace?: boolean }) =>
    request<{
      jobs: import('@/types').VideoJob[];
      titles: string[];
      created: number;
      updated: number;
    }>(`/api/brands/${slug}/shorts/scripts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  uploadBrandShort: async (slug: string, params: { file: File; consentScribe: boolean }) => {
    const form = new FormData();
    form.append('file', params.file);
    form.append('consentScribe', params.consentScribe ? 'true' : 'false');
    const res = await fetch(`/api/brands/${slug}/shorts`, {
      method: 'POST', credentials: 'include', body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { job: import('@/types').VideoJob };
  },

  networkContacts: (slug: string, params?: { search?: string; source?: string; status?: string; specialty?: string }) => {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.source) q.set('source', params.source);
    if (params?.status) q.set('status', params.status);
    if (params?.specialty) q.set('specialty', params.specialty);
    const qs = q.toString();
    return request<{
      contacts: import('@/types').NetworkContact[];
      stats: import('@/types').NetworkStats;
    }>(`/api/brands/${slug}/network/contacts${qs ? `?${qs}` : ''}`);
  },

  createNetworkContact: (slug: string, body: Partial<import('@/types').NetworkContact>) =>
    request<{ contact: import('@/types').NetworkContact; created: boolean }>(`/api/brands/${slug}/network/contacts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateNetworkContact: (slug: string, id: string, body: Partial<import('@/types').NetworkContact>) =>
    request<{ contact: import('@/types').NetworkContact }>(`/api/brands/${slug}/network/contacts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteNetworkContact: (slug: string, id: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/network/contacts/${id}`, { method: 'DELETE' }),

  importNetworkEvents: (slug: string) =>
    request<{ created: number; updated: number; skipped: number }>(`/api/brands/${slug}/network/import-events`, {
      method: 'POST',
    }),

  importNetworkCsv: async (slug: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/brands/${slug}/network/import-csv`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as { created: number; updated: number; skipped: number; total: number };
  },

  ocrNetworkCard: async (slug: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`/api/brands/${slug}/network/ocr`, { method: 'POST', credentials: 'include', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? res.statusText);
    return data as {
      skipped: boolean;
      reason?: string;
      created?: boolean;
      contact?: import('@/types').NetworkContact;
    };
  },

  matchNetworkVendors: (slug: string, text: string) =>
    request<{
      ask: { isVendorAsk: boolean; category: string | null; region: string | null; summary: string | null; aliases?: string[] };
      matches: { contact: import('@/types').NetworkContact; score: number; reasons: string[] }[];
      reply: string;
    }>(`/api/brands/${slug}/network/match`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  networkStatus: (slug: string) =>
    request<{
      line: {
        configured: boolean;
        brandSlug: string;
        webhookPath: string;
        webhookUrl: string;
        botId: string;
        appliesToThisBrand: boolean;
      };
    }>(`/api/brands/${slug}/network/status`),

  brandPlaces: (slug: string) =>
    request<{
      places: import('@/types').BrandPlace[];
      disclaimer: string;
      fallback?: boolean;
    }>(`/api/brands/${slug}/places`),

  createBrandPlace: (slug: string, body: {
    kind?: import('@/types').BrandPlaceKind;
    name: string;
    address?: string;
    lat?: number;
    lng?: number;
    note?: string;
  }) =>
    request<{ place: import('@/types').BrandPlace }>(`/api/brands/${slug}/places`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  office: () => request<import('@/pages/office/types').OfficeSnapshot>('/api/office'),

  setOfficePublish: (autoPublish: boolean) =>
    request<{ ok: boolean; autoPublish: boolean }>('/api/office', {
      method: 'POST',
      body: JSON.stringify({ autoPublish }),
    }),

  addOfficeSuggestion: (agentId: string, suggestion: string) =>
    request<{ ok: boolean }>('/api/office', {
      method: 'POST',
      body: JSON.stringify({ agentId, suggestion }),
    }),
};

// -- 活動報名(公開端,無需登入) ----------------------------------------------
export const publicApi = {
  officeLive: () => request<import('@/pages/office/types').OfficeSnapshot>('/api/office/live'),

  event: (slug: string) =>
    request<{
      event: Pick<import('@/types').EventRecord, 'id' | 'slug' | 'title' | 'description' | 'location' | 'eventDate' | 'status' | 'formFields' | 'priceLabel' | 'lineAddFriendUrl' | 'edmImages'>;
      brand: { name: string; slug: string; logoUrl?: string | null; primaryColor?: string | null; tagline?: string | null } | null;
      sessions: import('@/types').EventSession[];
      referrers: import('@/types').EventReferrer[];
    }>(`/api/public/events/${encodeURIComponent(slug)}`),

  register: (slug: string, body: {
    name: string; phone: string; email?: string; lineId?: string;
    sessionId?: string; referrerId?: string; referrerName?: string;
    customAnswers?: Record<string, unknown>;
  }) =>
    request<{ registration: import('@/types').EventRegistration }>(`/api/public/events/${encodeURIComponent(slug)}/register`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  arrive: (slug: string, body: { phone: string; registrationId: string }) =>
    request<{ alreadyCheckedIn: boolean; registration: import('@/types').EventRegistration }>(
      `/api/public/events/${encodeURIComponent(slug)}/arrive`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  lookupByPhone: (slug: string, phone: string) =>
    request<{ registrations: import('@/types').EventRegistration[] }>(`/api/public/events/${encodeURIComponent(slug)}/lookup`, {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),

  ticket: (qrToken: string) =>
    request<{ ticket: import('@/types').EventRegistration & {
      eventSlug: string; eventTitle: string; eventLocation?: string; eventDate?: string;
      lineAddFriendUrl?: string; sessionLabel?: string;
    } }>(`/api/public/tickets/${qrToken}`),
};

// -- 工作人員報到(無需登入,以 staffToken 授權) --------------------------------
export const checkinApi = {
  verify: (staffToken: string) =>
    request<{
      eventId: string; eventSlug: string; title: string; location?: string; eventDate?: string; status: string;
      registeredCount: number; checkedInCount: number;
    }>(
      '/api/checkin/verify',
      { method: 'POST', body: JSON.stringify({ staffToken }) },
    ),

  scan: (staffToken: string, qrToken: string) =>
    request<{ ok: boolean; alreadyCheckedIn: boolean; registration: import('@/types').EventRegistration }>(
      '/api/checkin/scan',
      { method: 'POST', body: JSON.stringify({ staffToken, qrToken }) },
    ),

  confirm: (staffToken: string, registrationId: string) =>
    request<{ ok: boolean; alreadyCheckedIn: boolean; registration: import('@/types').EventRegistration }>(
      '/api/checkin/scan',
      { method: 'POST', body: JSON.stringify({ staffToken, registrationId }) },
    ),

  lookup: (staffToken: string, query: string) =>
    request<{ matches: Array<Pick<import('@/types').EventRegistration, 'id' | 'name' | 'phone' | 'checkedInAt' | 'status' | 'sessionLabel'>> }>(
      '/api/checkin/lookup',
      { method: 'POST', body: JSON.stringify({ staffToken, query }) },
    ),
};

// -- 遊戲排行榜後台(僅集團管理者) ---------------------------------------------
export type GameMap = 's' | 'm' | 'l' | 't';

export const GAME_MAP_LABELS: Record<GameMap, string> = { s: '小地圖', m: '中地圖', l: '大地圖', t: '台灣地圖' };

export interface GameSeason {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  prize: string;
  topN: number;
  isActive: boolean;
  prizeMap: GameMap;
}

export interface GameSeasonInput {
  name: string;
  startsAt: string;
  endsAt: string;
  prize: string;
  topN: number;
  isActive: boolean;
  prizeMap: GameMap;
}

export interface GameBoardEntry {
  rank: number;
  playerId: string;
  nickname: string;
  phone: string;
  score: number;
  plays: number;
  achievedAt: string;
  isBlocked: boolean;
  isWinner: boolean;
  winnerNote: string;
}

export const gameAdminApi = {
  seasons: () => request<{ seasons: GameSeason[] }>('/api/admin/game/seasons'),
  createSeason: (body: GameSeasonInput) =>
    request<{ ok: boolean; id: string }>('/api/admin/game/seasons', { method: 'POST', body: JSON.stringify(body) }),
  updateSeason: (id: string, body: GameSeasonInput) =>
    request<{ ok: boolean }>(`/api/admin/game/seasons/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteSeason: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/game/seasons/${id}`, { method: 'DELETE' }),
  leaderboard: (seasonId: string | 'all', map?: GameMap) =>
    request<{ season: GameSeason | null; map: GameMap; entries: GameBoardEntry[] }>(
      `/api/admin/game/seasons/${seasonId}/leaderboard${map ? `?map=${map}` : ''}`,
    ),
  setWinner: (seasonId: string, playerId: string, isWinner: boolean, note = '') =>
    request<{ ok: boolean }>(`/api/admin/game/seasons/${seasonId}/winners`, {
      method: 'POST', body: JSON.stringify({ playerId, isWinner, note }),
    }),
  setBlocked: (playerId: string, isBlocked: boolean) =>
    request<{ ok: boolean }>(`/api/admin/game/players/${playerId}`, {
      method: 'PATCH', body: JSON.stringify({ isBlocked }),
    }),
  wishes: () => request<{ wishes: GameWish[] }>('/api/game/wishes'),
  setWishStatus: (id: string, status: 'visible' | 'hidden') =>
    request<{ ok: boolean }>(`/api/game/wishes/${id}`, {
      method: 'PATCH', body: JSON.stringify({ status }),
    }),
};

export interface GameWish {
  id: string;
  nickname: string;
  body: string;
  kind: 'feature' | 'bug' | 'cheer';
  status: 'visible' | 'hidden';
  supports: number;
  createdAt: string;
}

export interface PostingInquiry {
  id: string;
  name: string;
  phone: string;
  lineId: string | null;
  trade: string;
  message: string | null;
  status: 'new' | 'contacted';
  staffNote: string | null;
  createdAt: string;
  contactedAt: string | null;
}

export const inquiriesApi = {
  list: () => request<{ inquiries: PostingInquiry[] }>('/api/inquiries'),
  update: (id: string, body: { status?: 'new' | 'contacted'; staffNote?: string }) =>
    request<{ ok: boolean }>(`/api/inquiries/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
};

export type CrewLeadStatus = 'new' | 'handed' | 'closed';

export interface CrewLead {
  id: string;
  crewSlug: string;
  intent: 'customer' | 'partner';
  name: string;
  phone: string;
  lineId: string | null;
  need: string;
  place: string | null;
  message: string | null;
  status: CrewLeadStatus;
  staffNote: string | null;
  createdAt: string;
  handedAt: string | null;
}

export const crewLeadsApi = {
  list: () => request<{ leads: CrewLead[] }>('/api/crew-leads'),
  update: (id: string, body: { status?: CrewLeadStatus; staffNote?: string }) =>
    request<{ ok: boolean }>(`/api/crew-leads/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
};

export type CrewVideoFocus = 'intro' | 'before_after' | 'process' | 'unsure';
export type CrewVideoStatus = 'new' | 'scheduled' | 'filmed' | 'closed';

export interface CrewVideoRequest {
  id: string;
  crewName: string;
  name: string;
  phone: string;
  lineId: string | null;
  trade: string;
  area: string | null;
  focus: CrewVideoFocus;
  message: string | null;
  portraitConsent: boolean;
  consentedAt: string | null;
  allianceIntent: boolean;
  status: CrewVideoStatus;
  staffNote: string | null;
  createdAt: string;
  contactedAt: string | null;
  filmedAt: string | null;
}

export const crewVideoRequestsApi = {
  list: () => request<{ requests: CrewVideoRequest[] }>('/api/crew-video-requests'),
  update: (id: string, body: { status?: CrewVideoStatus; staffNote?: string }) =>
    request<{ ok: boolean }>(`/api/crew-video-requests/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
};

// ============================================================================
// 品牌問答
// ============================================================================

export interface InterviewService { name: string; description?: string; price?: string }
export interface InterviewAudience { name: string; painPoints?: string[]; lane?: 'b2b' | 'b2c' }

export interface BrandProfile {
  name?: string;
  tagline?: string;
  industry?: string;
  story?: string;
  services?: InterviewService[];
  priceRange?: string;
  serviceArea?: string;
  businessHours?: string;
  contact?: string;
  audiences?: InterviewAudience[];
  personality?: string;
  bannedTopics?: string[];
  facts?: string[];
  colors?: string[];
  logoUrl?: string;
  websiteUrl?: string;
  contentPillars?: { title: string; weight?: number }[];
  hashtags?: string[];
}

export type InterviewMode = 'create' | 'backfill' | 'tune';

export interface InterviewMessage { role: 'assistant' | 'user'; content: string; imageUrl?: string; at: string }

export interface BrandInterview {
  id: string;
  mode: InterviewMode;
  status: 'active' | 'committed' | 'abandoned';
  messages: InterviewMessage[];
  collected: BrandProfile;
  quickReplies: string[];
  progress: number;
  missing: string[];
  ready: boolean;
}

export interface InterviewField { key: keyof BrandProfile; label: string; required: boolean }

const INTERVIEW_TIMEOUT_MS = 70_000;

export const interviewApi = {
  load: (slug: string) => request<{
    fields: InterviewField[];
    interview: BrandInterview | null;
    existing: BrandProfile;
    existingProgress: number;
    existingMissing: string[];
  }>(`/api/brands/${slug}/interview`),
  start: (slug: string, mode: InterviewMode) =>
    request<{ interview: BrandInterview }>(`/api/brands/${slug}/interview`, {
      method: 'POST', body: JSON.stringify({ action: 'start', mode }), timeoutMs: INTERVIEW_TIMEOUT_MS,
    }),
  reply: (slug: string, interviewId: string, message: string, imageDataUrl?: string) =>
    request<{ interview: BrandInterview }>(`/api/brands/${slug}/interview`, {
      method: 'POST', body: JSON.stringify({ action: 'reply', interviewId, message, imageDataUrl }), timeoutMs: INTERVIEW_TIMEOUT_MS,
    }),
  commit: (slug: string, interviewId: string, profile?: BrandProfile) =>
    request<{ ok: boolean; versionNumber: number; imagePromptsUpdated: boolean; faqDocumentId: string | null }>(
      `/api/brands/${slug}/interview`,
      { method: 'POST', body: JSON.stringify({ action: 'commit', interviewId, profile }), timeoutMs: 120_000 },
    ),
  abandon: (slug: string, interviewId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/interview`, {
      method: 'POST', body: JSON.stringify({ action: 'abandon', interviewId }),
    }),
};

// ============================================================================
// 品牌設定中心、外部 Agent（Grokbot）、主控台
// ============================================================================

export type AutomationMode = 'off' | 'draft_only' | 'auto';

export interface Organization { id: string; slug: string; name: string; defaultCta: string | null }

export interface ChecklistItem { id: string; label: string; done: boolean; required: boolean; hint: string; link: string }

export type ConnectionState = 'connected' | 'not_set' | 'unchecked' | 'key_invalid' | 'no_channel' | 'needs_reconnect';

export interface PublishConnection {
  channel: 'go' | 'buffer';
  state: ConnectionState;
  ready: boolean;
  /** 最近一次檢查留下的錯誤 */
  lastError: string | null;
  summary: string;
  lastCheckedAt: string | null;
  accounts: Array<{
    id: string;
    platform: 'facebook' | 'instagram' | 'threads';
    name: string | null;
    state: ConnectionState;
    lastCheckedAt: string | null;
  }>;
}

export interface BrandSettings {
  automationMode: AutomationMode;
  organizationId: string | null;
  interviewCompletedAt: string | null;
  organizations: Organization[];
  checklist: ChecklistItem[];
  connection: PublishConnection;
  /** Buffer 的連線狀態。品牌目前用 Buffer 時，和 connection 是同一份。 */
  bufferConnection: PublishConnection;
  channelHistory: Array<{ id: string; at: string; by: string | null; from: string | null; to: string | null }>;
  organizationName?: string | null;
  aiPaused?: boolean;
  note?: string | null;
}

/** 目前由誰製作。設定只在組織，品牌沒有自己的 */
export interface ProductionInfo {
  organizationId: string | null;
  organizationName: string | null;
  status: 'legacy' | 'switching' | 'active' | null;
  mode: 'go' | 'external' | null;
  post: { name: string | null; problem: string | null };
  video: { name: string | null; problem: string | null };
  stopped: string | null;
}

export interface AgentBrandSummary {
  id: string;
  slug: string;
  name: string;
  primaryColor: string | null;
  automationMode: AutomationMode;
  interviewDone: boolean;
  inboxOpen: number;
  inboxHigh: number;
  tasksActive: number;
  tasksReview: number;
  pendingReview: number;
  published7d: number;
  failed7d: number;
  ai: {
    organizationId: string | null; organizationName: string | null; status: string | null; mode: string | null;
    producer: string | null; videoProducer: string | null; stopped: string | null;
  };
}

export interface AgentEvent {
  id: string;
  brandSlug?: string;
  brandName?: string;
  agent?: string;
  type: string;
  step?: string | null;
  status: string | null;
  message: string | null;
  assetUrl: string | null;
  taskId?: string | null;
  createdAt: string;
}

export interface InboxItem {
  id: string;
  brandId: string;
  brandSlug: string;
  brandName: string;
  agent: string | null;
  channel: string;
  author: string | null;
  body: string;
  riskLevel: 'low' | 'medium' | 'high';
  riskReason: string | null;
  status: string;
  draftReply: string | null;
  finalReply: string | null;
  ticketId: string | null;
  createdAt: string;
}

export interface AgentTask {
  id: string;
  brandId: string;
  brandSlug: string;
  brandName: string;
  agent: string;
  assigneeName?: string | null;
  kind: string;
  title: string | null;
  instruction: string;
  status: string;
  step: string | null;
  contentId: string | null;
  createdAt: string;
  updatedAt: string;
  events: AgentEvent[];
}

export const brandSettingsApi = {
  organizations: () => request<{ organizations: Organization[] }>('/api/organizations'),
  get: (slug: string) => request<BrandSettings>(`/api/brands/${slug}/settings`),
  update: (slug: string, body: { automationMode?: AutomationMode; organizationId?: string | null }) =>
    request<BrandSettings>(`/api/brands/${slug}/settings`, { method: 'PATCH', body: JSON.stringify(body) }),
  botNotices: (slug: string) =>
    request<{ notices: unknown[]; missedPlan: unknown[] }>(`/api/brands/${slug}/bot-notices`),
  resendBotNotice: (slug: string, noticeId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/bot-notices`, {
      method: 'POST', body: JSON.stringify({ noticeId }),
    }),
  resendPlanNotice: (slug: string, planItemId: string) =>
    request<{ ok: boolean }>(`/api/brands/${slug}/bot-notices`, {
      method: 'POST', body: JSON.stringify({ planItemId }),
    }),
};

export interface BufferChannel {
  platform: 'facebook' | 'instagram' | 'threads';
  channelId: string;
  name: string;
  service: string;
  type: string;
}

export interface BufferSettings {
  keySet: boolean;
  keyStatus: string;
  organizationId: string | null;
  channels: BufferChannel[];
  lastCheckedAt: string | null;
  lastError: string | null;
  publishChannel: 'go' | 'buffer';
}

export interface PublishChannelSwitchPreview {
  publishChannel: 'go' | 'buffer';
  unpublished: Array<{ id: string; platform: SocialPlatform; title: string; scheduledAt: string }>;
  publishingNow: number;
  goAccounts: PublishConnection['accounts'];
  blockers: string[];
}

const bufferPost = <T>(slug: string, body: Record<string, unknown>) =>
  request<T>(`/api/brands/${slug}/buffer`, { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 });

export const bufferApi = {
  get: (slug: string) => request<{ settings: BufferSettings; queue: unknown[]; switchPreview: PublishChannelSwitchPreview }>(`/api/brands/${slug}/buffer`, { timeoutMs: 60_000 }),
  saveKey: (slug: string, apiKey: string) => bufferPost<{ settings: BufferSettings }>(slug, { action: 'save_key', apiKey }),
  listChannels: (slug: string) => bufferPost<{ channels: BufferChannel[] }>(slug, { action: 'list_channels' }),
  bindChannels: (slug: string, channelIds: string[]) => bufferPost<{ settings: BufferSettings }>(slug, { action: 'bind_channels', channelIds }),
  refresh: (slug: string) => bufferPost<{ settings: BufferSettings }>(slug, { action: 'refresh' }),
  clearKey: (slug: string) => bufferPost<{ settings: BufferSettings }>(slug, { action: 'clear_key' }),
  switchChannel: (slug: string, publishChannel: 'go' | 'buffer', reschedule: boolean) =>
    bufferPost<{ settings: BufferSettings; moved: number; switchPreview: PublishChannelSwitchPreview }>(slug, { action: 'switch_channel', publishChannel, reschedule }),
};

export const agentsApi = {
  overview: () => request<{ brands: AgentBrandSummary[]; events: AgentEvent[] }>('/api/agents/overview'),
  inbox: (status: 'pending' | 'all' = 'pending') => request<{ items: InboxItem[] }>(`/api/agents/inbox?status=${status}`),
  inboxAction: (id: string, action: 'approve' | 'takeover' | 'resolve' | 'save_knowledge', reply?: string) =>
    request<{ ok: boolean; message: string }>('/api/agents/inbox', { method: 'POST', body: JSON.stringify({ id, action, reply }) }),
  tasks: () => request<{ tasks: AgentTask[] }>('/api/agents/tasks'),
  createTasks: (body: { brandIds: string[]; kind?: string; title?: string; instruction: string }) =>
    request<{ created: number; skipped: string[]; byGo?: number }>('/api/agents/tasks', { method: 'POST', body: JSON.stringify({ action: 'create', ...body }) }),
  taskAction: (taskId: string, action: 'cancel' | 'done' | 'retry') =>
    request<{ ok: boolean }>('/api/agents/tasks', { method: 'POST', body: JSON.stringify({ action, taskId }) }),
};

export interface MediaPostOption {
  id: string;
  title: string | null;
  platform: string;
  status: string;
  scheduledAt: string | null;
}

export const mediaApi = {
  load: (slug: string) =>
    request<{ tasks: AgentTask[]; production: ProductionInfo; posts: MediaPostOption[] }>(`/api/brands/${slug}/media`),
  create: (slug: string, body: { kind: 'card' | 'video'; instruction: string; contentId: string | null; count: number }) =>
    request<{ created: number; byGo?: number; skipped?: string[] }>(`/api/brands/${slug}/media`, { method: 'POST', body: JSON.stringify({ action: 'create', ...body }) }),
  action: (slug: string, taskId: string, action: 'done' | 'retry' | 'cancel') =>
    request<{ ok: boolean }>(`/api/brands/${slug}/media`, { method: 'POST', body: JSON.stringify({ action, taskId }) }),
};

// ============================================================================
// 官網工作台（Website Studio）
// ============================================================================

export type ExternalLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface SiteTheme { primary?: string; accent?: string; background?: string; text?: string; font?: string; logoUrl?: string }

export interface WebsiteSite {
  id: string;
  brandId: string;
  name: string;
  kind: 'studio' | 'external';
  externalLevel: ExternalLevel | null;
  externalUrl: string | null;
  template: string;
  theme: SiteTheme;
  status: 'draft' | 'published' | 'archived';
  publishedVersionId: string | null;
  updatedAt: string;
}

export interface WebsiteSection { id?: string; type: string; props: Record<string, unknown>; hidden: boolean }

export interface WebsitePage {
  id: string;
  path: string;
  title: string;
  seoTitle: string | null;
  seoDescription: string | null;
  sortOrder: number;
  sections: WebsiteSection[];
}

export interface WebsiteDomain {
  id: string;
  hostname: string;
  isPrimary: boolean;
  verifyStatus: string;
  sslStatus: string;
  dnsRecords: { type: string; name: string; value: string }[];
  lastError: string | null;
  lastSyncedAt: string | null;
}

export interface WebsitePost {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  bodyMarkdown: string;
  seoTitle: string | null;
  seoDescription: string | null;
  coverUrl: string | null;
  contentId: string | null;
  status: string;
  publishedAt: string | null;
}

export interface SeoCheck { id: string; label: string; ok: boolean; detail: string; level: 'error' | 'warn' | 'info' }

export type LayoutId = 'crew' | 'info' | 'trade' | 'pro';
export interface WebsiteLayout { id: LayoutId; label: string; fit: string; hero: 'cover' | 'split'; sections: string[] }
export interface WebsiteImage { id: string; name: string; url: string; ai: boolean }

export interface WebsiteWorkbench {
  studio: WebsiteSite | null;
  external: WebsiteSite | null;
  pages: WebsitePage[];
  domains: WebsiteDomain[];
  posts: WebsitePost[];
  versions: { id: string; versionNumber: number; note: string | null; publishedAt: string; publishedBy: string | null }[];
  previewUrl: string;
  publicUrl: string;
  cnameTarget: string | null;
  cloudflareReady: boolean;
  sectionTypes: { type: string; label: string }[];
  externalLevels: Record<ExternalLevel, { label: string; detail: string }>;
  previewData: RenderData | null;
  layouts: WebsiteLayout[];
  /** 還沒產站時才有：依品牌資料建議的版面 */
  recommendedLayout: LayoutId | null;
  published?: number;
}

const websitePost = <T = WebsiteWorkbench>(slug: string, body: Record<string, unknown>, timeoutMs = 60_000) =>
  request<T>(`/api/brands/${slug}/website`, { method: 'POST', body: JSON.stringify(body), timeoutMs, timeoutMessage: '等太久了，請再試一次' });

export const websiteApi = {
  load: (slug: string) => request<WebsiteWorkbench>(`/api/brands/${slug}/website`),
  createStudio: (slug: string, layout: LayoutId) => websitePost(slug, { action: 'create_studio', layout }),
  /** 換版面後的首頁區塊。只計算，不存檔 */
  layoutDraft: (slug: string, websiteId: string, from: string, layout: LayoutId, sections: WebsiteSection[]) =>
    websitePost<{ sections: WebsiteSection[] }>(slug, { action: 'layout_draft', websiteId, from, layout, sections }),
  saveDraft: (slug: string, websiteId: string, site: { name: string; theme: SiteTheme; template: string }, pages: WebsitePage[]) =>
    websitePost(slug, { action: 'save_draft', websiteId, site, pages }),
  images: (slug: string, websiteId: string) => websitePost<{ items: WebsiteImage[] }>(slug, { action: 'list_images', websiteId }),
  generateImage: (slug: string, websiteId: string, input: { template: string; section: string; subject: string; hint: string }) =>
    websitePost<{ item: WebsiteImage }>(slug, { action: 'generate_image', websiteId, ...input }, 95_000),
  setExternal: (slug: string, url: string, level: ExternalLevel) => websitePost(slug, { action: 'set_external', url, level }),
  deletePage: (slug: string, websiteId: string, pageId: string) => websitePost(slug, { action: 'delete_page', websiteId, pageId }),
  publish: (slug: string, websiteId: string, note?: string) => websitePost(slug, { action: 'publish', websiteId, note }),
  restoreVersion: (slug: string, websiteId: string, versionId: string) => websitePost(slug, { action: 'restore_version', websiteId, versionId }),
  addDomain: (slug: string, websiteId: string, hostname: string) => websitePost(slug, { action: 'add_domain', websiteId, hostname }),
  syncDomain: (slug: string, websiteId: string, domainId: string) => websitePost(slug, { action: 'sync_domain', websiteId, domainId }),
  removeDomain: (slug: string, websiteId: string, domainId: string) => websitePost(slug, { action: 'remove_domain', websiteId, domainId }),
  primaryDomain: (slug: string, websiteId: string, domainId: string) => websitePost(slug, { action: 'primary_domain', websiteId, domainId }),
  savePost: (slug: string, websiteId: string, post: Partial<WebsitePost> & { title: string; bodyMarkdown: string }) =>
    websitePost(slug, { action: 'save_post', websiteId, post }),
  deletePost: (slug: string, websiteId: string, postId: string) => websitePost(slug, { action: 'delete_post', websiteId, postId }),
  seoCheck: (slug: string, websiteId: string) => websitePost<{ checks: SeoCheck[] }>(slug, { action: 'seo_check', websiteId }),
  seoCheckExternal: (slug: string, url: string) => websitePost<{ checks: SeoCheck[] }>(slug, { action: 'seo_check_external', url }),
};

export interface PlanFields {
  title?: string;
  at?: string;
  platforms?: string[];
  format?: string;
  note?: string;
  /** 看過撞期或重複的提醒，還是要放 */
  force?: boolean;
}

export interface PostMediaItem { id: string; name: string; kind: 'image' | 'video'; url: string }

const planPost = <T>(slug: string, body: Record<string, unknown>, timeoutMs?: number) => (
  request<T>(`/api/brands/${slug}/plan`, { method: 'POST', body: JSON.stringify(body), timeoutMs })
);

/** 品牌行程：建議、採用、用現有素材做一篇。做出來的內容最多到待審。 */
export const planApi = {
  generate: (slug: string, weekStart: string) => (
    planPost<{ weekKey: string; created: number; summary: string }>(slug, { action: 'generate', weekStart }, 150_000)
  ),
  fill: (slug: string, weekStart: string) => (
    planPost<{ weekKey: string; created: number; summary: string }>(slug, { action: 'fill', weekStart }, 150_000)
  ),
  saveLimits: (slug: string, limits: { weeklyPlanCount: number; dailyPostCap: number; replyDailyLimit: number }) => (
    planPost(slug, { action: 'save_limits', ...limits })
  ),
  create: (slug: string, fields: PlanFields) => planPost<{ id: string }>(slug, { action: 'create', ...fields }),
  update: (slug: string, id: string, fields: PlanFields) => planPost<{ id: string }>(slug, { action: 'update', id, ...fields }),
  remove: (slug: string, id: string) => planPost(slug, { action: 'remove', id }),
  takeBack: (slug: string, id: string) => planPost(slug, { action: 'take_back', id }),
  /** mode 只有還沒轉換的組織要帶；已轉換的由組織設定決定 */
  adopt: (slug: string, mode: import('@/types').PlanMode | null, which: { ids: string[] } | { from: string; to: string }) => (
    planPost<{ adopted: string[]; skipped: Array<{ id: string; title: string; reason: string }>; assigneeName: string | null }>(slug, { action: 'adopt', ...(mode ? { mode } : {}), ...which })
  ),
  /** to：go 或 AI 的 id。只有組織管理者能改派 */
  reassign: (slug: string, id: string, to: string) => planPost(slug, { action: 'reassign', id, to }),
  writeCopy: (slug: string, fields: PlanFields & { mediaNames?: string }) => (
    planPost<{ body: string; hashtags: string[] }>(slug, { action: 'write_copy', ...fields }, 90_000)
  ),
  compose: (slug: string, fields: PlanFields & { id?: string; body: string; hashtags: string[]; assetIds: string[]; videoKind?: string }) => (
    planPost<{ id: string; notes?: string[] }>(slug, { action: 'compose', ...fields }, 60_000)
  ),
  media: (slug: string) => request<{ items: PostMediaItem[] }>(`/api/brands/${slug}/post-media`),
  /** 大影片要傳比較久，不套一般的逾時 */
  uploadMedia: async (slug: string, file: File): Promise<PostMediaItem> => {
    const res = await fetch(`/api/brands/${slug}/post-media?name=${encodeURIComponent(file.name)}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': file.type }, body: file,
    });
    const data = await res.json().catch(() => ({})) as { item?: PostMediaItem; error?: string };
    if (!res.ok || !data.item) throw new ApiError(res.status, data.error ?? '上傳沒有成功，請再試一次');
    return data.item;
  },
};

/** 核准時要知道的事：現在用哪種方式發、各平台能不能發、建議排在什麼時候。 */
export interface PublishOptions {
  channel: 'go' | 'buffer';
  platforms: Record<SocialPlatform, { ready: boolean; account: string | null; reason: string | null; suggestedAt: string }>;
}

/** 審核通知送到哪裡、有沒有送到 */
export interface ReviewNotice { id: string; status: string; channel: string; to: string | null; error: string | null; at: string | null }

export interface PendingConfirmation {
  notice?: ReviewNotice | null;
  source?: 'go' | 'external' | 'existing';
  assigneeName?: string | null;
  id: string;
  kind: 'post' | 'seo_article' | 'reply';
  status: string;
  platform: string | null;
  title: string | null;
  body: string;
  media: Array<{ url: string; kind?: string }>;
  scheduledAt: string | null;
  createdAt?: string;
  expiresAt?: string;
  submittedByAgent?: string | null;
  platforms?: string[];
  hashtags?: string[];
  revision?: number;
  payload?: {
    dryRun?: boolean;
    /** 各平台不同的文案 */
    variants?: Array<{ platform: string; body: string }>;
    /** 上一次退回時寫的意見 */
    lastComment?: string | null;
  };
}

export const pendingApi = {
  list: (slug: string) => request<{ items: PendingConfirmation[]; returned?: import('@/types').PlanEntry[]; publish?: PublishOptions }>(`/api/brands/${slug}/pending`),
  decide: (slug: string, pendingId: string, decision: 'approve' | 'reject' | 'revise', extra: { comment?: string; scheduledAt?: string; revision?: number } = {}) =>
    request<{ ok: boolean; scheduledAt?: string; sendLabel?: string; sendState?: string }>(`/api/brands/${slug}/pending`, {
      method: 'POST', body: JSON.stringify({ pendingId, decision, ...extra }), timeoutMs: 60_000,
    }),
  cancel: (slug: string, jobId: string) =>
    request(`/api/brands/${slug}/pending`, { method: 'POST', body: JSON.stringify({ jobId }) }),
  createTest: (slug: string) =>
    request(`/api/brands/${slug}/pending`, {
      method: 'POST',
      body: JSON.stringify({
        create: true,
        title: '測試待確認',
        body: '這是一篇測試待確認稿。核准或不要都不會對外發文。',
        platform: 'threads',
      }),
    }),
};

export const chiefApi = {
  get: (slug: string) => request<{
    metrics: {
      published28: number | null;
      failed28: number | null;
      impressions28: number | null;
      comments28: number | null;
      pendingConfirmations: number | null;
      scheduledUpcoming: number | null;
    };
    gaps: string[];
    advice?: Array<{ title: string; detail: string; evidence: string }>;
    latest: null | {
      model: string;
      metrics: unknown;
      gaps: string[];
      advice: Array<{ title: string; detail: string; evidence: string }>;
      created_at: string;
    };
  }>(`/api/brands/${slug}/chief`),
  build: (slug: string) => request(`/api/brands/${slug}/chief`, { method: 'POST', body: '{}' }),
  org: (organizationId: string) => request<{
    organization: { id: string; slug: string; name: string };
    brands: Array<{
      brand: { id: string; slug: string; name: string };
      metrics: { published28: number | null; failed28: number | null; impressions28: number | null; comments28: number | null };
      gaps: string[];
    }>;
    gaps: string[];
    advice?: Array<{ title: string; detail: string; evidence: string }>;
    latest: null | { advice?: Array<{ title: string; detail: string; evidence: string }> };
  }>(`/api/organizations/${organizationId}/chief`),
  buildOrg: (organizationId: string) => request(`/api/organizations/${organizationId}/chief`, { method: 'POST', body: '{}' }),
  platform: () => request<{
    organizations: Array<{
      organization: { id: string; slug: string; name: string };
      brands: Array<{ metrics: { published28: number | null; impressions28: number | null; comments28: number | null } }>;
      gaps: string[];
    }>;
    gaps: string[];
    advice?: Array<{ title: string; detail: string; evidence: string }>;
    latest: null | { advice?: Array<{ title: string; detail: string; evidence: string }> };
  }>('/api/chief'),
  buildPlatform: () => request('/api/chief', { method: 'POST', body: '{}' }),
};

export const orgApi = {
  list: () => request<{ organizations: Organization[] }>('/api/organizations'),
  create: (body: { name: string; slug?: string }) =>
    request<{ organization: Organization }>('/api/organizations', { method: 'POST', body: JSON.stringify(body) }),
  members: (organizationId: string) =>
    request<{
      members: Array<{ userId: string; role: string; displayName: string; username: string | null; email: string }>;
      candidates?: Array<{ id: string; displayName: string; username: string | null }>;
    }>(
      `/api/organizations/${organizationId}/members`,
    ),
  saveMember: (organizationId: string, userId: string, role: string) =>
    request(`/api/organizations/${organizationId}/members`, { method: 'POST', body: JSON.stringify({ userId, role }) }),
  removeMember: (organizationId: string, userId: string) =>
    request(`/api/organizations/${organizationId}/members?userId=${encodeURIComponent(userId)}`, { method: 'DELETE' }),
};

export const aiModelsApi = {
  get: () => request<{
    catalog: Array<{ id: string; provider: string; label: string }>;
    imageCatalog: Array<{ id: string; provider: string; label: string }>;
    settings: Array<{ purpose: string; provider: string; model: string }>;
    defaults: Record<string, { provider: string; model: string }>;
  }>('/api/settings/ai-models'),
  save: (purpose: string, model: string) =>
    request('/api/settings/ai-models', { method: 'POST', body: JSON.stringify({ purpose, model }) }),
  reset: (purpose: string) =>
    request('/api/settings/ai-models', { method: 'POST', body: JSON.stringify({ purpose, reset: true }) }),
  test: (model: string) =>
    request<{ ok: boolean; detail: string }>('/api/settings/ai-models', { method: 'POST', body: JSON.stringify({ test: true, model }) }),
};

// ---------------------------------------------------------------- 剪好的成品

export type OutputPlatform = 'facebook' | 'instagram' | 'threads';

export interface VideoOutput {
  notice?: ReviewNotice | null;
  id: string;
  brandSlug: string;
  title: string;
  status: 'uploading' | 'pending' | 'changes' | 'declined' | 'approved';
  revision: number;
  videoUrl: string | null;
  coverUrl: string | null;
  videoSize: number;
  caption: string;
  hashtags: string[];
  crewName: string;
  crewSlug: string | null;
  editLog: string;
  via: 'web' | 'skill';
  uploader: string;
  reviewer: string | null;
  reviewedAt: string | null;
  reason: string | null;
  social: OutputPlatform[];
  platforms?: OutputPlatform[];
  scheduledAt?: string | null;
  videoKind?: string | null;
  crewPage: boolean;
  downloadPath: string | null;
  createdAt: string;
}

export interface VideoOutputInput {
  title: string;
  caption: string;
  hashtags: string;
  crewName: string;
  crewSlug: string;
  platforms?: OutputPlatform[];
  scheduledAt?: string;
  videoKind?: string;
}

export interface ShortsStyle {
  showLogo: boolean;
  seriesTitle: string;
  mainColor: string;
  accentColor: string;
  endLines: string[];
  endSub: string;
  endCta: string;
}

export type OutputAction =
  | { action: 'approve'; revision: number }
  | { action: 'changes' | 'declined'; reason: string }
  | { action: 'social'; platforms: OutputPlatform[] }
  | { action: 'crew_page'; on: boolean; crewSlug?: string }
  | { action: 'download'; on: boolean };

const outputPath = '/api/video-outputs';

export const videoOutputsApi = {
  list: (brand: string) => request<{ outputs: VideoOutput[] }>(`${outputPath}?brand=${encodeURIComponent(brand)}`),
  create: (brand: string, body: VideoOutputInput) =>
    request<{ id: string }>(outputPath, { method: 'POST', body: JSON.stringify({ brand, ...body }) }),
  edit: (id: string, body: Partial<VideoOutputInput>) =>
    request<{ output: VideoOutput }>(`${outputPath}/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  act: (id: string, body: OutputAction) =>
    request<{ output: VideoOutput }>(`${outputPath}/${id}`, { method: 'POST', body: JSON.stringify(body), timeoutMs: 90_000 }),
  remove: (id: string) => request<{ ok: boolean }>(`${outputPath}/${id}`, { method: 'DELETE' }),
  style: (brand: string) =>
    request<{ logoUrl: string | null; style: ShortsStyle }>(`${outputPath}/style?brand=${encodeURIComponent(brand)}`),
  saveStyle: (brand: string, style: ShortsStyle) =>
    request<{ style: ShortsStyle }>(`${outputPath}/style?brand=${encodeURIComponent(brand)}`, { method: 'PUT', body: JSON.stringify(style) }),
  /** 用 XHR 才看得到上傳進度 */
  putFile: (id: string, kind: 'video' | 'cover', file: File, onProgress?: (percent: number) => void) =>
    new Promise<VideoOutput>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', `${outputPath}/${id}/${kind}`);
      xhr.withCredentials = true;
      xhr.responseType = 'json';
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => {
        const data = (xhr.response ?? {}) as { output?: VideoOutput; error?: string };
        if (xhr.status < 300 && data.output) resolve(data.output);
        else reject(new ApiError(xhr.status, data.error ?? '上傳失敗，請再試一次'));
      };
      xhr.onerror = () => reject(new ApiError(0, '網路中斷，請再試一次'));
      xhr.send(file);
    }),
};

// ---------------------------------------------------------------- 組織 AI 設定

export type ProductionMode = 'go' | 'external';
export type OrgBotKind = 'produce' | 'video' | 'review' | 'patrol';
export type OrgKeyRole = 'produce' | 'review' | 'patrol';

export interface OrgBot {
  id: string; kind: OrgBotKind; name: string; hasUrl: boolean; hasAuth: boolean;
  pingAt: string | null; listAt: string | null; testAt: string | null; testOk: boolean | null; testError: string | null;
}
export interface OrgKey {
  id: string; name: string; keyPrefix: string; lastUsedAt: string | null; createdAt: string; role: OrgKeyRole; superseded: boolean; pingAt: string | null; createdBy: string | null; canReveal: boolean;
}
export interface OrgCheck { id: string; label: string; done: boolean; hint: string }
export interface OrgWork {
  kind: 'plan' | 'draft' | 'task'; id: string; brandId: string; brandSlug: string; brandName: string; title: string; video: boolean;
  stage: 'waiting' | 'working' | 'returned'; claimedAt: string | null; assigneeId: string | null; assigneeName: string | null; notified: boolean;
}
export interface OrgCutoverPreviewRow {
  entitySource: string; entityId: string; brandSlug: string; brandName: string; title: string; video: boolean; stage: string;
  fromAssigneeName: string | null; targetBotName: string | null; willHold: boolean; keepClaim: boolean;
}
export interface OrgHeldWork {
  id: string; brandSlug: string; brandName: string; title: string; video: boolean; fromName: string | null; toName: string | null; heldAt: string;
}
export interface OrgAiSettingsPatch {
  reviewChannel?: 'line' | 'review_bot'; reviewUserId?: string | null; reviewLineEnabled?: boolean; paused?: boolean; canDraft?: boolean; platforms?: string[];
  weeklySuggestions?: boolean; autoProduceWeekly?: boolean; notifyPublishSuccess?: boolean; monthlyBudgetTwd?: number | null;
  botIds?: Partial<Record<OrgBotKind, string | null>>; targetMode?: ProductionMode | null;
}
interface OrgAiHead {
  organization: { id: string; slug: string; name: string }; status: 'legacy' | 'switching' | 'active'; mode: ProductionMode;
}
export interface OrgAiSummary extends OrgAiHead {
  canManage: false; reviewChannel: 'line' | 'review_bot'; paused: boolean; makers: { post: string | null; video: string | null };
}
export interface OrgAiView extends OrgAiHead {
  canManage: true; targetMode: ProductionMode | null; switchedAt: string | null; me: string;
  settings: Required<Omit<OrgAiSettingsPatch, 'targetMode' | 'botIds'>> & { botIds: Record<OrgBotKind, string | null> };
  bots: OrgBot[];
  reviewers: Array<{ id: string; name: string; member: boolean; bound: boolean }>;
  reviewTest: { userId?: string; ok?: boolean; error?: string | null; at?: string } | null;
  line: { configured: boolean; sentThisMonth: number; quota: { limit: number | null; used: number; remaining: number | null; warn: boolean } | null };
  keys: OrgKey[];
  usage: { month: string; usedTwd: number; reservedTwd: number; limitTwd: number | null; brands: Array<{ brandId: string; name: string; twd: number }> };
  brands: Array<{ id: string; slug: string; name: string; aiPaused: boolean; patrolEnabled: boolean; knowledgeReady: boolean; publishReady: boolean; publishChannel: string | null; publishSummary: string }>;
  work: OrgWork[];
  switching: {
    target: ProductionMode; checks: OrgCheck[]; oldBrandKeys: number;
    before: Array<{ id: string; slug: string; name: string; aiPaused: boolean; patrolEnabled: boolean; before: { produce: string | null; video: string | null; review: string | null; patrol: string | null } }>;
    personalKeys: Array<{ id: string; name: string; keyPrefix: string; owner: string; mine: boolean; lastAt: string }>;
    cutoverDigest: string | null; cutoverPreview: OrgCutoverPreviewRow[];
  } | null;
  heldWork: OrgHeldWork[]; pendingReviewCount: number;
  personalKeys: Array<{ id: string; name: string; keyPrefix: string; owner: string; mine: boolean; lastAt: string }>;
  todo: OrgCheck[];
  note?: string | null; token?: string; tokenRole?: OrgKeyRole;
}

export const orgAiApi = {
  get: (organizationId: string) => request<OrgAiView | OrgAiSummary>(`/api/organizations/${organizationId}/ai-settings`),
  act: (organizationId: string, body: {
    action: 'save' | 'save_bot' | 'test_bot' | 'test_line' | 'create_key' | 'reveal_key' | 'revoke_key' | 'start_switch' | 'cancel_switch' | 'complete_switch' | 'reassign' | 'release_holds';
    settings?: OrgAiSettingsPatch;
    bot?: { kind: OrgBotKind; id?: string | null; name?: string; webhookUrl?: string; webhookAuth?: string };
    key?: { role?: OrgKeyRole; replace?: boolean; id?: string };
    target?: ProductionMode; unfinished?: 'keep' | 'reassign'; cutoverDigest?: string | null;
    work?: { kind: OrgWork['kind']; id: string; to: string };
    holdIds?: string[];
  }) => request<OrgAiView>(`/api/organizations/${organizationId}/ai-settings`, { method: 'POST', body: JSON.stringify(body), timeoutMs: 60_000 }),
};

export interface BrandAiView {
  organization: { id: string; name: string } | null;
  canManageOrg: boolean;
  canManage: boolean;
  production: ProductionInfo;
  review: { channel: 'line' | 'review_bot'; name: string | null; ready: boolean } | null;
  connection: { connected: boolean; lastAt: string | null; noticeOk: boolean | null } | null;
  paused: { brand: boolean; organization: boolean; reason: string | null };
  patrolEnabled: boolean; patrolName: string | null;
  missing: string[];
  line: { configured: boolean; me: { id: string; bound: boolean; displayName: string | null; addFriendUrl: string } };
  subscribers: Array<{
    id: string; userId: string; name: string; status: 'pending' | 'active' | 'paused'; statusReason: string | null; bound: boolean;
    notifyReview: boolean; notifyFailed: boolean; lastTestAt: string | null; lastTestOk: boolean | null; lastTestError: string | null;
  }>;
  people: Array<{ id: string; name: string; bound: boolean }>;
  note?: string;
}

export const brandAiApi = {
  get: (slug: string) => request<BrandAiView>(`/api/brands/${slug}/ai`),
  act: (slug: string, body: {
    action: 'pause' | 'add' | 'update' | 'test' | 'disable' | 'enable' | 'remove';
    paused?: boolean; userId?: string; subscriberId?: string; notifyReview?: boolean; notifyFailed?: boolean;
  }) => request<BrandAiView>(`/api/brands/${slug}/ai`, { method: 'POST', body: JSON.stringify(body) }),
};
