# Go 行銷中心：PR #20 重測修正（合併追蹤）

對照 `main`。**已合併請勿重做。**

## PR #21 已上線

- [x] 海巡：通知前先寫 `patrol_notified_revision`；手動重試才清領取
- [x] 領取重檢上限／間隔／時段／7 天／暫停
- [x] revision 審核（decide_pending、SEO、網頁海巡）
- [x] `threads-desk` 掃描依 `patrol_search_driver`
- [x] GO 關鍵字產稿 → `notifyReplyReview`
- [x] 退回修改預設仍通知製作 AI

## 本輪（4、6、7、10–13 + 立即海巡 UI）

| # | 項目 | 狀態 |
|---|------|------|
| 4 | 平台暫停：Buffer 補送、`promotePost`／scheduler Go 直發前檢查；配額讀不到 fail-closed（`post-limits`、`social-safety`） | 完成 |
| 4 | 帳號暫停 UI（`ThreadsAccountsPanel` 各平台） | 既有 |
| 6 | 手機審核 URL：`mobile_review_tokens`、`/api/public/mobile-review/[token]`、影片／待審通知、`list_pending_videos` | 完成 |
| 7 | 組織海巡 MCP 工具（`agent-hub`）；`patrol_search_driver`、Threads @帳號（`PatrolSettingsCard`） | 完成 |
| 7 | Go 海巡 → 審核 bot；掃描 `notifyPatrolScanWork` | 完成 |
| 10 | 發布結果通知審核 bot：Buffer、`publish-channel`、scheduler Go 直發、Agent `report_publish_result` | 完成 |
| 11 | 連接我的 AI：`/api/brands/:slug/bot-notices`、重送、漏送行程列表（`BotNoticesCard`） | 完成 |
| 12 | 社群收件匣 API + webhook + 會議室 execute-plan 進待審通知；Podcast 試聽通知 | 完成（FB/IG 即時 webhook 需 Meta 訂閱，用 `/api/webhooks/social-inbox` 手動／中繼） |
| 13 | 新組織開通：`BrandsOnboardPanel` + `go-content-produce` Skill | 完成 |

## UI

- [x] Threads 海巡：「請 Muse 海巡」→「**立即海巡**」；文案改為 GO／海巡專員；掃描主動 `notifyPatrolScanWork`

## 正式 DB

| 順序 | 檔案 |
|------|------|
| 095 若未跑 | `095_reply_approved_revision.sql` |
| **本輪** | **`096_social_inbox_mobile_review.sql`** |

## 仍依賴外部設定（非程式缺口）

- Meta 留言／私訊即時推送需 App 訂閱後轉打 `POST /api/webhooks/social-inbox`
- Neon 手動套用 migration；push 不跑 SQL