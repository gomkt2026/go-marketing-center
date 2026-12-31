# GO 行銷中心完整架構（給 Muse）

日期：2026-12-30  
用途：讓外部 AI 理解 Go 現在怎麼運作。若舊文件與本篇衝突，以本篇與程式為準。  
舊總覽 `docs/00-system-architecture.md` 停在 2026-12-24，其中「工作台」「審核固定 Grokbot」「migration 到 082」已過期。

---

## 1. 系統是什麼

GO 行銷中心是多組織、多品牌的行銷作業系統。

它負責：

- 品牌知識
- 行程建議
- 派工製作
- 待審
- 核准後發布
- 海巡留言
- 官網、客服、成效

核心原則：

- 每個品牌有自己的人格與知識，禁止混用
- AI 負責蒐集、分析、產稿、提案、執行已核准的發送
- 人負責最終核准
- 沒核准的內容不會發布
- 決策與操作留下紀錄

正式站：`https://go-marketing-center.pages.dev`

---

## 2. 組織與品牌

層級：

1. 上帝視角：`super_admin`
2. 組織：一個客戶或公司，例如匠管 `jiangguan`、GO 集團 `go-group`
3. 品牌：例如 `homigo`、`taskgo`、`washgo`、`bbbox`、`fixercowork`

規則：

- 品牌代碼 `brands.slug` 全系統唯一
- 一個品牌只屬於一個組織
- 組織金鑰只能看到該組織啟用中的品牌
- 不同組織的稿、審核、海巡不能混在一起
- 品牌換組織後，舊通知會取消

呼叫工具時：

- 組織由金鑰決定，不是 AI 自己說了算
- 品牌用通知裡的 `brand` 或 `brand_slug`
- 若有填 `organization`，必須對上這個組織的 slug、id 或名稱
- 貼文、回覆用自己的 id 查出品牌再核對

---

## 3. 技術架構

```mermaid
flowchart TD
  Browser[後台網頁] --> Pages[CloudflarePages]
  Agents[外部AI_MCP] --> Mcp["/mcp"]
  Pages --> Fn[PagesFunctions]
  Mcp --> Fn
  Fn --> Neon[NeonPostgreSQL]
  Fn --> R2[R2媒體]
  Fn --> KV[KV快取]
  Scheduler[排程Worker] --> Queue[brand-jobs]
  Queue --> Scheduler
  Scheduler --> Neon
  Fn --> Buffer[各品牌Buffer]
  Scheduler --> Buffer
```

四條入口：

1. 後台 SPA：登入後打 `/api/*`
2. 公開頁：官網、活動、客服 widget
3. MCP：`POST /mcp`，金鑰放 `x-api-key` 或 `Authorization`
4. 排程 Worker：每週建議、Go 產稿、發布、海巡派單、重送通知

儲存：

- Neon：主資料庫。免費額度緊，不要加高頻輪詢
- R2：圖片、影片
- KV：短快取

部署：推 `main` 或 `Ben` 會建置 Pages 並部署 scheduler。資料庫 migration 要手動執行，push 不會自動跑 SQL。目前 migration 到 `104_notice_ack_and_ops.sql`。

---

## 4. 人每天怎麼操作

側選單以 `src/components/layout/nav.ts` 為準。日常四步：

1. 總覽 `/:brand/workspace`
2. 行程表 `/:brand/schedule`
3. 待審 `/:brand/contents`
4. 發布紀錄 `/:brand/publishing`

其他常用頁：

- 海巡設定 `/:brand/patrol`
- 留言紀錄 `/:brand/thread-replies`
- 品牌「AI 與通知」`/:brand/ai-connect`：唯讀，真正設定在組織
- 組織 AI 設定 `/settings/org-ai`

待審頁會出現：

- Go 做的稿
- 外部 AI 交回的稿
- 自己上傳被退回的稿
- 官網文章
- 影片成品
- 海巡留言回覆

待審是空的，不代表沒事。還沒採用的建議、已派工還沒交稿，都不會出現在待審，要去行程表看。

Homigo 走新送審流程。舊的 Go 社群稿會被收起來，現在要審的是新送來的稿和影片。

---

## 5. 內容主流程

