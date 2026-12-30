# 00. GO 行銷中心現況整體架構

> **本文件已由 2026-12-30 版取代。** 請改讀 [go-architecture-for-muse.md](go-architecture-for-muse.md)。  
> 本篇停在 2026-12-24，其中「工作台」「審核固定 Grokbot」「migration 到 082」已過期。若與新文件或程式衝突，以新文件與程式為準。

> 本文件描述**目前程式與部署真正在跑的系統**。  
> 早期設計見 [01-principles.md](01-principles.md) 至 [09-api-roadmap.md](09-api-roadmap.md)；操作與維運見 [10-user-manual.md](10-user-manual.md)、[11-ops-manual.md](11-ops-manual.md)。  
> 若舊文件與本篇衝突，以本篇與程式為準。

更新日期：2026-12-24（已過期）

---

## 1. 系統定位

GO Marketing Center（GO 行銷中心）是多品牌行銷作業系統：品牌知識、內容產製、排程發布、官網、客服、成效與外部 Agent 都在同一套後台運作。

核心原則仍沿用 [01-principles.md](01-principles.md)：

- 每個品牌有自己的人格與知識，禁止混用
- AI 負責蒐集、分析、產稿與提案
- 人類負責最終決策與重大發布確認
- 決策與操作留下可回溯紀錄

### 目前品牌

種子與遷移中的啟用品牌：

| slug | 名稱 | 組織（migration 078 預設） |
|---|---|---|
| `homigo` | Homigo | 匠管 |
| `taskgo` | TaskGo | 匠管 |
| `washgo` | Washgo | 匠管 |
| `fixercowork` | FIXERCOWORK | GO 集團（其餘未歸匠管的品牌） |
| `bbbox` | 和居家居／BB BOX | GO 集團（其餘未歸匠管的品牌） |

品牌可再從後台新增。新品牌預設 `automation_mode = off`。

### 自動化模式

依固定時段、新聞情報自動產稿已停用，所有品牌的內容都從統一行程產生（見 4.4）。`brands.automation_mode` 欄位保留，但不再決定要不要產稿或發布。

審核 Agent 目前固定為 Grokbot（migration 082）。製圖 Agent 可選 `grokbot` 或 `muse`（`brands.media_agent`）。

---

## 2. 總體架構

```mermaid
flowchart TD
  Browser[ReactSPA] --> Pages[CloudflarePages]
  Public[公開頁與官網] --> Pages
  Agents[MuseGrokbotMCP] --> Mcp["/mcp"]
  Pages --> Functions[PagesFunctions]
  Mcp --> Functions
  Functions --> Neon[NeonPostgreSQL]
  Functions --> R2[R2_MEDIA]
  Functions --> KV[KV_CACHE]
  Scheduler[go-marketing-scheduler] --> Queue[brand-jobsQueue]
  Queue --> Scheduler
  Scheduler --> Neon
  Scheduler --> Social[Threads_FB_IG_X]
  WebsiteWorker[website-publicWorker] --> PublicSite["/api/public/site"]
  VideoRenderer[video-rendererContainer] --> VideoApi["/api/video-jobs"]
```

請求分成四條入口：

1. **後台 SPA**：登入後打 `/api/*`，由 Pages Functions 讀寫 Neon。
2. **公開頁**：官網首頁、活動報名、客服 widget、`/s/:brand/*` 等，多數不需 session。
3. **MCP**：Muse、Grokbot、Cursor 等用 API 金鑰打 `/mcp`。
4. **排程 Worker**：cron 產每週行程建議、照行程產稿、發布、回收成效；重工作丟進 Queue。

媒體檔放 R2。熱路徑短快取放 KV。官網自訂網域由獨立 Worker 轉給主站，不持有資料庫密鑰。短影音 FFmpeg 在獨立渲染容器，不進 Pages Function。

---

## 3. 技術層

### 3.1 前端

