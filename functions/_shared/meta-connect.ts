import type { Env } from './env';
import { getSql } from './db';
import { encryptToken } from './crypto';
import type { MetaPageGrant } from './meta-oauth';

type Sql = ReturnType<typeof getSql>;

// 一次登入寫進 meta_connections／meta_pages，再把選定的粉專指派到品牌的 Facebook 與 Instagram。

export interface MetaPageView {
  id: string;
  connectionId: string;
  connectionStatus: 'connected' | 'error';
  facebookUserName: string | null;
  pageId: string;
  pageName: string | null;
  igUserId: string | null;
  igUsername: string | null;
  pageStatus: 'connected' | 'missing';
  assignedBrandId: string | null;
  assignedBrandSlug: string | null;
  assignedBrandName: string | null;
}

function b64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function newInviteToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(24)));
}

export async function hashInviteToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function saveMetaLogin(env: Env, args: {
  facebookUserId: string;
  facebookUserName: string | null;
  userToken: string;
  userTokenExpiresAt: string | null;
  connectedByUserId: string | null;
  inviteId: string | null;
  expectedConnectionId: string | null;
  pages: MetaPageGrant[];
}): Promise<{ connectionId: string }> {
  const sql = getSql(env);
  const userEnc = await encryptToken(env, args.userToken);

  if (args.expectedConnectionId) {
    const existing = await sql`
      SELECT id, facebook_user_id FROM meta_connections WHERE id = ${args.expectedConnectionId}::uuid LIMIT 1
    ` as { id: string; facebook_user_id: string }[];
    if (!existing.length) throw new Error('找不到要重新連線的那一次登入');
    if (existing[0].facebook_user_id !== args.facebookUserId) {
      throw new Error('這次登入的 Facebook 和原本的連線不是同一個人。請改按「用 Facebook 連線」建立新的連線。');
    }
  }

  const saved = await sql`
    INSERT INTO meta_connections (
      facebook_user_id, facebook_user_name, user_token_enc, user_token_expires_at,
      status, connected_by_user_id, invite_id
    ) VALUES (
      ${args.facebookUserId}, ${args.facebookUserName}, ${userEnc}, ${args.userTokenExpiresAt},
      'connected', ${args.connectedByUserId}::uuid, ${args.inviteId}::uuid
    )
    ON CONFLICT (facebook_user_id) DO UPDATE SET
      facebook_user_name = EXCLUDED.facebook_user_name,
      user_token_enc = EXCLUDED.user_token_enc,
      user_token_expires_at = EXCLUDED.user_token_expires_at,
      status = 'connected',
      connected_by_user_id = COALESCE(EXCLUDED.connected_by_user_id, meta_connections.connected_by_user_id),
      invite_id = COALESCE(EXCLUDED.invite_id, meta_connections.invite_id),
      updated_at = now()
    RETURNING id
  ` as { id: string }[];
  const connectionId = saved[0].id;

  const seen = new Set<string>();
  for (const page of args.pages) {
    seen.add(page.pageId);
    const pageEnc = await encryptToken(env, page.pageToken);
    const rows = await sql`
      INSERT INTO meta_pages (
        connection_id, page_id, page_name, page_token_enc, ig_user_id, ig_username, status
      ) VALUES (
        ${connectionId}::uuid, ${page.pageId}, ${page.pageName}, ${pageEnc},
        ${page.igUserId}, ${page.igUsername}, 'connected'
      )
      ON CONFLICT (connection_id, page_id) DO UPDATE SET
        page_name = EXCLUDED.page_name,
        page_token_enc = EXCLUDED.page_token_enc,
        ig_user_id = EXCLUDED.ig_user_id,
        ig_username = EXCLUDED.ig_username,
        status = 'connected',
        updated_at = now()
      RETURNING id
    ` as { id: string }[];
    await sql`
      UPDATE brand_social_accounts SET
        access_token_enc = ${pageEnc},
        status = 'connected',
        notes = ${'已重新連線，粉專權杖已更新'},
        connected_via = 'oauth',
        connected_at = COALESCE(connected_at, now()),
        updated_at = now()
      WHERE meta_page_id = ${rows[0].id}::uuid
        AND platform IN ('facebook', 'instagram')
    `;
  }

  if (seen.size) {
    const pageIds = [...seen];
    await sql`
      UPDATE meta_pages SET status = 'missing', updated_at = now()
      WHERE connection_id = ${connectionId}::uuid
        AND NOT (page_id = ANY(${pageIds}::text[]))
    `;
  } else {
    await sql`
      UPDATE meta_pages SET status = 'missing', updated_at = now()
      WHERE connection_id = ${connectionId}::uuid
    `;
  }
  await sql`
    UPDATE brand_social_accounts SET
      status = 'error',
      notes = ${'這個粉專已不在授權清單，請重新連線後再選一次。'},
      updated_at = now()
    WHERE meta_page_id IN (
      SELECT id FROM meta_pages WHERE connection_id = ${connectionId}::uuid AND status = 'missing'
    )
  `;

  return { connectionId };
}

