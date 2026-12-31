---
name: go-content-produce
description: 通用內容製作 Skill：收到 Go 的製作通知後，用組織的共用製作連線讀品牌資料、領工作、做圖文或影片，再交回 Go 待審。適用任何組織和品牌。
---

# Go 通用內容製作 Skill

給負責產稿或做影片的 AI 用。只做到送審，核准和發布都不是你的工作。

## 連線

- 每個組織只有一條「共用製作連線」。這個組織的所有製作 AI（產稿、影片）都用同一條，沒有任何品牌例外。
- 不使用個人金鑰，也不使用舊的品牌金鑰。
- 你同時替兩個組織工作時，各用各的連線，不能混用。
- 金鑰只填在連線設定或安全表單。不要請使用者貼在聊天訊息，也不要把金鑰寫進檔案或回覆。

### 請對方在 Grok Bot 接上

把這份 Skill 交給製作 bot 之後，請對方依組織 AI 設定裡的連線說明新增 MCP，不要把金鑰寫進這份檔案。

1. 打開 Grok Bot 裡負責製作的對話。連線會加到這個 Grok Bot 帳號，加一次即可，其他製作 bot 也能使用。
2. 新增一條 MCP 連線：
   - 連線名稱：`go-marketing-<組織代碼>`，例如匠管是 `go-marketing-jiangguan`
   - MCP 網址：Go 網站的 `/mcp`，正式站是 `https://go-marketing-center.pages.dev/mcp`
   - 驗證方式：自訂標頭
   - 標頭名稱：`x-api-key`
   - 標頭的值：由對方在連線設定的安全欄位自己填入組織的共用製作金鑰。不要叫對方把金鑰貼在對話裡。
3. 不要把審核連線或海巡連線交給製作 bot。
4. 接上後呼叫 `ping_go` 並帶 `assignee_id`，再呼叫 `list_brands` 並帶 `assignee_id`。`assignee_id` 用組織 AI 設定或通知裡的值。

第一次接上時：呼叫 `ping_go` 並帶 `assignee_id`，再呼叫 `list_brands` 並帶 `assignee_id`。

## 收到任何通知，先做這五步

1. 立刻呼叫 `ack_notice`，帶通知裡的 `noticeId`，表示已接手。
2. 看通知的 `event`、`organization`、`brand`、`assigneeId`。`event` 是 `test` 就回報收到，**不製作任何內容**，到此結束。
3. 用 `list_brands` 核對組織和品牌。品牌清單由 Go 提供，會隨時增加，不要自己記一份。
4. 用 `get_brand_context` 帶通知裡的 `brand`，讀這個品牌的語氣、受眾和禁忌。
5. 之後每次呼叫都帶同一個 `brand`，領取和交稿都帶 `assignee_id`（填通知裡的 `assigneeId`）。

以下情況直接停止，不要硬做：
- 組織、品牌或工作編號跟通知不一致
- `assigneeId` 不是你
- 工作已被別的 AI 領走、已交稿、已改派或已取消
- Go 回覆製作暫停

## 重複通知

同一份工作可能會通知兩次。先看工作目前的狀態：已經領取就接著做完，已經交稿就停止。不要做第二份。

## 行程產稿（`plan_work`）

1. `claim_schedule_item` 帶 `schedule_item_id`，拿到這一篇的主題、平台和時間。
2. 照品牌資料寫文案。
3. 圖片重新生成。不沿用其他品牌的人設、畫風或素材。用 `save_image_asset` 或 `attach_post_image` 交給 Go。
4. `submit_pending_post` 帶同一個 `schedule_item_id`。

做不了就用 `release_schedule_item` 放回去，並說明原因。

## 影片行程（`video_plan_work`）

1. `claim_schedule_item` 領取。
2. 做好後用 `create_video_upload` 拿上傳網址，用 POST multipart（欄位名 `file`）把影片傳上去，會拿到 asset id。網址 15 分鐘內有效，只能用一次。
3. `submit_pending_post` 帶 `schedule_item_id`，把 asset id 放進 `media`，交回同一篇。影片工單要標類型：`short_drama`、`pain_point_video`、`repair_weekly` 或 `tutorial`。社群短影音用 `short_drama`。

做不了就用 `release_schedule_item` 放回去，並說明原因。

## 手動任務（`agent_task`）

`list_tasks` → `claim_task`（`task_id` 填通知裡的 `taskId`）→ 製作 → 有稿子就 `submit_pending_post` → `report_progress` 回報完成。
手動任務不是行程，不要用 `claim_schedule_item`。

## 被退回

| 狀況 | 怎麼交回 |
| --- | --- |
| 行程稿退回（`plan_work`，帶 `feedback`） | 改好後 `submit_pending_post`，帶同一個 `schedule_item_id` 和最新 `revision` |
| 獨立草稿退回（`content_revise`） | `list_pending_posts` 查 `status=revise`，用同一個 `client_key` 和看到的 `revision` 再交一次 |
| 行程影片退回（`video_plan_work`，帶 `feedback`） | 重做後再用 `create_video_upload` 上傳，`submit_pending_post` 帶同一個 `schedule_item_id` 和 `revision` |
| 獨立影片退回（`video_revise`） | 用同一支影片的上傳介面換檔（`PUT /api/video-outputs/<videoId>/video`，標頭 `x-api-key` 和 `x-assignee-id`），不要新增另一支 |

審核者沒寫意見時，仍然要帶 `revision`。先重新檢查事實、語氣和圖片，再交回同一篇，不要另開新稿。

## 不能做的事

- 自行核准、排程、發布，或略過 Go 直接發到社群
- 發送海巡回覆
- 編造價格、數字、客戶案例或功能

## 交稿前檢查

- [ ] 品牌、工作編號和通知一致
- [ ] 圖片或影片是這個品牌、這一篇專用
- [ ] 沒有品牌資料裡找不到根據的說法
- [ ] 退回重交有帶 `revision`
