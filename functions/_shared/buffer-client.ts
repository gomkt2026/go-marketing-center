const BUFFER_API = 'https://api.buffer.com';
const BUFFER_UPLOAD = 'https://uploads.buffer.com';
const TUS_MAX = 100 * 1024 * 1024;

export type BufferPlatform = 'facebook' | 'instagram' | 'threads';

export interface BufferChannel {
  platform: BufferPlatform;
  channelId: string;
  name: string;
  service: string;
  type: string;
}

export interface BufferAsset {
  id: string;
  type: string;
  status: string;
}

interface GraphqlResult<T> {
  data?: T;
  errors?: Array<{ message?: string }>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function bufferGraphql<T>(apiKey: string, query: string, variables?: Record<string, unknown>): Promise<T> {
  const response = await fetch(BUFFER_API, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 401) throw new Error('Buffer API Key 無效或已撤銷');
  const payload = await response.json().catch(() => ({})) as GraphqlResult<T>;
  if (!response.ok) throw new Error(`Buffer API 回應 ${response.status}`);
  if (payload.errors?.length) throw new Error(payload.errors.map((item) => item.message || 'Buffer 查詢失敗').join('；'));
  if (!payload.data) throw new Error('Buffer 沒有回傳資料');
  return payload.data;
}

export async function fetchBufferOrganizations(apiKey: string): Promise<string[]> {
  const data = await bufferGraphql<{ account?: { organizations?: Array<{ id?: string }> } }>(
    apiKey,
    'query { account { organizations { id } } }',
  );
  return (data.account?.organizations ?? []).map((row) => String(row.id || '')).filter(Boolean);
}

function platformOfService(service: string): BufferPlatform | null {
  const value = service.toLowerCase();
  if (value === 'facebook') return 'facebook';
  if (value === 'instagram') return 'instagram';
  if (value === 'threads') return 'threads';
  return null;
}

export async function fetchBufferChannels(apiKey: string, organizationId: string): Promise<BufferChannel[]> {
  const data = await bufferGraphql<{ channels?: Array<Record<string, unknown>> }>(
    apiKey,
    `query($organizationId: OrganizationId!) {
      channels(input: { organizationId: $organizationId }) {
        id
        name
        service
        type
      }
    }`,
    { organizationId },
  );
  return (data.channels ?? []).flatMap((row) => {
    const platform = platformOfService(String(row.service ?? ''));
    if (!platform || !row.id) return [];
    return [{
      platform,
      channelId: String(row.id),
      name: String(row.name ?? platform),
      service: String(row.service ?? ''),
      type: String(row.type ?? ''),
    }];
  });
}

interface ScheduledPostsPage {
  posts?: {
    edges?: unknown[];
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  };
}

export async function countScheduledPosts(apiKey: string, organizationId: string, channelId: string): Promise<number> {
  let count = 0;
  let after: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const data: ScheduledPostsPage = await bufferGraphql<ScheduledPostsPage>(
      apiKey,
      `query($organizationId: OrganizationId!, $channelId: ChannelId!, $after: String) {
        posts(first: 50, after: $after, input: {
          organizationId: $organizationId
          filter: { status: [scheduled], channelIds: [$channelId] }
        }) {
          edges { node { id } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { organizationId, channelId, after },
    );
    count += data.posts?.edges?.length ?? 0;
    const nextCursor: string | null = data.posts?.pageInfo?.endCursor ?? null;
    if (!data.posts?.pageInfo?.hasNextPage || !nextCursor) break;
    after = nextCursor;
  }
  return count;
}

export async function deleteBufferPost(apiKey: string, postId: string): Promise<void> {
  const data = await bufferGraphql<{ deletePost?: Record<string, unknown> }>(
    apiKey,
    `mutation($input: DeletePostInput!) {
      deletePost(input: $input) {
        ... on DeletePostSuccess { id }
        ... on VoidMutationError { message }
      }
    }`,
    { input: { id: postId } },
  );
  const result = data.deletePost ?? {};
  if (result.message) throw new Error(String(result.message));
}

function filenameFromUrl(url: string, fallback: string): string {
  try {
    const path = new URL(url).pathname;
    const name = path.split('/').filter(Boolean).pop() || fallback;
    return name.includes('.') ? name : fallback;
  } catch {
    return fallback;
  }
}

async function pollAsset(apiKey: string, organizationId: string, assetId: string): Promise<BufferAsset> {
  let waitMs = 1500;
  for (let i = 0; i < 8; i += 1) {
    const data = await bufferGraphql<{ assets?: { edges?: Array<{ node?: Record<string, unknown> }> } }>(
      apiKey,
      `query($organizationId: OrganizationId!, $ids: [AssetId!]!) {
        assets(input: { organizationId: $organizationId, ids: $ids }) {
          edges { node { id status type } }
        }
      }`,
      { organizationId, ids: [assetId] },
    );
    const node = data.assets?.edges?.[0]?.node;
    const status = String(node?.status ?? '');
    if (status === 'ready') {
      return { id: String(node?.id ?? assetId), type: String(node?.type ?? ''), status };
    }
    if (status === 'failed') throw new Error('Buffer 無法處理這個媒體檔');
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    waitMs = Math.min(waitMs * 2, 8000);
  }
  throw new Error('Buffer 媒體還在處理，稍後再補送');
}

export async function uploadBufferAssetFromUrl(
  apiKey: string,
  organizationId: string,
  url: string,
  kind: 'image' | 'video',
): Promise<BufferAsset> {
  const filename = filenameFromUrl(url, kind === 'video' ? 'clip.mp4' : 'image.jpg');
  const response = await fetch(`${BUFFER_UPLOAD}/uploads/url`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Prefer: 'wait=30',
    },
    body: JSON.stringify({
      url,
      metadata: { filename, organizationId },
    }),
  });
  const payload = asRecord(await response.json().catch(() => ({})));
  if (response.status === 422) {
    throw new Error(String(payload.error || 'Buffer 無法下載這個媒體網址'));
  }
  if (!response.ok && response.status !== 202) {
    throw new Error(String(payload.error || `Buffer 上傳失敗（${response.status}）`));
  }
  const assetId = String(payload.id || '');
  if (!assetId) throw new Error('Buffer 上傳沒有回傳檔案編號');
  if (String(payload.status || '') === 'ready') {
    return { id: assetId, type: String(payload.type || kind), status: 'ready' };
  }
  return pollAsset(apiKey, organizationId, assetId);
}

export async function uploadBufferAssetBytes(
  apiKey: string,
  organizationId: string,
  bytes: Uint8Array,
  filename: string,
): Promise<BufferAsset> {
  if (bytes.byteLength > TUS_MAX) throw new Error('單次上傳請小於 100MB');
  const metadata = [
    `filename ${btoa(filename)}`,
    `organizationId ${btoa(organizationId)}`,
  ].join(',');
  const response = await fetch(`${BUFFER_UPLOAD}/uploads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Length': String(bytes.byteLength),
      'Upload-Metadata': metadata,
    },
    body: bytes,
  });
  const payload = asRecord(await response.json().catch(() => ({})));
  if (!response.ok) throw new Error(String(payload.error || `Buffer 檔案上傳失敗（${response.status}）`));
  const assetId = String(payload.id || '');
  if (!assetId) throw new Error('Buffer 上傳沒有回傳檔案編號');
  if (String(payload.status || 'ready') === 'ready') {
    return { id: assetId, type: String(payload.type || ''), status: 'ready' };
  }
  return pollAsset(apiKey, organizationId, assetId);
}

