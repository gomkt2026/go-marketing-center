import type { Locale } from '@/pages/public/copy';

export const GO_MARKETING_PATH = '/briefings/go-marketing/play';

export interface GoSection {
  label: string;
  /** 1-based */
  at: number;
}

interface GoBase {
  title: string;
  notes: string;
}

export interface GoCover extends GoBase {
  kind: 'cover';
  kicker: string;
  headline: string;
  lead: string;
  chips: string[];
}

export interface GoPoints extends GoBase {
  kind: 'points';
  kicker: string;
  items: { title: string; body: string }[];
}

export interface GoQuote extends GoBase {
  kind: 'quote';
  quote: string;
  aside: string[];
}

export interface GoEditors extends GoBase {
  kind: 'editors';
  kicker: string;
  lead: string;
  editors: { name: string; brand: string; role: string; line: string }[];
}

export interface GoFlow extends GoBase {
  kind: 'flow';
  kicker: string;
  steps: { title: string; body: string }[];
  foot: string;
}

export interface GoSteps extends GoBase {
  kind: 'steps';
  kicker: string;
  steps: { title: string; body: string }[];
}

export interface GoZones extends GoBase {
  kind: 'zones';
  kicker: string;
  zones: { title: string; items: string[] }[];
}

export interface GoSplit extends GoBase {
  kind: 'split';
  kicker: string;
  columns: { title: string; items: string[] }[];
}

export interface GoPeople extends GoBase {
  kind: 'people';
  kicker: string;
  people: { role: string; now: string; get: string }[];
}

export interface GoPaths extends GoBase {
  kind: 'paths';
  kicker: string;
  paths: { title: string; body: string; for: string }[];
}

export interface GoClose extends GoBase {
  kind: 'close';
  kicker: string;
  headline: string;
  lines: string[];
  contact: { label: string; value: string }[];
}

export type GoSlide =
  | GoCover
  | GoPoints
  | GoQuote
  | GoEditors
  | GoFlow
  | GoSteps
  | GoZones
  | GoSplit
  | GoPeople
  | GoPaths
  | GoClose;

export const GO_SECTIONS: GoSection[] = [
  { label: '開場', at: 1 },
  { label: '中心怎麼跑', at: 5 },
  { label: '每天的操作', at: 7 },
  { label: '價值落在誰身上', at: 13 },
  { label: '怎麼合作', at: 17 },
];

