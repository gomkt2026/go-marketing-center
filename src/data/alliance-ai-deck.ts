import type { Locale } from '../pages/public/copy';

export const ALLIANCE_AI_PATH = '/briefings/alliance-ai/play';

export interface AllianceAiSection {
  label: string;
  /** 1-based */
  at: number;
}

interface SlideBase {
  title: string;
  notes: string;
}

export interface AllianceAiCover extends SlideBase {
  kind: 'cover';
  kicker: string;
  headline: string;
  lead: string;
  chips: string[];
}

export interface AllianceAiPoints extends SlideBase {
  kind: 'points';
  kicker: string;
  items: { title: string; body: string }[];
}

export interface AllianceAiQuote extends SlideBase {
  kind: 'quote';
  quote: string;
  aside: string[];
}

export interface AllianceAiBrands extends SlideBase {
  kind: 'brands';
  kicker: string;
  lead: string;
  brands: { name: string; role: string; tone: 'homigo' | 'taskgo' | 'washgo'; items: string[] }[];
  foot: string;
}

export interface AllianceAiFlow extends SlideBase {
  kind: 'flow';
  kicker: string;
  steps: { title: string; body: string }[];
  foot: string;
}

export interface AllianceAiFilm extends SlideBase {
  kind: 'film';
  kicker: string;
  lead: string;
  points: string[];
  src: string;
  poster: string;
  duration: string;
}

export interface AllianceAiShots extends SlideBase {
  kind: 'shots';
  kicker: string;
  lead: string;
  shots: { src: string; caption: string }[];
}

export interface AllianceAiSplit extends SlideBase {
  kind: 'split';
  kicker: string;
  columns: { title: string; items: string[] }[];
}

export interface AllianceAiEditors extends SlideBase {
  kind: 'editors';
  kicker: string;
  lead: string;
  editors: { name: string; brand: string; portrait: string; line: string }[];
}

export interface AllianceAiClose extends SlideBase {
  kind: 'close';
  kicker: string;
  headline: string;
  lines: string[];
  contact: { label: string; value: string }[];
}

export type AllianceAiSlide =
  | AllianceAiCover
  | AllianceAiPoints
  | AllianceAiQuote
  | AllianceAiBrands
  | AllianceAiFlow
  | AllianceAiFilm
  | AllianceAiShots
  | AllianceAiSplit
  | AllianceAiEditors
  | AllianceAiClose;

export const ALLIANCE_AI_SECTIONS: AllianceAiSection[] = [
  { label: '聯盟在做什麼', at: 1 },
  { label: '三個品牌', at: 5 },
  { label: '案子從哪來', at: 9 },
  { label: '案子怎麼留紀錄', at: 13 },
  { label: '加入之後', at: 18 },
];

const MEDIA = '/briefings/alliance-ai';

