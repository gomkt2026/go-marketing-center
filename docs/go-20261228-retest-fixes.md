# Go 行銷中心：上線前剩餘修正（對照 80a5b7b）

## 正式資料庫

| 檔案 | 狀態 |
|------|------|
| 094–097 | 已確認 |
| **098** Buffer permalink、清掉 webhook `Authorization:` 前綴 | 本輪已套用 |

Homigo 產稿 401 原因：驗證值存成整段 `Authorization: Bearer ...`，Go 又加了一次 Bearer。已修正送出格式，並清掉庫裡的前綴。

## 本輪

1. 海巡設定每日上限寫入 `brands.reply_daily_limit`，發送也用這個數字；0 停止
2. 暫停寫入失敗會丟錯，不通知已暫停；FB／IG／Threads 可恢復
3. `get_threads_reply_brief` 與 `patrol_scan` 附 `patrol_search_driver`
4. 產稿通知驗證格式修正；可送不觸發製作的測試通知
5. 跨品牌／訪談 Podcast 通知組織審核 bot；組織管理者可管理成員
6. 重試通知帶 `retry` 與 `noticeId`／`noticeKey`
7. 退回修改通知原製作 AI
8. Buffer 各平台連結寫回 `buffer_publish_queue.permalink`
9. 漏送含從未建立通知的行程；重送失敗會回錯誤
10. 影片核准後排程失敗會顯示原因；編輯帶入平台與時間；完整網址可手機預覽
11. 會議同品牌同平台多篇用不同 client_key
12. 海巡不再建立舊式 agent_tasks；通知失敗畫面顯示
13. 設定頁拿掉 24 小時 15 則等舊說明