- 技術：React 18、Vite、TypeScript、React Router、Framer Motion
- 進入點：[src/App.tsx](../src/App.tsx)
- 側選單：[src/components/layout/nav.ts](../src/components/layout/nav.ts)
- 本機：`npm run dev`（Vite `5173`），`/api` 與 `/mcp` proxy 到 `8788`

未登入看公開首頁。登入後：

- `super_admin` 進 `/office` 行銷中心
- 品牌帳號進自己的 `/:brand/workspace`

後台頁面包在 `ProtectedRoute` + `AppShell`。品牌範圍頁 URL 帶 slug，例如 `/taskgo/contents`。

### 3.2 API 與共用邏輯

Cloudflare Pages Functions：

- 路由：`functions/api/*`
- MCP：`functions/mcp.ts` → `/mcp`
- 公開官網：`functions/s/[slug]/[[path]].ts` → `/s/:brand/*`
- 共用模組：`functions/_shared/`（生成、發布、審閱、MCP、官網、客服、LINE、快取）

品牌 API 由 [functions/api/brands/_middleware.ts](../functions/api/brands/_middleware.ts) 檢查 session，並用 session 內的 `brandSlugs` 判斷能否進入該品牌。其他模組也有各自的 `_middleware.ts`（內容、活動、會議、提案、主控台等）。

環境變數與 binding 定義在 [functions/_shared/env.ts](../functions/_shared/env.ts)、[wrangler.toml](../wrangler.toml)。密鑰只放 Cloudflare secret 或本機 `.dev.vars`。

### 3.3 資料庫

- Neon Serverless PostgreSQL
- 連線邏輯：[functions/_shared/db.ts](../functions/_shared/db.ts)
- Pages 預設走 Neon HTTP（`DATABASE_URL`）
- 只有 `USE_HYPERDRIVE=1` 且存在 Hyperdrive binding 時，才改走 Hyperdrive TCP
- Neon 若仍開 scale-to-zero，不要開 Hyperdrive，避免喚醒時整批 500

Schema 基準是 [db/schema.sql](../db/schema.sql)。後續變更在 `db/migrations/`，目前到 `082_review_media_and_archive.sql`。078 的組織、Agent、Website Studio 表以 migration 為完整定義；`schema.sql` 文末有對照註解。

### 3.4 儲存與快取

| Binding | 資源 | 用途 |
|---|---|---|
| `MEDIA` | R2 `go-marketing-media` | AI 產圖、素材、影片等媒體 |
| `CACHE` | KV | workspace、desk、slots、品牌列表等熱路徑短 TTL |
| `HYPERDRIVE` | Hyperdrive → Neon direct | 可選的資料庫連線加速 |
| `BRAND_JOBS` | Queue `go-marketing-brand-jobs` | scheduler 的每週建議、照行程產稿、發布工作 |

Pages 與 scheduler 共用 R2、KV、Hyperdrive。Queue 的 producer／consumer 在 scheduler。

### 3.5 Workers 與渲染

| 元件 | 位置 | 職責 |
|---|---|---|
| 主站 | Cloudflare Pages `go-marketing-center` | SPA + Functions API + `/mcp` + `/s/:brand` |
| 排程 | [workers/scheduler](../workers/scheduler/wrangler.toml) | cron、Queue、每週建議、照行程產稿、發布、情報、成效、Podcast 逐字稿、晨會 |
| 官網自訂網域 | [workers/website-public](../workers/website-public/wrangler.toml) | 把 host／path 轉給主站 `/api/public/site` |
| 短影音渲染 | [workers/video-renderer](../workers/video-renderer/README.md) | 讀 edit pack，輸出 preview／final mp4，回寫 `/api/video-jobs/:id/render-result` |

### 3.6 部署

[.github/workflows/deploy.yml](../.github/workflows/deploy.yml) 在推送 `Ben` 或 `main` 時：

1. `npm run build` 後部署 Pages
2. 部署 `go-marketing-scheduler`
3. 部署 `go-marketing-website-public`

