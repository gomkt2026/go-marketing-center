# Go 行銷中心：PR #20 測試後修正追蹤

對照 `main`。**已合併的修正請勾選，勿重做。**

## 本輪已處理（PR #21）

- [x] 海巡：通知前先寫入 `patrol_notified_revision`；手動重試才清領取
- [x] 領取時重檢上限／間隔／時段／7 天（`target_timestamp`）／暫停
- [x] `decide_pending`／`approve_seo_article`／網頁海巡核准略過須帶 revision
- [x] `threads-desk` 掃描依 `patrol_search_driver`
- [x] GO 關鍵字產稿 → `notifyReplyReview`
- [x] 退回修改無原因時仍通知製作 AI（預設說明）

## 仍待後續 PR

- 項目 4、6、7（組織海巡／Threads 帳號名）、10–13 等見原附件清單。