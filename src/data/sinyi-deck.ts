import type { BriefingDeck } from '@/data/briefings';

/** 信義房屋 2026/12 V1。事實只來自這份簡報，系統影片只接已經公開的操作片。 */

export const SINYI_SLUG = 'sinyi-202612';
export const SINYI_PATH = '/briefings/sinyi-202612/play';
export const HELPER_PATH = '/briefings/helper';

export interface SinyiClip {
  id: string;
  src: string;
  poster: string;
  vertical: boolean;
  label: string;
  /** 問到這些才播 */
  when: string;
  /** 這支不是該頁預設片時，口播用這段，避免照著影片畫面編 */
  say?: string;
  taigi?: string;
}

export interface SinyiSlide {
  title: string;
  /** 簡報頁上可公開看的說明 */
  notes: string;
  say: string;
  taigi: string;
  /** 這頁預設要一起播的系統片 */
  video: string | null;
  /** 只給小幫手，不放上簡報頁 */
  hold: string;
}

export const SINYI_VIDEOS: SinyiClip[] = [
  {
    id: 'repair',
    src: '/shorts/taskgo/repair-management.mp4',
    poster: '/shorts/taskgo/repair-management.jpg',
    vertical: true,
    label: '修繕管理',
    when: '淇揚、報修、場勘、報價、施工、驗收、請款、一張單',
  },
  {
    id: 'dispatch',
    src: '/shorts/taskgo/dispatch-calendar.mp4',
    poster: '/shorts/taskgo/dispatch-calendar.jpg',
    vertical: true,
    label: '派工行事曆',
    when: '坂茂綠能、派工、庫存、行事曆、LINE 現場',
  },
  {
    id: 'intake',
    src: '/shorts/washgo/intake-quote-sign.mp4',
    poster: '/shorts/washgo/intake-quote-sign.jpg',
    vertical: true,
    label: '收件報價',
    when: '洗楽收件、報價、簽名',
  },
  {
    id: 'driver',
    src: '/shorts/washgo/driver-tasks.mp4',
    poster: '/shorts/washgo/driver-tasks.jpg',
    vertical: true,
    label: '司機任務',
    when: '洗楽司機、送回',
    say: '你看，洗楽門市裡有收件、品管、司機任務。這支是司機怎麼跑。店名、價目、會員仍是洗楽的。',
    taigi: '你看，洗楽門市內底有收件、品管、司機任務。這支是司機按怎跑。店名、價目、會員猶是洗楽的。',
  },
  {
    id: 'qc',
    src: '/shorts/washgo/qc-rewash.mp4',
    poster: '/shorts/washgo/qc-rewash.jpg',
    vertical: true,
    label: '品管',
    when: '洗楽品管',
    say: '你看，洗楽門市已經在跑，場域裡有收件、品管、司機任務。這支是品管。洗楽不是匠管自營品牌。',
    taigi: '你看，洗楽門市已經佇咧走，場內有收件、品管、司機任務。這支是品管。洗楽毋是匠管家己的品牌。',
  },
  {
    id: 'clock-in',
    src: '/shorts/taskgo/clock-in.mp4',
    poster: '/shorts/taskgo/clock-in.jpg',
    vertical: true,
    label: '現場打卡',
    when: '打卡、人願意用、LINE 入口',
    say: '你看，導入是讓工具進到原本就在用的流程。打卡、報修、送洗、通知，都在 LINE 裡完成。這支是現場打卡。',
    taigi: '你看，導入是讓工具入到原本就佇用的流程。打卡、報修、送洗、通知，攏佇 LINE 內底完成。這支是現場打卡。',
  },
  {
    id: 'online-repair',
    src: '/briefings/films/online-repair.mp4',
    poster: '/briefings/films/online-repair.jpg',
    vertical: false,
    label: '報修進系統',
    when: '房客報修、報修進工單、場勘連結、Homigo 到 TaskGo',
  },
  {
    id: 'washlink',
    src: '/showcase/v/washlink.mp4',
    poster: '/showcase/v/washlink.jpg',
    vertical: false,
    label: '轉送洗',
    when: '衣物轉送洗、轉介、九五折、TaskGo 到 Washgo',
  },
  {
    id: 'closing',
    src: '/showcase/v/closing.mp4',
    poster: '/showcase/v/closing.jpg',
    vertical: true,
    label: '結案',
    when: '做完、結案、匠城呈現、書面報告',
  },
];