export interface CreateBufferPostInput {
  channelId: string;
  platform: BufferPlatform;
  text: string;
  dueAt: string;
  assets: Array<{ id: string; kind: 'image' | 'video' }>;
  videoKind?: string | null;
}

export async function createBufferPost(apiKey: string, input: CreateBufferPostInput): Promise<{ id: string; dueAt: string | null }> {
  // 只有一支影片才是 Reel；多張一起送要用一般貼文，不然 Buffer 會退回。
  const isReel = input.assets.length === 1 && input.assets[0].kind === 'video';
  const metadata: Record<string, unknown> = {};
  if (input.platform === 'instagram') {
    metadata.instagram = {
      type: isReel ? 'reel' : 'post',
      shouldShareToFeed: true,
      isAiGenerated: input.videoKind === 'short_drama',
    };
  }
  if (input.platform === 'facebook') {
    metadata.facebook = { type: isReel ? 'reel' : 'post' };
  }
  const assets = input.assets.map((asset) => (
    asset.kind === 'video' ? { video: { id: asset.id } } : { image: { id: asset.id } }
  ));
  const data = await bufferGraphql<{ createPost?: Record<string, unknown> }>(
    apiKey,
    `mutation($input: CreatePostInput!) {
      createPost(input: $input) {
        ... on PostActionSuccess { post { id dueAt } }
        ... on MutationError { message }
      }
    }`,
    {
      input: {
        text: input.text,
        channelId: input.channelId,
        schedulingType: 'automatic',
        mode: 'customScheduled',
        dueAt: input.dueAt,
        assets,
        metadata: Object.keys(metadata).length ? metadata : undefined,
      },
    },
  );
  const result = data.createPost ?? {};
  if (result.message) throw new Error(String(result.message));
  const post = asRecord(result.post);
  if (!post.id) throw new Error('Buffer 沒有建立排程貼文');
  return { id: String(post.id), dueAt: post.dueAt ? String(post.dueAt) : null };
}