本機完整 API：先 `npm run build`，再 `npx wrangler pages dev dist --port 8788`，另開 Vite。細節見 [11-ops-manual.md](11-ops-manual.md)。

### 3.7 AI 模型分工

| 用途 | 路徑 |
|---|---|
| 社群發文文案 | 有 Anthropic 金鑰走 Claude Haiku，失敗退回 OpenAI 文字模型（[social-llm.ts](../functions/_shared/social-llm.ts)） |
| 品牌問答、客服等需理解上下文的對話 | Claude Sonnet（[claude.ts](../functions/_shared/claude.ts)） |
| 官網 SEO 長文 | 優先 OpenAI JSON mode，金鑰失效才改 Claude |
| 產圖 | OpenAI 圖片模型；有品牌素材時優先本地合成，不重繪原圖 |
| Podcast／語音 | ElevenLabs；逐字稿可由排程產生，語音由後台人工觸發 |

用量寫入 `llm_usage`，管理者可在 `/settings/usage` 查看。

---

## 4. 產品模組與主流程

側選單以 [nav.ts](../src/components/layout/nav.ts) 為準，順序是品牌工作流，再加成效與設定。

### 4.1 登入後入口

| 角色 | 進入 |
|---|---|
| 集團管理者 `super_admin` | `/office` 行銷中心 |
| 品牌帳號 | `/:brand/workspace` 儀表板 |
| 主控台 | `/agents`（品牌 × Muse／Grokbot 狀態、任務、收件匣） |

### 4.2 品牌六步工作流

```mermaid
flowchart LR
  Intel[品牌智慧] --> Inspire[靈感]
  Inspire --> Desk[工作台]
  Desk --> Schedule[行程表]
  Schedule --> Website[官網]
  Website --> Cs[客戶與客服]
  Cs --> Analytics[成效]
```

| 步驟 | 側選單 | 主要路徑 | 做什麼 |
|---|---|---|---|
| 儀表板 | 儀表板 | `/:brand/workspace` | 該品牌工作區總覽 |
| ① 品牌智慧 | 品牌智慧 | `/:brand/intelligence` | 品牌知識、AI 問答、版本 |
|  | 分頁 | `/:brand/brand-settings`、`/posting-times`、`/social` | 上線檢查、偏好的發文時段、直發帳號 |
| ② 靈感 | 靈感 | `/:brand/inspire` | 靈感、時事 `/market`、熱門 `/trending` |
| ③ 工作台 | 工作台 | `/:brand/contents` | 草稿、審閱、Threads 佇列 |
| ④ 行程表 | 行程表 | `/:brand/schedule` | 每週建議、製作中、待審與已排內容；發布紀錄 `/publishing` |
| ⑤ 官網 | 官網 | `/:brand/website` | Studio 編輯；SEO 長文 `/seo`、場域地圖 `/geo` |
| ⑥ 客戶與客服 | 客服、活動 | `/:brand/help`、`/:brand/events` | 客服資料庫、報名；人脈 `/network` |
| 成效 | 成效分析 | `/:brand/analytics` | 成效與持續學習 `/learning` |
| 設定 | 帳號與品牌 | `/settings` | 帳號、品牌、MCP `/settings/mcp`、Token 成本 |

其他工具（多數僅管理者）：做圖 `/media`、短影音 `/shorts`、Homigo 教學片 `/tutorials`、行銷活動、AI 會議室、決策中心、Podcast、人設、簡報、品牌合作、時間軸、總覽、工班拍片、匠城遊戲。和居家居會隱藏部分跨品牌工具，Podcast／簡報走品牌專屬頁。

### 4.3 品牌上線流程

1. **新增品牌**（設定 → 帳號與品牌）：選組織。
2. **品牌問答**（品牌智慧）：AI 逐題建立品牌卡，寫入品牌智慧、產圖風格、客服草稿。資料在 `brand_interviews`。
3. **品牌設定中心**：檢查品牌智慧、產圖風格、發文管道；產生 Muse／Grokbot 金鑰與設定包。
4. **主控台**：看 Agent 狀態、派任務、處理待回覆。
5. **官網工作台**：用品牌資料產 Studio 官網，或接外部官網（L0–L3）。

