# Homigo 客服產品說明 MCP：對接溝通稿

- 對象：Homigo 產品負責人與工程師
- 發文：GO 行銷中心
- 日期：2026-12-23
- 狀態：請 Homigo 確認規格後回覆
- 總則：[../README.md](../README.md)
- 客服嵌入：[../../13-product-help-handbook.md](../../13-product-help-handbook.md)

這份文件用來對齊 Homigo 客服小幫手的說明來源。請 Homigo 提供一支**獨立、唯讀**的產品說明 MCP，讓 GO 客服能依現行功能回答「怎麼操作、去哪裡看」。確認前，GO 客服繼續使用已發布的操作文件。

---

## 1. 這次要解決的事

Homigo 功能改版後，操作步驟與畫面路徑會變。GO 客服目前讀的是行銷中心裡已發布的 21 份 Homigo 操作文件。文件若沒同步更新，小幫手會答到舊步驟。

請 Homigo 把「現行功能與操作說明」做成唯讀 MCP。GO 客服搜尋時讀這份說明，再改寫成口語步驟。說明內容由 Homigo 維護，功能與說明在同一次發布更新。

---

## 2. 現況

### 2.1 GO 客服怎麼運作

客服大腦在 GO 行銷中心。Homigo 產品在房東 LIFF、房客 LIFF、指揮中心嵌入 widget，並帶上角色：

| 使用者 | `data-role` |
|---|---|
| 房東 | `landlord` |
| 房客 | `tenant` |
| 代管 | `manager` |

使用者提問後，GO 依該角色已發布文件搜尋，再產生步驟化回答。小幫手視窗一直保留留下聯絡資料的按鈕與欄位。使用者要真人協助時，須留下聯絡資料並說明原因，工單進入行銷中心待追蹤。

目前 Homigo 客服文件清單見 [../../help/homigo/_IMPORT.md](../../help/homigo/_IMPORT.md)。

### 2.2 GO 已預留的接線

GO 已預留 Homigo 產品說明客戶端。環境變數為：

- `HOMIGO_PRODUCT_MCP_URL`
- `HOMIGO_PRODUCT_MCP_KEY`

兩項都設定後，公開試問、後台試問、Agent 的 `answer_customer` 會把 Homigo 說明併進客服搜尋。尚未設定時，客服只用 GO 資料庫文件。

GO 客戶端目前會呼叫 `list_features`、`get_feature_guide`。Homigo 確認本規格後，GO 會把客戶端改成標準 MCP 回傳格式，再接上正式 URL 與金鑰。

### 2.3 Homigo 現有業務 MCP 與這次接口分開

Homigo 已有 `POST /mcp`，工具包含空房、物件、未繳、修繕、租約、租客等查詢，金鑰綁登入者本人。那條接口服務「這個人看得到的物件資料」。

客服小幫手要的是公開操作說明：功能名稱、畫面路徑、步驟、限制、常見錯誤。請另開產品說明 MCP，使用獨立 URL 與獨立金鑰。業務 MCP 的 `hmg_mcp_*` 金鑰與工具，請勿交給 GO 客服。

```mermaid
flowchart LR
  User[房東房客代管] --> Widget[GO客服widget]
  Widget --> Search[GO客服搜尋]
  Search --> LocalDocs[GO客服資料庫]
  Search --> HomigoMcp[Homigo產品說明MCP]
  HomigoMcp --> Guides[功能與操作步驟]
  Search --> Answer[回答怎麼操作與去哪裡看]
```

---

## 3. 回答口徑

小幫手只回答系統怎麼用。依題型處理如下。

| 題型 | 例子 | 小幫手這樣答 | 留資 |
|---|---|---|---|
| 系統操作題 | 我要怎麼新增物件？ | 依該角色說明，給出步驟與畫面 | 不主動催留資 |
| 個人資料／真實案件題 | 我這間房客繳了沒？ | 先指路，請使用者到收租總覽或繳租審核畫面自己查看 | 看完仍要人幫忙，再留資並說明原因 |
| 系統相關但不能代做 | 幫我改合約金額 | 先告訴他系統哪裡可以改，例如合約管理 | 使用者仍要真人時，留下聯絡資料並說明原因 |
| 與系統無關 | 今天股價多少？ | 說明與系統操作無關，並給出可改問的操作題 | 不主動轉真人、不主動催留資 |