export const GO_SLIDES: GoSlide[] = [
  {
    kind: 'cover',
    title: '封面',
    kicker: 'GO Marketing Center',
    headline: '起草歸 AI，發布歸人',
    lead: '一份講完 GO 行銷中心怎麼操作、AI 在哪裡加快、人在哪裡做決定的簡報。',
    chips: ['行銷', '學生', '工班', '房東'],
    notes: '開場先問台下誰是行銷、誰是學生、誰是工班、誰是房東。今天不把系統功能念完，先讓對方知道：這套中心每天在做內容，AI 負責起草和整理，發出去之前一定有人看過。合作方式最後依角色分開講。整份大約 15 到 20 分鐘，目錄可以跳頁。',
  },
  {
    kind: 'points',
    title: '今天帶走三件事',
    kicker: '聽完可以回答',
    items: [
      { title: '它每天在操作什麼', body: '題材進來、小編起草、人審過、發出、成效再流回下一則。' },
      { title: 'AI 快在哪裡', body: '快的是找題材、改口吻、配圖方向、排進時段。拍板仍然是人。' },
      { title: '你能怎麼合作', body: '看成果、請 Go 幫你發，或直接用 TaskGo、Homigo 把工作做完。' },
    ],
    notes: '這三句就是整場的目錄。若時間只剩十分鐘，講完第 6、13、17 頁也可以收。第 6 頁是流程，第 13 頁是 AI 的邊界，第 17 頁是合作。',
  },
  {
    kind: 'people',
    title: '四種人，各自卡住',
    kicker: '先對上你的現場',
    people: [
      { role: '行銷', now: '三個品牌、多個平台，人寫不完，口吻還會串。', get: '要的是同一套作業，品牌知識分開。' },
      { role: '學生', now: '學了寫文案，沒看過從題材到成效的整條。', get: '要的是看得到作業，不只交一篇完稿。' },
      { role: '工班', now: '會做工，沒有時間每天顧粉專。', get: '要的是被人看見，不用自己學後台。' },
      { role: '房東', now: '收租、報修、合約散在 LINE，外人看不懂。', get: '要的是房子的事有流程，也講得清楚。' },
    ],
    notes: '停在台下最多的那一欄。行銷聽「口吻不串」。學生聽「整條作業」。工班聽「不用自己顧粉專」。房東聽「LINE 裡的事要有下文」。後面每一頁都回到這四種人，不要只對行銷講。',
  },
  {
    kind: 'quote',
    title: '起草歸 AI，發布歸人',
    quote: 'AI 協助品牌思考，管理者負責最終決策。',
    aside: [
      '每個品牌有自己的人格，知識不互相拿來用。',
      'AI 可以討論、可以提不同方案，不能自己核准。',
      '活動、發文、合作、影片，都要人點頭，事後查得到是誰。',
    ],
    notes: '這句是中心的定位，不是自動發文機器。若有人問「那不就是 ChatGPT 嗎」，答：一般對話沒有這個品牌能講什麼、不能講什麼，也沒有審核和發布紀錄。這裡的 AI 只能讀該品牌的知識，寫完進審核，不會自己按發布。',
  },
  {
    kind: 'editors',
    title: '一個中心，三位小編',
    kicker: '三個品牌分開寫',
    lead: '匠管用同一套中心經營三個品牌。小編各寫各的，不會把工地口吻寫進租屋，也不會把洗衣寫成工程報價。',
    editors: [
      { name: '阿豪', brand: 'TaskGo 匠管', role: '工班師傅', line: '派工、現場回報、請款。句子短，站在做工的人這邊。' },
      { name: '小咪', brand: 'Homigo', role: '包租管家', line: '收租、報修、合約與信任。先同理租屋的亂，再談怎麼整理。' },
      { name: '阿樂', brand: 'Washgo', role: '洗衣店店員', line: '收送、洗護進度、店裡的日常。輕鬆，但不亂講洗法和優惠。' },
    ],
    notes: '點名三位就好，不要模仿他們的口頭禪來講這份簡報。補充一句：品牌要合作時會另開合作工作區，只交換這次合作需要的資料，不把整份品牌知識倒給另一邊。Washgo 是衣物洗滌，已在中部洗衣店實際使用，不是洗車。',
  },
  {
    kind: 'flow',
    title: '從題材到下一則',
    kicker: '粉專上的一則，走這五步',
    steps: [
      { title: '蒐集', body: '市場情報、品牌知識、過去成效' },
      { title: '生成', body: '小編依該品牌口吻起草' },
      { title: '審閱', body: '人核准、修改或退回' },
      { title: '發布', body: '排程或一鍵發到社群與官網' },
      { title: '學習', body: '互動流回，下一則更準' },
    ],
    foot: '同一條也用來做短影音、Podcast、活動報名和官網長文。',
    notes: '用手比五步。強調中間那步「審閱」：沒有人點頭，就停在草稿。發布的平台是 Threads、Facebook、Instagram，官網長文另外推到各品牌。時段參考過去互動，不排半夜。草稿在系統裡，不算已經發出。',
  },
  {
    kind: 'steps',
    title: '人每天按的順序',
    kicker: '行銷打開中心之後',
    steps: [
      { title: '看總覽', body: '今天有哪些待審、待決策、新的市場情報。' },
      { title: '挑題材', body: '用得到的情報標成討論，用不到的標成忽略。' },
      { title: '進會議室', body: '看不同角色怎麼討論。人可以插話，結論仍是提案。' },
      { title: '選方案', body: '決策中心看方案，批准、退回或否決。' },
      { title: '改內容', body: '內容中心改到能發，每一版留下誰改的。' },
      { title: '發出', body: '發布管理看時段。Threads、Facebook、Instagram 走官方發布。' },
      { title: '看回流', body: '隔天看成效，決定這個切角下一則還要不要。' },
    ],
    notes: '這頁給行銷與學生。工班和房東若在場，先說：你們不用自己按這七步。Go 幫你發文時，這七步由中心這邊做完，你收到的是審過的貼文。學生可以把這七步當成一次作業的目錄。',
  },
  {
    kind: 'zones',
    title: '四個工作區',
    kicker: '側邊選單實際長這樣',
    zones: [
      { title: '品牌經營', items: ['品牌工作區', '品牌智慧', '市場情報'] },
      { title: '協作決策', items: ['AI 會議室', '決策中心', '品牌合作'] },
      { title: '內容營運', items: ['行銷活動', '活動報名', '內容中心', '發布管理'] },
      { title: '洞察', items: ['成效分析', '持續學習', '時間軸'] },
    ],
    notes: '不要逐項念完。告訴對方：左欄是工作區，上面可以切換 Homigo、TaskGo、Washgo。切換之後網址和顏色一起換，避免把 A 品牌的文案存進 B 品牌。活動報名含報名頁、QR 票券和現場掃碼報到，跟發文是同一套中心，不是另外買的工具。',
  },
  {
    kind: 'split',
    title: '品牌智慧先寫好邊界',
    kicker: 'AI 只能照這份寫',
    columns: [
      {
        title: '會放進去的',
        items: ['定位與一句話', '受眾和痛點', '每個平台的語氣、字數', '視覺和素材', 'EDM、簡報、官網、已核准的媒體露出'],
      },
      {
        title: '寫完之後怎麼用',
        items: ['改動先變成草稿', '人發布這個版本，之後的文才用新的', '舊貼文仍綁著當時的版本', '缺了受眾或禁語，AI 要先問人，不能自己編'],
      },
    ],
    notes: '舉一個具體的禁語：沒有核准的數字、優惠、媒體名不能寫進貼文。Washgo 的滿意度這類行銷宣稱，文件裡標成不能直接用，就不會進貼文。價格只指向官網，不在文案裡寫死。這頁是在說明為什麼生成會快，也為什麼不會亂快。',
  },
  {
    kind: 'split',
    title: '提案可以吵，拍板是人',
    kicker: '會議室與決策中心',
    columns: [
      {
        title: 'AI 會議室',
        items: ['品牌、市場、風險等角色可以互相挑戰', '人在底下插話，會寫進會議紀錄', '討論結束變成提案', '提案是方案，不是已發布的貼文'],
      },
      {
        title: '決策中心',
        items: ['方案並陳，方便比較', '人可以批准、退回、否決', '活動、發文、合作、影片、品牌策略都走這裡', '誰在什麼時間做的決定，留在紀錄裡'],
      },
    ],
    notes: '若學生問「AI 意見不同怎麼辦」，答：讓它們在會議室裡把理由講完，人選一個，或退回去重做。系統不允許 AI 把自己的提案標成已核准。這是合作時行銷團隊最在意的一點：速度快，責任仍在人。',
  },
  {
    kind: 'points',
    title: '審完才發布',
    kicker: '內容中心與發布管理',
    items: [
      { title: '狀態看得到', body: '待審、修改中、已核准、已退回。退回的不會流出去。' },
      { title: '圖文各走各的', body: '阿豪的圖是工地風，小咪的圖是租屋，阿樂的圖是洗衣。不拿同一張圖交差。' },
      { title: '平台分開發', body: 'Threads、Facebook、Instagram 走官方發布。同一則發到幾個平台，成效各算各的。' },
      { title: '時段有依據', body: '行程表看今天誰要發。時段參考過去互動，避開半夜。' },
    ],
    notes: '圖文規則可以帶一句現場感：TaskGo 的圖是海軍藍斜切的工地畫面，不是深灰底配一句語錄。Homigo 是留白、深藍、重點用黃。Washgo 是洗衣痛點海報，不是整頁後台截圖。這些是為了讓滑到的人認得出品牌，不是為了好看而已。',
  },
  {
    kind: 'points',
    title: '發出之後還查得到',
    kicker: '成效、學習、時間軸',
    items: [
      { title: '成效從平台回來', body: '篇數、曝光、互動向各平台回收。數字不含廣告。' },
      { title: '學習綁在當時的品牌版本', body: '品牌改版之後，舊結論不會自動套到新的說法上。' },
      { title: '時間軸回答誰做的', body: '誰提出、誰修改、誰批准、哪個 AI、哪個品牌、什麼時間。' },
    ],
    notes: '這頁不要報一個今天的曝光數字，數字會變，簡報上的會過期。請對方看網站上的「品牌成果」，那裡的已發篇數、曝光、互動是向平台回收的。若被問成長，就打開成果頁，不要憑記憶講。',
  },
  {
    kind: 'split',
    title: 'AI 快在起草，人負責能不能發',
    kicker: '價值差在這條線',
    columns: [
      {
        title: '交給 AI 的',
        items: ['從情報裡找今天能寫的題', '用阿豪、小咪或阿樂的口吻起草', '依平台改長短', '建議配圖方向和發文時段', '把互動整理成下一則的參考'],
      },
      {
        title: '留給人的',
        items: ['這則今天能不能發', '數字、優惠、法規能不能講', '要不要跟另一個品牌合作', '品牌定位有沒有被講歪', '客戶看到會不會想繼續談'],
      },
    ],
    notes: '這是整場最重要的一頁。快，是空白頁變少、三個品牌可以同一天往前。負責，是發出的那一則有人簽名。對工班講：你不用學左邊，你拿到的是右邊有人看過的兩則。對學生講：作業若只有左邊，還不能發。對房東講：房子的承諾不能讓 AI 自己決定。',
  },
  {
    kind: 'people',
    title: '四種人各自拿走什麼',
    kicker: '同一套中心，不同的合作',
    people: [
      { role: '行銷', now: '三個品牌同一天往前，口吻不串。', get: '審核、版本、時間軸都留著是誰點的頭。' },
      { role: '學生', now: '看見整條作業，不是只交一篇文案。', get: '練習挑題、換口吻、標出不能講的句子。' },
      { role: '工班', now: '不用進後台，也不用自己想題目。', get: '每週 2 則，一個月 999，發出前有人看過。' },
      { role: '房東', now: '先聽懂收租和報修可以留在同一處。', get: '房子用 Homigo 管，修繕接得上會留照片的工班。' },
    ],
    notes: '999 這個方案講清楚：每週 2 則，一個月大約 8 則，發到 Facebook、Instagram、Threads。撰寫和發布都含在內。沒有第二種加價方案，也沒有年約。工班收到的是審過的貼文，不是一組要自己經營的後台帳號。施工照片和結案可以當素材，但貼文仍要先看過才上。',
  },
  {
    kind: 'split',
    title: '把工作做完，和被人看見',
    kicker: '產品本身，和行銷中心',
    columns: [
      {
        title: '把工作做完',
        items: ['工班用 TaskGo：派工、拍照回報、簽名、請款，現場走 LINE', '房東用 Homigo：招租、簽約、收租、報修、退租，也走 LINE', '報修可以接到 TaskGo，進度照片兩邊看同一張單', '洗衣店用 Washgo：下單、收送、洗護進度'],
      },
      {
        title: '被人看見',
        items: ['行銷中心把這些事寫成對方聽得懂的內容', '小編只用該品牌能講的事實', '工班若還沒有粉專，可以先走每週兩則', '房東不用先經營粉專，才開始管房'],
      },
    ],
    notes: '這頁用來避免聽眾把行銷中心聽成管房或派工軟體。兩件事可以一起買，不是同一個按鈕。TaskGo 現在可以免費試用 14 天。Homigo 可以免費開始。現場師傅的訴求是會傳圖就會用，不用先裝另一個 App 才收得到派工。房東的訴求是報修有下文，不用一直在群組裡追照片。',
  },
  {
    kind: 'points',
    title: '行銷和學生可以一起練一輪',
    kicker: '合作時看的是流程',
    items: [
      { title: '選一個真的痛點', body: '工班的奪命 call、房東的報修沒下文、洗衣店的「洗好了沒」。只選一個。' },
      { title: '指定一位小編', body: '阿豪、小咪、阿樂只能選一個。寫完讀出來，聽是不是那個人。' },
      { title: '標出不能發的句子', body: '沒有出處的數字、還沒核准的優惠、講成已經上線的功能。' },
      { title: '人決定過不過', body: '通過才排時段。退回就改。學生交的是這一輪，不是一篇不能改的完稿。' },
    ],
    notes: '若台下有老師或學生，這頁可以直接當工作坊。一輪 40 分鐘就夠：10 分鐘選痛點，15 分鐘起草，15 分鐘互抓不能發的句子。行銷團隊也可以用同一張清單驗收新同事。不要在簡報裡現場生成一則貼文並說已經發出。',
  },
  {
    kind: 'paths',
    title: '三條合作',
    kicker: '今天可以選一條先走',
    paths: [
      { for: '先認識', title: '看已經在跑的', body: '三個品牌的貼文、Podcast、這份簡報。不用登入。成果頁的數字來自各平台。' },
      { for: '工班、店家', title: '請 Go 幫你發', body: '每週 2 則，Facebook、Instagram、Threads。一個月 999。AI 起草，人看過才上。' },
      { for: '要把工作做完', title: '用產品，或一起做', body: '工班試 TaskGo，房東用 Homigo。工程夥伴另看修繕聯盟。想把品牌放進中心一起經營，直接聯絡。' },
    ],
    notes: '讓對方選一條，不要三條一起推。工班多半走第二條，若他在意的是派工而不是粉專，改走第三條。房東多半走第三條的 Homigo。行銷與學生走第一條，接著約一次把他們的品牌知識走一輪。修繕聯盟是另一份簡報，案源怎麼從租屋報修進到派工，不要在這頁展開。',
  },
  {
    kind: 'close',
    title: '下一步',
    kicker: '留下你是誰',
    headline: '告訴我們你是行銷、學生、工班，還是房東。',
    lines: [
      '我們用你的場景接，不先寄一份所有功能的清單。',
      '經濟日報有報導 TaskGo、Homigo、Washgo。想看原文，會後可以對標題。',
    ],
    contact: [
      { label: '信箱', value: 'Service@inforcraft.com.tw' },
      { label: '電話', value: '0972-395-117' },
    ],
    notes: '收尾問一句話就好：「你現在最想先解決的是被人看見，還是把派工、收租、報修做完？」記下角色和這句回答。報導是經濟日報，記者鄭芝珊：TaskGo 2025/10/20、Homigo 2026/07/01、Washgo 2026/09/16。不要說全台媒體都在報。有人要留資料，信箱和電話以這一頁為準。',
  },
];