### 4.4 內容生命週期

```mermaid
flowchart TD
  Sources[品牌資料 成效 情報 外部AI 人工] --> Plan[品牌行程的建議]
  Plan -->|採用| Generate[Go 產生 外部AI產生 現有素材]
  Generate --> Review[審閱]
  Review --> Schedule[排程]
  Schedule --> Publish[發布]
  Publish --> Insights[成效回收]
  Insights --> Learn[持續學習]
  Learn -.-> Plan
```

1. **行程**：每個品牌只有一份，資料是 `pending_confirmations` 的一列，還沒交稿時 `status = revise`，進度在 `payload.plan.stage`（[plan-items.ts](../functions/_shared/plan-items.ts)）。台灣週五 10:00 到週日，排程替每個品牌產下一週建議（[weekly-plan.ts](../functions/_shared/weekly-plan.ts)），行程表也能手動產。外部 AI 用 MCP `get_schedule`、`suggest_schedule_item` 讀寫同一份。
   使用者採用時選「Go 產生」（[plan-produce.ts](../functions/_shared/plan-produce.ts)）、「外部 AI 產生」（`claim_schedule_item` 領取，`submit_pending_post` 帶 `schedule_item_id` 交回）或「使用現有素材」。三種都回到同一列，`status` 變成 `pending`。工作台、靈感、MCP `draft_post`、主控台任務仍可手動產稿。
2. **審閱**：內容進工作台。Grokbot 可領 `review` 任務並回報 `submit_review_decision`。人類仍可在後台批准、修改、退回。
3. **排程**：通過的內容寫入 `publishing_jobs`，行程表可見。
4. **發布**：品牌若已接 Buffer（`publish_channel = buffer`），核准後由 GO 呼叫該品牌 Buffer API 排程，一篇內容預設拆成 FB／IG／Threads 三則。尚未接 Buffer 的品牌才走舊的 GO 直發。Grok Bot 不持有 Buffer Key。細節見 [integrations/buffer/personal-api.md](integrations/buffer/personal-api.md)。
5. **成效**：Buffer 品牌由 GO 每日把 Buffer 指標存回資料庫；舊直發品牌仍回收近 28 天 Insights，寫入 `performance_reports`。
6. **學習**：產出 `learning_records` 建議。學習紀錄不直接改寫品牌核心知識。

建議和待審都沒有發布單，發布程式讀不到，所以不會自動發布。

### 4.5 官網

細節見 [website-studio/02-架構資料庫API.md](website-studio/02-架構資料庫API.md)。

- 編輯：`/:brand/website` → `/api/brands/:slug/website`
- 發布：寫入不可變快照 `website_versions.snapshot`
- 公開：`/s/:brand/*` 由 Pages Function 渲染已發布快照
- 自訂網域：`go-marketing-website-public` 轉 `GET /api/public/site?host=&path=`
- Renderer：[functions/_shared/website-render.ts](../functions/_shared/website-render.ts) 只吃快照
- 動態區塊（最新文章、活動、媒體報導、AI 客服）輸出當下讀資料，發文後不必重發整站
- SEO 長文：自動輪流發布已停用。手動產生、核准後寫入 `website_posts`

### 4.6 公開面

不需後台登入的主要入口：

| 路徑 | 用途 |
|---|---|
| `/`、`/welcome`、`/en`、`/ja` | 公開首頁與語系 |
| `/go-posting`、`/proof`、`/show`、`/jiangcheng`、`/center` | 產品公開頁 |
| `/briefings`、`/crews` | 簡報、工班名錄 |
| `/e/:slug`、`/e/:slug/ticket`、`/checkin` | 活動報名、票券、報到 |
| `/s/:brand/*` | Studio 官網 |
| `/api/public/help/widget` | 產品內嵌客服小幫手 |
| `/api/public/game/*` | 匠城遊戲 |
| `/watch/office` | 行銷中心公開直播頁 |
| `/privacy` | 隱私權 |