function toView(row: Record<string, unknown>): MetaPageView {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    connectionStatus: row.connection_status === 'error' ? 'error' : 'connected',
    facebookUserName: (row.facebook_user_name as string | null) ?? null,
    pageId: String(row.page_id),
    pageName: (row.page_name as string | null) ?? null,
    igUserId: (row.ig_user_id as string | null) ?? null,
    igUsername: (row.ig_username as string | null) ?? null,
    pageStatus: row.page_status === 'missing' ? 'missing' : 'connected',
    assignedBrandId: (row.assigned_brand_id as string | null) ?? null,
    assignedBrandSlug: (row.assigned_brand_slug as string | null) ?? null,
    assignedBrandName: (row.assigned_brand_name as string | null) ?? null,
  };
}

export async function listMetaPages(env: Env, options?: {
  connectionId?: string | null;
  /** null 表示看全部（超級管理員）。有帶陣列時，只看指派到這些品牌、或自己剛授權尚未指派的粉專。 */
  brandIds?: string[] | null;
  userId?: string | null;
}): Promise<MetaPageView[]> {
  const sql = getSql(env);
  const connectionId = options?.connectionId ?? null;
  const scoped = Array.isArray(options?.brandIds);
  const brandIds = options?.brandIds ?? [];
  const userId = options?.userId ?? null;
  const rows = await sql`
    SELECT p.id, p.connection_id, c.status AS connection_status, c.facebook_user_name,
           p.page_id, p.page_name, p.ig_user_id, p.ig_username, p.status AS page_status,
           fb.brand_id AS assigned_brand_id, b.slug AS assigned_brand_slug, b.name AS assigned_brand_name
    FROM meta_pages p
    JOIN meta_connections c ON c.id = p.connection_id
    LEFT JOIN brand_social_accounts fb
      ON fb.meta_page_id = p.id AND fb.platform = 'facebook'
    LEFT JOIN brands b ON b.id = fb.brand_id
    WHERE (${connectionId}::uuid IS NULL OR p.connection_id = ${connectionId}::uuid)
      AND (
        ${!scoped}
        OR fb.brand_id = ANY(${brandIds}::uuid[])
        OR (fb.brand_id IS NULL AND c.connected_by_user_id = ${userId}::uuid)
      )
    ORDER BY c.created_at DESC, p.page_name NULLS LAST
  `;
  return (rows as Record<string, unknown>[]).map(toView);
}

async function upsertChannel(
  sql: Sql,
  args: {
    brandId: string;
    platform: 'facebook' | 'instagram';
    accountName: string | null;
    externalId: string | null;
    tokenEnc: string | null;
    metaPageId: string | null;
    status: string;
    notes: string;
    connectedAt: string | null;
  },
): Promise<void> {
  const existing = await sql`
    SELECT id, auto_publish FROM brand_social_accounts
    WHERE brand_id = ${args.brandId}::uuid AND platform = ${args.platform}
    LIMIT 1
  ` as { id: string; auto_publish: boolean }[];
  if (existing.length) {
    const autoPublish = existing[0].auto_publish && !!args.tokenEnc && args.status === 'connected';
    await sql`
      UPDATE brand_social_accounts SET
        account_name = ${args.accountName},
        external_id = ${args.externalId},
        access_token_enc = ${args.tokenEnc},
        token_expires_at = NULL,
        status = ${args.status},
        notes = ${args.notes},
        meta_page_id = ${args.metaPageId}::uuid,
        connected_via = 'oauth',
        connected_at = ${args.connectedAt},
        auto_publish = ${autoPublish},
        updated_at = now()
      WHERE id = ${existing[0].id}::uuid
    `;
    return;
  }
  await sql`
    INSERT INTO brand_social_accounts (
      brand_id, platform, account_name, external_id, access_token_enc, status, notes,
      meta_page_id, connected_via, connected_at, auto_publish
    ) VALUES (
      ${args.brandId}::uuid, ${args.platform}, ${args.accountName}, ${args.externalId}, ${args.tokenEnc},
      ${args.status}, ${args.notes}, ${args.metaPageId}::uuid, 'oauth', ${args.connectedAt}, false
    )
  `;
}

