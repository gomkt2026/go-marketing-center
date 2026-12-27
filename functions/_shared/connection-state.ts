import type { Env } from './env';
import { getSql } from './db';
import { getBufferSettingsPublic } from './buffer-settings';

/** 社群連線狀態只在這裡計算。上線檢查、設定頁和總覽都讀同一份結果。 */
export type ConnectionState =
  | 'connected'
  | 'not_set'
  | 'unchecked'
  | 'key_invalid'
  | 'no_channel'
  | 'needs_reconnect';

export interface ConnectionAccount {
  id: string;
  platform: 'facebook' | 'instagram' | 'threads';
  name: string | null;
  state: ConnectionState;
  lastCheckedAt: string | null;
}

export interface PublishConnection {
  channel: 'go' | 'buffer';
  state: ConnectionState;
  /** 至少有一個帳號現在可以發文 */
  ready: boolean;
  /** 最近一次檢查留下的錯誤 */
  lastError: string | null;
  summary: string;
  lastCheckedAt: string | null;
  accounts: ConnectionAccount[];
}

const PLATFORM_LABEL = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' } as const;

interface GoAccountRow {
  id: string;
  platform: ConnectionAccount['platform'];
  account_name: string | null;
  status: string;
  has_token: boolean;
  token_expires_at: string | Date | null;
  connected_at: string | Date | null;
  updated_at: string | Date | null;
}

function iso(value: string | Date | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function goAccountState(
  row: Pick<GoAccountRow, 'status' | 'has_token' | 'token_expires_at'>,
  now = Date.now(),
): ConnectionState {
  if (!row.has_token) return 'not_set';
  const expires = iso(row.token_expires_at);
  if (row.status === 'error' || (expires && new Date(expires).getTime() < now)) return 'needs_reconnect';
  return row.status === 'connected' ? 'connected' : 'unchecked';
}

function overallGoState(accounts: ConnectionAccount[]): ConnectionState {
  const states = accounts.map((a) => a.state);
  if (states.includes('needs_reconnect')) return 'needs_reconnect';
  if (states.includes('connected')) return 'connected';
  if (states.includes('unchecked')) return 'unchecked';
  return 'not_set';
}

function names(accounts: ConnectionAccount[], state: ConnectionState): string {
  return [...new Set(accounts.filter((a) => a.state === state).map((a) => PLATFORM_LABEL[a.platform]))].join('、');
}

function goSummary(accounts: ConnectionAccount[], state: ConnectionState): string {
  const ok = names(accounts, 'connected');
  if (state === 'needs_reconnect') {
    return `${names(accounts, 'needs_reconnect')} 需要重新連線${ok ? `；${ok} 正常` : ''}`;
  }
  if (state === 'connected') return `已連上 ${ok}`;
  if (state === 'unchecked') return `${names(accounts, 'unchecked')} 已存權杖，還沒測試連線`;
  return '還沒連上任何社群帳號';
}

/** Go 直接發文的帳號與狀態，不管品牌目前用哪一種方式都查得到。 */
export async function getGoAccounts(env: Env, brandId: string): Promise<ConnectionAccount[]> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT id, platform, account_name, status, token_expires_at, connected_at, updated_at,
           (access_token_enc IS NOT NULL AND access_token_enc <> '') AS has_token
    FROM brand_social_accounts
    WHERE brand_id = ${brandId}::uuid AND platform IN ('facebook', 'instagram', 'threads')
    ORDER BY platform, created_at
  ` as unknown as GoAccountRow[];
  return rows.map((row): ConnectionAccount => {
    const state = goAccountState(row);
    return {
      id: String(row.id),
      platform: row.platform,
      name: row.account_name,
      state,
      lastCheckedAt: state === 'connected' ? iso(row.connected_at) : row.status === 'error' ? iso(row.updated_at) : null,
    };
  });
}

type BufferPublic = Awaited<ReturnType<typeof getBufferSettingsPublic>>;

function bufferConnectionOf(buffer: BufferPublic): PublishConnection {
  const state: ConnectionState = !buffer.keySet
    ? 'not_set'
    : buffer.keyStatus !== 'valid'
      ? 'key_invalid'
      : buffer.channels.length ? 'connected' : 'no_channel';
  const lastCheckedAt = iso(buffer.lastCheckedAt);
  const summary = {
    connected: `Buffer 已連線，已綁定 ${buffer.channels.length} 個帳號`,
    not_set: '還沒設定 Buffer Key',
    key_invalid: 'Buffer Key 無效，請更換 Key',
    no_channel: 'Buffer Key 有效，但還沒綁定帳號',
  }[state as 'connected' | 'not_set' | 'key_invalid' | 'no_channel'];
  return {
    channel: 'buffer',
    state,
    ready: state === 'connected',
    lastError: buffer.lastError,
    summary,
    lastCheckedAt,
    accounts: buffer.channels.map((c) => ({
      id: c.channelId,
      platform: c.platform as ConnectionAccount['platform'],
      name: c.name,
      state: state === 'key_invalid' ? 'key_invalid' : 'connected',
      lastCheckedAt,
    })),
  };
}

async function goConnection(env: Env, brandId: string): Promise<PublishConnection> {
  const accounts = await getGoAccounts(env, brandId);
  const state = overallGoState(accounts);
  return {
    channel: 'go',
    state,
    ready: accounts.some((a) => a.state === 'connected'),
    lastError: null,
    summary: goSummary(accounts, state),
    lastCheckedAt: null,
    accounts,
  };
}

/** 目前發文方式的狀態，加上 Buffer 自己的狀態。設定頁上下兩處都用這一次查到的結果。 */
export async function getConnections(env: Env, brandId: string): Promise<{ connection: PublishConnection; bufferConnection: PublishConnection }> {
  const buffer = await getBufferSettingsPublic(env, brandId);
  const bufferConnection = bufferConnectionOf(buffer);
  return {
    connection: buffer.publishChannel === 'buffer' ? bufferConnection : await goConnection(env, brandId),
    bufferConnection,
  };
}

export async function getPublishConnection(env: Env, brandId: string): Promise<PublishConnection> {
  return (await getConnections(env, brandId)).connection;
}