客服 widget 只依該品牌、該角色已發布文件回答操作問題，不連產品真實案件。導入說明見 [13-product-help-handbook.md](13-product-help-handbook.md)。

---

## 5. 權限與外部整合

### 5.1 人類角色

`users.role` 與 `brand_members.role`：

| 角色 | 範圍 |
|---|---|
| `super_admin` | 所有品牌與集團工具 |
| `brand_manager` | 所屬品牌，可決策 |
| `brand_editor` | 所屬品牌，可編草稿與提交審閱 |
| `viewer` | 依授權唯讀 |

組織層：`organizations`、`organization_members`，品牌以 `brands.organization_id` 歸屬。

登入：

- 環境變數中的管理者帳密對上後，以資料庫 `super_admin` 使用者建立 session
- 品牌帳號用 `users.username` + `password_hash`（PBKDF2）
- Session cookie 名稱 `gmc_session`，HttpOnly，有效 7 天

早期 [05-permissions.md](05-permissions.md) 仍可參考角色矩陣；組織、品牌帳號、MCP 金鑰以本篇與程式為準。

### 5.2 MCP

- 端點：`POST /mcp`（JSON-RPC）
- 驗證：`x-api-key` 或 `Authorization`，金鑰存在 `mcp_api_keys`
- 個人／集團金鑰：可用 `MCP_TOOLS`（列品牌、讀脈絡、成效、產草稿、排程、掛素材等）
- 品牌 Agent 金鑰：綁一個品牌與 `muse` 或 `grokbot`，額外開放 `AGENT_MCP_TOOLS`
- 呼叫紀錄：`mcp_tool_calls`；上傳暫存：`mcp_upload_tokens`
- 後台設定頁：`/settings/mcp`

品牌 Agent 常用工具：`list_ready_posts`、`claim_post`、`report_publish_result`、`answer_customer`、`list_tasks`、`claim_task`、`report_progress`、`submit_review_decision`、Threads 回覆相關工具。

### 5.3 外部 Agent

每個品牌可接 Muse、Grokbot：

- `brand_agent_connectors`：能力、webhook、人設
- `agent_tasks` / `agent_task_events`：任務與進度
- `agent_inbox`：待回覆、人工接手
- 任務種類：`instruction`、`post`、`draft`、`reply`、`card`、`video`、`review`

主控台 `/agents` 與 `/api/agents/*` 負責任務派送與狀態。

### 5.4 社群與通訊

| 整合 | 用途 |
|---|---|
| Buffer | 各品牌 Personal API Key；GO 負責排程發文、媒體上傳、成效與自家留言 |
| Threads | 舊直發與 Insights；接 Buffer 後社群貼文不再由 GO 直發 |
| Facebook／Instagram | 舊直發與 Insights；接 Buffer 後社群貼文不再由 GO 直發 |
| X | Go 生態系共用帳號發文與 token 續期 |
| LINE OPS | 審閱通知、成效查詢、管理者 Bot |
| LINE 人脈 Bot | FIXERCOWORK 人脈收件與配對，預設品牌 `fixercowork` |

社群 token 加密後存在資料庫。安全政策在 `social_safety_policy`，API 請求紀錄在 `social_api_requests`。

### 5.5 其他外部服務

- 官網 ingest：品牌可設定 ingest URL／加密金鑰，環境變數可當備援
- Cesium ion：場域地圖 3D
- Cloudflare API：Website Studio 自訂網域與 SSL
- Google News／台灣媒體 RSS：市場情報與品牌名監測

---

## 6. 排程與資料地圖

### 6.1 Scheduler cron

時區以 UTC 表示；括號內為台灣時間。定義見 [workers/scheduler/wrangler.toml](../workers/scheduler/wrangler.toml)，執行見 [workers/scheduler/src/index.ts](../workers/scheduler/src/index.ts)。