export async function assignMetaPage(env: Env, brandId: string, metaPageId: string): Promise<{
  pageName: string | null;
  igUsername: string | null;
}> {
  const sql = getSql(env);
  const pages = await sql`
    SELECT p.id, p.page_id, p.page_name, p.page_token_enc, p.ig_user_id, p.ig_username, p.status,
           c.status AS connection_status
    FROM meta_pages p
    JOIN meta_connections c ON c.id = p.connection_id
    WHERE p.id = ${metaPageId}::uuid
    LIMIT 1
  ` as {
    id: string; page_id: string; page_name: string | null; page_token_enc: string;
    ig_user_id: string | null; ig_username: string | null; status: string; connection_status: string;
  }[];
  if (!pages.length) throw new Error('找不到這張粉專，請重新連線');
  const page = pages[0];
  if (page.status !== 'connected' || page.connection_status !== 'connected') {
    throw new Error('這次連線需要重新授權，請按「重新連線」');
  }

  const taken = await sql`
    SELECT b.name FROM brand_social_accounts a
    JOIN brands b ON b.id = a.brand_id
    WHERE a.meta_page_id = ${page.id}::uuid AND a.platform = 'facebook'
      AND a.brand_id <> ${brandId}::uuid
    LIMIT 1
  ` as { name: string }[];
  if (taken.length) throw new Error(`這張粉專已連到${taken[0].name}`);

  const now = new Date().toISOString();
  const fbNote = page.ig_username
    ? `已連線粉專${page.page_name ? `「${page.page_name}」` : ''}，Instagram @${page.ig_username}`
    : `已連線粉專${page.page_name ? `「${page.page_name}」` : ''}。這張粉專沒有綁定 Instagram 商業帳號。`;
  await upsertChannel(sql, {
    brandId,
    platform: 'facebook',
    accountName: page.page_name,
    externalId: page.page_id,
    tokenEnc: page.page_token_enc,
    metaPageId: page.id,
    status: 'connected',
    notes: fbNote,
    connectedAt: now,
  });

  if (page.ig_user_id) {
    await upsertChannel(sql, {
      brandId,
      platform: 'instagram',
      accountName: page.ig_username,
      externalId: page.ig_user_id,
      tokenEnc: page.page_token_enc,
      metaPageId: page.id,
      status: 'connected',
      notes: `與粉專${page.page_name ? `「${page.page_name}」` : ''}共用權杖`,
      connectedAt: now,
    });
  } else {
    await upsertChannel(sql, {
      brandId,
      platform: 'instagram',
      accountName: null,
      externalId: null,
      tokenEnc: null,
      metaPageId: null,
      status: 'disconnected',
      notes: '這張粉專沒有綁定 Instagram 商業帳號',
      connectedAt: null,
    });
  }

  return { pageName: page.page_name, igUsername: page.ig_username };
}

export interface MetaInviteRow {
  id: string;
  brand_id: string;
  slug: string;
  name: string;
  expires_at: string;
  used_at: string | null;
}

export async function findInviteByToken(env: Env, rawToken: string): Promise<MetaInviteRow | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT i.id, i.brand_id, i.expires_at, i.used_at, b.slug, b.name
    FROM meta_connect_invites i
    JOIN brands b ON b.id = i.brand_id
    WHERE i.token_hash = ${await hashInviteToken(rawToken)}
    LIMIT 1
  ` as MetaInviteRow[];
  return rows[0] ?? null;
}

export function inviteBlockReason(invite: MetaInviteRow): string | null {
  if (invite.used_at) return '這個連結已經用過';
  if (new Date(invite.expires_at).getTime() < Date.now()) return '這個連結已過期，請跟品牌再要一次';
  return null;
}