export function goMarketingHub(locale: Locale): {
  kicker: string;
  title: string;
  summary: string;
  audience: string;
  note: string;
} {
  if (locale === 'en') {
    return {
      kicker: 'For marketers, students, crews, landlords',
      title: 'How GO Marketing Center runs',
      summary: 'The live slides are in Traditional Chinese. They walk through the daily operation, where AI speeds the work up, and where a person still decides.',
      audience: 'Marketers, students, crews, and landlords',
      note: 'Slide language: Traditional Chinese',
    };
  }
  if (locale === 'ja') {
    return {
      kicker: 'マーケ、学生、職人、大家さん向け',
      title: 'GO 行銷中心の動き方',
      summary: '投影スライドは繁体字中国語です。毎日の操作、AI が速くする箇所、人が決める箇所を説明します。',
      audience: 'マーケティング、学生、職人、大家',
      note: 'スライドは繁体字中国語',
    };
  }
  return {
    kicker: '給行銷、學生、工班、房東',
    title: 'GO 行銷中心怎麼運作',
    summary: '介紹中心每天的操作，以及 AI 在哪裡加快、人在哪裡做決定。看完可以依自己的角色談合作。',
    audience: '行銷、學生、工班、房東',
    note: '可直接投影。左右鍵翻頁，N 開講稿。',
  };
}