| Cron（UTC） | 台灣時間 | 工作 |
|---|---|---|
| `15 */3 * * *` | 每 3 小時第 15 分 | 蒐集市場情報、品牌名監測寫入新聞匣、回收成效並產學習建議 |
| `45 * * * *` | 每小時第 45 分 | 為高分情報產三平台草稿 |
| `*/30 * * * *` | 每 30 分鐘 | 整點提前產下一檔內容並丟 Queue；每 tick 補漏檔並發布到期工作；半點可跑 Threads 回覆 |
| `30 18 * * *` | 每天 02:30 | 清理超過 31 天的 R2 生成圖、更新 Threads token、輪流產官網 SEO 長文 |
| `0 23 * * 1,4` | 週二、五 07:00 | 產生 Podcast 逐字稿 |
| `0 0,6,12,18 * * *` | 08:00／14:00／20:00／02:00 | 行銷中心晨會；02:00 只留方向 |

Queue 訊息種類（[brand-jobs.ts](../functions/_shared/brand-jobs.ts)）：`generate_threads`、`generate_offtopic`、`generate_game`、`generate_theme`、`generate_short`、`catchup_brand`、`reply_round`、`publish`。consumer 一次一則、最多 4 路並行、失敗重試 3 次。

手動除錯可打 scheduler 的 `?task=`（需 secret）。正式環境不要把 secret 寫進文件或前端。

### 6.2 資料表分組

完整欄位以 [db/schema.sql](../db/schema.sql) 與 `db/migrations/` 為準。

**身分與組織**  
`users`、`brand_members`、`organizations`、`organization_members`、`user_line_bindings`、`line_bind_codes`

**品牌知識**  
`brands`、`brand_versions`、`brand_documents`、`brand_assets`、`brand_audiences`、`brand_personas`、`brand_rules`、`brand_visuals`、`brand_image_prompts`、`brand_channels`、`brand_posting_slots`、`brand_keywords`、`brand_seo_topics`、`brand_histories`、`brand_examples`、`brand_interviews`、`brand_places`、`brand_social_accounts`

**情報、會議、決策、合作**  
`market_signals`、`meetings`、`meeting_participants`、`meeting_messages`、`meeting_summaries`、`proposals`、`proposal_options`、`decisions`、`collaborations`、`collaboration_brands`、`collaboration_briefs`、`ai_agents`、`agent_roles`、`agent_permissions`

**內容與發布**  
`campaigns`、`campaign_brands`、`contents`、`content_versions`、`content_assets`、`content_reviews`、`publishing_jobs`、`publishing_logs`、`performance_reports`、`learning_records`、`activity_logs`、`audience_daily`

**官網 Studio（078）**  
`websites`、`website_pages`、`website_sections`、`website_versions`、`website_domains`、`website_posts`、`website_redirects`、`seo_audits`

**外部 Agent 與 MCP（076–078）**  
`mcp_api_keys`、`mcp_tool_calls`、`mcp_upload_tokens`、`brand_agent_connectors`、`agent_tasks`、`agent_task_events`、`agent_inbox`

**客服、人脈、活動、營運**  
`cs_knowledge_documents`、`product_help_*`、`network_contacts`、`line_network_inbox`、`events`、`event_sessions`、`event_referrers`、`event_registrations`、`press_releases`、`press_coverages`、`posting_inquiries`、`crew_leads`、`crew_video_requests`

**媒體、Podcast、遊戲、行銷中心**  
`video_jobs`、`podcast_episodes`、`podcast_segments`、`podcast_guests`、`game_*`、`office_settings`、`office_standups`、`office_suggestions`、`agent_activity`、`agent_findings`、`llm_usage`、`editor_sessions`、`threads_reply_targets`

078 之後與現況特別相關的變更：