export const SINYI_SLIDES: SinyiSlide[] = [
  {
    title: '三個系統，接在同一條服務上',
    notes: '給信義房屋的分享。工程修繕是 TaskGo，租屋是 Homigo，洗衣是 Washgo。三個系統接在同一條服務上，不是三套分開賣的軟體。',
    say: '你看，這是給信義房屋的分享。三個系統接在同一條服務上。工程修繕是 TaskGo，租屋是 Homigo，洗衣是 Washgo。不是三套分開賣的軟體，也還沒合成一個品牌。',
    taigi: '你看，這是給信義房屋的分享。三個系統接佇同一條服務。工程修繕是 TaskGo，租屋是 Homigo，洗衣是 Washgo。毋是三套分開賣的軟體，嘛猶未合成一個品牌。',
    video: null,
    hold: '不要說已經合成一個品牌。',
  },
  {
    title: '陳炳寬',
    notes: '講者陳炳寬，匠管創辦人、執行長。此前做資訊，系統整合、區塊鏈、ERP，也做過工程管理。2020 年恆鏈創科、溯猿創科。現在做匠管。工商時報 2025/10 報 TaskGo，經濟日報 2026/07 報 Homigo、2026/09 報 Washgo。',
    say: '你看，講者是匠管創辦人陳炳寬。以前在資訊業，做系統整合、區塊鏈、ERP，也碰過工程管理。2020 年做恆鏈創科、溯猿創科，把區塊鏈用在產業溯源。現在三個系統都從現場做起。工商時報 2025 年 10 月報過 TaskGo，經濟日報 2026 年 7 月報 Homigo、9 月報 Washgo。',
    taigi: '你看，講者是匠管創辦人陳炳寬。以前佇資訊業，做系統整合、區塊鏈、ERP，嘛有摸過工程管理。2020 年做恆鏈創科、溯猿創科，把區塊鏈用佇產業溯源。這馬三個系統攏從現場做起。工商時報 2025 年 10 月報過 TaskGo，經濟日報 2026 年 7 月報 Homigo、9 月報 Washgo。',
    video: null,
    hold: '姓名以陳炳寬為準。不要報資本額。「沒有 IT 背景的師傅也能用得安心」是潘子維的話，不要說成陳炳寬。',
  },
  {
    title: '只拍片不剪片的 Ben',
    notes: 'IG 帳號 ben.shoots.only，只負責拍，後製交給 AI。三篇原文：工商時報 2025/10/21、經濟日報 2026/07/01、經濟日報 2026/09/16。',
    say: '你看，左邊可以掃 IG，帳號是 ben.shoots.only，只拍片不剪片的 Ben。他只負責拍，後製交給 AI。右邊三篇原文：工商時報 2025 年 10 月 21 日、經濟日報 2026 年 7 月 1 日和 9 月 16 日。',
    taigi: '你看，左邊會使掃 IG，帳號是 ben.shoots.only，只拍片不剪片的 Ben。伊只負責拍，後製交給 AI。右邊三篇原文：工商時報 2025 年 10 月 21 日、經濟日報 2026 年 7 月 1 日佮 9 月 16 日。',
    video: null,
    hold: '不要報粉絲數。',
  },
  {
    title: '從現場願不願意用開始',
    notes: '「系統到底好不好，不是我們自己說了算，而是現場每天願不願意用。」公司是匠管股份有限公司。TaskGo 工作、Homigo 居住、Washgo 生活。Homigo 是匠管與達觀共同推動。',
    say: '你看，這句是陳炳寬在經濟日報講的：系統好不好，不是我們自己說了算，是現場每天願不願意用。師傅、房東、店員每天都在用 LINE，工具跟著人走。派工、收租、報修、送洗、簽名、請款要留得下來。資料在了，AI 才進現場。公司是匠管股份有限公司。Homigo 是匠管和達觀共同推動的。',
    taigi: '你看，這句是陳炳寬佇經濟日報講的：系統好不好，毋是阮家己講了算，是現場逐工願不願意用。師傅、房東、店員逐工攏佇用 LINE，工具綴人走。派工、收租、報修、送洗、簽名、請款愛留得落來。資料佇咧，AI 才入現場。公司是匠管股份有限公司。Homigo 是匠管佮達觀共同推動的。',
    video: null,
    hold: 'Homigo 不要說成匠管獨資。引言出自經濟日報 2026/09/16。',
  },
  {
    title: '三個產業，同一套進入方式',
    notes: '三步：人願意用，LINE 當入口；事情留得住，照片、簽名、報價、進度在同一張單；AI 才有依據。三個產品各自服務自己的產業，合作發生才串接。',
    say: '你看，導入就三步。人願意用，打卡、報修、送洗、通知都在 LINE。事情留得住，照片、簽名、報價、進度掛在同一張單。AI 才有依據，派工建議、洗標辨識、招租文案都用現場留下的資料。三個產品現在各自服務自己的產業，合作發生才串接。',
    taigi: '你看，導入就三步。人願意用，打卡、報修、送洗、通知攏佇 LINE。代誌留得住，相片、簽名、報價、進度掛佇同一張單。AI 才有依據，派工建議、洗標辨識、招租文案攏用現場留落來的資料。三個產品這馬各自服務家己的產業，合作發生才串接。',
    video: null,
    hold: '不要承諾三個產品融合的時程。問打卡再播 clock-in。',
  },
  {
    title: '三句話',
    notes: '整合：各自做好，合作才接上。串接：報修進工單，衣物轉送洗。落地：淇揚、坂茂綠能、達觀、洗楽。四個都是真實客戶。',
    say: '你看，今天三句話。整合，是各自做好，合作才接上。串接，是報修進工單，衣物轉送洗。落地，是淇揚、坂茂綠能、達觀、洗楽。四個都是真實客戶。',
    taigi: '你看，今仔日三句話。整合，是各自做好，合作才接上。串接，是報修入工單，衫褲轉去送洗。落地，是淇揚、坂茂綠能、達觀、洗楽。四個攏是真實的客戶。',
    video: null,
    hold: '不要報案件量。',
  },
  {
    title: '兩條已經接上',
    notes: 'Homigo 到達觀，報修進 TaskGo 的淇揚。TaskGo 再轉到 Washgo 的洗楽。坂茂綠能是同一套 TaskGo 的工程現場，不在租屋鏈上。',
    say: '你看，已經接上的有兩條。居住的 Homigo 落地在達觀，報修可以進 TaskGo，淇揚在接。再轉到 Washgo，洗楽在接衣物。坂茂綠能是同一套 TaskGo 的工程現場，不在這條租屋鏈上。',
    taigi: '你看，已經接上的有兩條。居住的 Homigo 落地佇達觀，報修會使入 TaskGo，淇揚佇接。閣轉去 Washgo，洗楽佇接衫褲。坂茂綠能是同一套 TaskGo 的工程現場，無佇這條租屋鏈。',
    video: null,
    hold: '坂茂不是房東的修繕廠商。店名、工班、價目留在客戶自己身上。',
  },
  {
    title: '先看落地',
    notes: '接下來四個客戶，各自的畫面。',
    say: '你看，先看落地。接下來四個客戶，各自的畫面。',
    taigi: '你看，先看落地。接下來四個客戶，各自的畫面。',
    video: null,
    hold: '',
  },
  {
    title: '修繕，一張單走完',
    notes: '淇揚用 TaskGo 把修繕走完：報修、場勘、報價、施工、驗收、請款。右邊是修繕管理短片。公開報修就有案號，照片和簽名在同一張單。',
    say: '你看，淇揚用 TaskGo 把修繕走完一張單：報修、場勘、報價、施工、驗收、請款。右邊這支大約一分鐘。公開報修就有案號，照片和簽名在同一張單。這張單後面會接 Homigo，也會轉去 Washgo。',
    taigi: '你看，淇揚用 TaskGo 把修繕走完一張單：報修、場勘、報價、施工、驗收、請款。右邊這支大約一分鐘。公開報修就有案號，相片佮簽名佇同一張單。這張單後壁會接 Homigo，嘛會轉去 Washgo。',
    video: 'repair',
    hold: '不要報案件量，不要點名委託業主。',
  },
  {
    title: '工程現場',
    notes: '坂茂綠能在 TaskGo 跑專案、派工、庫存，現場用 LINE。短片是派工行事曆。他們不是租屋報修那條鏈的例子。',
    say: '你看，坂茂綠能在 TaskGo 跑專案、派工、庫存，現場用 LINE。這支是派工行事曆，大約一分鐘。他們不是租屋報修那條鏈的例子。',
    taigi: '你看，坂茂綠能佇 TaskGo 跑專案、派工、庫存，現場用 LINE。這支是派工行事曆，大約一分鐘。伊毋是租屋報修那條鏈的例子。',
    video: 'dispatch',
    hold: '不要報年費或席次。',
  },
  {
    title: '打開 LINE 就管',
    notes: '達觀的三個 LINE 畫面：收租、繳租、報修。達觀是共同推動方，也是包租代管的落地。房客送出報修時還不進 TaskGo，房東決定找師傅才建工單。',
    say: '你看，達觀打開 LINE 就管。這三張是收租、繳租、報修。達觀是共同推動方，也是包租代管的落地。房客送出報修時還不進 TaskGo，房東決定找師傅，才建工單。可以說免費開始。',
    taigi: '你看，達觀打開 LINE 就管。這三張是收租、繳租、報修。達觀是共同推動的一方，嘛是包租代管的落地。房客送出報修的時陣猶未入 TaskGo，房東決定找師傅，才建工單。會使講免費開始。',
    video: null,
    hold: '不要報價，不要報物件數。',
  },
  {
    title: '門市已經在跑',
    notes: '洗楽門市已經在跑。左邊是收件、品管、司機任務。右邊是收件報價簽名。洗楽不是匠管自營品牌。',
    say: '你看，洗楽的門市已經在跑。左邊是收件、品管、司機任務。右邊這支是收件報價簽名，大約一分鐘。洗楽不是匠管自營品牌。店名、價目、會員仍是他們的。',
    taigi: '你看，洗楽的門市已經佇咧走。左邊是收件、品管、司機任務。右邊這支是收件報價簽名，大約一分鐘。洗楽毋是匠管家己的品牌。店名、價目、會員猶是伊的。',
    video: 'intake',
    hold: '不要報客戶數。問司機播 driver，問品管播 qc。',
  },
  {
    title: '再看串接',
    notes: '接下來是兩條串接的畫面和短片。',
    say: '你看，再看串接。接下來是畫面和短片。',
    taigi: '你看，閣來看串接。接下來是畫面佮短片。',
    video: null,
    hold: '',
  },
  {
    title: '從報修走到送洗',
    notes: '房客報修在達觀，找師傅也在達觀，工程工單到淇揚，衣服要洗才轉去洗楽。修繕走到第 3 步。自己安排、房客自修、暫時不修，留在 Homigo。',
    say: '你看，一間房子從報修走到送洗。房客報修在達觀，找師傅也在達觀，工程工單到淇揚，衣服要洗才轉去洗楽。修繕走到第 3 步。衣服要洗，才走到第 4 步。坂茂不在這四步。自己安排、房客自修、暫時不修，都留在 Homigo，不進工單。',
    taigi: '你看，一間厝從報修行到送洗。房客報修佇達觀，找師傅嘛佇達觀，工程工單到淇揚，衫褲愛洗才轉去洗楽。修繕行到第 3 步。衫褲愛洗，才行到第 4 步。坂茂無佇這四步。家己安排、房客自修、暫時無修，攏留佇 Homigo，無入工單。',
    video: null,
    hold: '坂茂不在這四步。',
  },
  {
    title: '報修變成工單',
    notes: '左邊是房客在 LINE 拍照報修。右邊是 TaskGo 同一張工單，派工、施工、場勘照片在同一張，進度回到房東。派工可以直接指定，或公開詢價。',
    say: '你看，左邊是房客在 LINE 拍照報修。右邊是 TaskGo 同一張工單，派工、施工、場勘照片都在上面，進度回到房東。派工有兩種：直接指定，或公開詢價。這頁不寫死派給誰。',
    taigi: '你看，左邊是房客佇 LINE 拍照報修。右邊是 TaskGo 同一張工單，派工、施工、場勘相片攏佇面頂，進度轉去房東。派工有兩種：直接指定，抑是公開詢價。這頁無寫死派給誰。',
    video: 'online-repair',
    hold: '不要把派工寫死給某一家。系統片用報修進系統。',
  },
  {
    title: '報修進系統',
    notes: '橫式片 2 分 24 秒。客人送出報修後，後台把場勘連結給工班。畫面裡的名字是示範，口頭是達觀、淇揚。',
    say: '你看，這支是報修進系統，2 分 24 秒。客人送出之後，後台把場勘連結給工班。畫面裡的名字是示範，口頭就是達觀和淇揚。時間不夠就看前 40 秒。',
    taigi: '你看，這支是報修入系統，2 分 24 秒。客人送出去了後，後台把場勘連結給工班。畫面內底的名是示範，口頭就是達觀佮淇揚。時間無夠就看頭前 40 秒。',
    video: 'online-repair',
    hold: '畫面名字是示範。',
  },
  {
    title: '衣服轉去洗衣店',
    notes: '品牌先開放轉介，再從報修單選品牌。TaskGo 不另建修繕案。九五折是這家品牌自己打開的轉介折扣，轉介入帳。洗楽是這條路上的品牌。',
    say: '你看，TaskGo 把衣服轉去洗衣店，不另外建一張修繕案。客人進的是洗衣品牌自己的 LINE。品牌先開放轉介，再從報修單選品牌。九五折是這家品牌自己打開的，不是每一家都打折。轉介會入帳。洗楽就是這條路上的品牌。',
    taigi: '你看，TaskGo 把衫褲轉去洗衣店，無另外建一張修繕案。客人入去的是洗衣品牌家己的 LINE。品牌先開放轉介，閣從報修單選品牌。九五折是這家品牌家己打開的，毋是逐家攏打折。轉介會入帳。洗楽就是這條路的品牌。',
    video: 'washlink',
    hold: '不要說每一家都打折。TaskGo 不建立洗衣單。',
  },
  {
    title: '轉送洗',
    notes: '轉送洗短片 1 分 57 秒。開放轉介、選品牌、門市自取或司機送回、轉介入帳。片中店名若是示範，口頭說洗楽。',
    say: '你看，這支轉送洗是 1 分 57 秒。內容是開放轉介、選品牌、門市自取或司機送回、轉介入帳。片中店名如果是示範，口頭說洗楽。',
    taigi: '你看，這支轉送洗是 1 分 57 秒。內容是開放轉介、選品牌、門市家己提，抑是司機送轉來、轉介入帳。片內店名若是示範，口頭講洗楽。',
    video: 'washlink',
    hold: '片中店名若是示範，說洗楽。',
  },
  {
    title: '客人看得到',
    notes: '做完，結案進客戶 LINE。匠城把派工、到場、施工演一遍，書面報告還在。',
    say: '你看，做完客人看得到。結案進客戶的 LINE。匠城把派工、到場、施工演一遍，書面報告也還在。',
    taigi: '你看，做完客人看會著。結案入客戶的 LINE。匠城把派工、到場、施工演一擺，書面報告嘛猶佇咧。',
    video: 'closing',
    hold: '不要提匠城出任務小遊戲。',
  },
  {
    title: '想串接的行業',
    notes: '匠管想要串接的行業，先對上現場。',
    say: '你看，接下來是匠管想要串接的行業。先對上現場，不必一次全部接上。',
    taigi: '你看，接下來是匠管想欲串接的行業。先對上現場，免一擺全部接上。',
    video: null,
    hold: '',
  },
  {
    title: '三種人',
    notes: '工班、修繕、統包對上 TaskGo。房東、包租代管對上 Homigo。洗衣、乾洗品牌對上 Washgo。不必一次上三套。',
    say: '你看，可以介紹的有三種人。工班、修繕、統包，對上 TaskGo。房東、包租代管，對上 Homigo。洗衣、乾洗品牌，對上 Washgo。不必一次上三套。',
    taigi: '你看，會使介紹的有三種人。工班、修繕、統包，對上 TaskGo。房東、包租代管，對上 Homigo。洗衣、乾洗品牌，對上 Washgo。免一擺上三套。',
    video: null,
    hold: '不要在台上承諾分潤。',
  },
  {
    title: '介紹之後',
    notes: '先進一個入口，先跑通一張單，有上下游再串，品牌留在客戶。信義把人帶進來，匠管依現場導入，不要求一次上三套。',
    say: '你看，介紹之後四步。先進一個入口，先跑通一張單，有上下游再串，品牌留在客戶身上。信義把人帶進來，匠管依他的現場導入，不要求一次上三套。',
    taigi: '你看，介紹了後四步。先進一個入口，先走通一張單，有上下游才閣串，品牌留佇客戶身軀。信義把人帶入來，匠管照伊的現場導入，無要求一擺上三套。',
    video: null,
    hold: '不要承諾導入天數。',
  },
  {
    title: '一個場景先做好',
    notes: '一個場景先做好，再把下一個接上。有對的客戶，直接介紹進來。聯絡 Service@inforcraft.com.tw、0972-395-117。',
    say: '你看，一個場景先做好，再把下一個接上。有對的客戶，直接介紹進來。淇揚、坂茂、達觀、洗楽證明進得去，兩條串接證明接得上。聯絡用 Service@inforcraft.com.tw，電話 0972-395-117。',
    taigi: '你看，一個場景先做好，閣把下一個接上。有對的客戶，直接介紹入來。淇揚、坂茂、達觀、洗楽證明入會去，兩條串接證明接會上。聯絡用 Service@inforcraft.com.tw，電話 0972-395-117。',
    video: null,
    hold: '聯絡只用這個信箱和這支電話。',
  },
];