```mermaid
flowchart TD
  Suggest[每週建議] --> Adopt[人在行程表採用]
  Adopt --> Make{誰製作}
  Make -->|簡易版| GoMake[Go寫文案做圖]
  Make -->|外部AI版| ExtMake[外部AI領取並交稿]
  GoMake --> Review[待審]
  ExtMake --> Review
  Review --> Human{人核准?}
  Human -->|否| Revise[退回修改]
  Human -->|是| Buffer[Buffer依時間發布]
```

步驟：

1. 台灣週五 10:00 到週日，排程替每個品牌產下一週建議。行程表也可手動產。
2. 建議不會自動製作。人要在行程表採用。
3. 簡易版若開了「自動製作」且有填每月上限，排好主題可直接交給 Go。外部 AI 版仍要先採用。
4. 採用後：
   - 簡易版：Go 製作，完成後進待審
   - 外部 AI 版：Go 直送通知給負責的製作 AI
5. 製作 AI 用 `claim_schedule_item` 領取，做好後用 `submit_pending_post` 交回同一篇。
6. 交稿後進入待審。此時還沒發布。
7. 人在待審頁、LINE 或審核 bot 核准。
8. 核准後由該品牌 Buffer 發布。Grok Bot 不持有 Buffer Key，也不開 Buffer 網頁發文。

同一品牌只有一份行程。資料在 `pending_confirmations`：

- 還沒交稿：`status = revise`，進度在 `payload.plan.stage`
- 已交稿待審：`status = pending`
- 建議和待審都沒有發布單，所以不會被發布程式讀到

退回修改必須帶看到的 `revision`。內容改過後，舊版本不能核准。

---

## 6. 兩種製作方式

組織在「組織 AI 設定」選擇，整個組織共用。

### 簡易版 `go`

- Go 寫文案、做圖
- 審核走 LINE
- 人在 LINE 或待審頁核准
- 不用接外部 AI
- 短影音由人自己上傳

### 外部 AI 版 `external`

- Go 派工
- 外部 AI 做圖文和影片
- 審核走組織的審核 bot，例如品牌秘書
- 單一品牌仍可另外開 LINE 通知

切換狀態：

- `legacy`：還沒改用組織設定，品牌仍走舊接法
- `switching`：切換中，新工作先暫停
- `active`：已改用組織設定

---

## 7. 外部 AI 怎麼接 Go

外部 AI 版目前是直送，不是一個 bot 收全部再轉交。

### 7.1 三條連線

每個組織三把金鑰，一把只屬於一個組織：

| 連線 | 誰用 | 能做什麼 | 不能做什麼 |
|---|---|---|---|
| 共用製作連線 | 內容工坊、影片／短劇編導 | 讀行程、領工作、交稿 | 核准、發布、海巡發送 |
| 審核連線 | 品牌秘書 | 看待審、等人同意後核准或退回 | 自己做稿後直接當核准 |
| 海巡連線 | 海巡專員 | 搜尋、交回覆草稿、領已核准回覆、回報 | 核准回覆或貼文 |

Grok Bot 的連線是帳號共用。設定上仍應把審核金鑰只給品牌秘書。

製作工具有 10 個必須帶 `assignee_id`，值用通知裡的 `assigneeId`。因為製作連線是組織共用，Go 要靠這個辨識是哪個製作 AI。

### 7.2 通知是直送

每個 bot 要自己的 webhook 網址和驗證資料。Go 直接叫醒負責的那個 bot。

| 工作 | 送給誰 |
|---|---|
| 產稿 `plan_work`、改稿 | 該篇負責的產稿 AI |
| 影片 `video_plan_work`、`video_revise` | 影片 AI；沒設就用產稿 AI |
| 待審 `review_draft`、`video_review`、`reply_review` | 審核 bot |
| 海巡掃描 `patrol_scan`、發送 `reply_send` | 組織的海巡 AI |

一個組織目前只能設一個海巡 bot。不要為每個品牌再掛一個海巡 bot。

按「立即海巡」時，若品牌選的是海巡專員搜尋，Go 會直接通知海巡 AI。海巡通知沒接好，按鈕不會派出。

通知內容會帶：

- `organization`、`organizationId`、`organizationName`
- `brand`、`brand_slug`、`brandId`、`brandName`
- `noticeId`
- 製作類另有 `assigneeId`、`assigneeName`

常見事件：