- 076 MCP 金鑰
- 077 LLM 用量
- 078 組織、自動化模式、Muse／Grokbot、品牌問答、Website Studio
- 079–082 媒體任務、Muse Threads 巡察、來源時段、審核媒體與封存

---

## 7. 目錄地圖

```
/
├── docs/                     設計、操作、客服、官網文件
├── db/schema.sql             資料庫基準
├── db/migrations/            累積遷移（目前到 082）
├── db/seed.sql               品牌與初始資料
├── src/                      React 後台與公開頁
├── functions/api/            Pages Functions API
├── functions/_shared/        生成、發布、MCP、官網、客服等共用邏輯
├── functions/mcp.ts          MCP 入口
├── functions/s/              公開 Studio 官網
├── workers/scheduler/        排程與 Queue
├── workers/website-public/   官網自訂網域轉發
├── workers/video-renderer/   短影音 FFmpeg 容器
├── data/brands/              品牌原始行銷文件
└── .cursor/skills/           小編口吻、產圖、短影音、教學片
```

---

## 8. 文件地圖

| 文件 | 用途 | 與現況關係 |
|---|---|---|
| [00-system-architecture.md](00-system-architecture.md) | 現況整體架構 | 本篇，總覽入口 |
| [01-principles.md](01-principles.md) | 七大原則 | 仍適用 |
| [02-domain-model.md](02-domain-model.md) | 早期 Domain Model | 核心實體仍在，後續模組未全列入 |
| [03-database.md](03-database.md) | 早期資料庫說明 | 基準表仍可參考，078 後新表以 migration 為準 |
| [04-information-architecture.md](04-information-architecture.md) | 側選單與 IA | 2026-12 有重整說明，實際選單以 `nav.ts` 為準 |
| [05-permissions.md](05-permissions.md) | 權限 | 角色仍在，組織／品牌帳號／MCP 見本篇 |
| [06-brand-intelligence.md](06-brand-intelligence.md) | 品牌智慧 | 原則仍適用，問答上線流程見本篇 |
| [07-collaboration.md](07-collaboration.md) | 品牌合作 | 合作工作區仍在 |
| [08-brand-markdown-spec.md](08-brand-markdown-spec.md) | 品牌知識 MD 規格 | 編譯快照仍用 |
| [09-api-roadmap.md](09-api-roadmap.md) | 早期 API 缺口 | 多數已實作，清單過期 |
| [10-user-manual.md](10-user-manual.md) | 品牌經營者操作 | 部分流程已改為六步工作流 |
| [10-events.md](10-events.md) | 活動報名 | 仍適用 |
| [11-ops-manual.md](11-ops-manual.md) | 開發／維運 | 部署與效能仍可參考，API 清單過期 |
| [12-ecosystem-x-channel.md](12-ecosystem-x-channel.md) | 生態系 X 頻道 | 仍適用 |
| [13-product-help-handbook.md](13-product-help-handbook.md) | 客服 widget 導入 | 仍適用 |
| [integrations/](integrations/README.md) | 品牌產品系統對接總則與溝通稿 | Homigo 產品說明 MCP；Buffer Personal API 見 integrations/buffer |
| [website-studio/](website-studio/02-架構資料庫API.md) | 官網 Studio | 仍適用 |
| [help/](help/taskgo/_IMPORT.md) | 三品牌產品操作文件 | 客服知識來源 |

### 已知文件落差

- [README.md](../README.md) 仍保留 V1 敘述（假資料前端、AI 尚未整合）。現況請先讀本篇。
- [11-ops-manual.md](11-ops-manual.md) 架構概覽與 API 清單未涵蓋 MCP、Agent、官網、Queue。
- [04-information-architecture.md](04-information-architecture.md) 與 [nav.ts](../src/components/layout/nav.ts) 的分組名稱不完全相同。
- [10-user-manual.md](10-user-manual.md) 仍寫單一共用管理員帳號；程式已支援品牌帳號登入。

本篇只做現況總覽。舊文件保留，不在這次全面改寫。
