# Go 行銷中心：剩餘修正清單（2026-12-28）

> 對照基準：`main` 已合併 PR [#18](https://github.com/gomkt2026/go-marketing-center/pull/18)（海巡 v3）、[#19](https://github.com/gomkt2026/go-marketing-center/pull/19)（影片製作通知與海巡清單）。  
> **已完成項目請勿重做。** 正式環境需手動執行 migration（push 不會跑 SQL）。

---

## 營運：正式資料庫

| 順序 | 檔案 | 說明 |
|------|------|------|
| 若尚未執行 | `db/migrations/093_patrol_notify_and_limits.sql` | 海巡 bot、`patrol_search_driver`、`approved_at`／`revision`、上限等 |
| 必跑（093 已存在時） | `db/migrations/094_video_produce_notice_kind.sql` | `bot_notices.kind` 允許 `video_produce` |
| 本輪 PR | `db/migrations/095_reply_approved_revision.sql` | `approved_revision`、`patrol_notified_revision`（領取三方版本比對） |

驗收（Neon）：

```sql
SELECT conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE conrelid = 'bot_notices'::regclass AND contype = 'c';

SELECT column_name FROM information_schema.columns
WHERE table_name = 'threads_reply_targets' AND column_name IN ('approved_at', 'revision');
```

---

## 已部署（不列入待辦）

- 海巡專員／審核／產稿三軌；`notifyPatrolReplySend`、`patrol_bots`
- 組織海巡 MCP 金鑰：`list_approved_threads_replies`、`publish_threads_reply`、`report_threads_reply`
- 48h 自動 handoff／過期；卡海巡掃描恢復；領取逾時 `pending_confirm`
- `brands.reply_daily_limit`、台北日計數（handoff／MCP brief 部分路徑）
- 暫停帳號時 `cancelBufferQueueItem` 真刪 Buffer
- 設定頁：手機審核、海巡專員、影片製作通知（選填）與 webhook 測試
- `list_approved_threads_replies`：組織、品牌、Threads 帳號、狀態、`approvedAt`、`revision`
- 影片行程 `format=video` → `video_produce`；影片退回 → 製作通知；完成待審仍 → 審核 bot

---

## 優先修正（1–5）

### 1. 海巡交接順序與失敗重送

**檔案：** `functions/_shared/reply-handoff.ts`、`functions/_shared/bot-notify.ts`

| 子項 | 狀態 | 說明 |
|------|------|------|
| 先可領取再通知 | 待做 | 應先寫入 `sending`（可 `claim`），再呼叫海巡 webhook；目前多為通知成功後才改 `sending`，易競態 |
| 重試對齊狀態 | 待做 | `retryBotNotices` 存在，但重送成功／失敗與 `threads_reply_targets.handoff_detail`、是否可領取需一致 |
| 手動重試清領取 | 待做 | 使用者確認未發送並重試時，清除 `claimed_at`、`claimed_by_key_id` 後再通知 |
| 改文案重審 | 部分 | Muse 入庫改字 → revision+1、回 `pending` 已有；手動重試與全路徑一致待定 |

### 2. `claimReplyForPatrol` 領取當下再驗

**檔案：** `functions/_shared/reply-handoff.ts`、`functions/_shared/reply-limits.ts`

| 子項 | 狀態 | 說明 |
|------|------|------|
| revision | 待做 | 領取時比對通知上的版本 |
| 每日上限、30 分鐘、09:00–22:00 | 待做 | 多在 handoff；領取時應重驗 |
| 已交接未回報計入配額 | 待做 | `sending` 未 `replied` 計入日上限／間隔 |
| 帳號暫停、過期、`pending_confirm` | 待做 | 領取時拒絕並回傳原因 |
| 原文 7 天 | 待做 | 改為原文發布時間，非 `created_at` |

### 3. 核准／退回／拒絕一律檢查 revision

**檔案：** `pending-flow.ts`、`mcp-tools.ts`、`agent-hub.ts`、`threads-muse-replies.ts`

| 子項 | 狀態 | 說明 |
|------|------|------|
| `decidePending`、貼文 MCP | 部分 | 貼文路徑多已要求 revision |
| `approve_threads_reply` | 待做 | MCP 核准留言應強制帶 revision |
| `decide_threads_reply` | 待做 | 品牌 Agent 仍可核准；海巡連線應禁止或移除核准分支 |
| `submit_review_decision` | 待查 | 與 revision 對齊 |

### 4. 暫停帳號與海巡上限 UI

**檔案：** `account-pause.ts`、`buffer-publish.ts`、`publish-channel.ts`、各發布 worker、前台行程／海巡頁

| 子項 | 狀態 | 說明 |
|------|------|------|
| Buffer 品牌各平台暫停 | 待做 | 非僅 `platform=buffer` 一筆 |
| 發布前檢查 paused | 待做 | Buffer 佇列、補送、Go 直發 |
| 自動暫停條件 | 待做 | 僅警告／限流／驗證；配額讀不到則停發並報錯 |
| 上限 UI 統一 | 待做 | 移除「0 = 不限制」、舊預設 12 則文案；與 `reply_daily_limit` 一致 |

### 5. 影片審核與製作

**檔案：** `bot-notify.ts`、`video-outputs.ts`、`mcp-tools.ts`、`pending-flow.ts`

| 子項 | 狀態 | 說明 |
|------|------|------|
| `brand_slug` 欄位 | 待做 | 製作通知統一附 `brand_slug`（保留 `brand`、`brandName`） |
| 手機播放網址 | 待做 | 獨立影片審核通知與 `list_pending_videos`：同版本、可過期、可撤銷的播放 URL |
| 已指定平台核准發布 | 待做 | 核准一次依原排程；教學片只歸檔 |
| 貼文內影片標籤 | 待做 | 一般貼文送審含影片 → 標「影片審核」 |

---

## 其他通知與審核（6–11）

### 6. 組織海巡 MCP 與設定

| 子項 | 狀態 | 說明 |
|------|------|------|
| 組織海巡工具擴充 | 待做 | `get_threads_reply_brief`、`submit_threads_reply_candidates`；仍不可核准貼文／產稿 |
| Threads 帳號名設定 | 待做 | 僅填 `@帳號` 的海巡設定 UI／API |
| `patrol_search_driver` | 待做 | 品牌選 Go 搜尋 vs Agent／專員（DB 已有，缺 UI） |

### 7. Go 自動海巡 → 審核 bot

| 子项 | 狀態 | 說明 |
|------|------|------|
| `threads-reply-round` 通知審核 | 待做 | Go 產候選 → `notifyReplyReview` |
| 移除產稿重複通知 | 待做 | `submit_threads_reply_candidates` 勿再 `notifyGrokbotWebhook` 審核稿 |

### 8. 退回通知製作 AI

| 子項 | 狀態 | 說明 |
|------|------|------|
| 文章／草稿／影片退回 | 部分 | 影片退回製作已有；文章與草稿待全系統 |
| Go 派工通知 | 待做 | 手動建立 Agent 任務時主動 webhook |

### 9. 發布結果通知審核 bot

| 子項 | 狀態 | 說明 |
|------|------|------|
| Buffer／Go 直發 | 待做 | 成功／失敗皆通知審核 bot（品牌、類型、連結或錯誤） |

### 10. 「連接我的 AI」通知紀錄

| 子項 | 狀態 | 說明 |
|------|------|------|
| 通知時間軸 | 待做 | 每則：時間、結果、失敗原因 |
| 漏送行程重送 | 待做 | 列出仍有效漏送並可重送 |

### 11. 留言／客服／會議室／Podcast

| 子項 | 狀態 | 說明 |
|------|------|------|
| FB／IG／Threads 留言與提及 | 待做 | 審核 bot：核准／改稿／略過，核准後發送並回報 |
| 客服與私訊 | 待做 | 私訊不公開；計數與公開海巡分開 |
| AI 會議室貼文 | 待做 | 統一待審 + 審核 bot |
| Podcast | 待做 | 試聽通知；通過保存、不自動公開 |

---

## 新組織開通（12）

| 子項 | 狀態 | 說明 |
|------|------|------|
| 開通精靈 | 待做 | 組織 + 第一品牌 → 資料 → Go／自有 AI → Buffer → 試做審核 |
| 通用製作 Skill | 待做 | 可共用的內容製作 Skill 文件／範本 |

---

## 建議實作順序

1. **#1–2**（交接順序 + claim 重驗）— 線上競態與配額風險最高  
2. **#3**（revision + 關閉海巡核准捷徑）  
3. **#4–5**（暫停／上限 UI、影片播放 URL）  
4. **#6–10**（MCP、通知覆蓋、設定頁紀錄）— 可拆多個 PR  
5. **#11–12**（新產品面，單獨里程碑）

---

## 修訂紀錄

| 日期 | 說明 |
|------|------|
| 2026-12-28 | 初版：對照 PR #18–19 與 `go-20261228-remaining-fixes` 附件 |