- 製作：`plan_work`、`video_plan_work`、`video_revise`、`content_revise`、`agent_task`
- 審核：`review_draft`、`video_review`、`reply_review`、`podcast_listen`、`social_inbox`
- 海巡：`patrol_scan`、`reply_send`、`reply_expired`、`reply_handoff_missing`
- 其他：`publish_result`、`pending_decided`、`budget_alert`、`account_paused`、`test`

Grok Bot 回 HTTP 200 只代表收下。Go 會把通知標成已送出，並等 AI 呼叫 `ack_notice` 回報接手。逾時未回條會顯示未回應，並重送一次。

Webhook 網址和驗證資料要由人從 Grok Bot 例行工作複製，bot 不能自己把密鑰寫進 Go。

### 7.3 常見角色對照

這是使用者實際在 Grok Bot 裡的分工，不是 Go 資料表名稱：

| 使用者看到的 bot | 對 Go 的角色 |
|---|---|
| 品牌秘書 | 審核 bot |
| 內容工坊 | 產稿 AI |
| 短劇生成編導 | 影片 AI |
| 海巡專員 | 海巡 AI |
| 品牌長 | Go 沒有這個欄位，屬內部協調 |

品牌長不必跟 Go 串接。

---

## 8. 審核規則

- 做事的 AI 不能核准
- 核准只走品牌秘書，或人在待審頁、LINE
- 人沒有明確說核准，不能呼叫核准工具
- 核准、退回、修改都要帶看到的 `revision`
- 網頁和手機看同一份資料，不能重複發布
- 舊的未發送海巡回覆不會自動補發，要人再按一次

審核連線常用工具：

- `list_pending_posts`
- `approve_and_schedule_post`
- `reject_or_revise_post`
- `update_pending_post`
- `list_pending_videos`
- `approve_video_output`
- `return_video_output`
- `list_pending_replies`
- `approve_threads_reply`
- `send_threads_reply`
- `skip_threads_reply`

回覆使用者時，最上方寫「品牌名稱｜文章審核」「品牌名稱｜影片審核」或「品牌名稱｜留言審核」。

---

## 9. 海巡

海巡是選用功能。品牌要先在海巡設定開啟。

流程：

1. 到了海巡時間，或人按「立即海巡」
2. Go 通知海巡專員，或由 Go 自己搜尋，視品牌設定
3. 海巡專員用該品牌 Threads 帳號找公開貼文，交回覆草稿
4. 草稿進入待審，通知品牌秘書
5. 人同意後，秘書核准
6. Go 通知海巡專員發送
7. 海巡專員用該品牌自己的 Threads 帳號原文發送，再回報連結或失敗原因

海巡連線工具：

- `list_patrol_brands`
- `get_threads_reply_brief`
- `submit_threads_reply_candidates`
- `list_approved_threads_replies`
- `publish_threads_reply`
- `report_threads_reply`

限制：

- 只能發已核准、版本一致的回覆
- 同一則只發一次，不可改字
- 回覆間隔至少約 30 分鐘
- 發送時段為台北 09:00–22:00
- 每日上限看品牌設定，常見 3 到 5 則；設 0 就是停止
- 海巡金鑰不能核准
- 不同組織不能共用海巡連線

回報成功時必須帶實際發送的 Threads 帳號。Go 會核對是否等於品牌綁定帳號；不符會標異常、通知人，且不計入正常完成。同一個 Grok Bot 帳號的 bot 共用瀏覽器登入，所以品牌帳號不能搞混。

Muse 可以做個人用途的海巡，但不能當多客戶的標準做法。多客戶標準做法是有 webhook 的海巡專員。

---

## 10. 發布

- 多數品牌 `publish_channel = buffer`
- 每個品牌用自己的 Buffer 帳號和 Personal API Key
- 一篇內容預設拆成 Facebook、Instagram、Threads
- 核准後才會進入 Buffer
- 教學片只存素材庫，不送 Buffer
- 成效由 Go 從 Buffer 收回

細節見 `docs/integrations/buffer/personal-api.md`。

---

## 11. 排程

定義見 `workers/scheduler/wrangler.toml`。為了節省 Neon，頻率已降低。