個人案件題只指路。真實繳租結果、案件進度、合約內容，由使用者在 Homigo 畫面裡查看。小幫手不能代查、也不能代改。

小幫手視窗一直保留「請留下你的聯絡資料」按鈕與欄位。使用者隨時可以自己按。現有畫面按鈕文案是「請客服聯繫我」，之後改 UI 時再對齊。

要真人協助時，表單至少包含：

- 聯絡資料：姓名、電話必填；LINE、Email 選填
- 說明原因：必填，寫清楚要協助的事

工單進入後台後，由人工判斷：

- 原因清楚、需要個別處理：回覆使用者
- 常見且說明已能涵蓋：使用罐頭訊息
- 無關或資料不足：不進入個別回覆，必要時用罐頭請對方改問或補原因

若 Homigo 之後希望在核對身分後回答更深的個人資料，請另提保護範圍與可回傳欄位。那會是另一條接口，不在這次產品說明 MCP 內。

---

## 4. 請 Homigo 提供的接口

### 4.1 傳輸與驗證

- HTTPS 上的 MCP：JSON-RPC 2.0，`POST`
- 支援 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`
- 建議協定版本：`2025-03-26`（Homigo 現有業務 MCP 已使用此版本）
- 驗證：`Authorization: Bearer <產品說明專用金鑰>`
- `tools/call` 成功時，業務資料放在 `result.content[0].text`，內容為 JSON 字串。此寫法與 Homigo 現有 MCP 相同
- 失敗時回 `isError: true`，`text` 內放可讀錯誤原因
- 單次呼叫建議在 8 秒內完成

請提供測試環境 URL 與測試金鑰。正式金鑰請可在 cc-admin 產生、停用、輪替。

### 4.2 工具

請提供下列四支唯讀工具。名稱若需調整，請在回覆裡寫明對照。

#### `get_product_version`

無參數。回傳目前產品說明版本。

```json
{
  "version": "2026.12.23",
  "updated_at": "2026-12-23T02:00:00Z"
}
```

#### `list_features`

參數：`role`（必填，`landlord` / `tenant` / `manager`）

```json
{
  "role": "landlord",
  "version": "2026.12.23",
  "features": [
    {
      "id": "landlord-rent-review",
      "title": "我要怎麼看收租、審核繳租？",
      "path": "/rent-overview",
      "paths": ["/rent-overview", "/payments"],
      "status": "active"
    }
  ]
}
```

欄位說明：

| 欄位 | 必要 | 說明 |
|---|---|---|
| `id` | 是 | 穩定功能代碼，改版時保持不變 |
| `title` | 是 | 給使用者看的標題，建議用問句 |
| `path` | 建議 | 主要畫面路徑，不含動態 id |
| `paths` | 建議 | 相關畫面路徑列表 |
| `status` | 是 | `active` 使用中；`deprecated` 已下架，客服不再引用 |

只回傳該角色看得到、且已上線的功能。

#### `get_feature_guide`

參數：`feature_id`（必填）、`role`（必填）

```json
{
  "feature_id": "landlord-rent-review",
  "role": "landlord",
  "title": "我要怎麼看收租、審核繳租？",
  "version": "2026.12.23",
  "path": "/rent-overview",
  "paths": ["/rent-overview", "/payments"],
  "guide": "# 我要怎麼看收租、審核繳租？\n\n## 收租總覽在哪裡？\n\n底部 Tab「收租總覽」。可看本月應收、本月實收、逾期繳納。\n\n## 我要怎麼審核房客繳租？\n\n1. 收到 LINE「繳租待審核」推播，或進入收租總覽。\n2. 點待審項目，查看匯款憑證。\n3. 點「核可」，或「退回」並填原因。",
  "prerequisites": ["已用房東身分登入"],
  "limits": ["只說明如何查看與審核，不回傳某一筆帳單結果"],
  "common_errors": ["憑證模糊導致審核退回時，請房東寫明原因，房客重傳"]
}
```

`guide` 請用繁體中文 Markdown，寫該角色實際看得到的選單名稱與步驟。沒有的功能不要寫進說明。

#### `list_changes`

參數：`since_version`（必填）

```json
{
  "since_version": "2026.12.01",
  "version": "2026.12.23",
  "changes": [
    {
      "feature_id": "landlord-rent-review",
      "role": "landlord",
      "change": "updated",
      "title": "我要怎麼看收租、審核繳租？"
    }
  ]
}
```

`change` 使用 `added`、`updated`、`removed`。

### 4.3 呼叫範例

`tools/call` 請求：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "list_features",
    "arguments": { "role": "tenant" }
  }
}
```