export const ALLIANCE_AI_SLIDES: AllianceAiSlide[] = [
  {
    kind: 'cover',
    title: '封面',
    kicker: '21克拉工程聯盟｜AI 整合說明',
    headline: '案子還是人做，草稿交給 AI',
    lead: 'TaskGo、Homigo、Washgo 先把現場留成同一張單。AI 讀這些資料起草，送出、簽名、發布仍由人按。',
    chips: ['TaskGo 進件與報價', 'Homigo 報修進單', 'Washgo 洗護建議', '住保合約上鏈'],
    notes: '這份不取代 2026/10/15 的「修繕聯盟夥伴說明」。那份講案源、三品牌、留紀錄、加入之後。這份用同一套五段，把已經接上的 AI 與住保合作講清楚。開場先講一句：AI 不派工、不自己寄報價、不自己發布。整份大約 15 到 20 分鐘，五支直式短片點了才播。',
  },
  {
    kind: 'points',
    title: '你是不是也這樣',
    kicker: '聯盟在做什麼',
    items: [
      { title: '報價在晚上打', body: '白天跑案場，晚上用 Excel 算數量、單價、稅金。算錯一格就整張重來。' },
      { title: '截圖一個字一個字打', body: '客服丟一張派工截圖，地址、電話、案號靠人工 key。打錯一個數字，師傅就跑錯地方。' },
      { title: '進度靠打電話', body: '人在工地，辦公室一直問「那間到哪了」。資料在 LINE，不在同一張單上。' },
      { title: '合約改了說不清', body: '金額、尾款、有沒有簽過，最後變成各說各話。沒有一份對得起來的指紋。' },
    ],
    notes: '這四件對應後面的四段示範：AI 報價草稿、MCP 截圖進件、現場版 AI 摘要、住保合約上鏈。先讓台下點頭，再放影片。',
  },
  {
    kind: 'quote',
    title: '先有單，AI 才進得來',
    quote: '先讓人願意用，資料留在現場，AI 才起草得了。',
    aside: [
      '起草、整理、追問缺的欄位，是 AI 的事。',
      '建案、寄出報價、簽名、發布，是人的事。',
      '三個產品仍各自服務自己的產業。需要合作時才把單據接起來，不說已經完全融合。',
    ],
    notes: '這句沿用匠管對外的路徑：先數位化，再談 AI。若有人問「那不就是聊天機器人嗎」，答：一般對話沒有這張工單、也不會在送出前停下來等人允許。這裡的 AI 讀的是系統裡的案件，動作前要人點頭。',
  },
  {
    kind: 'brands',
    title: '修繕聯盟生態圈',
    kicker: '同一張單上的三個入口',
    lead: '需求從居住進來，派工與 AI 發生在工程，洗滌是生活那一條。AI 加在已經留得住的單據上。',
    brands: [
      {
        name: 'Homigo',
        role: '需求端',
        tone: 'homigo',
        items: ['房東、代管、房客報修', '同一張案號進 TaskGo', '進度與結案回到房東端'],
      },
      {
        name: 'TaskGo',
        role: '派工與 AI',
        tone: 'taskgo',
        items: ['截圖進件、報價草稿', '現場版看 AI 摘要', '住保合約、電子簽、上鏈'],
      },
      {
        name: 'Washgo',
        role: '生活端',
        tone: 'washgo',
        items: ['收件、報價、簽名才洗', '拍照問 AI 怎麼洗', '修繕客人可轉去送洗'],
      },
    ],
    foot: 'Washgo 這條是把修繕客人轉去洗衣，不是把修繕案派給聯盟廠商。',
    notes: '三欄對齊原本簡報的生態圈。不要把轉洗衣說成聯盟派工。GoCoin 目前在 Washgo，這頁不展開點數。',
  },
  {
    kind: 'points',
    title: 'TaskGo｜工單上的 AI',
    kicker: '三個品牌',
    items: [
      { title: '一句話建報價草稿', body: 'Grok Bot 列出修繕案件，依你講的數量與單價建草稿。已送出的報價不會被覆蓋，草稿不會自己寄出。' },
      { title: '截圖經 MCP 進件', body: '派工截圖丟給 AI，讀出案號、地址、對象與金額。建案前先請你確認，並按允許。' },
      { title: '現場版看 AI 摘要', body: '管理者自訂帳號與能用的功能。人在外面用 LINE 進現場版，看下一步、收入、成本、毛利。' },
      { title: '照片可以交叉檢查', body: '施工回報的照片能一鍵請 AI 對任務。有問題先被標出來，驗收仍由人確認。' },
    ],
    notes: '這四項都有操作影片或系統短片。報價與進件、現場版在後面直接播。照片比對是施工回報審核裡的一步，不要說成 AI 會自己驗收。Grok Bot 是 TaskGo 的對話入口，不是把客戶資料貼到公開聊天室。',
  },
  {
    kind: 'points',
    title: 'Homigo｜報修進同一張單',
    kicker: '三個品牌',
    items: [
      { title: '報修從租屋端進來', body: '房東、房客、代管在 Homigo 送出報修。設備、問題、照片留在這一筆。' },
      { title: '進 TaskGo 才用上面的 AI', body: '案號只建一次。摘要、報價草稿、派工工作檯發生在 TaskGo，進度回傳 Homigo。' },
      { title: '房東少接查進度的電話', body: '房東在自己的畫面看進度與金額。廠商不用把同一組照片再傳一次群組。' },
      { title: '租約上鏈是同一套規格', body: '電子簽與合約指紋沿用住保合約的做法。這一頁不把它說成已經和住保一起上線。' },
    ],
    notes: 'Homigo 本身的日常是招租、合約、收租、報修。不要說 Homigo 已經有 Grok 報價機器人。租賃合約上鏈是同一套指紋規格（凍結合約、手寫簽名、SHA-256、Polygon），TaskGo 住保合約已在正式環境使用；Homigo 租約不要在台上說成全數上線。若被問到，答：方法同一套，今天示範的是住保已經在跑的那一段。',
  },
  {
    kind: 'points',
    title: 'Washgo｜洗護與送洗',
    kicker: '三個品牌',
    items: [
      { title: '簽名之後才洗', body: '門市收件逐件清點、報價，客人確認簽名才進洗程。價格先講好。' },
      { title: '拍照問怎麼洗', body: 'AI 洗護建議辨識材質與洗標，給出洗護方案。不是代替師傅洗衣。' },
      { title: '報表給營運建議', body: '品牌分析看 KPI 與轉換。AI 營運建議寫在報表上，決定仍是店家的。' },
      { title: '修繕單可以轉送洗', body: '客人在 TaskGo 報修時可選洗滌，進 Washgo 送洗，這一單 95 折。轉介佣金由系統入帳。' },
    ],
    notes: 'AI 洗護、AI 穿搭、洗滌知識問答、AI 營運建議是 Washgo 產品能力，可講。不要說 AI 會自己決定洗或自己改價。95 折與轉介佣金沿用原本簡報，畫面店名是示範。轉洗衣不是聯盟派工。',
  },
  {
    kind: 'editors',
    title: '對外說法也走同一條',
    kicker: '三個品牌',
    lead: '工單上的 AI 管案子。GO 行銷中心的 AI 管三個品牌對外怎麼講。起草的人不同，拍板的都是人。',
    editors: [
      { name: '阿豪', brand: 'TaskGo', portrait: '/brands/taskgo-ahao.png', line: '只講工地、派工、回報。施工照片和結案是素材，不能講沒做過的功能。' },
      { name: '小咪', brand: 'Homigo', portrait: '/brands/homigo-xiaomi.png', line: '只講租屋、報修、合約。不站隊罵房東或房客。' },
      { name: '阿樂', brand: 'Washgo', portrait: '/brands/washgo-ale.png', line: '只講收件、洗標、進度。不教怎麼洗，不笑客人。' },
    ],
    notes: '這頁把「系統 AI」和「內容 AI」分開。後面有一支 GO 行銷辦公室的短片。工班若還沒有粉專，可以走「Go 幫你發文」每週 2 則、999 元／月，人看過才發。不要在台上現場生成一則並說已經發出。',
  },
  {
    kind: 'flow',
    title: '一張單怎麼被接上',
    kicker: '案子從哪來',
    steps: [
      { title: '單據進來', body: 'Homigo 報修，或一張派工截圖。' },
      { title: 'AI 整理', body: '讀出地址、對象、金額、修繕內容。' },
      { title: '人確認', body: '缺欄位會追問。建案前要按允許。' },
      { title: '寫進工單', body: '案件出現在後台，摘要與下一步備好。' },
      { title: '現場看得到', body: '有權限的人用 LINE 進現場版。' },
    ],
    foot: 'AI 可以起草，不能在沒有允許的情況下建案。',
    notes: '流程對應下一支「AI 串接」與再下一支「現場版」。若時間緊，這頁講完直接播第 10 頁。',
  },
  {
    kind: 'film',
    title: '截圖進件',
    kicker: '案子從哪來',
    lead: '派工截圖丟給 AI，經 TaskGo MCP 讀進修繕單。約 1 分鐘。',
    points: [
      '自動整理案號、地址、房東房客、修繕內容與金額',
      '建案前先確認聯絡人、金額、要不要先報價',
      '修繕經理可以直接問這週進度',
    ],
    src: `${MEDIA}/ai-intake.mp4`,
    poster: `${MEDIA}/ai-intake-poster.jpg`,
    duration: '1 分',
    notes: '片長約 60 秒，直式。重點停在「按允許之前不會建案」和「問一句就有進度」。示範資料已處理，不要對著畫面念真實姓名或電話。若有人問 MCP，答：這是 TaskGo 給 AI 讀寫案件的接口，不是把後台帳號交出去。',
  },
  {
    kind: 'shots',
    title: '三個入口的系統畫面',
    kicker: '案子從哪來',
    lead: '報修、修繕、收件各自有畫面。串起來的是案號與後續那張工單，不是把三個後台合成一個。',
    shots: [
      { src: '/showcase/i/homigo-repair.jpg', caption: 'Homigo｜房客報修，拍照描述問題' },
      { src: '/brands/taskgo/shorts/repair-management-1.jpg', caption: 'TaskGo｜公開報修連結進修繕單' },
      { src: '/brands/washgo/shorts/intake-quote-sign-1.jpg', caption: 'Washgo｜門市收件，確認後才簽名' },
    ],
    notes: '畫面是實際系統，個資已遮。Homigo 這張是房客端報修表。TaskGo 這張是公開報修連結的設定。Washgo 這張是門市送洗收件的五步驟。不要把示範地址或金額念成業績。',
  },
  {
    kind: 'film',
    title: '人在外面也看得到',
    kicker: '案子從哪來',
    lead: '帳號權限分開，現場用 LINE 進 TaskGo。約 1 分 30 秒。',
    points: [
      '每位同仁自己的帳號，選單只留用得到的',
      '不用另裝 App，從 LINE 的 TTBOT 進現場版',
      '修繕進度、AI 摘要、派工工作檯在同一頁',
    ],
    src: `${MEDIA}/field-access.mp4`,
    poster: `${MEDIA}/field-access-poster.jpg`,
    duration: '1 分 30 秒',
    notes: '片長約 90 秒。重點是權限而不是「人人看全部」。AI 摘要提醒下一步，並把收入、成本、毛利放在一起。派工仍是人開工作檯。不要說現場版會自己改別人的權限。',
  },
  {
    kind: 'split',
    title: '報價草稿停在送出之前',
    kicker: '案子怎麼留紀錄',
    columns: [
      {
        title: 'AI 會做',
        items: [
          '一句話列出修繕案件',
          '缺數量、單價就追問，不亂猜',
          '建成報價草稿，稅額與利潤在後台對得上',
          '先檢查：已經送出的報價不會被覆蓋',
        ],
      },
      {
        title: '人要做',
        items: [
          '看過工項、收款期別、付款條款',
          '確認後才用 LINE 傳給客戶',
          '客戶線上簽名，報價才算送達',
          '聯盟案件的分潤，依聯盟確認的規則',
        ],
      },
    ],
    notes: '下一頁播「AI 報價草稿」。台詞可以停在：AI 建的是草稿，不是已經寄出的報價。示範單號若出現在片中，不要抄到對外文案當業績。',
  },
  {
    kind: 'film',
    title: '一句話的報價草稿',
    kicker: '案子怎麼留紀錄',
    lead: 'Grok Bot 建草稿，後台同步稅額、利潤與收款期別。約 1 分 13 秒。',
    points: [
      '已送出的報價先被擋下來',
      '數量和單價沒講全，AI 會再問',
      '確認後才傳 LINE，請客戶簽名',
    ],
    src: `${MEDIA}/ai-quote.mp4`,
    poster: `${MEDIA}/ai-quote-poster.jpg`,
    duration: '1 分 13 秒',
    notes: '片長約 73 秒。開頭是手打 Excel 算錯的痛點，後面才是系統。不要把片頭的問號金額講成真實報價。收在「你專心接案，寄出仍是你按的」。',
  },
  {
    kind: 'points',
    title: '住保合約｜簽完留得住',
    kicker: '案子怎麼留紀錄',
    items: [
      { title: '款項先進信託', body: '啟用住保服務後，款項進住保會信託專戶，依工程進度分段撥付。' },
      { title: 'LINE 完成電子簽', body: '一鍵產生簽署連結。甲乙雙方用手機簽名，簽署時間留在案件裡。' },
      { title: '指紋寫上區塊鏈', body: '簽完計算合約指紋，寫進 Polygon。改一個字，指紋就對不上。' },
      { title: '稽核能對回來', body: '住保會後台看得到案件、簽名與時間。姓名、地址、合約全文不上鏈。' },
    ],
    notes: '住保是 TaskGo 與住保會的合作，已有成片。鏈上證明的是「這份指紋從寫入之後沒被改過」，不能單獨證明是誰簽的；是誰簽的靠簽署軌跡。絕對不要說個資上鏈。TaskGo 報價簽約後可轉成住保合約，這句以影片為準，不要加沒拍到的自動撥款時程。',
  },
  {
    kind: 'film',
    title: '住保合約上鏈',
    kicker: '案子怎麼留紀錄',
    lead: '信託、電子簽、送出上鏈、稽核。約 1 分鐘。',
    points: [
      'TaskGo 報價簽約後接上住保合約',
      '四個步驟把指紋寫進公鏈',
      '對帳與付款指定留在住保會後台',
    ],
    src: `${MEDIA}/jubao-chain.mp4`,
    poster: `${MEDIA}/jubao-chain-poster.jpg`,
    duration: '59 秒',
    notes: '片長 59 秒，直式，畫幅比其他幾支窄，播放時左右會留空。片中「不可竄改」口語，台上改說「改一個字指紋就對不上」。不要承諾所有聯盟案件都已進信託，啟用住保服務才走這條。',
  },
  {
    kind: 'shots',
    title: '照片還是驗收的依據',
    kicker: '案子怎麼留紀錄',
    lead: '施工前、中、後留在同一張單。AI 可以先對，結案與客戶驗收仍是人。做完的報告回到 Homigo，也可以用 LINE 傳。',
    shots: [
      { src: '/brands/taskgo/films/stills/field-photos.jpg', caption: 'TaskGo｜前、中、後照片留在案件' },
      { src: '/brands/taskgo/films/stills/closeout-photos.jpg', caption: '結案｜工序與現場照片走一遍' },
      { src: '/brands/taskgo/shorts/field-report-review-1.jpg', caption: '回報審核｜照片先對上任務' },
    ],
    notes: '匠城結案約 37 秒，在原本簡報第 21 頁，以及簡報專區的影片。這頁不重播，避免和五支新片搶時間。AI 比對是交叉檢查，不能取代客戶驗收。示範案件的地址不要念出來。',
  },
  {
    kind: 'film',
    title: '三個品牌一起被講清楚',
    kicker: '加入之後',
    lead: 'GO 行銷辦公室：阿豪、小咪、阿樂各自起草，人看過才發布。約 1 分 19 秒。',
    points: [
      '內容只使用該品牌能講的事實',
      'AI 可以改寫，不能自己按發布',
      '施工與結案的照片，就是工班的素材',
    ],
    src: `${MEDIA}/go-office.mp4`,
    poster: `${MEDIA}/go-office-poster.jpg`,
    duration: '1 分 19 秒',
    notes: '片長約 79 秒。這支說明行銷中心怎麼服務三個品牌，不是第四套派工系統。若台下是工班，接到「每週兩則、人看過才上」。若台下是房東，接到 Homigo 的報修有下文，不必先經營粉專。',
  },
  {
    kind: 'split',
    title: '已經在跑，以及接下來',
    kicker: '加入之後',
    columns: [
      {
        title: '現在做得到',
        items: [
          'Homigo 報修進 TaskGo，進度回傳',
          '截圖進件、報價草稿、現場版摘要、照片比對',
          '住保合約：信託、電子簽、指紋上鏈',
          'Washgo 收件簽名，以及 AI 洗護建議',
          '三品牌內容由人看過才發布',
        ],
      },
      {
        title: '接下來要接上',
        items: [
          '更多單據用同一套可驗證紀錄',
          'Homigo 租約沿用住保的指紋與上鏈',
          '聯盟看板上的每一張案，都是 AI 起草、人拍板',
          '三個產品仍各自服務自己的產業',
          '不把「方向」說成今天已經全部上線',
        ],
      },
    ],
    notes: '右欄是前瞻，左欄才是可以承諾的。被問「三個系統是不是已經一個帳號打通」，答：沒有。需要合作時用案號、API 與服務把單接起來。被問租約上鏈，答：規格與住保同一套，今天台上播的是住保已上線的成片。',
  },
  {
    kind: 'points',
    title: '加入之後拿得到什麼',
    kicker: '加入之後',
    items: [
      { title: '案源進同一張單', body: '租屋報修與自有客戶都能留在 TaskGo。不用把進度再抄回群組。' },
      { title: 'AI 幫你起草', body: '進件、報價、摘要先出草稿。你確認才送出、才簽名。' },
      { title: '做完留得住', body: '照片、電子簽、住保指紋。事後對「有沒有做、金額算不算」有同一份紀錄。' },
      { title: '被看見是另外一條', body: '想發文可以用 Go 幫你發，每週 2 則。派工與發文不是同一個按鈕。' },
    ],
    notes: 'TaskGo 官網案例是 500+ 團隊、派工時間減少 70%，免費試用 14 天。這些數字屬於 TaskGo 產品，不要說成聯盟案件數。Homigo 可以免費開始。分潤與請款依聯盟確認的規則，這頁不報新的成數。',
  },
  {
    kind: 'close',
    title: '下一步',
    kicker: '想看哪一張單先接上',
    headline: '告訴我們你現在卡在報價、進件，還是合約。',
    lines: [
      '我們用你的場景接，不先寄一份所有功能的清單。',
      '原本的修繕聯盟夥伴說明仍在，案源與加入步驟以那一份為準。',
    ],
    contact: [
      { label: '信箱', value: 'Service@inforcraft.com.tw' },
      { label: '電話', value: '0972-395-117' },
    ],
    notes: '收尾只問一句：你要先解決的是晚上的報價、截圖進件，還是合約對不上。記下角色。經濟日報三篇仍可會後對標題，記者鄭芝珊：TaskGo 2025/10/20、Homigo 2026/07/01、Washgo 2026/09/16。不要說全台媒體都在報。',
  },
];

