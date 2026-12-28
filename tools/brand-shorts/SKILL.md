---
name: brand-shorts
description: >-
  把訪談、口播、開箱的原檔剪成 45–60 秒 9:16 短影音，使用品牌自己的標誌、顏色、系列標題和片尾，
  剪好後把成品傳到 Go 行銷中心待審。使用者說「剪短影音」「幫我剪這支訪談」「剪成 Reels／Shorts」時使用。
---

# 品牌短影音

一支影片 = 一份 edit JSON。指令都在這個資料夾執行，不要另外手寫 FFmpeg 或另做渲染器，版面會跑掉。

## 規則

- 原檔只讀：不移動、不覆寫、不刪除、不上傳。產物放在原檔資料夾和它的 `_work/`
- 人名、店名、品牌名一定先問使用者，語音辨識常聽錯。確認後才寫進字幕、名牌、檔名
- 字幕只寫受訪者真的講的話。可以刪字，不可以補話或改意思。數字聽不清就問
- 標誌、系列標題、片尾只用 `brand/style.json` 的設定。沒設定就不放，不要自己補，也不要拿別的品牌來用
- 標題和封面的話要在影片裡找得到根據
- 沒跑過 `verify`、沒看過 `sheet`，不要說完成
- 使用者看過成片並同意後，才跑 `submit`。`submit` 只會送待審，不會發布
- 金鑰只放環境變數 `GO_API_KEY`，不要寫進檔案，也不要顯示出來。不要叫使用者把金鑰貼進對話
- 只用組織的共用製作連線，不用個人金鑰，也不用舊的品牌金鑰
- 組織用簡易版時沒有這條連線：不跑 `brand` 和 `submit`，請使用者自己到 Go 的「剪短影音」頁上傳成品

## 第一次使用

```bash
./setup.sh                      # 裝套件、下載字型和語音模型
source .venv/bin/activate
export GO_API_KEY=組織的共用製作金鑰   # Go 後台「設定 → 組織 AI 設定」，由組織管理者提供
export GO_ASSIGNEE_ID=負責的AI編號     # Go 通知裡的 assigneeId；手動上傳時用影片製作 AI 的編號
python shorts.py brand 品牌代號  # 讀標誌、顏色、片尾。換品牌就再跑一次
```

## 步驟

1. **逐字稿**：`python shorts.py asr 原檔.MP4 a01`。看 `_work/a01_逐字稿.txt`，`|12.3` 是原檔第 12.3 秒。拿不準的名字一次問完
2. **建檔**：`python shorts.py new a01 原檔.MP4 "店名｜稱呼"`，在原檔旁邊產生 `a01.json`。照下面的公式填。要看每個字的秒數用 `python shorts.py words _work/a01_asr.json 150 170`
3. **備素材**：`python shorts.py prep a01.json`。橫拍會依臉的位置裁成直式，不準就改 `sources.<id>.crop_x`（0–1），刪掉 `_work/_proxy` 再跑一次
4. **臉置中**：`python shorts.py focus a01.json`
5. **看版面**：`python shorts.py still a01.json 1.5 12 30`，打開圖確認字沒擋到臉
6. **出片**：`python shorts.py render a01.json`
7. **驗收**：`python shorts.py verify a01.json` 對字幕，開頭少字就把 `in` 提前，結尾少字就把 `out` 延後；`python shorts.py sheet a01.json` 看整支畫面
8. **送待審**：使用者同意後 `python shorts.py submit a01.json`。被退回時改 JSON、重新出片、再 submit 一次，會更新同一支。已經核准的不能換檔，要另外送一支就刪掉 JSON 裡的 `go_output_id`

## 剪輯公式

1. 0–3 秒放最抓人的一句，不從自我介紹開始
2. 接著講他是誰、做什麼
3. 中段放一到兩個具體的故事、數字或反差
4. 收尾呼應開場，或停在一句好記的話
5. 刪掉贅字和停頓。每段 1–5 秒，`zoom` 用 1.0／1.1／1.2 交替

音效和貼圖看品牌語氣，專業、安靜的品牌少用或不用。

## edit JSON

時間都是原檔秒數，相對路徑從 JSON 所在資料夾算起。

```json
{
 "id": "a01", "out_name": "a01_店名", "speaker": "店名｜稱呼",
 "title": "後台顯示的影片名稱", "caption": "貼文文案", "hashtags": "#標籤一 #標籤二",
 "headline": ["第一行小字", "第二行大字"],
 "cover_lines": ["封面第一行", "{封面重點}"], "cover_at": 12.6,
 "sources": {"a01": {"original": "原檔.MP4", "focus": [0.5, 0.44]}},
 "clips": [
  {"src": "a01", "in": 10.6, "out": 12.9, "zoom": 1.06, "push": 0.02,
   "caps": [[10.6, 11.6, "第一句"], [11.6, 12.9, "第二句{重點}"]],
   "fx": [{"t": 12.4, "sfx": "pop", "sticker": "字卡", "punch": 0.07, "pos": [0.72, 0.33]}]}
 ]
}
```

- clip：`in`、`out`、`zoom`、`push`（慢推）、`who`（`guest` 或 `host`）、`trans`（`flash` 或 `whoosh`）、`look`（`mono` 黑白）、`bgm_off`、`focus`
- caps：`[開始, 結束, "第一行\n第二行"]`，每行 9 字內，`{}` 裡的字變黃
- fx：`t` 必填，其他選填 `sfx`、`sticker`、`emoji`、`punch`、`shake`、`flash`、`pos`、`dur`、`color`、`gain`
- 音效：pop tick whoosh boing slide_down crash zap dun_dun coin cash ding sparkle scratch bugle huh wah_wah camera
- 只改這一支：`series_title`、`end_card`（`null` 就不放片尾）、`bgm_gain`、`sfx_gain`

## 完成

- 1080×1920、30fps、可以完整播放，另有 `_cover.jpg`
- `verify` 沒有吃字，響度 -12 到 -14 LUFS
- 臉沒被切到，字幕沒擋臉
- 告訴使用者：長度、開場用哪一句、哪些字是猜的
