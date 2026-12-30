// 對應 db/schema.sql 的 TypeScript 型別定義(V1 前端骨架用,未來直接替換為 API 回傳型別)

export type UserRole = 'super_admin' | 'brand_manager' | 'brand_editor' | 'viewer';

export interface User {
  id: string;
  displayName: string;
  email: string;
  role: UserRole;
  avatarUrl?: string;
  brandIds?: string[];
  brandSlugs?: string[];
  username?: string | null;
  hasPassword?: boolean;
  isActive?: boolean;
}

export type BrandVersionStatus = 'draft' | 'published' | 'archived';

export interface Brand {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  primaryColor: string;
  logoInitial: string;
  logoUrl: string | null;
  websiteUrl?: string | null;
  websiteNote?: string | null;
  blogBaseUrl?: string | null;
  ingestBaseUrl?: string | null;
  hasIngestKey?: boolean;
  currentVersionId: string;
  versionNumber?: number | null;
  organizationId?: string | null;
  organizationName?: string | null;
  organizationSlug?: string | null;
  /** 簡易版組織沒開海巡時，選單收起海巡 */
  hidePatrol?: boolean;
}

export interface BrandKnowledgeChange {
  id: string;
  section: string;
  action: 'update' | 'create' | 'delete';
  entityId?: string | null;
  label: string;
  before?: unknown;
  after?: unknown;
  at: string;
  by?: string;
}

export interface BrandVersion {
  id: string;
  brandId: string;
  versionNumber: number;
  status: BrandVersionStatus;
  summaryOfChanges: string;
  confidenceScore: number;
  publishedBy?: string;
  publishedAt?: string;
  changeLog?: BrandKnowledgeChange[];
  createdAt?: string;
  updatedAt?: string;
}

export type VerificationStatus = 'verified' | 'claimed' | 'pending';
export type BrandRuleType = 'can_claim' | 'cannot_claim' | 'marketing_rule' | 'negative_rule';

export interface BrandRule {
  id: string;
  brandId: string;
  ruleType: BrandRuleType;
  statement: string;
  conditionNote?: string;
  verification: VerificationStatus;
  validUntil?: string;
}

export interface BrandAudience {
  id: string;
  brandId: string;
  name: string;
  painPoints: string[];
  appealAngle: string;
  lane?: 'b2b' | 'b2c' | null;
}

export interface BrandPersona {
  id: string;
  brandId: string;
  code: string;
  name: string;
  ageRange?: string;
  profile?: string;
  painPoints: string[];
  appealAngle: string;
  lane?: 'b2b' | 'b2c' | null;
}

export type PublishingPlatform =
  | 'instagram' | 'facebook' | 'threads' | 'line_oa'
  | 'tiktok' | 'youtube' | 'linkedin' | 'x' | 'edm' | 'website';

export interface BrandChannel {
  id: string;
  brandId: string;
  platform: PublishingPlatform;
  toneOfVoice: string;
  lengthGuideline: string;
  formatGuideline: string;
  hashtagCountMin: number;
  hashtagCountMax: number;
}

export interface BrandKeyword {
  id: string;
  brandId: string;
  category: 'hashtag' | 'cta' | 'key_message';
  value: string;
}

export interface BrandVisual {
  id: string;
  brandId: string;
  label: string;
  value: string;
  category: 'color' | 'layout' | 'typography';
}

export type BrandImagePromptSlot = 'design_style' | 'photo_style' | 'copy_spec';

export interface BrandImagePrompt {
  slot: BrandImagePromptSlot;
  title: string;
  hint: string;
  prompt: string;
  isCustom: boolean;
  updatedAt: string | null;
}

export interface BrandHistory {
  id: string;
  brandId: string;
  happenedOn: string;
  title: string;
  description: string;
}

export interface BrandWorkspacePayload {
  stats: {
    activeCampaigns: number;
    pendingContents: number;
    upcoming?: number;
    failedRecent?: number;
    marketSignals: number;
    learningRecords: number;
    publishedMonth: number;
    failedMonth: number;
    successRate: number;
    scheduledToday: number;
    publishedToday: number;
    failedToday: number;
  };
  monthDaily: Array<{ label: string; date: string; published: number; failed: number }>;
  platformEngagement: Array<{ platform: string; impressions: number; likes: number; comments: number }>;
  monthOutcome: { published: number; failed: number };
  todayPipeline: { published: number; scheduled: number; pending: number; failed: number };
  last28: { impressions: number; clicks: number; comments: number; shares: number; saves: number; likes: number };
  slotCoverage: {
    expected: number;
    filled: number;
    percent: number;
    nextSlot: { platform: string; hourTw: number; slotKind: string } | null;
  };
  /** content：Go 的稿；submitted：送審的稿；video：剪好的影片成品 */
  actionSummary?: {
    suggested: number;
    producing: number;
    producingOldestAt: string | null;
    pending: number;
    patrolQueued: number;
    patrolToday: number;
    unansweredNotices: number;
  };
  pendingItems: Array<{ id: string; title: string | null; source: 'content' | 'submitted' | 'video'; platforms: string[] }>;
  upcomingItems?: Array<{ id: string; title: string | null; platform: string; channel: 'go' | 'buffer'; scheduledAt: string | null }>;
  failedItems: Array<{ id: string; title: string | null; platform: string; channel?: 'go' | 'buffer'; scheduledAt: string | null; lastLogDetail: string | null }>;
  histories: BrandHistory[];
  pressCoverages: PressCoverage[];
  homigoStatus?: {
    configured: boolean;
    connected: boolean;
    usingCache: boolean;
    version: string | null;
    lastCheckedAt: string | null;
    lastOkAt: string | null;
    lastError: string | null;
    executorAgent: string | null;
  };
}