export const SINYI_SECTIONS = [
  { label: '開場', at: 1 },
  { label: '先看落地', at: 8 },
  { label: '再看串接', at: 13 },
  { label: '想串接的行業', at: 20 },
];

export const SINYI_FILMS: { label: string; at: number; video: string }[] = [
  { label: '修繕一張單', at: 9, video: 'repair' },
  { label: '派工行事曆', at: 10, video: 'dispatch' },
  { label: '報修進系統', at: 16, video: 'online-repair' },
  { label: '轉送洗', at: 18, video: 'washlink' },
  { label: '收件報價', at: 12, video: 'intake' },
  { label: '司機任務', at: 12, video: 'driver' },
  { label: '品管', at: 12, video: 'qc' },
  { label: '結案', at: 19, video: 'closing' },
  { label: '現場打卡', at: 5, video: 'clock-in' },
];

const VIDEO_BY_ID = new Map(SINYI_VIDEOS.map((clip) => [clip.id, clip]));

export function sinyiImage(at: number): string {
  return `/briefings/${SINYI_SLUG}/slides/s-${String(at).padStart(2, '0')}.jpg`;
}

export function sinyiClip(id: string | null | undefined): SinyiClip | null {
  if (!id) return null;
  return VIDEO_BY_ID.get(id) ?? null;
}