| Cron（UTC） | 做什麼 |
|---|---|
| `*/15 * * * *` | 發布到期貼文、產 Go 已採用的稿、每週建議、重送失敗通知、處理已核准海巡回覆 |
| `15 * * * *` | 海巡派單、待審提醒、卡住的發布單 |
| `15 */3 * * *` | 市場情報、成效、學習建議 |
| `30 18 * * *` | 清理舊資料、續期 Threads token |
| `0 23 * * 1,4` | Podcast 逐字稿 |
| `0 0,6,12,18 * * *` | 行銷中心晨會 |

不要為了讓 AI 自己來拿工作而加高頻輪詢。每次 MCP 呼叫都會讀寫 Neon。

---

## 12. 權限

| 角色 | 範圍 |
|---|---|
| `super_admin` | 全部品牌與管理工具 |
| `brand_manager` | 所屬品牌，可核准 |
| `brand_editor` | 所屬品牌，可編草稿 |
| `viewer` | 唯讀 |

組織管理者在 `organization_members`。

MCP 金鑰種類：

- 組織製作金鑰
- 組織審核金鑰
- 組織海巡金鑰
- 舊的品牌金鑰：組織切成 `active` 後停用
- 個人金鑰：已轉換組織只能讀，不能寫
- 外部 AI 只拿對應角色的組織金鑰：製作、審核、海巡分開，不給全通金鑰

金鑰只放連線設定或安全表單。不要貼在聊天、檔案或回覆裡。

---

## 13. 其他模組

這些不是日常發文主線，但系統裡有：

- 品牌智慧、靈感、時事、熱門
- 官網 Studio、SEO 長文、場域地圖
- 客服資料庫與產品說明
- 成效、持續學習、品牌建議
- Podcast、短影音、Homigo 教學片
- 活動報名、人脈、工班影片
- LINE 審核與通知

內容只從品牌行程產生。依固定時段、新聞情報自動產稿已停用，不要加回來。

---

## 14. 給 Muse 的工作規則

若你要協助這個系統：

1. 先確認組織和品牌，不要混用 Homigo、TaskGo、Washgo 或其他品牌資料。
2. 沒看到核准，不要發布，也不要叫別人發布。
3. 製作只做到交回 Go 待審。
4. 海巡只發送已核准回覆，並使用該品牌自己的 Threads 帳號。
5. 不要建議改成輪詢。
6. 不要建議一個 bot 做完全部。海巡要開瀏覽器，負擔和帳號都不同。
7. 不要建議每個品牌各掛一個海巡 bot。
8. 舊文件若寫「工作台」「審核固定 Grokbot」「品牌各自接 Muse／Grokbot」，以本篇為準。
9. 改系統前先看現行程式，不要只看 2026-12-24 的舊架構文件。

---

## 15. 2026-12-30 已補上的項目

- 通知回條：AI 收到後呼叫 `ack_notice`，沒回報就顯示未回應
- 失敗原因改寫成人看得懂的句子
- 總覽、待審空白時提示下一步
- 海巡回報時核對 Threads 帳號
- 卡住的派工、待審、海巡會先提醒 bot，再通知人
- 每週建議會帶入該品牌近 4 週成效
- 舊架構文件已標記由本篇取代

設定頁合作說明若還沒補，不要當成已完成。

已決定不做：

- 取消人核准
- 一個 bot 收全部通知再轉交
- 合併三條連線
- 每個品牌各設一個海巡 bot
- 用輪詢取代 webhook

---

## 16. 重要程式位置

| 用途 | 位置 |
|---|---|
| 側選單 | `src/components/layout/nav.ts` |
| 組織 AI 設定 | `functions/_shared/org-ai-settings.ts` |
| 通知直送 | `functions/_shared/bot-notify.ts` |
| MCP 入口 | `functions/mcp.ts` |
| 組織工具分流 | `functions/_shared/org-produce-tools.ts` |
| 行程 | `functions/_shared/plan-items.ts` |
| 待審 | `functions/_shared/pending-flow.ts` |
| 海巡交接 | `functions/_shared/reply-handoff.ts` |
| 排程 | `workers/scheduler/src/index.ts` |
| 製作 Skill | `.cursor/skills/go-content-produce/SKILL.md` |
| 審核 Skill | `.cursor/skills/go-content-review/SKILL.md` |
| 交接操作手冊 | `docs/org-ai-grokbot-handoff.md` |