成功回傳：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"role\":\"tenant\",\"version\":\"2026.12.23\",\"features\":[{\"id\":\"tenant-pay-rent\",\"title\":\"我要怎麼繳租、上傳憑證？\",\"path\":\"/payment\",\"paths\":[\"/payment\"],\"status\":\"active\"}]}"
      }
    ]
  }
}
```

---

## 5. 安全與資料邊界

產品說明 MCP 只提供操作知識。

請遵守：

- 金鑰只能呼叫本文件列出的說明工具
- 角色只接受 `landlord`、`tenant`、`manager`
- 回傳內容限功能、路徑、步驟、限制、常見錯誤、版本
- 請勿回傳：姓名、電話、身分證、銀行帳號、地址明細以外的個資、合約全文、租金金額結果、某一筆是否已繳、報修進度、租客名單、金鑰、資料表或內部程式細節
- 請勿沿用能讀取物業或帳務資料的權限
- 請勿把業務 MCP 的查詢工具掛進這支說明 MCP

GO 客服 widget 目前不帶 Homigo 登入者 id。個人案件題因此只會依角色說明指路。

---

## 6. 說明維護

請 Homigo 指定說明維護人。建議規則：

1. 功能上線、改路徑、改步驟、下架時，同一版更新 MCP 說明。
2. 版本號建議用日期或產品版號，並能用 `get_product_version` 讀到。
3. 發布完成後通知 GO。GO 會更新說明副本，並每 10 分鐘核對版本。
4. MCP 暫時無法連線時，GO 使用最後一版成功同步的說明，並在後台提醒。
5. 只有 MCP、說明沒跟著改，客服仍會答到舊步驟。發布檢查若發現功能已改、說明未改，請提出警告。

---

## 7. 資料分工

| 問題類型 | 以哪邊為準 |
|---|---|
| 怎麼操作、功能在哪裡、去哪裡查看 | Homigo 產品說明 MCP |
| 價格、方案、政策、常見問題 | GO 客服資料庫 |
| 兩邊操作步驟不一致 | 採用 MCP，GO 舊文件標為可能過期 |
| 某一筆真實結果 | 請使用者到 Homigo 畫面查看 |
| 系統相關但不能代做 | 先講系統哪裡可以改；仍要真人時留資並說明原因 |
| 與系統無關 | 說明無關並給可改問的操作題 |

AI 只改寫 MCP 或已發布文件裡有的步驟。文件沒寫的功能、時效、金額，小幫手會說實話。需要真人協助時，請使用者留下聯絡資料並說明原因。

---

## 8. 第一波功能清單

請 Homigo 以現行產品核對下表。路徑若已變更，請回傳正確路徑。產品已有、表上沒有的功能，請一併補進第一波。

畫面路徑請填主路徑，不要填帶 id 的動態網址。

| 建議 feature_id | 角色 | 目前 GO 文件路徑 | 建議標題 |
|---|---|---|---|
| landlord-add-property | landlord | /properties, /properties/new | 我要怎麼新增物件？ |
| landlord-invite-tenant | landlord | /tenants | 我要怎麼邀請房客、審核綁定？ |
| landlord-lease-sign | landlord | /leases, /signatures | 我要怎麼建立租約與電子簽名？ |
| landlord-rent-review | landlord | /rent-overview, /payments | 我要怎麼看收租、審核繳租？ |
| landlord-repair | landlord | /maintenance, /equipment-events | 房客報修後我要怎麼處理？ |
| landlord-movein-moveout | landlord | /properties, /leases | 入住點交與退租怎麼走？ |
| tenant-pay-rent | tenant | /payment | 我要怎麼繳租、上傳憑證？ |
| tenant-repair | tenant | /maintenance, /equipment-events | 我要怎麼報修、看進度？ |
| tenant-meter | tenant | /meter | 電表怎麼抄、怎麼上傳？ |
| tenant-movein | tenant | /check-in, /move-in-photos | 入住確認與起租拍照怎麼做？ |
| tenant-moveout | tenant | /move-out-agreement, /move-out-progress | 退租結算怎麼確認？ |
| tenant-messages | tenant | /messages | 怎麼留言、回覆續約？ |
| manager-cc-login | manager | /login | 指揮中心怎麼用 LINE 登入？ |
| manager-rent | manager | /rent | 收租審核與催收在哪裡做？ |
| manager-repair | manager | /repair | 報修案件怎麼看、怎麼派？ |
| manager-listing | manager | /listing | 招租刊登與帶看在哪裡？ |
| manager-moveout | manager | /moveout-center | 退租中心怎麼處理？ |
| manager-team | manager | /team | 怎麼加團隊成員？ |
| faq-liff-blank | landlord, tenant, manager | / | 打不開 LIFF／白畫面怎麼辦？ |
| faq-phone-change | landlord, tenant, manager | / | 換手機後租約不見了？ |
| faq-rent-rejected | landlord, tenant | /payment, /rent-overview | 繳租審核被退回怎麼辦？ |

FAQ 可做成三個角色都能讀的功能，或拆進各角色說明。請在回覆裡註明採用哪一種。

---

## 9. 建議驗收題

接上測試 MCP 後，GO 會用下列題目試問。請 Homigo 先自行確認說明裡有對應步驟。

房東（`landlord`，頁路徑 `/properties` 或 `/rent-overview`）

1. 「我要怎麼新增物件？」應給出新增物件步驟。
2. 「我這間房客這個月繳了沒？」應指向收租總覽或繳租審核，並請房東自己查看。
3. 「今天股價多少？」應說明與系統操作無關，並給出可改問的操作題；不主動轉真人、不主動催留資。

房客（`tenant`，頁路徑 `/payment`）

1. 「我要怎麼繳租？」應給出繳租與上傳憑證步驟。
2. 「我這個月租金繳了沒？」應指向繳租頁，請房客自己查看。
3. 同一題改用 `manager` 試問時，應改講代管畫面。

代管（`manager`，頁路徑 `/repair`）

1. 「報修案件怎麼派？」應給出指揮中心報修步驟。
2. 「幫我改合約金額」應先講系統哪裡可以改；若要真人協助，須留下聯絡資料並說明原因。
3. 同一題改用 `landlord` 試問時，應改講房東畫面。

通過條件：步驟與現行畫面一致、角色不混用、個人案件題與不能代做的題先指路、無關題不主動轉真人、留資須含原因、留資按鈕仍在、說明沒寫的內容不補寫。

---

## 10. 請 Homigo 回覆

請逐項回覆，方便兩邊開工：

1. 是否同意另開獨立、唯讀的產品說明 MCP。
2. 測試 URL、正式 URL、測試金鑰交付方式、正式金鑰在 cc-admin 的產生與停用流程。
3. 四支工具的名稱與欄位是否照本規格；若要改，請附對照。
4. 第一波功能清單、三角色正確路徑、版本號規則。
5. 說明由誰維護；功能改版時如何同步；發布後如何通知 GO。
6. 確認個人案件題與不能代做的題都先指路。要真人協助時留下聯絡資料並說明原因，再由人工判斷回覆或使用罐頭訊息。若之後要做身分核對後的查詢，請另提保護範圍，不放入這次接口。
7. 預計可提供測試 MCP 的日期。

GO 收到確認與測試 URL、金鑰後，會修正客服搜尋客戶端、接上測試環境，再用第 9 節題目驗收。

---

## 11. 聯絡與後續

- GO 客服後台：https://go-marketing-center.pages.dev/homigo/help
- 嵌入與角色說明：[../../13-product-help-handbook.md](../../13-product-help-handbook.md)
- 本目錄總則：[../README.md](../README.md)

這次對接完成後，TaskGo、Washgo 若要接產品說明接口，會沿用同一套總則另開溝通稿。
