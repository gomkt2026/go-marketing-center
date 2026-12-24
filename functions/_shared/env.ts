import type { Hyperdrive, KVNamespace, Queue, R2Bucket } from '@cloudflare/workers-types';
import type { BrandJobMessage } from './brand-jobs';

export interface Env {
  DATABASE_URL: string;
  /** Hyperdrive 連 Neon direct host；僅 USE_HYPERDRIVE=1 時啟用 */
  HYPERDRIVE?: Hyperdrive;
  USE_HYPERDRIVE?: string;
  /** 熱路徑短 TTL 快取（workspace / desk / slots / brands） */
  CACHE?: KVNamespace;
  /** scheduler 每品牌一則的產稿／發布佇列 */
  BRAND_JOBS?: Queue<BrandJobMessage>;
  ADMIN_USERNAME: string;
  ADMIN_PASSWORD: string;
  /** 服務展示書管理頁密碼。未設定時，管理頁改用 ADMIN_PASSWORD。 */
  ADMIN_TOKEN?: string;
  /** 選填：把訪客 IP 雜湊成防洗版代碼，資料庫不存原始 IP。 */
  IP_SALT?: string;
  /** FIXERCOWORK 品牌限定登入(明文比對,僅存伺服器端) */
  FIXERCOWORK_USERNAME?: string;
  FIXERCOWORK_PASSWORD?: string;
  SESSION_SECRET?: string;
  /** OpenAI API key(文案與圖片生成) */
  OPENAI_API_KEY?: string;
  /** 選填:覆寫一般文字模型,預設 gpt-4o-mini。發文文案不走這裡 */
  OPENAI_TEXT_MODEL?: string;
  /** 選填:覆寫圖片模型,預設 gpt-image-2.5-sunburst */
  OPENAI_IMAGE_MODEL?: string;
  /** 選填:寫圖片提示詞的模型,預設 gpt-6.1-sol。只用於產圖前改寫畫面,不改文案 */
  OPENAI_IMAGE_PROMPT_MODEL?: string;
  /** Claude API key。三品牌發文文案走 Haiku;未設定則退回 OpenAI 文字模型 */
  ANTHROPIC_API_KEY?: string;
  /** 選填:覆寫發文文案模型,預設 claude-haiku-5-5 */
  ANTHROPIC_TEXT_MODEL?: string;
  ANTHROPIC_REASONING_MODEL?: string;
  CF_API_TOKEN?: string;
  CF_ZONE_ID?: string;
  CF_SAAS_CNAME_TARGET?: string;
  /** 美元換台幣的參考匯率，預設 32。只用於畫面，不寫進每一筆花費。 */
  USD_TWD_RATE?: string;
  /** ElevenLabs API key(Podcast 語音合成、Conversational AI) */
  ELEVENLABS_API_KEY?: string;
  /** Washgo 阿樂 Conversational Agent id */
  ELEVENLABS_WASHGO_AGENT_ID?: string;
  /** Homigo 小咪 Conversational Agent id(工作台品牌化後使用) */
  ELEVENLABS_HOMIGO_AGENT_ID?: string;
  /** TaskGo 阿豪 Conversational Agent id(工作台品牌化後使用) */
  ELEVENLABS_TASKGO_AGENT_ID?: string;
  /** 小編工作台 webhook tools 共用密鑰 */
  ELEVENLABS_TOOL_SECRET?: string;
  /** 社群 token 與 Buffer Key 加密金鑰。正式環境必填，不可退回 SESSION_SECRET。 */
  TOKEN_ENCRYPTION_KEY?: string;
  /** 官網 ingest 金鑰備援（品牌智慧未填時仍可發布） */
  HOMIGO_INGEST_KEY?: string;
  /** Homigo 產品說明唯讀 MCP。未設定時客服只用資料庫。 */
  HOMIGO_PRODUCT_MCP_URL?: string;
  HOMIGO_PRODUCT_MCP_KEY?: string;
  /** Homigo 官網 Search Console 資源網址 */
  HOMIGO_GSC_SITE_URL?: string;
  /** Search Console 唯讀 access token。未設定時 Chief 只標缺口。 */
  GOOGLE_GSC_ACCESS_TOKEN?: string;
  TASKGO_INGEST_KEY?: string;
  WASHGO_INGEST_KEY?: string;
  /** X(Twitter) OAuth2 App 的 Client ID / Client Secret(Go 生態系共用帳號 token 續期用) */
  X_CLIENT_ID?: string;
  X_CLIENT_SECRET?: string;
  /** Threads OAuth(WashgoMarketing App 的 Threads 應用程式編號／密鑰,不是 Facebook App Secret) */
  THREADS_APP_ID?: string;
  THREADS_APP_SECRET?: string;
  /** 選填:OAuth callback 完整網址,預設 `${PUBLIC_BASE_URL 或請求來源}/api/threads-oauth/callback`;必須登記在 Meta App 的重新導向 URI */
  THREADS_OAUTH_REDIRECT?: string;
  /** R2 bucket:AI 生成圖片等媒體檔案 */
  MEDIA?: R2Bucket;
  /** 選填:站台公開網址(組媒體絕對 URL 給 Meta API 抓圖用),預設 Pages 網域 */
  PUBLIC_BASE_URL?: string;
  /** Cloudflare Pages 注入的部署網址 */
  CF_PAGES_URL?: string;
  /** FIXERCOWORK 人脈 Bot(LINE Messaging API)。正式環境用 wrangler pages secret put */
  LINE_NETWORK_CHANNEL_SECRET?: string;
  LINE_NETWORK_CHANNEL_ACCESS_TOKEN?: string;
  /** 此 Bot 寫入的品牌 slug,預設 fixercowork */
  LINE_NETWORK_BRAND_SLUG?: string;
  /** GO 行銷中心管理者 Bot（審閱通知／成效查詢） */
  LINE_OPS_CHANNEL_SECRET?: string;
  LINE_OPS_CHANNEL_ACCESS_TOKEN?: string;
  LINE_OPS_ADD_FRIEND_URL?: string;
  /** Cesium ion token（場域地圖 3D；Community 方案僅限評估/非商用） */
  CESIUM_ION_TOKEN?: string;
}

export function getSessionSecret(env: Env): string {
  return env.SESSION_SECRET ?? `${env.ADMIN_PASSWORD}:gmc-session-v1`;
}

function isLocalEncryptionFallbackAllowed(env: Env): boolean {
  const base = `${env.CF_PAGES_URL ?? ''} ${env.PUBLIC_BASE_URL ?? ''}`.toLowerCase();
  if (!base.trim()) return true;
  return base.includes('localhost') || base.includes('127.0.0.1');
}

export function getTokenEncryptionSecret(env: Env): string {
  if (env.TOKEN_ENCRYPTION_KEY?.trim()) return env.TOKEN_ENCRYPTION_KEY.trim();
  if (!isLocalEncryptionFallbackAllowed(env)) {
    throw new Error('正式環境必須設定 TOKEN_ENCRYPTION_KEY，不可退回 SESSION_SECRET');
  }
  return `${getSessionSecret(env)}:gmc-token-enc-v1`;
}
