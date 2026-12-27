---
name: go-content-produce
description: 通用內容製作 Skill：用 GO MCP 讀行程、領單、submit_pending_post 交稿。新品牌開通後可複製給外部 AI。
---

# GO 通用內容製作 Skill

## 適用

- 品牌已在 GO 開通，審核 bot／製作 webhook 已設定
- 你的 AI 已接上品牌 MCP 金鑰

## 流程

1. `ping_go` 確認連線
2. `get_schedule` 看近期待製作（或等 `plan_work` 通知）
3. `claim_schedule_item` 領單
4. 依品牌語氣產圖文／影片，**不要自行核准或發布**
5. `submit_pending_post` 交回同一 `schedule_item_id`（帶 revision 若被退回）

## 手動任務

- 通知事件是 `agent_task`，帶 `taskId`
- 用 `list_tasks` → `claim_task` → 完成後 `report_progress`
- 不要當成 `plan_work` 或 `video_plan_work`

## 獨立草稿退回

- 事件是 `content_revise`
- 用 `list_pending_posts` 且 `status=revise`，改好後用同一個 `client_key` 再 `submit_pending_post`，並帶上看到的 `revision`

## 影片

- 行程 `format=video` 走 `video_produce` 通知
- 完成後用品牌影片 Skill 或上傳介面送 `preview_review`
- 審核用 `list_pending_videos`／`approve_video_output`（須 revision）

## 禁止

- 略過 GO 直接發社群
- 核准自己的稿
- 海巡金鑰核准貼文或產品牌長文

## 開通後檢查

- [ ] Buffer 或 Go 直發已就緒
- [ ] 審核 bot webhook 測試成功
- [ ] 試做一篇送審並在 GO 核准