export interface UsageTotals {
  tokens: number;
  costUsd: number;
  monthTokens: number;
  monthCostUsd: number;
}

export interface BrandUsage extends UsageTotals {
  rate: number;
  pendingMigration: boolean;
}

export interface AdminUsage {
  rate: number;
  pendingMigration: boolean;
  brands: Array<UsageTotals & { id: string; slug: string; name: string }>;
  cross: UsageTotals;
  total: UsageTotals;
}

export interface BrandExample {
  id: string;
  brandId: string;
  category: 'content_pillar' | 'storytelling' | 'hot_topic_bank' | 'competitor';
  title: string;
  body: string;
  weightPercent?: number;
}

export type BrandDocumentExtractStatus = 'pending' | 'ready' | 'failed';

export interface BrandDocument {
  id: string;
  brandId: string;
  sourceType: string;
  title: string;
  fileUrl: string | null;
  rawContent?: string | null;
  keyPoints?: string[];
  extractStatus?: BrandDocumentExtractStatus;
  fileName?: string | null;
  mimeType?: string | null;
  createdAt?: string;
}

export type BrandAssetImageCategory =
  | 'system_screenshot' | 'real_photo' | 'people' | 'scene'
  | 'brand_collab' | 'press_clipping' | 'brand_identity' | 'other';

export type BrandAssetRole =
  | 'landlord' | 'tenant' | 'operator'
  | 'crew' | 'client' | 'shop'
  | 'customer' | 'shop_owner' | 'driver'
  | 'staff' | 'public' | 'brand' | 'none';

export type BrandAssetStatus = 'active' | 'legacy' | 'disabled';

export interface BrandAssetTaxonomy {
  categories: { value: BrandAssetImageCategory; label: string }[];
  roles: { value: BrandAssetRole; label: string }[];
  features: string[];
  statuses: { value: BrandAssetStatus; label: string }[];
}

export type PressCoverageStatus = 'inbox' | 'published' | 'syndicated' | 'dismissed';
export type PressDiscoverySource = 'manual' | 'scheduler';
export type PressReleaseStatus = 'draft' | 'pending_review' | 'approved' | 'final';

export interface ParsedPressCoverage {
  articleUrl: string;
  canonicalUrl: string;
  outlet: string;
  headline: string;
  publishedOn: string | null;
  summary: string;
  keyQuotes: string[];
  claimableFacts: string[];
  storyKey: string;
  fetched: boolean;
  parseNotes: string[];
}

export interface DiscoveredPressItem {
  title: string;
  url: string | null;
  snippet: string | null;
  outletGuess: string;
  kind: 'own_coverage' | 'industry_news' | 'noise' | 'unknown';
  alreadySaved: boolean;
}