export function sinyiSlide(at: number): SinyiSlide | undefined {
  return SINYI_SLIDES[at - 1];
}

export function sinyiNarration(at: number, videoId: string | null): { say: string; taigi: string } {
  const slide = sinyiSlide(at);
  const clip = sinyiClip(videoId);
  if (!slide) return { say: '', taigi: '' };
  if (clip?.say && clip.id !== slide.video) return { say: clip.say, taigi: clip.taigi || '' };
  return { say: slide.say, taigi: slide.taigi };
}

export function sinyiFacts(at: number): string {
  return SINYI_SLIDES.slice(Math.max(0, at - 2), at + 1).map((slide) => (
    `${slide.say}\n${slide.notes}\n${slide.hold}`
  )).join('\n');
}

export function sinyiManuscript(): string {
  const pages = SINYI_SLIDES.map((slide, index) => {
    const at = index + 1;
    const clip = sinyiClip(slide.video);
    return [
      `[第${at}頁] ${slide.title}`,
      clip ? `這頁預設系統影片：${clip.id} ${clip.label}` : '這頁預設系統影片：無',
      `可講：${slide.say}`,
      slide.hold ? `這頁不要講：${slide.hold}` : '',
    ].filter(Boolean).join('\n');
  }).join('\n\n');
  const films = SINYI_VIDEOS.map((clip) => (
    `${clip.id}｜${clip.label}｜${clip.when}`
  )).join('\n');
  return `${pages}\n\n系統影片目錄，video 只能填這些 id，對不上就留空字串：\n${films}`;
}

export function sinyiBriefingDeck(): BriefingDeck {
  return {
    slug: SINYI_SLUG,
    title: '三個系統，接在同一條服務上',
    kicker: '給信義房屋',
    summary: 'TaskGo、Homigo、Washgo 怎麼接、怎麼落地。報修進工單，衣物轉送洗。落地在淇揚、坂茂綠能、達觀、洗楽。',
    audience: '信義房屋',
    updated: '2026/12',
    brands: ['taskgo', 'homigo', 'washgo'],
    sections: SINYI_SECTIONS,
    slides: SINYI_SLIDES.map((slide) => {
      const clip = sinyiClip(slide.video);
      return {
        title: slide.title,
        notes: slide.notes,
        video: clip ? { src: clip.src, label: clip.label, vertical: clip.vertical } : undefined,
      };
    }),
  };
}
