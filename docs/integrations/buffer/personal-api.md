# Buffer Personal API 對接說明

- 對象：品牌負責人、維運
- 日期：2026-12-24
- 官方文件：https://developers.buffer.com/

GO 行銷中心用各品牌自己的 Buffer Personal API Key 排程發文。Grok Bot 只產稿、回寫 GO，不持有 Buffer Key，也不開 Buffer 網頁發文。

---

## 1. 為什麼用 Personal API Key

Buffer 有兩種接法：

| 方式 | 能做什麼 | 這次是否採用 |
|---|---|---|
| Personal API Key | 發文、上傳媒體、讀成效、讀／回自家留言 | 採用 |
| OAuth App Client | 可代其他 Buffer 帳號操作，但不能讀成效，也不能用 Engagement API | 不採用 |

成效（`insightsRead`）與自家留言（`engagements:read` / `engagements:write`）官方限定只有 Personal API Key 能用。

Key 是帳號層級，不能鎖單一 Buffer 組織。所以每個品牌用自己的免費 Buffer 帳號，一把 Key 只對一個品牌。

---

## 2. 每個品牌要準備什麼

1. 註冊該品牌自己的 Buffer 免費帳號。
2. 在 Buffer 網頁後台接好 3 個頻道：Facebook、Instagram、Threads。不要在 GO 裡綁 Meta 帳號來發文。
3. 打開 Buffer：**Settings → API**，建立 Personal API Key。
4. 建立時勾齊這些權限：
   - `posts:read`、`posts:write`
   - `assets:read`、`assets:write`（2026-12-03 之後才有；舊 Key 要重做）
   - `engagements:read`、`engagements:write`
   - `insightsRead`
5. 把 Key 貼到 GO：**品牌設定 → Buffer 發布**。
6. GO 會加密儲存，畫面只顯示已設定／未設定，不會再顯示完整 Key，也不會把 Key 回給 MCP 或寫進 log。

免費方案注意：

- 同時最多 3 個頻道，剛好 FB + IG + Threads。
- 每個社群網路終身最多換 8 個不同頻道，斷開過的也算。不要拿正式帳號亂綁測試粉專。
- 每個頻道同時最多 10 篇已排程。滿了會先留在 GO，等發出後再補。
- 成效大約每天更新一次；免費方案向 Buffer 彙總最多回查 31 天。GO 會把數字存回自己的資料庫。

---

## 3. GO 實際怎麼呼叫 Buffer

Endpoint：

- GraphQL：`https://api.buffer.com`
- 媒體上傳：`https://uploads.buffer.com`

每次請求都帶：

```http
Authorization: Bearer <該品牌的 Personal API Key>
```

發一篇圖文或影片的順序：

1. 內容工坊或短劇編導把稿送到 GO 待審。
2. 你在 GO 待審台，或之後的手機審核窗口核准。核准一次即可。
3. GO 把同一篇拆成 Facebook、Instagram、Threads 三則，因為 Buffer 一次只能對一個頻道。
4. 若該頻道已排程少於 10 篇，GO 先把圖／影片傳到 Buffer，等狀態變成 `ready`。
5. GO 用 `createPost`，指定該頻道與發文時間。
6. Buffer 在排程時間發到社群。
7. GO 每天把成效存回資料庫，供週報使用。

同一則貼文只能帶媒體，或帶連結卡片，不能兩者一起送。

---

## 4. 三平台規則

一篇內容預設三平台一起發。文案可分開寫：

| 平台 | 規則 |
|---|---|
| Threads | 正文上限 500 字；可純文字、圖或影片 |
| Instagram | 一定要圖或影片；單支影片走 Reels |
| Facebook | 圖文用一般貼文；短影音走 Reels |

教學片只存進 GO 素材庫，不送 Buffer。AI 短劇、痛點短片、修繕週報影片走同一條待審與 Buffer 發布。

---

## 5. 在 GO 後台怎麼接

1. 登入 GO，進入該品牌 **設定 → 品牌設定**。
2. 在 **Buffer 發布** 貼上 Personal API Key，按 **儲存並綁定頻道**。
3. 確認畫面列出 Facebook、Instagram、Threads。
4. 之後產稿、待審、核准流程不變。核准後由 GO 送 Buffer，不會再走 GO 對 Meta 的直發。

若要換 Key：重貼一把新 Key 再儲存。若要停用 Buffer：按 **清除 Key**。該品牌會維持 `publish_channel = buffer`，發布暫停，不會退回舊的 GO 直發。

---

## 6. 審核發布 MCP

手機審核窗口之後會用這些工具，全部只跟 GO 說話：

| 工具 | 做什麼 |
|---|---|
| `list_pending_posts` | 列出待審貼文與完整預覽網址 |
| `approve_and_schedule_post` | 核准並交給 GO 排程 |
| `reject_or_revise_post` | 退件或要求重寫 |

這些工具的回傳都不含 Buffer Key。真正打 Buffer 的仍是 GO。

---

## 7. 常見狀況

| 狀況 | 處理 |
|---|---|
| 儲存後顯示 Key 無效 | 到 Buffer 重做一把 Key，確認有勾 assets 權限 |
| 找不到三個頻道 | 先在 Buffer 後台接好 FB／IG／Threads，再按重新檢查頻道 |
| Instagram 核准失敗 | Instagram 一定要有圖或影片 |
| 影片沒進待審 | 影片必須標類型；教學片不會進社群待審 |
| 核准了但還沒出現在 Buffer | 該頻道可能已滿 10 篇，GO 會在名額釋出後自動補送 |
| 成效是空的 | 新貼文最多約 24 小時才有數字，屬正常 |