export interface PressCoverage {
  id: string;
  brandId: string;
  pressReleaseId?: string | null;
  storyKey: string;
  outlet: string;
  headline: string;
  articleUrl: string | null;
  publishedOn: string | null;
  status: PressCoverageStatus;
  discoverySource: PressDiscoverySource;
  summary: string | null;
  keyQuotes: string[];
  claimableFacts: string[];
  isPrimary: boolean;
  relatedBrandSlugs: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface PressRelease {
  id: string;
  brandId: string;
  title: string;
  body: string;
  status: PressReleaseStatus;
  embargoOn: string | null;
  reviewNote: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface BrandAsset {
  id: string;
  brandId: string;
  assetType: string;
  name: string;
  fileUrl: string | null;
  imageCategory: BrandAssetImageCategory | null;
  caption: string | null;
  assetRole: BrandAssetRole | null;
  feature: string | null;
  usageContext: string | null;
  assetStatus: BrandAssetStatus | null;
  usedInThreadsCount: number;
  lastUsedAt: string | null;
  createdAt: string;
}

export type MarketSignalType =
  | 'news' | 'policy' | 'current_event' | 'trending_topic'
  | 'industry_trend' | 'social_content' | 'evergreen';
export type MarketSignalStatus = 'new' | 'discussed' | 'used' | 'dismissed';

export interface MarketSignal {
  id: string;
  brandId: string;
  signalType: MarketSignalType;
  title: string;
  summary: string;
  sourceUrl?: string | null;
  sourcePlatform?: string | null;
  autoGenerated?: boolean;
  relevanceScore: number;
  status: MarketSignalStatus;
  discoveredByAgentId: string;
  discoveredAt: string;
}

/** 即時熱門看板的項目(來自精選情報或即時抓取) */
export interface TrendingItem {
  title: string;
  url: string | null;
  source: string;
  summary: string | null;
  brandSlug: string | null;
  brandName: string | null;
  relevance: number | null;
  signalId: string | null;
  discoveredAt: string | null;
}

export type AgentRoleCode =
  | 'brand_ai' | 'market_analyst' | 'content_strategist'
  | 'risk_advisor' | 'devils_advocate' | 'moderator';

export interface AIAgent {
  id: string;
  brandId: string | null;
  roleCode: AgentRoleCode;
  displayName: string;
  avatarColor: string;
}

/** 品牌小編人設(存於 ai_agents.persona JSONB) */
export interface AgentPersona {
  nickname?: string;
  characterTitle?: string;
  avatarUrl?: string | null;
  temperament?: string;
  catchphrase?: string;
  focus?: string;
  voiceId?: string | null;
  voiceGender?: 'male' | 'female';
}

/** /api/agents 回傳的 Agent(含人設與品牌) */
export interface AgentWithPersona {
  id: string;
  displayName: string;
  roleCode: AgentRoleCode;
  brandId: string | null;
  brandSlug: string | null;
  brandName: string | null;
  organizationName?: string | null;
  organizationSlug?: string | null;
  /** 對外的 AI 人物有沒有開啟；關著也能正常寫稿 */
  enabled: boolean;
  persona: AgentPersona;
}

export interface Collaboration {
  id: string;
  title: string;
  description: string;
  status: 'active' | 'closed';
  brandIds: string[];
}

export interface CollaborationBrief {
  id: string;
  collaborationId: string;
  title: string;
  contentMarkdown: string;
  versionNumber: number;
}

export type MeetingStatus = 'scheduled' | 'in_progress' | 'concluded' | 'archived';

export interface Meeting {
  id: string;
  brandId?: string;
  collaborationId?: string;
  title: string;
  topic: string;
  status: MeetingStatus;
  mode?: 'standard' | 'live_editors';
  metadata?: { postPlan?: MeetingPostPlanItem[]; planExecuted?: boolean } & Record<string, unknown>;
  participantAgentIds: string[];
  participantUserIds: string[];
  createdAt: string;
}

export interface MeetingMessage {
  id: string;
  meetingId: string;
  senderType: 'user' | 'ai_agent';
  senderAgentId?: string;
  senderUserId?: string;
  content: string;
  metadata?: { emotion?: string; interrupted?: boolean } & Record<string, unknown>;
  createdAt: string;
}

/** 會議結論的發文計畫項目 */
export interface MeetingPostPlanItem {
  brandSlug: string;
  platform: 'facebook' | 'instagram' | 'threads';
  topic: string;
  angle: string;
}

export interface MeetingSummary {
  meetingId: string;
  summaryMarkdown: string;
  generatedByAgentId: string;
}

export type ProposalStatus = 'pending_decision' | 'approved' | 'rejected' | 'needs_revision' | 'withdrawn';

export interface ProposalOption {
  id: string;
  proposalId: string;
  label: string;
  description: string;
  pros: string[];
  cons: string[];
  riskLevel: 'low' | 'medium' | 'high';
  estimatedCost?: number;
  brandFitScore: number;
  estimatedImpact: Record<string, string>;
}

export interface Proposal {
  id: string;
  brandId?: string;
  collaborationId?: string;
  meetingId?: string;
  title: string;
  status: ProposalStatus;
  proposedByAgentId: string;
  createdAt: string;
  options: ProposalOption[];
}

export type DecisionAction = 'approve' | 'modify_approve' | 'reject' | 'return_for_discussion' | 'defer';

export interface Decision {
  id: string;
  proposalId: string;
  chosenOptionId?: string;
  action: DecisionAction;
  decidedBy: string;
  note: string;
  decidedAt: string;
}

export type CampaignStatus = 'planning' | 'active' | 'paused' | 'completed' | 'cancelled';

export interface Campaign {
  id: string;
  primaryBrandId: string;
  brandIds: string[];
  collaborationId?: string;
  decisionId?: string;
  title: string;
  objective?: string;
  status: CampaignStatus;
  startDate: string;
  endDate: string;
}

export type ContentType = 'article' | 'image' | 'video' | 'video_prompt' | 'video_script' | 'edm' | 'live_stream_plan';
export type ContentStatus =
  | 'draft' | 'pending_review' | 'approved' | 'needs_revision'
  | 'rejected' | 'scheduled' | 'published' | 'archived';

export interface ContentAsset {
  id: string;
  contentVersionId: string;
  assetType: 'logo' | 'image' | 'video' | 'document' | 'color_palette' | 'font';
  fileUrl: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ContentVersion {
  id: string;
  contentId: string;
  versionNumber: number;
  body: string;
  hashtags: string[];
  cta: string;
  seoMeta?: {
    title?: string;
    description?: string;
    keywords?: string[];
    slug?: string;
    canonicalHint?: string;
    seo_title?: string;
    seo_description?: string;
    primary_keyword?: string;
    related_terms?: string[];
    search_intent?: 'informational' | 'solution';
    category?: 'pain' | 'product' | 'policy' | 'trust' | 'talk';
    audience?: 'consumer' | 'merchant';
    answer_box?: string;
    faq?: { question?: string; answer?: string; q?: string; a?: string }[];
    editorial_qa?: string[];
    schema_recommendation?: string[];
    internal_links?: { anchor?: string; href?: string }[];
    public_url?: string;
    tags?: string[];
    author?: string;
  } | null;
  createdAt: string;
  assets?: ContentAsset[];
}

export interface ContentReviewAction {
  id: string;
  contentId: string;
  contentVersionId: string;
  reviewerId: string;
  action: 'approve' | 'modify' | 'return' | 'regenerate' | 'postpone' | 'reject';
  comment: string;
  reviewedAt: string;
}

export interface Content {
  id: string;
  campaignId: string | null;
  brandId: string;
  brandVersionId: string;
  contentType: ContentType;
  targetPlatform: PublishingPlatform | null;
  title: string;
  status: ContentStatus;
  generatedByAgentId: string;
  predictedEngagementScore?: number | null;
  engagementAnalysis?: string | null;
  sourceMarketSignalId?: string | null;
  generationPromptMeta?: {
    source?: string;
    category?: string;
    replyBody?: string;
    why?: string;
    reviewReason?: string;
  } | null;
  versions: ContentVersion[];
  reviews: ContentReviewAction[];
}

export interface ContentListItem {
  id: string;
  campaignId?: string | null;
  title: string;
  status: ContentStatus;
  contentType: ContentType;
  targetPlatform: PublishingPlatform | null;
  updatedAt?: string;
  createdAt?: string;
  source?: string | null;
  versionId?: string | null;
  versionNumber?: number | null;
  hasImage?: boolean;
  hasVideo?: boolean;
  slotAt?: string | null;
}

export type SocialAccountStatus = 'disconnected' | 'manual' | 'connected' | 'error';

export interface SocialAccount {
  id: string;
  brandId?: string | null;
  /** collaboration 範圍的帳號(如 Go 生態系共用 X 帳號)才會有值,與 brandId 二者恰有一個非 null */
  collaborationId?: string | null;
  platform: PublishingPlatform;
  accountName?: string | null;
  externalId?: string | null;
  status: SocialAccountStatus;
  notes?: string | null;
  autoPublish?: boolean;
  autoReply?: boolean;
  replyDailyCap?: number;
  replyHourlyCap?: number;
  connectedAt?: string | null;
  hasToken?: boolean;
  tokenMasked?: string | null;
  tokenExpiresAt?: string | null;
  /** X(Twitter) OAuth2 才需要:是否已存有 refresh token */
  hasRefreshToken?: boolean;
  /** Threads:實際授權範圍(null = 尚未偵測) */
  grantedScopes?: string[] | null;
  scopesSource?: 'debug_token' | 'probe' | null;
  scopesCheckedAt?: string | null;
  lastRefreshedAt?: string | null;
  connectedVia?: 'oauth' | 'manual';
  isPrimary?: boolean;
  paused?: boolean;
  /** null = 沿用組織預設 */
  dailyActionBudget?: number | null;
  usage?: {
    calls24h: number;
    failed24h: number;
    blocked24h: number;
    actionsToday: number;
    dailyBudget: number;
  };
}

export interface ThreadsScopeInfo {
  scope: string;
  label: string;
  feature: string;
  required: boolean;
  caveat?: string;
}

export interface SocialSafetyPolicy {
  orgPaused: boolean;
  dailyActionBudget: number;
  duplicateWindowHours: number;
  authorCooldownSeconds: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface ThreadsConnectionMeta {
  oauthAvailable: boolean;
  scopeCatalog: ThreadsScopeInfo[];
  policy: SocialSafetyPolicy;
}

export interface SocialApiRequest {
  id: string;
  action: string;
  method: string;
  endpoint: string | null;
  httpStatus: number | null;
  errorCode: number | null;
  errorMessage: string | null;
  durationMs: number | null;
  blockedReason: string | null;
  counted: boolean;
  createdAt: string;
}

export type ThreadsReplyStatus = 'pending' | 'approved' | 'sending' | 'replied' | 'skipped' | 'failed' | 'pending_confirm' | 'expired';

export interface ThreadsReplyDraft {
  label: string;
  text: string;
  why: string;
}

export interface ThreadsReplyGuide {
  persona: string;
  logic: string[];
  kusoExamples: string[];
  donts: string[];
}

export interface ThreadsKeywordHit {
  id: string;
  text: string | null;
  username: string | null;
  permalink: string | null;
  timestamp: string | null;
  sourceKeyword: string;
  isOwn: boolean;
  replyText?: string | null;
  replyStatus?: ThreadsReplyStatus | null;
  replyPermalink?: string | null;
  replyPostId?: string | null;
  repliedAt?: string | null;
  errorMessage?: string | null;
}

/** Threads 熱門貼文回覆佇列項目 */
export interface ThreadsReplyTarget {
  id: string;
  brandId: string;
  targetPostId: string;
  targetPermalink?: string | null;
  targetUsername?: string | null;
  targetText?: string | null;
  targetTimestamp?: string | null;
  sourceKeyword: string;
  relevanceScore?: number | null;
  relevanceReason?: string | null;
  replyText?: string | null;
  status: ThreadsReplyStatus;
  replyPostId?: string | null;
  replyPermalink?: string | null;
  repliedAt?: string | null;
  errorMessage?: string | null;
  revision?: number;
  createdAt: string;
}

/** Threads 小編工作台:今日固定時段的自家發文卡片 */
export interface ThreadsDeskSlot {
  hour: number;
  source: PostingSlotKind | 'threads_hourly' | 'threads_offtopic';
  slotAt: string;
  label: string;
  categoryLabel?: string | null;
  contentId?: string | null;
  title?: string | null;
  status?: ContentStatus | null;
  skipped?: boolean;
  body?: string | null;
  replyBody?: string | null;
  topicTag?: string | null;
  hashtags?: string[] | null;
  imageUrl?: string | null;
  predictedEngagementScore?: number | null;
  jobId?: string | null;
  jobStatus?: PublishingJobStatus | null;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  externalPostId?: string | null;
  lastLogDetail?: string | null;
}

export interface ThreadsDeskData {
  date: string;
  slots: ThreadsDeskSlot[];
  replies: ThreadsReplyTarget[];
  autoPublish: boolean;
  autoReply: boolean;
  hasThreadsAccount: boolean;
  threadsUsername: string | null;
  accountStatus: string | null;
  replied1h: number;
  replied24h: number;
  replyHourlyCap: number;
  replyDailyCap: number;
  canSearchPublic: boolean | null;
  autoReplyReady: boolean;
  blockReason: string | null;
  pendingCount: number;
  scheduledCount: number;
  musePatrol?: boolean;
  patrolSearchDriver?: 'go' | 'agent';
}

export type PublishingJobStatus = 'queued' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled' | 'pending_reconcile';

/** 發布管理頁:各平台待發布佇列項目 */
export interface PublishingJob {
  id: string;
  contentId: string;
  contentVersionId: string;
  platform: PublishingPlatform;
  status: PublishingJobStatus;
  scheduledAt?: string;
  publishedAt?: string;
  publishedBy?: string;
  externalPostId?: string | null;
}

export type PostingSlotKind =
  | 'daily_theme'
  | 'threads_hourly'
  | 'threads_offtopic'
  | 'threads_love'
  | 'threads_weather'
  | 'threads_entertainment'
  | 'threads_sports'
  | 'threads_emotion'
  | 'threads_workplace'
  | 'threads_qa'
  | 'threads_image'
  | 'threads_game'
  | 'source_news'
  | 'source_knowledge'
  | 'source_case'
  | 'source_scene';

export interface PostingSlot {
  id: string;
  brandId: string;
  brandSlug: string;
  platform: 'facebook' | 'instagram' | 'threads';
  hourTw: number;
  slotKind: PostingSlotKind;
  mediaKind?: 'text' | 'image' | 'video';
  enabled: boolean;
}

export interface LineBindingStatus {
  bound: boolean;
  lineUserIdMasked?: string | null;
  displayName?: string | null;
  notifyReview: boolean;
  notifyFailed: boolean;
  configured: boolean;
  addFriendUrl?: string | null;
}

export interface LineOpsSpace {
  id: string;
  conversationId: string;
  spaceType: 'group' | 'room';
  brandId: string | null;
  brandSlug: string | null;
  brandName: string | null;
  displayName: string | null;
  pictureUrl: string | null;
  memberCount: number | null;
  status: 'active' | 'left';
  boundByUserId: string | null;
  boundByName: string | null;
  boundByLineUserId: string | null;
  boundAt: string | null;
  joinedAt: string;
  leftAt: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
}

/** 行程表頁面:排程/發布狀態項目(讀取 publishing_jobs,依 scheduled_at 排序) */
/** 行程表和發布紀錄共用：Go 排程單、Buffer 佇列合成同一種格式 */
export interface PublishEntry {
  id: string;
  source: 'job' | 'buffer';
  method: 'go' | 'buffer' | 'agent' | 'manual' | 'website';
  status: 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled' | 'pending_reconcile';
  platform: string;
  /** 執行端送來的稿沒有內容紀錄 */
  contentId: string | null;
  brandSlug: string;
  brandName: string;
  at: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  title: string | null;
  body: string | null;
  hashtags: string[] | null;
  replyBody: string | null;
  mediaUrl: string | null;
  mediaKind: string | null;
  url: string | null;
  problem: string | null;
  publishedByName: string | null;
}

export type PlanFormat = 'text' | 'image' | 'carousel' | 'video';
export type PlanMode = 'go' | 'external' | 'existing';

/** 行程上還沒核准的：建議、等產出、製作中、待審。不會自動發布。 */
export interface PlanEntry {
  id: string;
  source: 'plan' | 'submitted' | 'content';
  stage: 'suggested' | 'assigned' | 'working' | 'failed' | 'review' | 'revise' | 'expired';
  mode: PlanMode | null;
  origin: 'weekly' | 'external' | 'manual' | null;
  format: PlanFormat | null;
  title: string;
  platforms: string[];
  at: string;
  reason: string | null;
  pillar: string | null;
  hook: string | null;
  cta: string | null;
  note: string | null;
  edited: boolean;
  by: 'go' | 'user' | 'external' | null;
  claimedAt: string | null;
  error: string | null;
  feedback: string | null;
  body: string | null;
  media: Array<{ url: string; kind?: string }>;
  assigneeId: string | null;
  assigneeName: string | null;
}

/**
 * Collaboration 範圍的行程表項目(目前只有 Go 生態系共用 X 帳號會用到)。
 * 跟 PublishEntry 的差異:以 contents 為主表,jobId/status 可能是 null
 * (auto_publish 關閉時 pending_review 的內容還沒有 publishing_jobs,但仍要能在行程表看到)。
 */
export interface CollaborationScheduleItem {
  contentId: string;
  title?: string | null;
  contentStatus: ContentStatus;
  platform: PublishingPlatform;
  jobId?: string | null;
  jobStatus?: PublishingJobStatus | null;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  externalPostId?: string | null;
  contentCreatedAt: string;
  genSource?: string | null;
  genCategory?: string | null;
  body?: string | null;
  hashtags?: string[] | null;
  imageUrl?: string | null;
  lastLogDetail?: string | null;
}

export interface PerformanceReport {
  id: string;
  publishingJobId: string;
  impressions: number;
  clicks: number;
  comments: number;
  shares: number;
  saves: number;
  likes?: number;
  engagementRate: number;
  capturedAt: string;
  rawMetrics?: Record<string, unknown>;
}

export type LearningRecordType = 'content_performance' | 'cta_effectiveness' | 'audience_engagement' | 'channel_insight' | 'other';
export type LearningRecordStatus = 'pending_review' | 'approved' | 'dismissed';

export interface LearningSupportingData {
  source?: string;
  doMore?: string[];
  doLess?: string[];
  winningHooks?: string[];
  weakCta?: string[];
  platform?: string;
  genSource?: string;
  do_more?: string[];
  do_less?: string[];
  winning_hooks?: string[];
  weak_cta?: string[];
  gen_source?: string;
}

export interface LearningRecord {
  id: string;
  brandId: string;
  recordType: LearningRecordType;
  insight: string;
  supportingData?: LearningSupportingData;
  relatedContentId?: string;
  generatedByAgentId: string;
  status?: LearningRecordStatus;
  createdAt: string;
}

export interface AnalyticsPost {
  job: {
    id: string;
    platform: string;
    publishedAt: string | null;
    externalPostId: string | null;
  };
  content: {
    id: string;
    title: string | null;
    genSource: string | null;
    genCategory?: string | null;
    predictedScore: number | null;
    body: string | null;
    cta: string | null;
  };
  perf: PerformanceReport | null;
  recent?: boolean;
}

export interface AnalyticsPayload {
  posts: AnalyticsPost[];
  suggestions: LearningRecord[];
  totals: { impressions: number; clicks: number; comments: number; shares: number; saves: number; likes: number };
  totalsAll?: { impressions: number; clicks: number; comments: number; shares: number; saves: number; likes: number };
  publishedCount: number;
  syncedCount: number;
  quality?: {
    published: number;
    synced: number;
    unsynced: number;
    zeroEngagement: number;
    engagedPosts: number;
    interactions: number;
    impressions: number;
    canLearn: boolean;
    reason: string;
    learnFrom?: string;
    thresholds?: {
      syncedMin: number;
      engagedMin: number;
      engagedShareMin: number;
      interactionsMin: number;
    };
    gaps?: string[];
  };
}

// ============================================================================
// Events(活動報名與報到)
// ============================================================================

export type EventStatus = 'draft' | 'open' | 'closed' | 'completed';
export type EventRegistrationStatus = 'registered' | 'cancelled';
export type EventReferrerCommissionType = 'percentage' | 'fixed';
export type EventFormFieldType = 'text' | 'number' | 'select' | 'textarea' | 'checkbox';

export interface EventFormField {
  key: string;
  label: string;
  type: EventFormFieldType;
  required?: boolean;
  options?: string[];
}

export interface EventEdmImage {
  id: string;
  label: string;
  url: string;
}

export interface EventRecord {
  id: string;
  brandId: string;
  campaignId?: string | null;
  slug: string;
  title: string;
  description?: string | null;
  location?: string | null;
  eventDate?: string | null;
  status: EventStatus;
  staffToken: string;
  formFields: EventFormField[];
  price?: number | null;
  priceLabel?: string | null;
  lineAddFriendUrl?: string | null;
  edmImages?: EventEdmImage[];
  createdAt: string;
  updatedAt: string;
  registrationCount?: number;
  checkedInCount?: number;
}

export interface EventSession {
  id: string;
  eventId: string;
  label: string;
  startsAt?: string | null;
  capacity?: number | null;
  sortOrder: number;
  registeredCount?: number;
  remaining?: number | null;
}

export interface EventReferrer {
  id: string;
  eventId: string;
  name: string;
  commissionType: EventReferrerCommissionType;
  commissionValue: number;
  isActive: boolean;
  sortOrder: number;
}

export interface EventRegistration {
  id: string;
  eventId: string;
  sessionId?: string | null;
  sessionLabel?: string | null;
  name: string;
  phone: string;
  email?: string | null;
  lineId?: string | null;
  referrerId?: string | null;
  referrerName?: string | null;
  referrerDisplayName?: string | null;
  customAnswers: Record<string, unknown>;
  qrToken: string;
  status: EventRegistrationStatus;
  source: 'web' | 'manual';
  checkedInAt?: string | null;
  createdAt: string;
}

export interface EventReferrerStat {
  referrerId: string | null;
  name: string;
  commissionType: EventReferrerCommissionType | null;
  commissionValue: number | null;
  isActive: boolean | null;
  registrationCount: number;
  checkedInCount: number;
  commissionAmount: number | null;
}

export interface EventStats {
  totalRegistrations: number;
  totalCheckedIn: number;
  checkInRate: number;
  sessions: { id: string; label: string; registeredCount: number; checkedInCount: number }[];
  referrers: EventReferrerStat[];
}

export interface ActivityLog {
  id: string;
  brandId?: string;
  collaborationId?: string;
  actorType: 'user' | 'ai_agent';
  actorUserId?: string;
  actorAgentId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  createdAt: string;
}

// ============================================================================
// Podcast(三小編熱門話題節目)
// ============================================================================

export type PodcastEpisodeStatus =
  | 'script_draft' | 'audio_generating' | 'ready_for_review'
  | 'approved' | 'rejected' | 'archived';

export interface PodcastScriptLine {
  order: number;
  segmentLabel: string;
  agentId: string;
  nickname: string;
  text: string;
  emotion: string;
}

export type PodcastEpisodeType = 'regular' | 'interview';

export interface PodcastEpisode {
  id: string;
  weekOf: string;
  episodeSeq: number;
  title: string | null;
  topicSummary: string | null;
  status: PodcastEpisodeStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  episodeType?: PodcastEpisodeType;
  guestId?: string | null;
  guestName?: string | null;
  guestHostSlug?: string | null;
  lineCount?: number;
  segmentsReady?: number;
  sourceSignalIds?: string[];
  script?: PodcastScriptLine[];
}

export interface PodcastSegment {
  id: string;
  segmentOrder: number;
  label: string;
  lines: PodcastScriptLine[];
  audioUrl: string | null;
  charCount: number | null;
  createdAt: string;
}

export interface PodcastAgentInfo {
  id: string;
  displayName: string;
  avatarColor: string | null;
  nickname: string | null;
  avatarUrl: string | null;
  characterTitle: string | null;
  brandSlug: string;
  brandName: string;
}

export type VideoSourceType = 'podcast_clip' | 'upload' | 'script';
export type VideoJobStatus =
  | 'analyzing' | 'strategy_review' | 'rendering_preview'
  | 'preview_review' | 'rendering_final' | 'ready' | 'rejected';

export interface VideoClipCandidate {
  id: string;
  hook: string;
  title: string;
  summary: string;
  strategy: string;
  estimatedSeconds: number;
  startLineOrder: number;
  endLineOrder: number;
  speakers: string[];
  cta: string;
  brandSlug: string | null;
}

export interface VideoStrategy {
  candidateId: string;
  title: string;
  hook: string;
  narrative: string;
  estimatedSeconds: number;
  subtitleStyle: 'large' | 'standard';
  cta: string;
  brandSlug: string | null;
}

export interface VideoEdlChunkLine {
  order: number;
  text: string;
}

export interface VideoEdlSegment {
  id: string;
  sourceKey: string | null;
  sourceUrl: string | null;
  startMs: number;
  endMs: number;
  speaker: string;
  brandSlug: string | null;
  text: string;
  fadeInMs: number;
  fadeOutMs: number;
  chunkLines?: VideoEdlChunkLine[];
}

export interface ShortScriptScene {
  order: number;
  speaker: string;
  line: string;
  visual?: string;
  sfx?: string;
}

export interface ShortScriptDoc {
  kind: 'short_script';
  title: string;
  series?: string;
  hook: string;
  cta: string;
  scenes: ShortScriptScene[];
  rawText: string;
  source?: 'web' | 'line' | 'seed';
}

export interface VideoJob {
  id: string;
  sourceType: VideoSourceType;
  status: VideoJobStatus;
  brandId: string | null;
  podcastEpisodeId: string | null;
  contentId: string | null;
  title: string | null;
  sourceMediaKey: string | null;
  sourceMediaUrl: string | null;
  consentScribe: boolean;
  candidates: VideoClipCandidate[];
  selectedCandidateId: string | null;
  strategy: VideoStrategy | null;
  transcript?: ShortScriptDoc | unknown;
  edl: VideoEdlSegment[] | null;
  srt: string | null;
  previewUrl: string | null;
  finalUrl: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  episodeTitle?: string | null;
  brandSlug?: string | null;
}

export type PodcastGuestStatus = 'pending' | 'cloning' | 'ready' | 'failed';

export type HelpExtractStatus = 'pending' | 'ready' | 'failed';
export type HelpPublishStatus = 'draft' | 'published' | 'archived';
export type HelpTicketStatus = 'new' | 'contacted' | 'resolved' | 'cancelled';

export interface HelpRoleOption {
  id: string;
  label: string;
}

export interface CsKnowledgeDocument {
  id: string;
  brandId: string;
  title: string;
  fileUrl: string | null;
  fileName: string | null;
  mimeType: string | null;
  extractedText: string | null;
  extractStatus: HelpExtractStatus;
  publishStatus: HelpPublishStatus;
  pagePaths: string[];
  roles: string[];
  createdAt: string;
  publishedAt?: string | null;
}

export interface HelpCitation {
  title: string;
}

export interface HelpChatResult {
  sessionId: string;
  answer: string;
  answered: boolean;
  citations: HelpCitation[];
  suggestedFollowups: string[];
  questionKind?: 'unrelated' | 'personal' | 'cannot_do' | 'operation';
  sources?: Array<{ title: string; kind: 'mcp' | 'docs' }>;
}

export interface HelpTicket {
  id: string;
  brandId: string;
  sessionId: string | null;
  role: string | null;
  pagePath: string | null;
  source: 'web' | 'liff' | 'admin';
  name: string;
  phone: string;
  email: string | null;
  lineId: string | null;
  requestNote: string;
  transcriptSnapshot: { role: string; content: string }[];
  status: HelpTicketStatus;
  followupNote: string | null;
  staffReply: string | null;
  repliedAt: string | null;
  learnedDocumentId: string | null;
  contactedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface HelpSettings {
  brandId: string;
  widgetKey: string;
  welcomeByRole: Record<string, string>;
  origins: string[];
}

export interface HelpSessionPreview {
  id: string;
  role: string;
  pagePath: string | null;
  source: string;
  createdAt: string;
  preview: string;
}

/** 訪談來賓(聲音已 Clone 到 ElevenLabs) */
export interface PodcastGuest {
  id: string;
  name: string;
  title: string | null;
  bio: string;
  voiceId: string | null;
  status: PodcastGuestStatus;
  errorMessage: string | null;
  consentConfirmedAt: string;
  organizationId?: string | null;
  createdAt: string;
}

export type NetworkContactSource = 'event' | 'business_card' | 'line_chat' | 'manual' | 'csv';
export type NetworkContactStatus = 'pending_review' | 'verified' | 'archived';

export type BrandPlaceKind = 'property' | 'site' | 'store' | 'event' | 'contact';

export interface BrandPlace {
  id: string;
  brandId: string;
  kind: BrandPlaceKind;
  name: string;
  address: string | null;
  lat: number | null;
  lng: number | null;
  externalRef: string | null;
  source: string;
  note: string | null;
  meta: Record<string, unknown>;
  geocodeStatus: string;
  createdAt: string;
  updatedAt: string;
}

export type NearbyKind =
  | 'convenience'
  | 'bus'
  | 'transit'
  | 'landmark'
  | 'school'
  | 'health'
  | 'park'
  | 'daily';

export interface NearbyPoi {
  id: string;
  kind: NearbyKind;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
  extra?: string;
}

export interface NetworkContact {
  id: string;
  brandId: string;
  name: string;
  nameEn: string | null;
  company: string | null;
  title: string | null;
  phone: string | null;
  phoneDigits: string | null;
  email: string | null;
  lineId: string | null;
  lineUserId: string | null;
  website: string | null;
  address: string | null;
  industry: string | null;
  specialties: string[];
  serviceRegions: string[];
  yearsExperience: number | null;
  acceptsDispatch: boolean | null;
  chambers: string | null;
  notes: string | null;
  rawOcr: string | null;
  cardImageUrl: string | null;
  source: NetworkContactSource;
  sourceRef: string | null;
  eventId: string | null;
  registrationId: string | null;
  status: NetworkContactStatus;
  confidence: number | null;
  extra: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  eventTitle?: string | null;
}

export interface NetworkStats {
  total: number;
  pendingReview: number;
  verified: number;
  fromEvents: number;
  fromCards: number;
  fromLine: number;
  acceptsDispatch: number;
}

/** 品牌小編 1:1 工作台 */
export interface BrandEditorPersona {
  agentId: string | null;
  nickname: string;
  characterTitle: string;
  avatarUrl: string | null;
  temperament: string;
  catchphrase: string;
  focus: string;
  voiceId: string | null;
  color: string;
}

export interface EditorDeskContext {
  pressCoverages: Array<{
    id: string; outlet: string; headline: string; publishedOn: string | null;
    status: string; summary: string | null; articleUrl: string | null; keyQuotes: string[];
  }>;
  pressReleases: Array<{ id: string; title: string; status: string; updatedAt?: string }>;
  documents: Array<{ id: string; title: string; sourceType: string }>;
  assets: Array<{ id: string; caption: string | null; fileUrl: string | null }>;
  schedule: Array<{
    id: string; title: string | null; platform: string; status: string;
    scheduledAt: string | null; body: string | null; imageUrl: string | null;
  }>;
  queue: Array<{
    id: string; title: string; status: string; targetPlatform: string;
    body: string | null; imageUrl: string | null;
  }>;
}

export interface EditorDraftCard {
  contentId: string;
  contentVersionId: string;
  platform: string;
  title: string;
  body: string;
  hashtags: string[];
  imageUrl: string | null;
  status: string;
  scheduledAt?: string | null;
}

export interface EditorToolResult {
  ok: boolean;
  tool: 'list_context' | 'draft_post' | 'schedule_post' | 'list_schedule';
  summary: string;
  context?: EditorDeskContext;
  draft?: EditorDraftCard;
  drafts?: EditorDraftCard[];
}

export interface EditorChatMessage {
  id: string;
  role: string;
  content: string;
  toolName: string | null;
  createdAt: string;
}

export interface EditorDeskPayload {
  editor: BrandEditorPersona;
  brand: { id: string; slug: string; name: string };
  context: EditorDeskContext;
  digest: string;
  firstMessage: string;
  voiceEnabled: boolean;
  convaiConfigured: boolean;
}

export type SeoPriority = 'P0' | 'P1' | 'P2' | 'P3';
export type SeoFindingCategory =
  | 'indexability'
  | 'on_page'
  | 'content'
  | 'structured_data'
  | 'aeo'
  | 'trust'
  | 'internal_linking';

export interface SeoPageSnapshot {
  url: string;
  status: number | null;
  finalUrl: string | null;
  title: string | null;
  titleLength: number;
  metaDescription: string | null;
  metaLength: number;
  h1: string[];
  canonical: string | null;
  robotsMeta: string | null;
  ogTitle: string | null;
  ogImage: string | null;
  jsonLdTypes: string[];
  wordCount: number;
  hasNoindex: boolean;
  error?: string;
}

export interface SeoFinding {
  id: string;
  category: SeoFindingCategory;
  priority: SeoPriority;
  title: string;
  impact: string;
  evidence: string;
  recommendation: string;
  url?: string;
  contentTopic?: string;
}

export interface SeoContentGap {
  topic: string;
  angle: string;
  primaryKeyword?: string;
  relatedTerms?: string[];
  category?: 'pain' | 'product' | 'policy' | 'trust' | 'talk';
  searchIntent?: 'informational' | 'solution';
  audience?: 'consumer' | 'merchant';
  reason: string;
  priority: SeoPriority;
}

export interface SeoRecommendation {
  title: string;
  detail: string;
  owner: 'engineering' | 'content' | 'brand';
  priority: SeoPriority;
}

export interface SeoAudit {
  id: string;
  brandId: string;
  siteUrl: string;
  healthScore: number;
  summary: string;
  beginnerReport: string;
  pages: SeoPageSnapshot[];
  findings: SeoFinding[];
  contentGaps: SeoContentGap[];
  recommendations: SeoRecommendation[];
  scoreBreakdown: Record<string, number>;
  createdAt: string;
}

export interface SeoTopic {
  topic: string;
  angle: string;
  primaryKeyword?: string;
  relatedTerms?: string[];
  category?: string;
  searchIntent?: string;
  audience?: string;
  coverage?: 'open' | 'draft' | 'published';
  matchedTitle?: string;
}

export interface SeoReportPayload {
  siteUrl: string | null;
  productUrl?: string | null;
  topics: SeoTopic[];
  audit: SeoAudit | null;
  history: SeoAudit[];
}