export async function fetchBufferPostStatus(
  apiKey: string,
  postId: string,
): Promise<{ status: string; metrics: Record<string, number>; metricsUpdatedAt: string | null; externalLink: string | null }> {
  const data = await bufferGraphql<{ post?: Record<string, unknown> }>(
    apiKey,
    `query($id: PostId!) {
      post(input: { id: $id }) {
        id
        status
        metrics { type value }
        metricsUpdatedAt
        externalLink
      }
    }`,
    { id: postId },
  ).catch(async () => bufferGraphql<{ post?: Record<string, unknown> }>(
    apiKey,
    `query($id: PostId!) {
      post(input: { id: $id }) {
        id
        status
        metrics { type value }
        metricsUpdatedAt
      }
    }`,
    { id: postId },
  ));
  const post = data.post ?? {};
  const metrics: Record<string, number> = {};
  if (Array.isArray(post.metrics)) {
    for (const row of post.metrics as Array<{ type?: string; value?: number }>) {
      if (row?.type) metrics[row.type] = Number(row.value ?? 0);
    }
  }
  return {
    status: String(post.status ?? ''),
    metrics,
    metricsUpdatedAt: post.metricsUpdatedAt ? String(post.metricsUpdatedAt) : null,
    externalLink: post.externalLink ? String(post.externalLink) : null,
  };
}

export async function fetchBufferEngagements(
  apiKey: string,
  organizationId: string,
  channelIds: string[],
): Promise<Array<Record<string, unknown>>> {
  try {
    const data = await bufferGraphql<{ engagementInboxByChannelIds?: { edges?: Array<{ node?: Record<string, unknown> }> } }>(
      apiKey,
      `query($organizationId: OrganizationId!, $channelIds: [ChannelId!]) {
        engagementInboxByChannelIds(input: { organizationId: $organizationId, channelIds: $channelIds }) {
          edges { node { id text status } }
        }
      }`,
      { organizationId, channelIds },
    );
    return (data.engagementInboxByChannelIds?.edges ?? []).map((edge) => edge.node ?? {}).filter((node) => node.id);
  } catch {
    return [];
  }
}

export async function replyBufferEngagement(
  apiKey: string,
  engagementId: string,
  engagementType: 'comment' | 'mention',
  text: string,
): Promise<{ ok: boolean; error?: string; limitReached?: boolean }> {
  const data = await bufferGraphql<{ replyToEngagement?: Record<string, unknown> }>(
    apiKey,
    `mutation($input: ReplyToEngagementInput!) {
      replyToEngagement(input: $input) {
        __typename
        ... on ReplyToEngagementSuccess { engagement { id } }
        ... on LimitReachedError { message }
        ... on MutationError { message }
      }
    }`,
    { input: { engagementId, engagementType, text } },
  );
  const result = data.replyToEngagement ?? {};
  if (result.__typename === 'LimitReachedError') {
    return { ok: false, limitReached: true, error: String(result.message || '這個頻道今天的回覆次數已用完') };
  }
  if (result.message) return { ok: false, error: String(result.message) };
  return { ok: true };
}