export function allianceAiHub(locale: Locale): {
  kicker: string;
  title: string;
  summary: string;
  audience: string;
  note: string;
} {
  if (locale === 'en') {
    return {
      kicker: 'TaskGo × Homigo × Washgo',
      title: 'Where AI sits on the job',
      summary: 'The live slides are in Traditional Chinese. Same five-part frame as the repair-alliance briefing, focused on AI intake, quote drafts, field access, the Jubao contract anchor, and the three brands.',
      audience: 'Partners who want the AI path',
      note: 'The original alliance briefing stays. Slide language: Traditional Chinese',
    };
  }
  if (locale === 'ja') {
    return {
      kicker: 'TaskGo × Homigo × Washgo',
      title: 'AI が案件のどこに入るか',
      summary: '投影スライドは繁体字中国語です。修繕連盟の五部構成のまま、AI の受付・見積下書き・現場版・住保契約のアンカー・三ブランドを説明します。',
      audience: 'AI のつながりを知りたいパートナー',
      note: '元の連盟資料はそのままです。スライドは繁体字中国語',
    };
  }
  return {
    kicker: 'TaskGo × Homigo × Washgo',
    title: 'AI 怎麼接上同一張單',
    summary: '沿用修繕聯盟的五段：聯盟在做什麼、三個品牌、案子從哪來、怎麼留紀錄、加入之後。這一版把 AI 進件、報價草稿、現場版、住保合約上鏈，以及三品牌的內容起草放進來。',
    audience: '想看系統接下來怎麼接 AI 的工程夥伴',
    note: '原本的聯盟簡報保留。左右鍵翻頁，點影片才播放，N 開講稿。',
  };
}
