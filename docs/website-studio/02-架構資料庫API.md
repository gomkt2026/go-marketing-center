# Website Studio 02：架構、資料庫、API

## 1. 架構

```
編輯（/:brand/website）──POST /api/brands/:slug/website──► websites / website_pages / website_sections
                                                       └─ 發布 ─► website_versions.snapshot（不可變）
公開網址
  /s/:brand/*            ── Pages Function ─┐
  自訂網域 *.example.com ── workers/website-public ── GET /api/public/site?host=&path= ─┤
                                                                                    ▼
                                              functions/_shared/website-render.ts（共用 Renderer）
```

- **Renderer 只吃快照**：`website-render.ts` 不碰資料庫，預覽、`/s/`、自訂網域都輸出同一份 HTML。
- **公開頁只讀已發布快照**，編輯中的內容只在登入後的預覽看得到（`/api/brands/:slug/website-preview`）。
- **自訂網域 Worker 不帶資料庫 secret**：只把 host 與 path 轉給主站，資料庫與 Renderer 留在 Pages。
- 動態區塊（最新文章、活動、媒體報導、AI 客服）在輸出當下讀資料，不寫進快照，所以發文後不用重新發布網站。

## 2. 資料表（migration 078）

| 表 | 用途 |
|---|---|
| `websites` | 一個品牌可有一個 `studio` 與一個 `external`；外部官網記 `external_level`（L0–L3）與 `external_url` |
| `website_pages` | 頁面路徑、選單名稱、搜尋標題與描述 |
| `website_sections` | 區塊類型、順序、props（JSON）、是否隱藏 |
| `website_versions` | 每次發布的完整快照，可還原到草稿 |
| `website_domains` | 自訂網域、Cloudflare custom hostname id、驗證與 SSL 狀態、要設定的 DNS 紀錄 |
| `website_posts` | Studio 官網的文章（GO SEO 長文會自動寫入） |
| `website_redirects` | 舊網址轉址 |

區塊類型：`hero`、`services`、`about`、`features`、`faq`、`contact`、`latest_posts`、`events`、`ai_chat`、`press`、`line_cta`。

## 3. API

`/api/brands/:slug/website`

- `GET`：Studio、外部官網、頁面與區塊、網域、文章、發布紀錄、預覽與公開網址
- `POST { action }`：
  - `create_studio { layout }`：用品牌問答資料排好所選版面的首頁草稿
  - `save_draft { websiteId, site, pages }`：工作台存草稿，一次存外觀、版面和有改的頁面
  - `layout_draft { websiteId, from, layout, sections }`：算出換版面後的區塊，不寫入資料庫
  - `list_images`、`generate_image { section, subject, hint }`：選圖和 AI 產圖。AI 圖在素材庫是停用狀態，社群發文不會挑到
  - `set_external { url, level }`
  - `update_site { websiteId, name, theme }`
  - `save_page { websiteId, page }`、`delete_page`
  - `publish { websiteId, note }`（品牌負責人以上）、`restore_version`
  - `add_domain`、`sync_domain`、`remove_domain`、`primary_domain`
  - `save_post`、`delete_post`
  - `seo_check { websiteId }`、`seo_check_external { url }`

公開：

- `GET /s/:brand/*`（含 `/sitemap.xml`、`/robots.txt`、`/blog`、`/blog/:slug`）
- `GET /api/public/site?host=&path=`（給自訂網域 Worker）

## 4. 環境變數

| 名稱 | 用途 |
|---|---|
| `CF_API_TOKEN` | Cloudflare API（SSL and Certificates 編輯權限） |
| `CF_ZONE_ID` | 開了 Cloudflare for SaaS 的 zone |
| `CF_SAAS_CNAME_TARGET` | 客戶網域要 CNAME 到的目標（fallback origin 的主機名） |

沒設定時，網域會先記錄並顯示提示，設定好後按「重新檢查」即可建立 custom hostname。
