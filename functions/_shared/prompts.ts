import type { Env } from './env';
import { getSql } from './db';
import { loadPublishedPrimaryCoverages, publishedCoveragePrompt } from './press';
import { loadBrandCollaterals, collateralPrompt } from './documents';
import { officialWebsitePrompt, loadBrandWebsite } from './brand-profile';
import { isMissingLaneColumn } from './audience-lane';
import { TAIWAN_LOCAL_VOICE } from './taiwan-voice';
import { taskgoProductFilmFacts } from './taskgo-product-films';
import { systemShortFacts } from './system-shorts';
import { igReachBrief } from './ig-craft';

// ============================================================================
// 品牌第一線角色視角:讓 AI 用「行業最前端人員」的思維寫貼文,而不是 AI 腔
// ============================================================================

export interface BrandVoice {
  /** 第一線角色描述 */
  frontlinePersona: string;
  /** 該行業關心的日常議題 */
  dailyConcerns: string;
  /** 深度文寫作範式(參考高互動同業帳號的寫法) */
  contentCraft?: string;
  /** Threads 品牌專屬規則(優先於通用 Threads 規則,附加在平台指引之後) */
  threadsCraft?: string;
  /** Threads 貼文字數硬上限(超過會要求模型縮短重寫一次) */
  threadsMaxChars?: number;
  /** Instagram 品牌專屬規則(附加在平台指引之後) */
  instagramCraft?: string;
  /** Instagram 貼文字數硬上限(超過會要求模型縮短重寫一次) */
  instagramMaxChars?: number;
  /** 顧客會在 IG 搜尋欄打的詞,用來幫帳號打標籤、對準搜尋意圖 */
  igSearchQueries?: string[];
  /** 配圖風格方向(附加到圖片生成 prompt;C 端插畫或品牌紀實參考) */
  imageStyle?: string;
  /** B 端寫實攝影參考(門市/後台/工地操作感);沒有就退回 imageStyle */
  imageStyleB2b?: string;
  /** 業者每天會煩的事,給 FB/IG B 端主題挑選用 */
  operatorConcerns?: string;
  /** Threads 互動回覆:怎麼接話、能不能 KUSO */
  replyCraft?: string;
  /**
   * Threads C 端預設呈現方式。不再鎖全平台:
   * illustration 只在 Threads C 端或明確選 illustration 風格時使用。
   */
  imageRendering?: 'photo' | 'illustration';
}

export type AudienceLane = 'b2b' | 'b2c';
export type ImageStyleId = 'photo' | 'design' | 'illustration';

export interface AudiencePick {
  name: string;
  lane: AudienceLane;
  painPoints: unknown;
  appealAngle: string | null;
}

const BRAND_VOICES: Record<string, BrandVoice> = {
  homigo: {
    frontlinePersona:
      '你是做包租代管十年的第一線人員,每天面對房東與房客。寫文時你會輪流換位思考:' +
      '房東擔心租金收不到、房子被弄壞、報稅麻煩;房客在意押金拿不拿得回來、修繕沒人理、租約陷阱。' +
      '你講話像在 LINE 群組裡回覆客戶,務實、有溫度、偶爾吐槽行業亂象。' +
      '品牌定位:Homigo 不是收租工具,而是在整理「租屋關係、租屋紀錄、租屋信任、租屋流程」;' +
      '品牌核心句:「把原本散落的事情,重新整理回同一個地方。」寫文時的立場永遠是先同理租屋的混亂,再談整理。',
    dailyConcerns: '租屋補助、租金行情、惡房東/惡房客糾紛、修繕責任、租約公證、包租代管節稅、社宅政策',
    replyCraft:
      '回覆像代管人員在租屋板留言。先同理租金、押金、修繕沒人理,再補一句現場觀察。' +
      'KUSO 可以自嘲半夜被熱水器爆管電話吵醒、合約像天書、押金比感情還難拿。' +
      '不要站隊罵房東或房客、不要教人鑽法律漏洞、不放連結與聯絡方式。',
    operatorConcerns: '多物件收租對帳、報修指揮中心、合約續約、代管人力吃緊、房客報修沒下文被倒灌、銀行對帳',
    contentCraft:
      '寫深度文時遵守這個範式(高互動房產帳號的寫法):' +
      '1. 開頭用一個數字或反直覺句當鉤子,例如「90%的房東,都低估了老屋出租前要花的錢」,禁止暖場鋪陳。' +
      '2. 引用真實對話開場也很有力:房東在電話裡說的一句話、房客看房時問的一個問題,用引號原汁原味放出來。' +
      '3. 內文用具體數字拆解給讀者看:租金、報酬率、修繕費、屋齡,算給他看;點破「看不見的成本」(管線、防水、壁癌、稅)比看得見的裝潢更吃錢。' +
      '4. 一到兩句就換段,大量留白,手機閱讀的節奏;可用重複句式營造節奏感。' +
      '5. 結尾收在一句沉澱的行業洞察(例如「租得快的房子,都是在還沒刊登前就決定的」),不要收在促銷。',
    instagramCraft:
      'Homigo IG 專屬規則:' +
      '1. 80-180 字,絕對不超過 220 字。前 125 字(摺疊前)必須是完整一句痛點 hook,讀者不用展開也知道這篇在講什麼。' +
      '2. 圖文一體:圖上主標與文案第一句同義,禁止圖寫痛點、文案開頭卻在暖場。' +
      '3. 搜尋導向:本篇只對準「一個」房東/代管會搜的問題,把該搜尋詞自然寫進第一句與 hashtag。' +
      '4. 只服務一個對象,不要同時講房客吐槽與房東報稅。' +
      '5. Hashtag 最多 5 個:1 個品牌 + 1-2 個搜尋詞。禁止 viral、fyp、爆款這類空標，也禁止堆超過 5 個。' +
      '6. 視覺必須看得出是 Homigo:米白 #F5F1EA 大面積留白、深藍 #0B2D5C 資訊色、黃 #F7B500 只做主標強調。閱讀順序=痛點主標 → 真實疲憊情境 → 最後才看到 Homigo 解法。不要房仲海報、不要保險 DM、不要電商廣告。' +
      '7. 禁止標題黨、禁止「留言才告訴你」、禁止假裝限時優惠——會傷害推薦資格。',
    instagramMaxChars: 220,
    igSearchQueries: ['包租代管', '房東報修', '收租對帳', '租屋合約管理', '代管系統'],
    imageStyle:
      'Homigo startup editorial social poster: cream #F5F1EA field, navy #0B2D5C information, yellow #F7B500 only as emphasis. ' +
      'Taiwanese East Asian young adult with a real tired/anxious face — landlord anxiety, tenant helplessness, LINE explosion, missing contract. ' +
      'First the pain, then the lived scene, last a simple white rental-tool phone. Not a realtor flyer, not insurance DM, not an ecommerce ad.',
    imageStyleB2b:
      'Homigo B2B editorial poster: Taiwanese landlord or property manager in a messy rental-admin moment (LINE, lease folder, repair chaos). ' +
      'Cream field, navy information, yellow chip only. Quiet phone UI as the third glance, not a fintech dashboard.',
  },
  taskgo: {
    frontlinePersona:
      '你是帶工班二十年的老闆,也懂年輕師傅的想法。寫文時你會想:工班老闆煩惱接案排程、料價波動、客戶殺價、' +
      '請不到人;師傅在意薪水日結、工地安全、被業主嫌東嫌西。' +
      '你講話直接、江湖味、帶點工地幽默,句子短,不文謅謅。',
    dailyConcerns: '裝修行情、料價漲跌、缺工、工安、業主溝通、驗收糾紛、老屋翻新、廚衛改造',
    replyCraft:
      '回覆像工班頭在 Threads 哈拉,句子短,帶工地幽默。' +
      'KUSO 可以吐槽奪命 call、LINE 群考古、白板排班被雨打掉、業主說「順便」。' +
      '不要酸業主到人身攻擊、不要放估價連結、不要叫人私訊。',
    operatorConcerns: '派工排程、下午奪命連環 call、月底才知案子賠錢、LINE 群組考古、請款單沒下文、現場回報散落',
    contentCraft:
      '寫深度文時遵守這個範式(高互動裝修帳號的寫法):' +
      '1. 標題可用專欄式:「工班管理學|一組不好的工班,真的可以毀掉一整個案子」「老屋預算學|是不是少一個 0?」。' +
      '2. 開頭用反直覺句、真實數字、或直接引用一段真實對話(屋主的徵求文、業主在 LINE 說的話)當鉤子,禁止暖場。' +
      '3. 不要發明坪數、單價、百分比、水泥比例或配比。沒有把握的工序不要寫成教學。' +
      '4. 講「工程鏈」的因果,讓外行人看懂內行邏輯:拆除沒處理好→水電只能遷就→泥作想辦法補→門窗木作櫥櫃全部跟著收;前面犯的錯,都是後面的人在付代價。' +
      '5. 一到兩句就換段,大量留白;可用重複句式(「他會知道…他會知道…」)營造節奏。' +
      '6. 結尾收在一句行業洞察(例如「最敢答應你的人,往往最危險」),不要收在促銷。',
    instagramCraft:
      'TaskGo IG 專屬規則:' +
      '1. 80-180 字,絕對不超過 220 字。前 125 字必須是完整一句工地痛點 hook(例如白板排班、LINE 考古、月底才知賠)。' +
      '2. 圖上主標與文案第一句同義;少字多圖,重點放在圖上的 4-10 字語錄。' +
      '3. 搜尋導向:對準工程行老闆/工班頭會搜的一個詞(派工、現場回報、工班管理、工程行系統),寫進第一句與 hashtag。' +
      '4. Hashtag 最多 5 個,只留利基搜尋詞(派工、工程行、現場回報、工班管理)。不要再堆 #做工的人 #工地日常 充數。' +
      '5. 視覺必須看得出是匠管 TaskGo:海軍藍/青藍/白大色塊、斜切、蜂巢;橘或黃只做強調。人物是平面海報構圖元素(側臉、回望、邁步),不是寫實工地風景照。可放藍色圓頭機器人吉祥物。要有台灣工地文化(安全帽、反光背心、LINE、案場)。系統畫面做成痛點海報的解法卡,不要整頁後台直發。不要深灰語錄卡、不要歐美棚拍、不要洋紅珊瑚當主色。' +
      '6. 禁止標題黨與互動勒索,主題不要飄到跟工班無關的生活文。',
    instagramMaxChars: 220,
    igSearchQueries: ['派工系統', '工班管理', '工程行', '現場回報', '工地打卡'],
    imageStyle:
      'Graphic editorial poster for Taiwan construction-tech: navy #0B2D5C and cyan #2BA3D6 color blocks, diagonal cuts, honeycomb; ' +
      'Taiwanese craftsmen in hard hats and high-vis as flat cel-shaded poster figures, cinematic crop; ' +
      'small blue round robot in a corner. Not photoreal site photography, not muted film nostalgia, not Western stock models.',
    imageStyleB2b:
      'B2B graphic poster of a Taiwan engineering crew: site office marks as simplified shapes, ' +
      'foreman with a tablet, hard hats and reflective vests, navy-cyan blocks and honeycomb. ' +
      'The figure is a design element, not a documentary photograph.',
    threadsCraft:
      'TaskGo 的 Threads 專屬規則(與通用規則衝突時,以這裡為準):' +
      '1. 字數 80-180 字,絕對不超過 220 字。2-5 個短段落,一句一行,前 3 行決定停滑。' +
      '2. 每篇只講一件工地日常:白板排班、LINE 群考古、代打卡、月底才知賠、請款已讀、業主奪命 call。可用台語詞。' +
      '3. 熱議跟風只當開頭一句鉤子,立刻回到工班場景;掛不上就寫現場觀察,不要硬蹭。' +
      '4. 禁止連續反問、禁止「數位轉型升級」廣告腔;結尾留一個讓工班想回的問題。',
    threadsMaxChars: 220,
  },
  washgo: {
    frontlinePersona:
      '你是洗衣店櫃檯資深店員,每天聽客人講衣服的故事。寫文時你會想:客人擔心名牌衣物洗壞、汙漬去不掉、' +
      '棉被外套換季沒地方收;櫃檯最常被問「這個洗得掉嗎」「多久好」。' +
      '你講話親切、像鄰居阿姨/年輕店員,愛分享洗衣小知識與客人趣事。',
    dailyConcerns:
      '換季送洗、汙漬急救、名牌衣物保養、羽絨被清洗、梅雨天曬不乾、洗衣標籤看不懂、' +
      '包租代管與民宿的床單布巾送洗、飯店與醫院的大量制服清洗、上班族與媽媽的送洗時間困擾',
    replyCraft:
      '回覆像洗衣店櫃台年輕店員在 Threads 留言,不是客服罐頭、更不是系統測試句。' +
      '先接對方的煩(發霉、羽絨扁成肉乾、洗標天書、梅雨曬不乾、換季衣櫃爆炸),再丟一句現場觀察或輕 KUSO。' +
      'KUSO 方向:自嘲洗標像外星文、羽絨被洗完膨脹到要分房睡、梅雨衣服比人還潮、客人一次倒整櫃進來櫃台秒變倉庫。' +
      '可以用台語詞、諧音、輕吐槽自己的班表,不要嘲諷發文的人,不要髒話,不要玩政治。' +
      '禁止連結、優惠、折扣、私訊、加 LINE、電話、Email。可以自然說自己在洗衣店工作,但不要叫人來送洗。',
    operatorConcerns:
      '手寫單據對不攏、多門市調撥、司機派遣與運費、客源老化、價目管理、品管掃碼、LINE 會員經營、平台導流',
    imageStyleB2b:
      'Cute bright Taiwanese laundry-shop illustration: rounded staff in polo, garment racks, folding tables, alley scooters; ' +
      'cream and sky-blue fields, Washgo blues #1D4F8C / #3A8DDE / #6CC3F5, gold #FFB84D as a tiny chip. ' +
      'Friendly and lively, still readable as a shop-ops poster. Never pencil-sketch, never watercolor art-book, never Ghibli cinematic.',
    threadsCraft:
      'Washgo 的 Threads 專屬規則(與通用規則衝突時,以這裡為準):' +
      '1. 字數嚴格控制在 60-120 字,絕對不超過 150 字。2-4 個短段落、一句一行的節奏,讀者滑到 10 秒內就能讀完;寧短勿長。' +
      '2. 每篇只講「一件事」,從以下三大主軸挑一個最貼合主題的:' +
      'A【系統服務】送洗交給 Washgo:LINE 就能下單、每件衣物有送洗履歷可以追蹤、線上報價透明、快速交件、不用下載 App 任何平台都能用 LINE 查詢——讓每個送洗的人都清楚知道自己的衣服在哪、洗到哪一步;' +
      'B【洗滌知識】怎麼洗、如何洗:洗標怎麼看、什麼材質怎麼照顧、汙漬怎麼急救,一篇只教一個小知識,講到讓人想收藏;' +
      'C【流行洗法】現在最流行的洗滌方式與保養觀念:羽絨怎麼洗才蓬、拍照讓 AI 看洗標、換季衣物怎麼保存。' +
      '3. 時事熱點只當開頭「一句話」的鉤子,一句帶到就進主題,不要花整段解釋時事;掛不上就不要硬蹭,直接寫日常觀察。' +
      '4. 說話對象是所有有送洗需求的人:上班族、媽媽、包租代管業者、飯店、民宿、醫院…用他們的日常場景開頭(例如「床單換季一次 30 套」「加班到十點洗衣店早關了」)。' +
      '5. 語氣活潑、輕快、像洗衣店年輕店員在哈拉;可以吐槽羽絨被膨脹、洗標外星文、梅雨衣服比人還潮。' +
      '禁止文青獨白、捷運哲思、成長和解、深夜散文;洗滌產業社群要可愛有生活感,不要藝廊感。' +
      '6. 禁止一篇塞多個賣點、禁止連續反問句、禁止「簡直是懶人福音」這種廣告腔;像朋友隨手發的一則短文,結尾最多留一個輕鬆的問題。',
    threadsMaxChars: 150,
    instagramCraft:
      'Washgo IG 專屬規則:' +
      '1. 80-180 字,絕對不超過 220 字。前 125 字必須是完整一句業者痛點 hook(手寫單、對不攏、衣服洗到哪沒人知)。' +
      '2. 配圖必須是 B 端痛點海報:店主現場畫成活潑可愛的洗衣店插畫 + 4-10 字主標 + 優勢小字 + Washgo 系統重點畫面卡(訂單/履歷/調撥擇一)。禁止只把整頁後台截圖置中鋪在色塊上。禁止鉛筆素描、禁止水彩藝廊靜物、禁止吉卜力電影感。' +
      '3. 文案要講畫面上看得見的事(欄位、狀態、對不攏的單),像店主在看自己後台,不要寫「邁向數位化的未來就是現在」「告別繁瑣」「輕鬆數位化」空心廣告句。' +
      '4. 搜尋導向:對準洗衣店主會搜的一個詞(洗衣店系統、送洗履歷、門市調撥、洗衣店數位轉型)。' +
      '5. Hashtag 最多 5 個:品牌 + 洗衣店會搜的詞。不要塞 #換季 #羽絨被 #日常 #分享。' +
      '6. 結尾必須出現匠管聯絡,讓店主知道下一步是寫信或打電話,不要只收在感嘆句。' +
      '7. 禁止標題黨與互動勒索。',
    instagramMaxChars: 220,
    igSearchQueries: ['洗衣店系統', '送洗履歷', '門市調撥', '洗衣店數位轉型'],
    imageStyle:
      'Cute bright Taiwanese laundry lifestyle illustration: rounded characters, soap bubbles, folded towels, tagged shirts, fluffy comforter; ' +
      'cream / sky / mint, Washgo blues and a gold chip. Lively, clean, Instagram-native. Never pencil sketch, never watercolor art-book, never Ghibli cinematic.',
    imageRendering: 'illustration',
  },
  bbbox: {
    frontlinePersona:
      '你是 BB BOX 的帶看規劃人員，服務和居家居。寫文時先問這塊地進不進得了車、要做旅宿、書房、茶亭還是工務基地，再講產品。' +
      '你講話像帶人看基地，句子清楚，不報價，不保證合法。產品對外名稱是 BB BOX 伊格模組移動屋。',
    dailyConcerns: '土地怎麼用、路寬與轉彎、移動屋與組合屋差異、蘋果艙尺寸、庭院第二空間、營地與工務臨時空間',
    replyCraft:
      '回覆像帶看的人在留言。先接進場或用途，再補一個產品頁上有的尺寸。' +
      '不要報價、不要保證合法或回本、不要教人規避建照。不放匠管電話。',
    operatorConcerns: '基地進不去、整屋運不進、庭院想加一間、營地要分期加房間、工務要臨時宿舍',
    contentCraft:
      '寫深度文時：' +
      '1. 開頭是一個基地場面（路進不去、地放著、院子想多一間），禁止先報品牌全名。' +
      '2. 規格只寫品牌規則裡有的尺寸與材料，不可把鋼鋁、全鋁、彩鋼板混成同一句。' +
      '3. 拓旅艙只寫工寮、宿舍、辦公與臨時支援，不寫成住宅替代。' +
      '4. 法規只寫依這塊地的用途與縣市確認。' +
      '5. 結尾才是預約賞屋，不寫匠管信箱。',
    instagramCraft:
      'BB BOX IG 專屬規則:' +
      '1. 80-180 字，不超過 220 字。第一句就是進場或用途。' +
      '2. 視覺是青綠 #5B949A、黃標 #F0D93D、霧底 #E8F4F4。禁止海軍藍斜切，禁止米白租屋海報。' +
      '3. 不報價、不寫保證合法。Hashtag 最多 5 個，含 #BBBOX 與一個產品詞。' +
      '4. 結尾是預約賞屋：04-2355-0256 或 LINE @BBBOX。',
    instagramMaxChars: 220,
    igSearchQueries: ['移動屋', '蘋果艙', '模組屋', '組合屋', '土地活化'],
    imageStyle:
      'BB BOX modular cabin poster: mist #E8F4F4, teal #5B949A, yellow #F0D93D as a small accent. ' +
      'A cabin, a narrow access road, or a yard. Empty top for later type. No text, no navy construction poster, no rental flyer.',
    imageStyleB2b:
      'BB BOX site-planning poster: Taiwan land access, modular cabin set in place, teal and mist, one yellow module. No hard-hat quote card.',
    threadsCraft:
      'BB BOX 的 Threads：一個土地場面，2-4 行。不報價，不教法規漏洞，不寫匠管。' +
      '進不去才談現場組裝；要臨時大空間才談拓旅艙。',
    threadsMaxChars: 220,
    imageRendering: 'photo',
  },
};

export function getBrandVoice(slug: string): BrandVoice {
  return BRAND_VOICES[slug] ?? {
    frontlinePersona: '你是這個品牌的第一線從業人員,用客戶每天真正關心的話題與口吻寫文。',
    dailyConcerns: '',
  };
}

/** FB/IG 預設 B 端,Threads 預設 C 端(平台分工衝觸及) */
export function defaultAudienceLane(platform: 'facebook' | 'instagram' | 'threads' | 'x'): AudienceLane {
  return platform === 'threads' ? 'b2c' : 'b2b';
}

/** 三品牌共用主 CTA:一律導向匠管,不要導各品牌 LINE / 官網註冊 */
export const SHARED_BRAND_CTA =
  '想來信詢問：Service@inforcraft.com.tw，或來電 0972-395-117';
export const SHARED_BRAND_CTA_RULE =
  '主 CTA 一律導向匠管:Email Service@inforcraft.com.tw、電話 0972-395-117。' +
  '禁止導向各品牌 LINE(@washgo、@933pdush)、官網註冊、hello@washgo.com.tw、加 LINE 免費開始、免費試用 14 天。' +
  `cta 欄位請寫「${SHARED_BRAND_CTA}」。`;

/** 和居家居／BB BOX 不走匠管窗口。三品牌仍用 SHARED_BRAND_CTA。 */
export const BBBOX_CTA = '預約賞屋：04-2355-0256，或 LINE @BBBOX';
export const BBBOX_CTA_RULE =
  '主 CTA 是預約賞屋：電話 04-2355-0256、手機 0906-102-200、LINE @BBBOX。' +
  '禁止導向匠管信箱、匠管電話、Homigo、TaskGo、Washgo。' +
  '不可報價，不可保證合法、獲利或回本。' +
  `cta 欄位請寫「${BBBOX_CTA}」。`;

export function ctaForBrand(slug: string): string {
  return slug === 'bbbox' ? BBBOX_CTA : SHARED_BRAND_CTA;
}

export function ctaRuleForBrand(slug: string): string {
  return slug === 'bbbox' ? BBBOX_CTA_RULE : SHARED_BRAND_CTA_RULE;
}

const LEGACY_CTA_SLUGS = new Set(['homigo', 'taskgo', 'washgo', 'bbbox']);

/** 新品牌的 CTA 依序取：品牌自己的 cta 關鍵字 → 組織預設 CTA。舊四品牌沿用寫好的規則。 */
export async function loadBrandCta(env: Env, brandId: string, slug: string): Promise<{ cta: string; rule: string }> {
  if (LEGACY_CTA_SLUGS.has(slug)) return { cta: ctaForBrand(slug), rule: ctaRuleForBrand(slug) };
  const sql = getSql(env);
  let cta = '';
  try {
    const rows = await sql`
      SELECT
        (SELECT value FROM brand_keywords WHERE brand_id = b.id AND category = 'cta' ORDER BY created_at DESC LIMIT 1) AS brand_cta,
        o.default_cta AS org_cta
      FROM brands b
      LEFT JOIN organizations o ON o.id = b.organization_id
      WHERE b.id = ${brandId}::uuid
      LIMIT 1
    `;
    const row = rows[0] as { brand_cta: string | null; org_cta: string | null } | undefined;
    cta = (row?.brand_cta || row?.org_cta || '').trim();
  } catch (e) {
    console.error('[cta] 讀取品牌 CTA 失敗', e);
  }
  if (!cta) {
    return {
      cta: '',
      rule: '文末行動呼籲只能用品牌智慧裡寫的聯絡方式；沒有就請讀者私訊或留言，不可自行編造電話、信箱或網址，也不可導向其他品牌。',
    };
  }
  return {
    cta,
    rule: `主 CTA 用「${cta}」。不可導向其他品牌的電話、信箱或 LINE。cta 欄位請寫「${cta}」。`,
  };
}

const B2B_LANE_INSTRUCTIONS: Record<string, string> = {
  washgo:
    '【本篇受眾車道:B 端】只寫給洗衣業者(店主/連鎖/想加盟者),不要寫成媽媽加班或上班族送洗故事。' +
    '你現在是懂洗衣連鎖營運的夥伴,不是櫃檯店員跟消費者聊天。' +
    '開頭就寫店裡最常接到的那一通：客人問衣服洗好了沒、在哪、什麼時候可以拿。' +
    '再寫手寫單對不上、電話對單、多門市調撥。進度要讓人看得見，不要寫成功能清單。語氣專業 7、親切 3。' +
    SHARED_BRAND_CTA_RULE +
    '禁止「可愛洗衣機」「懶人福音」「加班到十點的媽媽」。' +
    '禁止「邁向數位化的未來就是現在」「告別繁瑣」「輕鬆數位化」「數位轉型解決方案」這類空心廣告句。' +
    '視覺要做成 B 端痛點海報:現場煩惱 + 主標 + 系統重點畫面卡,證明系統對店主真的有用。禁止只貼整頁截圖。禁止鉛筆素描與水彩藝廊靜物。' +
    '可提 Go 生態系(Homigo 布巾案源、三平台同一條資訊流),但只能引用下方 Collaboration Brief 已有的事實;沒有 Brief 就不要提其他品牌。',
  homigo:
    '【本篇受眾車道:B 端】只寫給自管房東或包租代管業者,不是房客吐槽文。' +
    '場景放在收租對帳、報修指揮中心、合約續約、多物件人力。' +
    '先同理房東/代管的混亂,再談整理回同一個地方。不要寫成租客權益文。' +
    '視覺先讓人感到問題,不要一開始就像賣工具。' +
    SHARED_BRAND_CTA_RULE,
  taskgo:
    '【本篇受眾車道:B 端】只寫給工程行老闆、工班頭或工地主任。' +
    '場景放在派工排程、成本、LINE 現場回報、月底才知賠錢。' +
    '用後台/系統畫面感說話,少寫純工地風景抒情。立場站在做工的人這邊。' +
    SHARED_BRAND_CTA_RULE,
  bbbox:
    '【本篇受眾車道:B 端】寫給基地不好進車的業主，或營地、工務需要臨時空間的人。' +
    '先問進場與用途。拓旅艙不是住宅替代。不報價。' +
    BBBOX_CTA_RULE,
};

const B2C_LANE_INSTRUCTIONS: Record<string, string> = {
  washgo:
    '【本篇受眾車道:C 端】說話對象是有送洗需求的人(上班族、媽媽、租屋族)。維持親切口語,一篇只講一件事。' +
    SHARED_BRAND_CTA_RULE,
  homigo:
    '【本篇受眾車道:C 端】可以從房客或租屋日常切入,但不要假裝 Homigo 只做 C 端生活品牌。' +
    SHARED_BRAND_CTA_RULE,
  taskgo:
    '【本篇受眾車道:C 端】若要寫現場師傅日常,仍要讓人感覺這是工班在用的工具,不是消費生活帳號。' +
    SHARED_BRAND_CTA_RULE,
  bbbox:
    '【本篇受眾車道:C 端】寫給有地、想做旅宿、第二住宅或庭院加一間的人。' +
    '先問這塊地能做什麼。不報價，不保證合法。' +
    BBBOX_CTA_RULE,
};

const FALLBACK_AUDIENCES: Record<string, Record<AudienceLane, AudiencePick>> = {
  washgo: {
    b2b: { name: '傳統洗衣店主(B2B)', lane: 'b2b', painPoints: ['手寫單、電話聯絡、客源老化'], appealAngle: '數位轉型零門檻、年輕客群從 LINE 進來' },
    b2c: { name: '忙碌上班族/雙薪家庭', lane: 'b2c', painPoints: ['沒時間洗', '沒時間拿'], appealAngle: '到府收送、LINE 下單、時間還給自己' },
  },
  homigo: {
    b2b: { name: '自管房東(1~10間)', lane: 'b2b', painPoints: ['收租、報修、續約全靠自己記'], appealAngle: '每天只看一眼的自動化' },
    b2c: { name: '房客(20~40歲租屋族)', lane: 'b2c', painPoints: ['報修沒下文', '押金爭議'], appealAngle: '透明進度、HomiScore 信用資產' },
  },
  taskgo: {
    b2b: { name: '工程行老闆 / 工班頭', lane: 'b2b', painPoints: ['排班燒腦', '月底才知道案子賠錢'], appealAngle: '省時間、看得到錢、掌控感' },
    b2c: { name: '現場師傅 / 工班成員', lane: 'b2c', painPoints: ['怕學新東西', '請款單沒下文'], appealAngle: '不用裝 APP、會傳早安圖就會用' },
  },
  bbbox: {
    b2b: { name: '基地不好進車的業主', lane: 'b2b', painPoints: ['整間成屋運不進去'], appealAngle: '現場組裝，先看路再選尺寸' },
    b2c: { name: '有地想做旅宿或第二住宅的人', lane: 'b2c', painPoints: ['地在，不知道先做什麼'], appealAngle: '先問用途，再選艙' },
  },
};

export function audienceLaneInstruction(slug: string, lane: AudienceLane): string {
  const table = lane === 'b2b' ? B2B_LANE_INSTRUCTIONS : B2C_LANE_INSTRUCTIONS;
  return table[slug] ?? (lane === 'b2b'
    ? '【本篇受眾車道:B 端】只寫給會付錢買系統的業者,不要寫成一般消費者生活文。'
    : '【本篇受眾車道:C 端】寫給會使用這個服務的個人,口語、有生活場景。');
}

export async function pickAudience(env: Env, brandId: string, slug: string, lane: AudienceLane): Promise<AudiencePick> {
  const fallback = FALLBACK_AUDIENCES[slug]?.[lane] ?? {
    name: lane === 'b2b' ? '業者' : '使用者',
    lane,
    painPoints: [],
    appealAngle: null,
  };
  const sql = getSql(env);
  try {
    const audienceRows = await sql`
      SELECT name, lane, pain_points, appeal_angle FROM brand_audiences
      WHERE brand_id = ${brandId}::uuid AND lane = ${lane}
      ORDER BY random() LIMIT 1
    `;
    if (audienceRows.length) {
      const row = audienceRows[0] as { name: string; lane: AudienceLane; pain_points: unknown; appeal_angle: string | null };
      return { name: row.name, lane, painPoints: row.pain_points, appealAngle: row.appeal_angle };
    }
    const personaRows = await sql`
      SELECT name, lane, pain_points, appeal_angle FROM brand_personas
      WHERE brand_id = ${brandId}::uuid AND lane = ${lane}
      ORDER BY random() LIMIT 1
    `;
    if (personaRows.length) {
      const row = personaRows[0] as { name: string; lane: AudienceLane; pain_points: unknown; appeal_angle: string | null };
      return { name: row.name, lane, painPoints: row.pain_points, appealAngle: row.appeal_angle };
    }
  } catch (e) {
    if (!isMissingLaneColumn(e)) console.error('[audience] pickAudience 查詢失敗', e);
  }
  return fallback;
}

/** B 端沒素材時,設計圖/寫實輪替;C 端 Threads(Washgo)維持可愛插畫。IG 加重 design,讓圖上主標當第一句 hook。 */
export function pickImageStyle(params: {
  platform: 'facebook' | 'instagram' | 'threads';
  lane: AudienceLane;
  brandSlug: string;
  recentStyles?: ImageStyleId[];
}): ImageStyleId {
  if (params.brandSlug === 'washgo' && params.platform === 'threads' && params.lane === 'b2c') {
    return 'illustration';
  }
  if (params.brandSlug === 'bbbox') return 'design';
  // TaskGo / Homigo / Washgo 的 FB、IG 以海報設計圖為主,寫實照只當輪替
  const weights: Record<ImageStyleId, number> = params.platform === 'threads'
    ? (params.brandSlug === 'washgo' && params.lane === 'b2c'
      ? { photo: 0, design: 0, illustration: 1 }
      : { photo: 1, design: 1, illustration: 1 })
    : params.brandSlug === 'homigo'
      ? { photo: 0, design: 1, illustration: 0 }
    : params.brandSlug === 'taskgo'
      ? (params.platform === 'instagram'
        ? { photo: 1, design: 5, illustration: 0 }
        : { photo: 1, design: 4, illustration: 0 })
      : params.platform === 'instagram'
        ? { photo: 1, design: 4, illustration: 0 }
        : { photo: 1, design: 3, illustration: 0 };
  const recent = new Set(params.recentStyles ?? []);
  let pool = (Object.entries(weights) as [ImageStyleId, number][])
    .filter(([, w]) => w > 0)
    .filter(([style]) => !recent.has(style));
  if (!pool.length) {
    pool = (Object.entries(weights) as [ImageStyleId, number][]).filter(([, w]) => w > 0);
  }
  const total = pool.reduce((sum, [, w]) => sum + w, 0);
  let roll = Math.random() * total;
  for (const [style, w] of pool) {
    roll -= w;
    if (roll <= 0) return style;
  }
  return pool[pool.length - 1][0];
}

// ============================================================================
// 平台差異規則
// ============================================================================

export const PLATFORM_GUIDELINES: Record<string, string> = {
  facebook:
    'Facebook 貼文:當作寫一個真實故事或一篇有深度的行業觀察,有場景、有轉折,引起共鳴。' +
    '嚴格限制 1000 字以內。開頭第一句要讓人想往下讀,結尾自然帶出品牌,不要硬置入。' +
    '排版節奏:一到兩句就換行成段,段落之間留白,像在手機上讀一篇好讀的長文;不要擠成大塊文字。' +
    'Hashtag 最多 3 個放文末。',
  // IG 規則對齊「起號 / 搜尋打標籤 / 第一句 hook / 帳號辨識 > 單篇爆款 / 推薦資格」
  instagram:
    'Instagram 貼文:視覺先行,文案是圖片的延伸,不是 Facebook 長文縮短版。' +
    'IG 操盤鐵則(必遵守):' +
    '1. 第一句決定推薦——前 125 字(摺疊前)必須是完整痛點 hook;只改第一句就能決定停滑或滑走。禁止暖場。' +
    '2. 顧客搜尋——把這篇當成「顧客在 IG 搜尋欄打的一個問題」的答案。主題、圖上主標、hashtag 都圍繞同一個問題,幫演算法幫這個帳號打標籤。' +
    '3. 帳號辨識 > 單篇爆款——視覺要看得出是這個品牌(色票、構圖、主標語氣一致)。寧可穩,不要為了爆款換成不像自己的風格;影片火了人沒火等於白做。' +
    '4. 收藏優先——讓人想截圖/收藏的一句話或對比,比堆 emoji 重要。' +
    '5. 推薦資格——不洗 hashtag、不標題黨、不誤導對比、不互動勒索(禁止「留言才告訴你」)。內容必須跟帳號主題一致。' +
    '6. 80-200 字,語氣輕鬆但具體。Hashtag 最多 5 個放文末;2025-12-18 起超過 5 個不會帶來觸及。搜尋詞寫進句子,不要只靠標籤。' +
    '7. B 端配圖做成痛點海報:業者現場煩惱 + 後製繁中主標 + 系統重點畫面卡。有真實截圖時把截圖做成解法卡,不要整頁後台置中鋪色塊。主標與文案第一句同義,由系統印上,不要叫圖片模型畫字。',
  threads:
    'Threads 貼文:用很年輕世代的語氣(像大學生/新鮮人發文的節奏),口語、有記憶點,500 字以內。' +
    'Threads 演算法要點(必遵守):' +
    '1. 前 3 行(約 0.2 秒滑過的時間)決定生死——開頭直接丟出數據、衝突、或反常識的一句話,禁止鋪陳開場。' +
    '2. 設計「讓人想私訊轉發」的內容:省時懶人包、幫讀者說出說不清的痛點、有根據的反直覺觀點,三選一。' +
    '3. 演算法偏好有資訊量的結構化內容勝過碎片短語;若寫長一點就要有清楚節奏,不要流水帳。' +
    '4. 結尾自然丟一個讓人想留言的問題或選邊站的話題(不要寫「歡迎留言」這種話)。' +
    '5. 停留時間 >8 秒才算有效閱讀,內容要讓人願意讀完。' +
    '不放 hashtag 或最多 1 個。可以自嘲、跟風迷因,但不能尬。',
};

/** 避免 AI 腔的共同規則 */
export const ANTI_AI_RULES =
  '寫作鐵則(違反任何一條就重寫):' +
  '1. 禁用「在這個快節奏的時代」「隨著…的發展」「值得注意的是」這類 AI 陳腔濫調開頭。' +
  '2. 不要條列式教學文,除非平台特性需要。' +
  '3. 用台灣在地口語,像真人發文,可以有語助詞(啦、欸、吧)。' +
  '4. 具體勝過抽象:寫「上週有個房東半夜打來說熱水器爆了」而不是「我們提供全天候服務」。' +
  '5. 不要每句都完美通順,真人發文有節奏變化。' +
  '6. 絕對不捏造數據、優惠、法規;不確定的就不寫。' +
  '7. ' + TAIWAN_LOCAL_VOICE +
  '8. 內容要長在台灣的生活場景裡:超商、騎樓、捷運、機車、夜市、電鍋、家族 LINE、圍爐、梅雨、颱風假、報稅季。讓台灣讀者一看就覺得「這就是我的日常」。' +
  '9. 沒有「已驗證媒體報導」清單時,禁止寫「媒體報導」「登上 XX」「全台媒體」。有清單也只能引用列出的出處與事實,不可發明媒體名或把轉載算成多次專訪。' +
  '9b. 有「品牌官方 EDM／簡報」清單時,優先用裡面的賣點、活動與 CTA 來寫社群;沒列出的優惠、價格、截止日不准發明。' +
  '10. Homigo / TaskGo / Washgo 主 CTA 一律寫匠管聯絡:Service@inforcraft.com.tw、電話 0972-395-117。禁止寫各品牌 LINE、官網註冊、hello@washgo、加 LINE 免費開始。';

// ============================================================================
// 品牌知識組裝:從 DB 撈品牌設定組成 system prompt
// ============================================================================

export interface BrandContext {
  brandId: string;
  slug: string;
  name: string;
  systemPrompt: string;
  cta?: string;
}

function formatApprovedLearning(row: { insight: string; supporting_data: unknown }): string {
  const data = (row.supporting_data ?? {}) as { do_more?: string[]; do_less?: string[] };
  const extras: string[] = [];
  if (data.do_more?.length) extras.push(`多做:${data.do_more.join('、')}`);
  if (data.do_less?.length) extras.push(`少做:${data.do_less.join('、')}`);
  return extras.length ? `- ${row.insight}（${extras.join(';')}）` : `- ${row.insight}`;
}

export async function buildBrandContext(env: Env, brandId: string): Promise<BrandContext> {
  const sql = getSql(env);
  // Workers 單次最多 6 條對外連線;一次 Promise.all 9 路會互相搶 Neon 連線。
  const [brandRows, personaRows, ruleRows, channelRows, keywordRows] = await Promise.all([
    sql`SELECT id, slug, name, tagline FROM brands WHERE id = ${brandId}::uuid LIMIT 1`,
    sql`SELECT name, age_range, profile, pain_points, appeal_angle FROM brand_personas WHERE brand_id = ${brandId}::uuid ORDER BY sort_order LIMIT 6`,
    sql`SELECT rule_type, statement, condition_note FROM brand_rules WHERE brand_id = ${brandId}::uuid ORDER BY sort_order LIMIT 30`,
    sql`SELECT platform, tone_of_voice, length_guideline, format_guideline, hashtag_count_min, hashtag_count_max FROM brand_channels WHERE brand_id = ${brandId}::uuid`,
    sql`SELECT category, value FROM brand_keywords WHERE brand_id = ${brandId}::uuid LIMIT 40`,
  ]);
  if (!brandRows.length) throw new Error('Brand not found');
  const brand = brandRows[0] as { id: string; slug: string; name: string; tagline: string | null };
  const [learningRows, coverages, collaterals, website, brandCta] = await Promise.all([
    sql`SELECT insight, supporting_data FROM learning_records WHERE brand_id = ${brandId}::uuid AND status = 'approved' AND (${brand.slug} <> 'homigo' OR coalesce(supporting_data->>'usable', '') = 'true') ORDER BY created_at DESC LIMIT 8`,
    loadPublishedPrimaryCoverages(env, brandId, 4),
    loadBrandCollaterals(env, brandId, 8),
    loadBrandWebsite(env, brandId),
    loadBrandCta(env, brandId, brand.slug),
  ]);
  const voice = getBrandVoice(brand.slug);

  const personas = (personaRows as { name: string; age_range: string | null; profile: string | null; pain_points: unknown; appeal_angle: string | null }[])
    .map((p) => `- ${p.name}(${p.age_range ?? ''}):${p.profile ?? ''};痛點:${JSON.stringify(p.pain_points)};訴求:${p.appeal_angle ?? ''}`)
    .join('\n');

  const rules = (ruleRows as { rule_type: string; statement: string; condition_note: string | null }[])
    .map((r) => `- [${r.rule_type}] ${r.statement}${r.condition_note ? `(條件:${r.condition_note})` : ''}`)
    .join('\n');

  const channels = (channelRows as { platform: string; tone_of_voice: string | null; length_guideline: string | null; format_guideline: string | null }[])
    .map((c) => `- ${c.platform}:調性 ${c.tone_of_voice ?? '-'};長度 ${c.length_guideline ?? '-'};格式 ${c.format_guideline ?? '-'}`)
    .join('\n');

  const keywords = (keywordRows as { category: string; value: string }[])
    .map((k) => `${k.category}:${k.value}`)
    .join('、');

  const learnings = (learningRows as { insight: string; supporting_data: unknown }[])
    .map((l) => formatApprovedLearning(l))
    .join('\n');

  const systemPrompt = [
    `品牌:${brand.name}${brand.tagline ? `(${brand.tagline})` : ''}`,
    '',
    voice.frontlinePersona,
    voice.dailyConcerns ? `這個行業每天在聊的話題:${voice.dailyConcerns}` : '',
    voice.contentCraft ?? '',
    '',
    personas ? `目標受眾:\n${personas}` : '',
    rules ? `品牌規則(必須遵守,cannot_claim 與 negative_rule 絕對禁止觸犯):\n${rules}` : '',
    channels ? `各平台既有調性設定:\n${channels}` : '',
    keywords ? `品牌關鍵字/CTA 庫(自然使用,不要硬塞):${keywords}` : '',
    learnings ? `過往經營累積的操盤心得(寫文時參考,不可改品牌定位):\n${learnings}` : '',
    publishedCoveragePrompt(coverages),
    collateralPrompt(collaterals),
    officialWebsitePrompt(website.websiteUrl, website.websiteNote),
    '',
    brandCta.rule,
    ANTI_AI_RULES,
  ].filter(Boolean).join('\n');

  return { brandId: brand.id, slug: brand.slug, name: brand.name, systemPrompt, cta: brandCta.cta };
}

// ============================================================================
// 跨品牌合作內容(Collaboration Workspace):AI 只能讀 collaboration_briefs,
// 不得跨讀對方完整的 Brand Knowledge(Principle 3)。
// 用於「Go 生態系」跨品牌導流貼文(例如 Homigo 房東 TA 看見 TaskGo 修繕/Washgo 洗衣)。
// ============================================================================

/** 讀取指定 Collaboration 最新版 Brief,包成明確分隔、標示「唯一可引用來源」的區塊 */
export async function buildCollaborationContext(env: Env, collaborationId: string): Promise<string | null> {
  const sql = getSql(env);
  const rows = await sql`
    SELECT title, content_markdown FROM collaboration_briefs
    WHERE collaboration_id = ${collaborationId}::uuid
    ORDER BY version_number DESC LIMIT 1
  `;
  if (!rows.length) return null;
  const brief = rows[0] as { title: string; content_markdown: string };
  return [
    `【跨品牌合作事實 — 唯一可引用來源:${brief.title}】`,
    '以下內容是「Go 生態系」Collaboration Workspace 中,經雙方/三方品牌負責人共同維護的合作事實。',
    '提及其他品牌時,只能引用這個區塊裡的內容,絕對不能自行編造或延伸對方品牌的內部數據、受眾、規則或未公開資訊。',
    '',
    brief.content_markdown,
  ].join('\n');
}

/** 依 slug 查詢品牌所屬的「Go 生態系」Collaboration id(找不到回傳 null,呼叫端應優雅跳過) */
export async function findEcosystemCollaborationId(env: Env, brandSlug?: string): Promise<string | null> {
  const sql = getSql(env);
  const rows = brandSlug
    ? await sql`
        SELECT c.id FROM collaborations c
        JOIN collaboration_brands cb ON cb.collaboration_id = c.id
        JOIN brands b ON b.id = cb.brand_id
        WHERE c.title = 'Go 生態系(Homigo × TaskGo × Washgo)' AND b.slug = ${brandSlug}
        LIMIT 1
      `
    : await sql`SELECT id FROM collaborations WHERE title = 'Go 生態系(Homigo × TaskGo × Washgo)' LIMIT 1`;
  return rows.length ? (rows[0] as { id: string }).id : null;
}

// ============================================================================
// 貼文生成與互動潛力評估的輸出格式
// ============================================================================

export interface GeneratedPost {
  title: string;
  body: string;
  hashtags: string[];
  cta: string;
  imagePrompt?: string;
  /** 海報主標(4-10 字台灣繁中);系統用思源黑體後製印上,不要寫進 imagePrompt 叫模型去畫 */
  posterHeadline?: string;
  /** 主標裡要用品牌強調色的 2-6 字(如「不理？」);沒有就空 */
  posterAccent?: string;
  /** 留白區小字:品牌優勢 8-16 字,讓觀眾一眼看到這套系統解決什麼 */
  posterAdvantage?: string;
  /** TaskGo 選填:一個全大寫英文使命詞(如 STANDARD),後製小字,不要叫模型畫 */
  posterKicker?: string;
  /** Threads 串文 2/2:發布後自動回覆在主帖下面,用來邀請大家分享故事 */
  replyBody?: string;
  /** Threads 藍字主題標籤,一篇一個,不含 # */
  topicTag?: string;
}

export interface EngagementPrediction {
  score: number;         // 0-100
  analysis: string;      // 評估說明
  suggestions: string[]; // 改進建議
}

// ============================================================================
// Homigo IG/Threads 專用:4:5 直式「社群設計圖」規範(痛點主標 → 情境 → 解法)
// ============================================================================

/** 有上傳素材時圖上只印痛點,優勢留在文案 */
export const ASSET_PAIN_HEADLINE_JSON_SPEC =
  '"posterHeadline": "必填:4-10 字台灣繁體中文痛點,必須與文案第一句同義,禁止簡體。Homigo 要有情緒(例如「講不清楚」「溝漏水了」);Washgo 例如「衣服洗壞了」;TaskGo 例如「今天做到哪」", ' +
  '"posterAccent": "主標裡要用品牌強調色的 2-6 字;沒有就空字串"';

/** 海報主標 JSON:後製印字,禁止寫進 imagePrompt 叫模型去畫 */
export const POSTER_HEADLINE_JSON_SPEC =
  '"posterHeadline": "必填:4-10 字台灣繁體中文痛點主標,必須與文案第一句同義,禁止簡體。Homigo 要有情緒(例如「講不清楚」「根本管不動」「大家都在自保」「房子越多越焦慮」);BB BOX 例如「車進不去」「院子多一間」;其他品牌例如「手寫單對不攏」「今天做到哪」", ' +
  '"posterAccent": "主標裡要用品牌強調色的 2-6 字(例如「不去」「不理？」「對不攏」);沒有就空字串", ' +
  '"posterAdvantage": "必填:8-16 字台灣繁中副標,印在主標下方留白(Homigo 如「把散落的事整理回同一個地方」;BB BOX 如「改在現場組裝」;Washgo 如「每件衣服都有送洗履歷」;TaskGo 如「讓職人經驗變成可複製的標準」)", ' +
  '"posterKicker": "選填:僅 TaskGo 給一個全大寫英文使命詞(STANDARD / TRACE / CREW / CONTROL 擇一);其他品牌空字串"';

const EDITORIAL_PAPER_CORE = [
  'Redraw the entire frame as one complete hand-drawn editorial art-book cover on warm natural-fiber paper.',
  'Not a photo, not a filter, not a collage, not a split-screen, not vector art, not 3D, not anime, not an ad.',
  'Tiny readable subject: 15–30% of the frame, centered or slightly low. Designed negative space of paper must dominate. Quiet, poetic, museum-publication quality.',
  'Paper: warm ivory / cream / off-white with visible fibers, grain, faint ink bleed, dry-brush, slight printing unevenness. Never pure digital white, never dirty grunge.',
  'Drawing mix: pencil construction + ink contour + light watercolor/marker wash. Keep the working sketch: overlapping contours, construction lines, broken lines fading into paper, imperfect pressure, a few stray strokes. Main silhouette slightly darker; background lines dissolve at the edges.',
  'Max 4 muted paper-like colors sampled from the scene. No neon, no glossy 3D, no photoreal skin pores, no airbrush gradients.',
  'People: keep count, pose, clothes, hair, glasses, shoes, held objects, and relationships. Simplified hand-drawn faces — recognizable, gentle, not photographic.',
  'Environment: only a few identifying marks; sky, plants, walls, roads fade into paper.',
].join(' ');

const EDITORIAL_PAPER_CONVERT = [
  'The attached photograph is the ONLY composition and content source.',
  'Keep the most recognizable subjects, poses, clothing silhouettes, key objects, spatial relations and narrative.',
  'Do not add important elements that are not in the photo. Do not change the number of people or their identity.',
  'Fully redraw as a hand-drawn illustration — no photographic patches, no photo frames, no leftover camera texture.',
  'Keep the original aspect: portrait stays portrait, landscape stays landscape.',
].join(' ');

/** Homigo 正式社群圖:米白留白 + 深藍資訊 + 黃強調,痛點→情境→解法 */
const HOMIGO_CORE = [
  'Homigo startup-brand editorial poster for Instagram / Threads. 4:5 portrait feel, generous cream negative space.',
  'LOCKED palette: cream field #F5F1EA as the large background; navy #0B2D5C as the only information color; yellow #F7B500 ONLY as a tiny emphasis chip. Never colorful, never neon, never full-bleed yellow.',
  'Reading order MUST be obvious: (1) empty cream top 25% for the pain headline, (2) the lived Taiwanese situation, (3) Homigo as a quiet solution last — a simple white rental-tool phone, never the first thing you see.',
  'People: East Asian Taiwanese young adults, natural tired or anxious faces, no commercial smile, no exaggerated acting, no comedy. Scenes: landlord anxiety, tenant helplessness, messy records, LINE message flood, missing contract, repair chaos, unclear electricity bill.',
  'Phone UI if shown: clean white screen, navy icons as abstract shapes, one yellow chip. Must look like a real rental tool someone would use — not a fintech app, not a sci-fi dashboard. NO letters, numbers, fake icons, fake buttons, or weird digits. Allowed as abstract cards only: lease, rent record, repair, meter, handover, chat.',
  'Layout: airy, not crowded, not an ecommerce ad, not insurance DM, not a traditional realtor poster. Subject occupies 30–45%. Safe empty margins: keep people and the phone away from all four edges.',
  'Mood: “this is exactly my problem,” not “another ad.” Viewpoint, emotion, lived-in Taiwan startup content. Not photoreal skin pores, not glossy 3D, not anime, not a museum art-book sketch, not pencil construction lines dominating the page.',
].join(' ');

const HOMIGO_CONVERT = [
  'The attached photograph is the ONLY composition and content source.',
  'Keep the most recognizable subjects, poses, clothing silhouettes, key objects, spatial relations and narrative.',
  'Do not add important elements that are not in the photo. Do not change the number of people or their identity.',
  'Fully redraw in the Homigo cream / navy / yellow editorial poster language. No photographic patches, no leftover camera texture, no realtor-flyer treatment.',
  'Keep the original aspect: portrait stays portrait, landscape stays landscape.',
].join(' ');

const TASKGO_GRAPHIC_CORE = [
  'Graphic editorial poster for 匠管 TaskGo. The person is both the hero and a layout element.',
  'Japanese contemporary illustration × fashion-editorial poster × Nordic graphic design. Flat cel-shaded color planes, 2–3 shadow steps, no 3D CGI, no photoreal portrait.',
  'LOCKED palette: navy #0B2D5C, cyan #2BA3D6, white. Safety orange #ED9121 and yellow #F7B500 only as tiny accents. Never a dark-grey quote card. Never magenta/coral/pink as the main field.',
  'Background is GRAPHIC, not a landscape photo: bold navy/cyan color blocks covering about 50–60%, diagonal cuts, honeycomb/halftone, ink splash, paper grain. Negative space is designed.',
  'Cinematic crop: bust or full body, profile, three-quarter, walking, or looking back. Slightly small face, longer neck, calm intelligence. Taiwanese East Asian craftsman.',
  'Workwear as original couture: hard hat, reflective vest, navy work shirt, tablet or LINE — each detail is symbolic, not a luxury-brand copy.',
  'Small blue round-head robot mascot in a corner (big round eyes, short antenna, optional blue hard hat) as an AI helper, never the hero, never chibi-cute.',
  'Taiwan site culture as graphic marks (crane silhouette, honeycomb, rice dumpling, typhoon tarp, arcade scaffold) — not a full scenery painting.',
].join(' ');

/** Washgo 社群圖:洗滌產業要活潑可愛,不要素描寫實 */
const WASHGO_CUTE_CORE = [
  'Cute Taiwanese laundry-lifestyle illustration for Washgo. Instagram-native, bright, friendly, instantly stop-the-scroll.',
  'NOT a pencil sketch, not a watercolor art-book cover, not museum still life, not photoreal, not 3D CGI, not Studio Ghibli / Miyazaki cinematic.',
  'Style: rounded character illustration + clean outlines + soft 2–3 step cel shading + candy-pastel laundry shop. Think LINE-sticker energy with brand control, not a kids sticker explosion.',
  'LOCKED palette: cream #FFF8F0, pale sky #E6F2FF, mint #C8EDE4, Washgo navy #1D4F8C, brand blue #3A8DDE, sky #6CC3F5. Gold #FFB84D only as a tiny chip (bubble, tag, sock). Never muted brown-ink paper, never full-bleed navy, never grey melancholy.',
  'Characters: Taiwanese East Asian everyday people with slightly large heads, round cheeks, simple friendly eyes. Staff polo, office workers, moms, scooter delivery. Expressive and lively — smiling, puffing steam, hugging a comforter — never solitary melancholy.',
  'Props as cute objects: soap bubbles, steam puffs, folded towel stacks, tagged shirts, fluffy comforter, laundry bag. Optional tiny Washgo-blue soap-bubble helper in a corner (round, two dots for eyes) — never the hero, never a giant smiling washing machine.',
  'Background: airy cream / pale sky / mint interior. Simple Taiwan laundry cues (shop counter, balcony drying rack, LINE on a round-corner phone). Decorative circles and bubbles, not paper grain, not construction lines, not ink bleed.',
  'Mood: sunny wash day, clean, healing, a little playful. The brand should feel like a cheerful laundry neighbor, not an independent art publication.',
].join(' ');

const WASHGO_CUTE_CONVERT = [
  'The attached photograph is the ONLY composition and content source.',
  'Keep the most recognizable subjects, poses, clothing silhouettes, key objects, spatial relations and narrative.',
  'Do not add important elements that are not in the photo. Do not change the number of people or their identity.',
  'Fully redraw in Washgo cute laundry illustration language — rounded, bright, cel-shaded. No photographic patches, no leftover camera texture, no pencil-sketch conversion.',
  'Keep the original aspect: portrait stays portrait, landscape stays landscape.',
].join(' ');

/** 指示文案 AI 為 Homigo IG/Threads 圖撰寫設計描述 */
export const HOMIGO_IG_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖是 Homigo 新創品牌社群編輯海報(4:5,米白留白,不是房仲海報、不是保險DM、不是紙本素描封面)。只描述畫面,不要描述任何要印在圖上的文字:' +
  '1) 構圖:上方 25% 完全留空給後製主標(只有米白 #F5F1EA,沒有人、沒有物件、沒有文字);主體 30-45%,四周留白,文字與 logo 由系統後製;' +
  '2) 情境(第二眼):台灣年輕房東或房客的真實疲憊(LINE 爆炸、合約找不到、報修混亂、電費算不清),東亞臉、自然表情、不要商業假笑、不要搞笑;' +
  '3) 解法(第三眼才出現):偏下一個簡潔白底租屋工具手機,深藍抽象 icon、一點黃強調;UI 禁止文字、數字、假按鈕、假 icon;' +
  '4) 禁止:畫面過滿、電商廣告、保險DM、傳統房仲海報、過度複雜科技UI、任何中英數字、自己畫 logo"';

/** Homigo 正式社群圖規格(直接附加在圖片 prompt 後) */
export const HOMIGO_IG_IMAGE_STYLE = [
  HOMIGO_CORE,
  'Taiwan rental cues: arcade, terrazzo stair, iron window, lease folder, LINE flood on a phone, landlord/tenant fatigue.',
  'Optional small phone in the lower third — white UI, navy abstract icons, one yellow chip, no glyphs.',
].join('\n');

/** 角落留給官方 logo 與後製繁中,模型不要自己畫字 */
export const HOMIGO_TEXT_MARK_RULE =
  '【品牌標】不要在圖上畫任何 logo 或品牌字樣;角落留乾淨,官方標與繁中主標由系統後製。';

const BBBOX_CORE = [
  'BB BOX homepage photograph for 和居家居. Same logic as bbbox-shop.com: one finished space people want to stay in, not a construction diagram.',
  'Show ONE completed cabin already in use. Rounded light shell, floor-to-ceiling glass, warm interior light, wood deck or lawn. Setting is a real Taiwan place: mountain, coast, garden, or a quiet yard. A person may sit on the deck, small in the frame.',
  'Top third (portrait) or left third (landscape) is open sky or soft daylight, like the homepage headline sitting on the mountain sky. No flat color banner, no paper block, no exploded wall panels, no scaffolding, no hard hats.',
  'Yellow #F0D93D only as one small rounded module tile. Teal #5B949A only as a window frame or a small accent. Never navy construction blocks, never a cream rental flyer, never laundry pastels.',
  'One product language only. Do not mix a steel apple cabin, an all-aluminum room, and an EPS site hut in the same frame.',
  'Do not draw letters, numbers, prices, logos, “200+”, week counts, or percent signs. Type is composited later.',
].join(' ');

const BBBOX_DESIGN_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖要像 BB BOX 官網首頁的生活照片，不是霧底海報、也不是工地拆件。只描述畫面，不要描述任何要印在圖上的文字:' +
  '1) 一個已經能住的圓角艙，落地玻璃，室內暖光，木平台或草地；背景是台灣的山、海岸、庭院或安靜院子;' +
  '2) 直式上方三分之一、或橫式左側三分之一是開闊的天空或柔光，給後製主標，不要平塗色塊;' +
  '3) 黃色只做一塊小圓角模組，青綠只做窗框或小強調;' +
  '4) 禁止:拆開的牆板、鷹架、安全帽、海軍藍斜切、米白租屋海報、洗衣插畫、報價、百分比、任何中英數字、自己畫 logo"';

const BBBOX_PHOTO_IMAGE_PROMPT_SPEC = BBBOX_DESIGN_IMAGE_PROMPT_SPEC;

/** 各品牌 B 端「社群設計圖」規格;Homigo 米白深藍社群海報、Washgo 可愛洗衣插畫、TaskGo 匠管平面海報、BB BOX 青綠艙體 */
export const BRAND_DESIGN_IMAGE_STYLE: Record<string, string> = {
  homigo: HOMIGO_IG_IMAGE_STYLE,
  washgo: [
    WASHGO_CUTE_CORE,
    'B2B shop-ops poster: Taiwanese laundry owner or staff in a lively shop scene (receipts, folding table, polo, alley scooter).',
    '直式上方 25% 或橫式左側 38% 是空的奶油色或淡天藍底,不要人物、不要任何文字。',
    'Optional tiny rounded tablet/white card in the lower third with abstract grey bars and a Washgo-blue chip — no glyphs.',
    'Cute and bright, still readable as a shop-ops poster — not a kids sticker sheet, not a quiet art-book cover.',
  ].join('\n'),
  taskgo: [
    TASKGO_GRAPHIC_CORE,
    '斜切平行四邊形 banner、淡青蜂巢紋必須在。直式上方 25% 或橫式左側 38% 是空的海軍藍或青藍色塊,不要人物、不要任何文字。',
    '台灣工班:白或黃安全帽、反光背心、深藍工作服;工地主任看圖、師傅打卡、後勤看報表皆可。不要歐美模特、不要棚拍假笑。',
    '可在下三分之一放很小的平板/白卡,UI 用抽象灰線與青藍色塊,禁止文字數字。不要整頁後台置中。',
    'Every element has meaning: workwear = craft philosophy, cyan = digital clarity, navy = trust, empty block = the future overlay, honeycomb = copyable standard.',
  ].join('\n'),
  bbbox: [
    BBBOX_CORE,
    'Match the official site: finished lifestyle photograph, open sky for the headline, one cabin, one small yellow rounded tile.',
  ].join('\n'),
};

/** 無參考圖的「照片風格」:仍走品牌插畫語言,只是沒有系統卡、更靠近被轉換的現場 */
export const BRAND_PHOTO_IMAGE_STYLE: Record<string, string> = {
  homigo: [
    HOMIGO_CORE,
    'A single Taiwan rental moment. No device UI card if the scene already tells the pain. Subject 30–45%, cream field still dominates.',
  ].join('\n'),
  washgo: [
    WASHGO_CUTE_CORE,
    'A single Taiwan laundry moment as a cute lifestyle illustration. Subject fills 45–65% of the frame. No device UI card.',
    'Hero can be a person OR a cute laundry object (comforter, towel mountain, tagged shirt) with bubbles. Never a tiny lonely figure on empty paper.',
  ].join('\n'),
  taskgo: [
    TASKGO_GRAPHIC_CORE,
    'More cinematic figure, slightly more site texture as stylized graphic marks. No full photoreal site. No device UI card.',
    '直式上方 25% 或橫式左側 38% 空的海軍藍/青藍色塊給後製字。',
  ].join('\n'),
  bbbox: [
    BBBOX_CORE,
    'Photograph, not an illustration. The cabin is finished and lived-in. Sky stays clear for later type.',
  ].join('\n'),
};

export const PHOTO_EDITORIAL_CONVERT_RULE = `${EDITORIAL_PAPER_CONVERT} ${EDITORIAL_PAPER_CORE}`;
export const HOMIGO_CONVERT_RULE = `${HOMIGO_CONVERT} ${HOMIGO_CORE}`;
export const TASKGO_GRAPHIC_CONVERT_RULE =
  `${EDITORIAL_PAPER_CONVERT} Translate that photo into the TaskGo graphic editorial poster language. ${TASKGO_GRAPHIC_CORE}`;
export const WASHGO_CUTE_CONVERT_RULE =
  `${WASHGO_CUTE_CONVERT} Translate that photo into the Washgo cute laundry illustration language. ${WASHGO_CUTE_CORE}`;

/** 組給 gpt-image 的完整 prompt(文案 AI 的 scene + 品牌固定風格 + 禁字) */
export function defaultCopyImageSpec(slug: string): string {
  if (slug === 'homigo') return HOMIGO_IG_IMAGE_PROMPT_SPEC;
  if (slug === 'taskgo') return TASKGO_DESIGN_IMAGE_PROMPT_SPEC;
  if (slug === 'washgo') return WASHGO_DESIGN_IMAGE_PROMPT_SPEC;
  if (slug === 'bbbox') return BBBOX_DESIGN_IMAGE_PROMPT_SPEC;
  return DESIGN_IMAGE_PROMPT_SPEC;
}

/** 還沒做品牌問答的新品牌用這段，不可借用其他品牌的色票與場景。 */
export const GENERIC_DESIGN_IMAGE_STYLE = [
  'Clean editorial social poster for a Taiwanese small business.',
  'Calm neutral background with generous negative space for a later Traditional Chinese headline.',
  'One clear real-life scene that shows the customer problem; natural light, honest expressions, no stock-photo smiles.',
  'Use the brand primary color only as accent blocks. No logos, no letters, no fake UI text, no watermarks.',
].join(' ');

export function defaultDesignImageStyle(slug: string): string {
  return BRAND_DESIGN_IMAGE_STYLE[slug] ?? GENERIC_DESIGN_IMAGE_STYLE;
}

/** TaskGo FB／IG 生圖輪流換場面，避免九宮格都是同一張匠城或同一張工地海報。 */
export interface TaskgoPosterScene {
  id: string;
  label: string;
  visual: string;
}

export const TASKGO_POSTER_SCENES: TaskgoPosterScene[] = [
  { id: 'dispatch', label: '白板派工', visual: 'A Taiwanese site foreman standing at a scheduling whiteboard, hard hat under one arm, diagonal navy and cyan blocks. The board is abstract marks only, no letters.' },
  { id: 'checkin', label: '工地打卡', visual: 'A craftsman at a site gate holding a phone to check in, bust crop, looking aside. Cyan honeycomb behind him, navy diagonal cut in front.' },
  { id: 'line', label: 'LINE對不上', visual: 'A crew lead turned away from a phone full of abstract message bubbles, reflective vest, irritated but not comic. Navy field, one yellow chip.' },
  { id: 'quote', label: '報價對不上', visual: 'Two Taiwanese site people comparing a clipboard and a small tablet, three-quarter view. The tablet UI is grey bars only. Split navy and white diagonal.' },
  { id: 'report', label: '現場回報', visual: 'A worker photographing a wall detail with a phone, another figure waiting with a measuring tape. Graphic crane silhouette, not a photoreal site.' },
  { id: 'invoice', label: '月底請款', visual: 'An indoor site office at month end: papers, a tea thermos, a small tablet card. One person rubbing their neck. Navy blocks, paper grain, no scenery photo.' },
  { id: 'typhoon', label: '颱風收工', visual: 'Crew packing tools under a blue tarp, wet alley as a graphic shape, hard hats, scooter silhouette. Storm light as flat cyan planes.' },
  { id: 'survey', label: '場勘漏水', visual: 'An inspector looking up at a ceiling stain drawn as a flat graphic mark, flashlight, hard hat. Portrait crop, lots of navy negative space.' },
  { id: 'kickoff', label: '開工進場', visual: 'A crew walking into a site, a red opening banner as a graphic shape with no readable text, tower-crane silhouette. Diagonal navy banner.' },
  { id: 'night', label: '收工機車', visual: 'End of shift: a craftsman on a scooter leaving a scaffolded arcade, city lights as cyan dots. Profile, calm, not a sunset photo.' },
];

export function pickTaskgoPosterScene(excludeIds: string[] = [], seed = Date.now()): TaskgoPosterScene {
  const pool = TASKGO_POSTER_SCENES.filter((scene) => !excludeIds.includes(scene.id));
  const list = pool.length ? pool : TASKGO_POSTER_SCENES;
  const day = Math.floor((seed + 8 * 60 * 60 * 1000) / 86_400_000);
  return list[day % list.length];
}

export function defaultPhotoImageStyle(slug: string): string {
  return BRAND_PHOTO_IMAGE_STYLE[slug] ?? defaultDesignImageStyle(slug);
}

export function buildSocialImagePrompt(params: {
  brandSlug: string;
  scene: string;
  imageStyle: ImageStyleId;
  landscape: boolean;
  hasLogo: boolean;
  /** FB/IG 海報要留空給後製字;Threads 可愛圖滿版 */
  emptyBanner?: boolean;
  designStyle?: string;
  photoStyle?: string;
  /** 這張必須畫的具體場面，避免連續海報長一樣 */
  sceneLock?: string;
}): string {
  const designSpec = params.designStyle?.trim() || defaultDesignImageStyle(params.brandSlug);
  const photoSpec = params.photoStyle?.trim() || defaultPhotoImageStyle(params.brandSlug);
  const styleBlock = params.imageStyle === 'photo' ? photoSpec : designSpec;
  const emptyBanner = params.emptyBanner ?? true;
  const washgoCute = params.brandSlug === 'washgo';
  const bbboxSite = params.brandSlug === 'bbbox';
  const frameRule = bbboxSite
    ? (params.landscape
      ? 'LANDSCAPE 3:2. Full-bleed lifestyle photo, same logic as the BB BOX homepage. Left third is open sky or soft daylight. The finished cabin stays on the right. No paper banner and no flat color block.'
      : 'PORTRAIT. Full-bleed lifestyle photo, same logic as the BB BOX homepage. Top third is open sky or soft daylight for later type. The finished cabin fills the lower two-thirds. No paper banner and no flat color block.')
    : !emptyBanner
    ? (washgoCute
      ? 'SQUARE 1:1. Fill the frame with the cute laundry scene. Subject occupies 45–65%. No empty paper banner, no tiny lonely figure.'
      : 'SQUARE 1:1. Fill the frame with the scene. No empty typography banner.')
    : params.landscape
      ? (washgoCute
        ? 'LANDSCAPE poster 3:2. Left 38% empty cream or pale-sky block. Subject stays on the right.'
        : 'LANDSCAPE poster 3:2. Left 38% empty designed paper or brand color block. Subject stays on the right.')
      : (washgoCute
        ? 'PORTRAIT poster. Top 25% empty cream or pale-sky block for later type. Scene is lively below, not a tiny sketch on paper.'
        : 'PORTRAIT poster. Top 25% empty designed paper or brand color block.');
  return [
    params.scene,
    params.sceneLock ?? '',
    params.sceneLock
      ? 'Do not draw a video-game title screen, a language menu, a start button, or the same Craft City Rush layout.'
      : '',
    styleBlock,
    'CRITICAL: no letters, numbers, CJK, Latin, UI labels, captions, watermarks, or logos. Typography is composited later in Traditional Chinese.',
    frameRule,
    params.hasLogo
      ? 'Do not draw any logo or brand wordmark; leave a clean corner for the official logo composite.'
      : HOMIGO_TEXT_MARK_RULE,
  ].filter(Boolean).join('\n\n');
}

/** Washgo Threads 專用:可愛洗衣插畫衝曝光(短文 + 一張會停滑的圖;只用於 Threads C 端) */
export const WASHGO_THREADS_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:Washgo 的 Threads 每篇都要配一張活潑可愛的洗衣生活插畫。' +
  '給圖片生成模型的英文描述:圓潤角色或可愛洗衣物件佔畫面 45-65%(蓬鬆羽絨被、毛巾山、掛著的襯衫、店口機車置物籃、年輕店員),' +
  '奶油色/淡天藍/薄荷綠,肥皂泡與蒸汽,台灣生活感,不要鉛筆素描、不要水彩藝廊靜物、不要吉卜力電影感、不含文字"';

const WASHGO_DESIGN_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖是 Washgo 活潑可愛的洗衣店插畫海報(不是素描紙本、不是語錄卡)。只描述畫面,不要描述任何要印在圖上的文字:' +
  '1) 構圖:上方 25% 完全留空給後製主標(奶油色或淡天藍底,沒有人、沒有物件、沒有文字);主體圓潤、佔畫面下半清楚可讀;' +
  '2) 情境:台灣洗衣店主或店員的現場(手寫單、摺衣、調撥、店口機車),表情可以無奈但畫面仍明亮可愛;' +
  '3) 解法:偏下一個很小的圓角平板/白卡,UI 用抽象灰線與品牌藍色塊,禁止任何文字;' +
  '4) 禁止:整頁截圖鋪在純色底、鉛筆素描、水彩藝廊、吉卜力電影感、任何中英數字、自己畫 logo"';

const DESIGN_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖是極簡手繪紙本編輯封面。只描述畫面,不要描述任何要印在圖上的文字:' +
  '1) 構圖:主體只佔 15-30%,被藝術紙留白包圍;上方 25% 完全留空給後製主標與優勢小字(只有紙張,沒有人、沒有物件、沒有文字);' +
  '2) 情境:台灣業者在現場的真實煩惱(依品牌:洗衣店主/房東代管/工班頭);' +
  '3) 解法:偏下一個很小的手繪平板/白卡,UI 用抽象灰線與色塊,禁止任何文字;' +
  '4) 禁止:整頁截圖鋪在純色底、吉卜力、笑臉洗衣機、任何中英數字、自己畫 logo"';

/** 有真實系統截圖時:指示文案 AI 寫出海報構圖,截圖會當參考圖做成解法卡 */
export const B2B_SCREENSHOT_POSTER_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖要把已提供的真實系統畫面做成 B 端痛點海報,不是把截圖原圖置中。只描述畫面,不要描述要印在圖上的文字:' +
  '1) 構圖:上方 25%(直式)或左側 38%(橫式)完全留空給後製主標;' +
  '2) 情境:台灣 B 端業者在現場的真實煩惱(洗衣店主/房東代管/工班頭,依品牌);' +
  '3) 解法:平板或白卡只露出這張系統畫面的一個重點功能,畫面裡原有的 UI 文字保持原樣即可,不要另外發明中文標題;' +
  '4) 禁止:整頁截圖鋪在純色底、吉卜力、笑臉洗衣機、自己畫 logo、自己畫主標大字"';

/** 帶參考截圖生海報時附加在圖片 prompt 後 */
export const SYSTEM_SCREENSHOT_POSTER_RULE =
  'The attached image is a REAL product screenshot. Build a B2B social poster, not a screenshot dump. ' +
  'Leave the top 25% (portrait) or left 38% (landscape) as empty designed paper or a clean brand-color block with NO text — the headline and advantage line are composited later in Traditional Chinese. ' +
  'Second glance: a Taiwanese B2B operator redrawn in this brand’s illustration language (Homigo = cream/navy editorial social poster; Washgo = cute laundry illustration; TaskGo = navy-cyan graphic poster), showing the workplace pain. ' +
  'Third glance: a tablet, phone, or floating white card that shows THIS exact screenshot — crop to the key panel, keep the UI recognizable, do not invent a different software. ' +
  'Do not place the raw full screenshot centered on a solid navy or blue field. ' +
  'Do not draw extra Chinese headlines, captions, or logos.';

const TASKGO_DESIGN_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:這張圖是匠管 TaskGo 的平面編輯海報(海軍藍斜切+青藍蜂巢,日本當代插畫×時尚海報構圖,不是深灰語錄卡、不是寫實工地風景照)。只描述畫面,不要描述任何要印在圖上的文字:' +
  '1) 構圖:上方 25% 完全留空給後製主標與優勢小字;斜切深藍色塊約佔背景 50-60%、青藍蜂巢紋;人物是構圖元素不是風景主角;' +
  '2) 情境:台灣工班——安全帽、反光背心、平板或 LINE;電影截幀式構圖(側臉、回望、邁步);可點出一個台灣文化錨(開工、端午工地粽、中元普渡工安、颱風天收工、大台北工地);' +
  '3) 解法:邊角可放藍色圓頭機器人吉祥物;平板或白卡只放抽象 UI 色塊,不要整頁截圖鋪底、不要任何文字;' +
  '4) 禁止:歐美工地棚拍、深灰純文字卡、整頁後台置中、洋紅/珊瑚當主色、任何中英數字、自己畫 logo"';

const TASKGO_PHOTO_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:給圖片生成模型的英文描述,走匠管平面編輯海報,不是寫實攝影、不是懷舊底片。' +
  '主角是台灣工班(東亞臉孔、自然身形,白或黃安全帽、反光背心),胸上或全身,側臉或回望;' +
  '背景是海軍藍與青藍大色塊+蜂巢,不是完整工地風景。上方 25% 留空。禁止歐美模特、棚拍廣告、不含文字"';

const PHOTO_CONVERT_PROMPT_SPEC =
  '"imagePrompt": "必填:描述如何把這張原照片重畫成品牌編輯海報。只保留原照片主體、姿勢、物件與敘事,不要新增不屬於原圖的重要元素。不要描述要印在圖上的文字"';

const PAPER_PHOTO_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:給圖片生成模型的英文描述,把這個台灣日常瞬間畫成極簡手繪紙本編輯封面。' +
  '微小清楚的主體被大面積暖象牙色藝術紙包圍,鉛筆草稿線與淡彩,不要照片、不要濾鏡。' +
  '上方 25% 只留紙張給後製字。主角是台灣人(東亞臉、日常穿著)或台灣空間本身。不含文字"';

const HOMIGO_PHOTO_IMAGE_PROMPT_SPEC =
  '"imagePrompt": "必填:給圖片生成模型的英文描述,走 Homigo 米白深藍社群編輯海報,不是紙本素描、不是房仲海報。' +
  '台灣年輕人(東亞臉、真實疲憊、不要商業假笑)或租屋空間;米白 #F5F1EA 大面積留白、深藍 #0B2D5C、黃 #F7B500 只做小色塊。' +
  '上方 25% 只留米白給後製字。先看到問題,再看到情境。不含文字"';

/** 各平台配圖描述的要求:FB 走寫實攝影、IG 走溫暖插畫/自然攝影,Threads 預設純文字、AI 判斷有圖更好才選填 */
const IMAGE_PROMPT_SPEC: Record<'facebook' | 'instagram' | 'threads', string> = {
  facebook:
    '"imagePrompt": "必填:給圖片生成模型的英文描述,走「寫實紀實攝影」風格。' +
    '主角可以是「人」也可以是「空間/建築本身」:' +
    '拍人時要是真實的台灣人(東亞臉孔、自然身形與日常穿著,不要歐美模特兒長相),有真實的表情與動作;' +
    '拍空間時讓老屋的質感說話(斑駁外牆、紅磚、磨石子地板、鐵窗花、樓梯間的光影),像建築紀實攝影。' +
    '場景要在台灣(騎樓、公寓、工地、巷口、洗衣店…)、自然光,' +
    '要溫暖、貼近人心、有故事感,photorealistic 質感,避免棚拍廣告感、塑膠感與科技感構圖,不含文字"',
  instagram:
    '"imagePrompt": "必填:給圖片生成模型的英文描述,4:5 直式構圖。' +
    '畫面必須有一個一眼看懂的停滑主體(一個人的真實情緒、或一個台灣日常空間的關鍵細節),回答這篇顧客搜尋問題。' +
    '主角是台灣人(東亞臉孔、自然身形與日常穿著)或台灣空間本身;自然光、淺景深、有生活感。' +
    '禁止冷冰冰物件圖、科技感構圖、歐美模特兒、棚拍廣告感。不含文字"',
  threads:
    '"imagePrompt": "選填,預設【不要】提供這個欄位(Threads 以純文字為主,大多數貼文不需要圖)。' +
    '只有當你判斷「這篇配一張圖會明顯更吸睛、更容易被按讚轉發」(例如畫面感很強的場景、視覺哏)才提供:' +
    '給圖片生成模型的英文描述,描繪一個溫暖可愛、有台灣生活感的場景,不含文字"',
};

function resolveImagePromptSpec(params: {
  platform: 'facebook' | 'instagram' | 'threads';
  brandSlug?: string;
  imageStyle?: ImageStyleId;
  skipImagePrompt?: boolean;
  screenshotPoster?: boolean;
  lane?: AudienceLane;
}): string {
  if (params.skipImagePrompt) return '';
  if (params.screenshotPoster) return B2B_SCREENSHOT_POSTER_PROMPT_SPEC;
  const slug = params.brandSlug;
  const style = params.imageStyle;
  if (
    style === 'design'
    || (slug === 'bbbox' && !style)
    || (slug === 'homigo' && (params.platform === 'instagram' || params.platform === 'facebook') && !style)
  ) {
    if (slug === 'homigo') return HOMIGO_IG_IMAGE_PROMPT_SPEC;
    if (slug === 'taskgo') return TASKGO_DESIGN_IMAGE_PROMPT_SPEC;
    if (slug === 'washgo') return WASHGO_DESIGN_IMAGE_PROMPT_SPEC;
    if (slug === 'bbbox') return BBBOX_DESIGN_IMAGE_PROMPT_SPEC;
    return DESIGN_IMAGE_PROMPT_SPEC;
  }
  if (slug === 'washgo' && params.platform === 'threads' && (params.lane ?? 'b2c') === 'b2c') {
    return WASHGO_THREADS_IMAGE_PROMPT_SPEC;
  }
  if (style === 'illustration') {
    if (slug === 'washgo') return WASHGO_THREADS_IMAGE_PROMPT_SPEC;
    if (slug === 'homigo') return HOMIGO_PHOTO_IMAGE_PROMPT_SPEC;
    return '"imagePrompt": "必填:給圖片生成模型的英文描述,走溫暖手繪插畫,主體單一、一眼看懂,不含文字"';
  }
  if (slug === 'taskgo' && (style === 'photo' || params.platform === 'facebook' || params.platform === 'instagram')) {
    return TASKGO_PHOTO_IMAGE_PROMPT_SPEC;
  }
  if (style === 'photo' && slug === 'bbbox') return BBBOX_PHOTO_IMAGE_PROMPT_SPEC;
  if (slug === 'bbbox' && (params.platform === 'facebook' || params.platform === 'instagram')) {
    return BBBOX_DESIGN_IMAGE_PROMPT_SPEC;
  }
  if (style === 'photo' && slug === 'homigo') return HOMIGO_PHOTO_IMAGE_PROMPT_SPEC;
  if (style === 'photo' && slug === 'washgo') return WASHGO_THREADS_IMAGE_PROMPT_SPEC;
  if (style === 'photo') return IMAGE_PROMPT_SPEC.facebook;
  return IMAGE_PROMPT_SPEC[params.platform];
}

function wrapCopyImageSpec(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  if (/^"imagePrompt"\s*:/.test(text) || text.startsWith('"imagePrompt"')) return text;
  return `"imagePrompt": "必填:${text.replace(/"/g, '')}"`;
}

export function buildPostUserPrompt(params: {
  platform: 'facebook' | 'instagram' | 'threads';
  topic: string;
  topicSummary?: string;
  extraInstruction?: string;
  brandSlug?: string;
  audienceLane?: AudienceLane;
  audienceName?: string;
  imageStyle?: ImageStyleId;
  skipImagePrompt?: boolean;
  screenshotPoster?: boolean;
  convertPhotoPoster?: boolean;
  copySpecOverride?: string;
}): string {
  const voice = params.brandSlug ? getBrandVoice(params.brandSlug) : undefined;
  const guideline = params.platform === 'threads' && voice?.threadsCraft
    ? `${PLATFORM_GUIDELINES.threads}\n${voice.threadsCraft}`
    : params.platform === 'instagram' && voice?.instagramCraft
      ? `${PLATFORM_GUIDELINES.instagram}\n${voice.instagramCraft}`
      : PLATFORM_GUIDELINES[params.platform];
  const lane = params.audienceLane;
  const laneBlock = lane && params.brandSlug
    ? [
        audienceLaneInstruction(params.brandSlug, lane),
        params.audienceName ? `本篇主受眾:${params.audienceName}。整篇只對這一個對象說話,不要同時討好 B 端與 C 端。` : '',
      ].filter(Boolean).join('\n')
    : '';
  const searchBlock = params.platform === 'instagram'
    ? igReachBrief({ topic: params.topic, searchQueries: voice?.igSearchQueries })
    : '';
  const assetPain = !!(params.screenshotPoster || params.convertPhotoPoster);
  const imageSpec = params.skipImagePrompt || assetPain
    ? ''
    : params.copySpecOverride?.trim()
      ? wrapCopyImageSpec(params.copySpecOverride)
      : resolveImagePromptSpec({
        platform: params.platform, brandSlug: params.brandSlug,
        imageStyle: params.imageStyle, skipImagePrompt: params.skipImagePrompt,
        screenshotPoster: params.screenshotPoster, lane,
      });
  const overlayHeadline = !assetPain && !params.skipImagePrompt && (
    params.imageStyle === 'design'
    || params.imageStyle === 'photo'
    || params.platform === 'facebook'
    || params.platform === 'instagram'
  );
  const headlineSpec = assetPain
    ? ASSET_PAIN_HEADLINE_JSON_SPEC
    : overlayHeadline ? POSTER_HEADLINE_JSON_SPEC : '';
  const ageVoice = params.platform === 'facebook'
    ? '這篇給 Facebook。讀者多半四十歲以上的老闆、店主、工班頭。句子短，講人、講今天的麻煩，用他們平常會講的話。不要網路流行語，不要「數位轉型」「賦能」。和 IG 講同一件事時，句子不要一樣。立場中立，不評論政黨或該投給誰。'
    : params.platform === 'instagram'
      ? '這篇給 Instagram。讀者偏年輕。第一行就要停得下來，句子更短、節奏更快，仍然接地氣，像在講自己的班，不是廣告。和 FB 講同一件事時，句子不要一樣。立場中立，不評論政黨或該投給誰。'
      : '';
  return [
    `請針對以下主題,為 ${params.platform} 平台寫一篇貼文。`,
    `主題:${params.topic}`,
    params.topicSummary ? `主題背景:${params.topicSummary}` : '',
    '',
    guideline,
    laneBlock,
    ageVoice,
    searchBlock,
    params.extraInstruction ?? '',
    assetPain
      ? '配圖會把品牌上傳的原圖鋪滿,底部只疊 4-10 字痛點。不要重繪、不要提供 imagePrompt。優勢寫進文案,不要指望印在圖上。'
      : params.skipImagePrompt ? '配圖已指定為品牌上傳的真實截圖或實拍,不要提供 imagePrompt。' : '',
    overlayHeadline ? 'posterHeadline 與 posterAdvantage 必須是正確台灣繁體中文(禁止簡體)。主標與優勢小字會由系統印在留白區,不要把這些字寫進 imagePrompt 叫圖片模型去畫。' : '',
    assetPain ? 'posterHeadline 必須是正確台灣繁體中文(禁止簡體),4-10 字,與文案第一句同義。' : '',
    '',
    '回傳 JSON 物件,格式:',
    `{"title": "內部管理用標題", "body": "貼文全文", "hashtags": ["不含#的標籤"], "cta": "行動呼籲一句話"${imageSpec ? `, ${imageSpec}` : ''}${headlineSpec ? `, ${headlineSpec}` : ''}}`,
  ].filter(Boolean).join('\n');
}

const IMAGE_CATEGORY_LABEL: Record<string, string> = {
  system_screenshot: '系統畫面截圖',
  real_photo: '實際拍攝照片',
  people: '人物照片',
  scene: '場景照片',
  brand_collab: '合作品牌/異業合作照片',
  press_clipping: '見報截圖',
  brand_identity: '品牌素材',
  other: '其他素材',
};

/** 看圖寫貼文的文字指示(需搭配 image_url content part 一起送);FB/IG/Threads 共用 */
export function buildImageInspiredPostPrompt(params: {
  platform: 'facebook' | 'instagram' | 'threads';
  caption?: string;
  imageCategory?: string;
  assetName?: string;
  assetRole?: string;
  feature?: string;
  usageContext?: string;
  brandSlug?: string;
  audienceLane?: AudienceLane;
  audienceName?: string;
  extraInstruction?: string;
  convertPhotoPoster?: boolean;
}): string {
  const voice = params.brandSlug ? getBrandVoice(params.brandSlug) : undefined;
  const guideline = params.platform === 'threads' && voice?.threadsCraft
    ? `${PLATFORM_GUIDELINES.threads}\n${voice.threadsCraft}`
    : params.platform === 'instagram' && voice?.instagramCraft
      ? `${PLATFORM_GUIDELINES.instagram}\n${voice.instagramCraft}`
      : PLATFORM_GUIDELINES[params.platform];
  const categoryLabel = params.imageCategory ? IMAGE_CATEGORY_LABEL[params.imageCategory] ?? '素材照片' : '素材照片';
  const lane = params.audienceLane ?? defaultAudienceLane(params.platform);
  const laneBlock = params.brandSlug
    ? [
        audienceLaneInstruction(params.brandSlug, lane),
        params.audienceName ? `本篇主受眾:${params.audienceName}。` : '',
      ].filter(Boolean).join('\n')
    : '';
  const searchBlock = params.platform === 'instagram'
    ? igReachBrief({ topic: params.assetName || params.caption || params.feature || 'instagram', searchQueries: voice?.igSearchQueries })
    : '';
  return [
    `這是品牌上傳的一張${categoryLabel}${params.assetName ? `「${params.assetName}」` : ''}${params.caption ? `,說明:${params.caption}` : ''}。`,
    params.feature || params.usageContext || params.assetRole
      ? `素材語意:${[params.assetRole && `角色 ${params.assetRole}`, params.feature && `功能 ${params.feature}`, params.usageContext && `用途 ${params.usageContext}`].filter(Boolean).join('、')}。`
      : '',
    `請仔細看這張圖,挑一個畫面裡真的有的細節或情境當鉤子,寫一篇 ${params.platform} 貼文。`,
    '不要憑空描述圖片裡沒有的東西,也不要寫成單純的圖片說明文;要像有人真的看到/用到這個畫面後,寫下的一則真實感想或分享。',
    '這張素材會原圖鋪滿,底部只疊 4-10 字痛點,不會重繪。請提供 posterHeadline。優勢寫進文案。',
    '',
    guideline,
    laneBlock,
    searchBlock,
    params.extraInstruction ?? '',
    '',
    '回傳 JSON 物件:',
    `{"title": "內部管理用標題", "body": "貼文全文", "hashtags": ["不含#的標籤"], "cta": "行動呼籲一句話", ${ASSET_PAIN_HEADLINE_JSON_SPEC}}`,
  ].filter(Boolean).join('\n');
}

/** @deprecated 改用 buildImageInspiredPostPrompt */
export function buildImageInspiredThreadsPrompt(params: {
  platform: 'threads';
  caption?: string;
  imageCategory?: string;
  brandSlug?: string;
}): string {
  return buildImageInspiredPostPrompt(params);
}

// ============================================================================
// Threads 熱議跟風貼文:類型輪替(避免連續發文都落在同一個角度,例如連續兩篇都在講換季)
//   排程 Worker(generateThreadsSlot)每次會排除最近用過的類型,再從其餘類型權重隨機挑一個;
//   image_inspired 只有在品牌智慧素材庫裡有可用圖片時才會進入候選池(見 generate.ts 的 generateThreadsFromImage)。
//   這裡的 instruction 刻意寫成品牌無關:AI 已經從 buildBrandContext 的 systemPrompt 知道
//   這個品牌的第一線人設與日常關心的議題,不需要在這裡為每個品牌各寫一份。
// ============================================================================

export type ThreadsHourlyCategoryId =
  | 'seasonal_trend'   // 現行行為:熱門話題/PTT/Dcard 跟風
  | 'emotion'          // 人際/感情視角:依品牌自然換成房東房客、業主工班、伴侶室友等關係
  | 'weather'          // 台灣當下天氣/季節現象(梅雨、颱風、入秋、濕度…)
  | 'entertainment'    // 影劇/綜藝/明星/動漫等娛樂話題
  | 'sports'           // 運動賽事/健身風潮
  | 'workplace'        // 行業現場觀察,不硬蹭熱搜
  | 'qa'               // 互動提問,邀請留言
  | 'image_inspired';  // 用品牌智慧素材庫上傳的圖片當話題

export interface ThreadsHourlyCategory {
  id: ThreadsHourlyCategoryId;
  label: string;   // 中文標籤,存進 generation_prompt_meta.category,行程表 UI 顯示用
  weight: number;  // 權重隨機的相對權重
  /** 給模型的切入角度指示;{{TRENDS}} 會由呼叫端代換成目前的熱門話題清單(可以是空字串) */
  instruction: string;
}

export const THREADS_HOURLY_CATEGORIES: ThreadsHourlyCategory[] = [
  {
    id: 'seasonal_trend',
    label: '熱議跟風',
    weight: 2,
    instruction:
      '從下面這份「台灣現在的熱門話題」挑「一個」最能跟品牌日常自然掛勾的,寫一則 Threads 跟風文。' +
      '如果全部都掛不上,就寫一則品牌日常 observation 文(第一線工作看到的趣事)。不要硬蹭。\n{{TRENDS}}',
  },
  {
    id: 'emotion',
    label: '感情/人際視角',
    weight: 2,
    instruction:
      '這篇從「人際互動/感情」的角度切入:依這個行業實際會出現的關係去想' +
      '(Homigo:房東房客巧遇/租屋愛情;TaskGo:工班被看不起卻被真心選擇;Washgo:洗衣店巧遇或送洗後被重新喜歡),' +
      '用一個具體的小場景或一句真實對話開頭,讓人想分享自己的故事。不要硬塞產品功能。' +
      '結尾不用刻意收在促銷。如果下面的熱門話題裡有適合的人際/感情類話題也可以參考,但不強求:\n{{TRENDS}}',
  },
  {
    id: 'weather',
    label: '天氣/季節話題',
    weight: 1,
    instruction:
      '這篇從「台灣當下的天氣/季節現象」切入(例如梅雨、颱風、忽冷忽熱、濕度、換季),' +
      '只寫普遍性的季節觀察,不要捏造具體氣象數據或預報。自然帶到品牌日常會被這種天氣影響到的場景。' +
      '如果下面的熱門話題裡有天氣相關的可以參考,但不強求:\n{{TRENDS}}',
  },
  {
    id: 'entertainment',
    label: '娛樂/影視話題',
    weight: 1,
    instruction:
      '這篇從「娛樂/影視話題」切入:如果下面的熱門話題裡有影劇、綜藝、明星、動漫(含日劇/日本動漫,台灣人普遍在追的)相關,' +
      '挑一個順勢帶到品牌日常;如果都沒有適合的,就寫近期台灣人普遍在討論的娛樂現象(不要捏造具體劇情或未證實的八卦)。\n{{TRENDS}}',
  },
  {
    id: 'sports',
    label: '運動/賽事話題',
    weight: 1,
    instruction:
      '這篇從「運動/賽事」切入:如果下面的熱門話題裡有運動賽事(棒球、籃球、路跑、健身風潮)相關,' +
      '挑一個順勢帶到品牌日常;如果都沒有適合的,就寫近期普遍性的運動/健身觀察(不捏造比賽成績或數據)。\n{{TRENDS}}',
  },
  {
    id: 'workplace',
    label: '行業現場',
    weight: 2,
    instruction:
      '這篇只寫這個品牌第一線今天會遇到的現場觀察:一個具體畫面、一句真實對話、或一個讓同行會點頭的小狀況。' +
      '不要蹭熱搜、不要講產品功能清單、不要寫成長文教學。讓人覺得帳號真的在現場。' +
      '如果下面的熱門話題剛好跟現場有關可以帶一句,但不強求:\n{{TRENDS}}',
  },
  {
    id: 'qa',
    label: '互動提問',
    weight: 1,
    instruction:
      '這篇主軸是「問讀者一件他們很想回的事」。開頭先丟一個具體場景或兩難,再問一個好回答的問題。' +
      '問題要貼這個品牌的日常(租屋、工班、洗衣),讓人想留言分享自己的經驗。不要投票機器人腔,不要結尾硬推產品。' +
      '熱門話題有適合的可以當引子:\n{{TRENDS}}',
  },
  {
    id: 'image_inspired',
    label: '系統畫面/實績分享',
    weight: 1,
    instruction: '(由呼叫端在 generateThreadsFromImage 組專屬 prompt,這裡的 instruction 不會被使用)',
  },
];

/** 排除最近用過的類型後,依權重隨機挑一個(排除後池子是空的就退回全部類型) */
export function pickThreadsHourlyCategory(
  excludeIds: ThreadsHourlyCategoryId[],
  availableIds?: ThreadsHourlyCategoryId[],
): ThreadsHourlyCategory {
  const base = availableIds
    ? THREADS_HOURLY_CATEGORIES.filter((c) => availableIds.includes(c.id))
    : THREADS_HOURLY_CATEGORIES;
  const pool = base.filter((c) => !excludeIds.includes(c.id));
  const candidates = pool.length ? pool : base.length ? base : THREADS_HOURLY_CATEGORIES;
  const totalWeight = candidates.reduce((sum, c) => sum + c.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const c of candidates) {
    roll -= c.weight;
    if (roll <= 0) return c;
  }
  return candidates[candidates.length - 1];
}

// ============================================================================
// 匠城出任務 Threads 推廣。事實只來自已發布的 v7 文案,不另編功能或數字。
// ============================================================================

export const GAME_PROMO_URL = 'https://go-marketing-center.pages.dev/game/';

export interface GamePromoAngle {
  id: string;
  hook: string;
  fact: string;
}

export const GAME_PROMO_ANGLES: GamePromoAngle[] = [
  { id: 'snow', hook: '高雄下雪了', fact: '每一班隨機天氣。雨天會甩尾、強風把你推向對向，還會高雄下雪。' },
  { id: 'chase', hook: '野狗追車', fact: '路上不會讓你閒著：野狗追車、警察臨檢、垃圾車播《給愛麗絲》。' },
  { id: 'shift', hook: '90秒一班', fact: '一個班 90 秒起，手機點開就能玩，不用下載。' },
  { id: 'map', hook: '解鎖台灣地圖', fact: '分享給朋友，朋友來玩一班，隱藏版台灣地圖就永久解鎖。' },
  { id: 'langs', hook: '四種語言', fact: '現在有 English、日本語、Tiếng Việt、Bahasa Indonesia。' },
  { id: 'errands', hook: '一班接三件', fact: '騎車跑一個班，TaskGo 報修、Homigo 送鑰匙、Washgo 收衣服，一次接完。' },
];

export const GAME_PUBLIC_STILLS = [
  'https://go-marketing-center.pages.dev/game/og-image.jpg',
  'https://go-marketing-center.pages.dev/site/jiangcheng-languages.jpg',
  'https://go-marketing-center.pages.dev/site/jiangcheng-language-menu.jpg',
];

export function pickGamePromoAngle(excludeIds: string[]): GamePromoAngle {
  const pool = GAME_PROMO_ANGLES.filter((a) => !excludeIds.includes(a.id));
  const list = pool.length ? pool : GAME_PROMO_ANGLES;
  return list[Math.floor(Math.random() * list.length)];
}

export function buildGamePromoPrompt(params: {
  brandSlug: string;
  angle: GamePromoAngle;
  usedHooks: string[];
}): string {
  const voice = getBrandVoice(params.brandSlug);
  const limit = voice.threadsMaxChars ?? 220;
  const cut = params.brandSlug === 'taskgo'
    ? '你可以用報修、收工後跑一班當切角。'
    : params.brandSlug === 'homigo'
      ? '你可以用送鑰匙當切角。'
      : params.brandSlug === 'washgo'
        ? '你可以用收衣服當切角。'
        : '';
  return [
    voice.threadsCraft ?? '',
    '這篇是「匠城出任務」今天的實況。只講下面這一個事實，數字不要改，不要加沒寫到的功能、分數、獎品、下載量或活動。',
    `角度:${params.angle.hook}`,
    `可講的事實:${params.angle.fact}`,
    '需要收尾時只能再帶一句：手機瀏覽器就能玩。網址不要寫進正文。',
    cut,
    `字數不超過 ${limit} 字。2-4 個短段落、一句一行。`,
    params.usedHooks.length ? `這些鉤子最近用過，不要重寫同一個開頭：${params.usedHooks.join('、')}` : '',
    `posterHeadline 用「${params.angle.hook}」，超過 10 字就改成同義的 4-10 字繁中。`,
    '回傳 JSON: {"title":"內部標題","body":"貼文全文","hashtags":["不含#的標籤"],"cta":"一句","posterHeadline":"4-10字","posterAccent":""}',
  ].filter(Boolean).join('\n');
}

// ============================================================================
// Threads 生活哏文 / 生活散文(衝自然流量與帳號真實感)
//   Homigo / Washgo / TaskGo(見排程 Worker 的 OFFTOPIC_BRANDS)
//   一部分完全不提行業;一部分用品牌世界當愛情場景(不提產品名),複製高互動感情散文公式。
// ============================================================================

/** 生活哏文的通用人設:完全不提品牌,像帳號背後真的有一個會講幹話的人 */
export const OFFTOPIC_SYSTEM_PROMPT =
  '你是一個 20-35 歲的台灣人,平常就在 Threads 上講家裡或感情裡一句聽了會想回嘴的話,完全不是任何品牌的代言人或行銷帳號。' +
  '你講話很真實,像跟朋友轉述剛剛飯桌上發生的事。可以自嘲。不要毒舌總結,不要教做人,也不要把結局寫成被懂。' +
  '寫感情文時用一個具體畫面和一句引號。敘事者沒有接話。不要問你家的溫柔,也不要問你站哪邊。' +
  TAIWAN_LOCAL_VOICE;

interface OfftopicPostType {
  label: string;
  category: string;
  instruction: string;
  /** 品牌世界愛情故事才有:行業當生活場景,仍禁止產品名 */
  worldSlug?: string;
  replyHint?: string;
}

const OFFTOPIC_TYPES: OfftopicPostType[] = [
  {
    label: '好笑生活哏',
    category: 'life_gag',
    instruction:
      '寫一則會讓人邊看邊笑出來的生活觀察或自嘲哏,主題從台灣人共通的日常小尷尬/小崩潰取材' +
      '(通勤、外送、家人 LINE 群組、減肥、上班、社交軟體、颱風天、租屋室友…都可以),' +
      '要有畫面感跟意外的收尾,不要是老掉牙的冷笑話,不要條列式。',
  },
  {
    label: '引人省思的一段話',
    category: 'reflection',
    instruction:
      '寫一段簡短但有記憶點的省思,像是深夜突然想通某件事的感覺,主題可以是成長、時間、選擇、人際關係、與自己相處等,' +
      '語氣真誠不說教,結尾留一點餘韻讓人想截圖收藏,不要寫成長文說教或條列金句。',
  },
  {
    label: '感情觀/戀愛觀點表態',
    category: 'love_view',
    instruction:
      '寫感情裡一句讓人想留言的話' +
      '(例如:帳單來了他說我們平分、誰先傳訊息誰就比較在乎、家人問你什麼時候生),' +
      '不色情,不寫男生都或女生都。' +
      '結構:一個具體畫面 → 一句引號 → 敘事者沒有再解釋。',
  },
];

interface LoveStoryAngle {
  id: string;
  label: string;
  instruction: string;
  replyHint: string;
}

/** 每天 21:00 輪替,七天內盡量不重複同一條弧線 */
const BRAND_LOVE_ANGLES: Record<string, LoveStoryAngle[]> = {
  taskgo: [
    {
      id: 'looked_down',
      label: '工班愛情故事',
      replyHint: '歡迎分享你看過、聽過、自己走過的工地愛情。被看不起也好、被珍惜也好,鬼故事也好,我都想聽。 2/2',
      instruction:
        '場景在工地/做工的人。弧線:手黑衣服髒、被長輩或對方朋友看不起 → 心虛 → 遇見不在乎這些的人,得到真摯愛情。' +
        '畫面:安全帽、水泥鞋、便當、收工機車後座。點破:被看不起的是工作不是人;被真心選中比體面值錢。',
    },
    {
      id: 'jobsite_long_distance',
      label: '工班遠距離',
      replyHint: '工地人北上做案、另一半留在南部的,距離多遠、撐了多久,歡迎分享。 2/2',
      instruction:
        '場景是工班南北趕工造成的遠距離。你在工地加班,他在家裡傳「今天有收工嗎」。電話越打越短,最後只剩「到了」「嗯」。' +
        '點破:不是不愛,是工地的時間把人切成兩半。結尾:做工的人最怕的不是高空,是收工沒有人等。',
    },
    {
      id: 'bento_wait',
      label: '工地門口等他',
      replyHint: '你有沒有遇過,收工後有人在工地門口等?便當、機車後座、安全帽,都想聽。 2/2',
      instruction:
        '寫收工後的愛情:工地鐵門、兩個便當、機車後座的安全帽。對方願意等他洗掉一天的灰。' +
        '點破:對做工的人來說,被等,比被誇獎更像被愛。',
    },
    {
      id: 'owner_tool',
      label: '被當工具人的愛情',
      replyHint: '業主把你當工具、卻有人把你當人的故事,歡迎講。 2/2',
      instruction:
        '業主LINE奪命call、把師傅當工具人;只有一個人會問「你吃飯了沒」「膝蓋還好嗎」。' +
        '點破:工地最缺的不是工,是把人當人看。愛情有時只是一句「先收工」。',
    },
    {
      id: 'danger_worry',
      label: '危險工作被心疼',
      replyHint: '另一半會不會怕你爬鷹架、怕颱風天還要出工?分享你們怎麼吵、怎麼和好。 2/2',
      instruction:
        '高空、鷹架、颱風天還是得出工。對方每晚看氣象、看「到家了沒」。你覺得自己在賺錢,他覺得你在玩命。' +
        '點破:被擔心很煩,但不被擔心更空。',
    },
    {
      id: 'new_year_site',
      label: '過年留守工地',
      replyHint: '過年還在工地留守、或收工趕不回去的,你們怎麼過? 2/2',
      instruction:
        '別人圍爐,他在工地留守或趕不回去。視訊裡的年夜飯,背景是未完工的水泥牆。' +
        '點破:做工的人最貴的不是加班費,是錯過的團圓。有人願意把圍爐改成「等你收工再吃」,就是愛情。',
    },
    {
      id: 'dirty_hands_hold',
      label: '髒手牽手',
      replyHint: '不敢牽手、不敢帶回家見家長的工地愛情,有人要講嗎。 2/2',
      instruction:
        '洗手洗不掉的水泥縫、不敢牽對方的手、第一次見家長先解釋「這是做工的」。' +
        '點破:髒的是手,不是人。敢牽這雙手的人,才懂什麼叫真心。',
    },
  ],
  homigo: [
    {
      id: 'landlord_tenant',
      label: '租屋愛情故事',
      replyHint: '歡迎分享你的租屋愛情。房東房客、室友、樓上樓下,修羅場也好、擦槍走火也好,我都想聽。 2/2',
      instruction:
        '房東與房客:報修巧遇、認識、戀愛、為租金吵架。可有一點點情慾張力(寬鬆白T、鎖骨水氣、關門後的吻、衣領滑落),' +
        '禁止性行為過程、禁止部位特寫、禁止色情、禁止未成年。點破:你住在他的房子裡,也住進他的生活裡。',
    },
    {
      id: 'roommate_line',
      label: '室友越線',
      replyHint: '跟室友從分帳變曖昧、或差點越線的,分享一下界線是怎麼破的。 2/2',
      instruction:
        '合租室友:共用冰箱、共用衛生紙、半夜客廳遇到。從「你的牛奶我喝掉了」變成不敢問「今晚回不回來」。' +
        '點破:租屋最危險的不是押金,是跟每天開門都會遇到的人產生感情。',
    },
    {
      id: 'viewing_glance',
      label: '看屋一眼',
      replyHint: '看屋、交屋、驗屋時對上眼的,有這種故事嗎,我都想聽。 2/2',
      instruction:
        '看屋當下對上眼:一個在量客廳、一個在看衛浴。後來加LINE只為「租約問題」,聊著聊著就不是租約了。' +
        '點破:有些緣分不是交友軟體,是一間剛空出來的套房。',
    },
    {
      id: 'upstairs_noise',
      label: '樓上樓下',
      replyHint: '因為噪音、漏水、樓上走路而變成傳訊對象的,歡迎分享。 2/2',
      instruction:
        '一開始是抱怨樓上走路太重、或樓下抽煙飄上來。後來變成「我要敲牆壁當晚安」。' +
        '點破:租屋最煩的隔壁,有時候會變成最熟的人。',
    },
    {
      id: 'breakup_same_lease',
      label: '合租分手',
      replyHint: '跟情人合租後分手、還要一起繳租或搶房間的,修羅場請益。 2/2',
      instruction:
        '合租情侶分手後還在同一份租約裡。客廳變成中立區,衛浴時段要錯開,押金變成最後一場談判。' +
        '點破:愛情可以結束,租約還有八個月。這才是租屋最痛的地方。',
    },
    {
      id: 'moving_out_confess',
      label: '搬家才告白',
      replyHint: '快搬走才發現自己喜歡對方、或被留下來的,有人要講嗎。 2/2',
      instruction:
        '退租前一週才發現自己喜歡對方。紙箱堆在門口,他來幫你搬,什麼都來不及。' +
        '點破:租屋愛情常在結束時才開始,因為搬家比告白容易。',
    },
    {
      id: 'repair_night',
      label: '半夜報修',
      replyHint: '半夜熱水器爆、冷氣不涼,對方出現的那種故事,歡迎講。 2/2',
      instruction:
        '半夜熱水器或冷氣壞了。對方只套一件衣服來開門或上來修。近到能聽到呼吸,後來這件事被拿來當笑話,但其實兩個人都記得。' +
        '情慾只暗示,不要寫性行為。點破:報修是藉口,留下來才是真心。',
    },
  ],
  washgo: [
    {
      id: 'date_unwashed',
      label: '送洗愛情故事',
      replyHint: '歡迎分享你因為洗衣服遇上的緣分。拿錯衣服、烘衣等太久、約會前的髒衣山,我都想聽。 2/2',
      instruction:
        '約會前衣服沒洗、衝去洗衣店、並肩等烘衣從「這台很慢」聊到消夜。氣味與觸感:柔軟精、帽T。' +
        '點破:愛情有時不是在餐廳開始,是在等烘衣的那二十分鐘。',
    },
    {
      id: 'wrong_bag',
      label: '拿錯衣服',
      replyHint: '拿錯過衣服、或在別人袋裡找到自己的,後來怎麼了? 2/2',
      instruction:
        '領衣時拿錯袋,打開是陌生的帽T或一件還有體溫記憶的襯衫。後來兩個人在店門口交換,變成加LINE的理由。' +
        '點破:拿錯的不一定是衣服,有時候是遇見該遇見的人。',
    },
    {
      id: 'softener_scent',
      label: '柔軟精氣味',
      replyHint: '會不會因為一件衣服上的味道想起一個人?分享你的味道故事。 2/2',
      instruction:
        '他穿過的帽T上還有柔軟精氣味,你把臉埋進去。衣服送洗拿回來那天,像被重新喜歡一次。' +
        '點破:喜歡一個人,常常是從一件乾淨衣服開始的。',
    },
    {
      id: 'season_coat',
      label: '換季羽絨',
      replyHint: '厚外套、羽絨、棉被送洗領回來那天,有沒有剛好見面的故事。 2/2',
      instruction:
        '換季把羽絨或大衣送洗。領回來那天剛好要見面,整個人被烘得蓬鬆、連心情都變輕。' +
        '點破:有些關係跟換季衣服一樣,不送洗就會發霉;洗過才能再穿出門。',
    },
    {
      id: 'late_closed',
      label: '洗衣店打烊',
      replyHint: '加班趕不上關門、或跟店員/下一個客人一起等到最後一台的,有人遇過嗎。 2/2',
      instruction:
        '加班到洗衣店快打烊,兩個人搶最後一台烘衣。店員要關門了,只好一起在騎樓等。' +
        '點破:最狼狽的時候遇見的人,通常最真實。',
    },
    {
      id: 'fold_together',
      label: '一起摺衣服',
      replyHint: '會幫對方摺衣服的,算不算很愛?歡迎分享你們的摺衣日常。 2/2',
      instruction:
        '同居或交往後開始幫對方摺衣服。摺到一件你沒看過的襯衫會吃醋,摺到自己的衣服被疊得整整齊齊又會心軟。' +
        '點破:愛情不是大餐,是有人願意把你的T恤邊對邊。',
    },
    {
      id: 'wine_stain',
      label: '汙漬急救',
      replyHint: '約會灑到紅酒、油漬,後來衣服救回來或沒救回來的故事,都想聽。 2/2',
      instruction:
        '第一次正式約會灑到紅酒或油。以為這件衣服毀了,也以為這段關係會很尷尬。洗完後又敢穿出門見面。' +
        '點破:汙漬去得掉,難堪的當下也會過去;敢再穿出去的人,才會再見面。',
    },
  ],
};

export interface OfftopicPromptSpec {
  prompt: string;
  category: string;
  label: string;
  isLoveStory: boolean;
  replyHint?: string;
  loveAngle?: string;
}

export interface ComposeOfftopicOptions {
  /** 每天 21:00 生活檔固定走品牌世界愛情散文 */
  forceLoveStory?: boolean;
  /** 近 14 天已用過的 loveAngle id,用來輪替 */
  usedAngles?: string[];
}

function taiwanDayNumber(now = Date.now()): number {
  return Math.floor((now + 8 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000));
}

function pickLoveStoryType(brandSlug: string, usedAngles: string[]): OfftopicPostType & { angleId: string } {
  const angles = BRAND_LOVE_ANGLES[brandSlug] ?? [];
  const unused = angles.filter((a) => !usedAngles.includes(a.id));
  const pool = unused.length ? unused : angles;
  const picked = pool[taiwanDayNumber() % Math.max(pool.length, 1)] ?? angles[0];
  return {
    label: picked.label,
    category: 'love_story',
    worldSlug: brandSlug,
    replyHint: picked.replyHint,
    instruction:
      `寫一篇 Threads 感情散文。${picked.instruction}` +
      '不要提任何品牌、App、系統、CTA。委屈就停在那一句話,不要寫成被在乎,也不要幫任何一邊下結論。',
    angleId: picked.id,
  };
}

function pickOfftopicType(
  brandSlug: string | undefined,
  opts: ComposeOfftopicOptions,
): OfftopicPostType & { angleId?: string } {
  if (opts.forceLoveStory && brandSlug && BRAND_LOVE_ANGLES[brandSlug]) {
    return pickLoveStoryType(brandSlug, opts.usedAngles ?? []);
  }
  // 09:00 檔走一般生活哏,不要跟 21:00 愛情散文重複
  // Washgo 帳號要活潑可愛,不要深夜哲思文和洗衣視覺打架
  const pool = brandSlug === 'washgo'
    ? OFFTOPIC_TYPES.filter((t) => t.category !== 'reflection')
    : OFFTOPIC_TYPES;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** 組成生活哏文/生活散文的 user prompt;usedTopics 是近期已寫過的標題,避免重複哏 */
export function composeOfftopicPrompt(
  usedTopics: string[],
  brandSlug?: string,
  opts: ComposeOfftopicOptions = {},
): OfftopicPromptSpec {
  const picked = pickOfftopicType(brandSlug, opts);
  const isLoveStory = picked.category === 'love_story';
  const industryBan = isLoveStory
    ? '1. 不能提到任何品牌名、公司、產品、App、系統、CTA 或聯絡方式。行業只能當生活場景,不能變成廣告。'
    : '1. 完全不能提到任何品牌、公司、產品、服務,或洗衣、送洗、包租代管、裝修裝潢等相關字眼——就是一則單純的個人生活貼文。';
  const craft = isLoveStory || picked.category === 'love_view'
    ? [
        '寫作範式(高互動感情散文,對齊已驗證爆款):',
        '開頭一句反轉認知(不管你有多愛對方…)。接著「你還記得嗎？」丟出具體畫面。',
        '中段用「其實…」點破真正原因,不要停在抱怨。再來「我覺得…」給一句能截圖的立場。',
        '正文 350-500 字,分段留白,像真人深夜發的長文,不要條列。正文結尾加「 1/2」。',
        '另外寫 replyBody 當串文 2/2:一句話邀請大家分享自己的故事(鬼故事也好、扯故事也好),語氣輕、好回。',
      ].join('\n')
    : '口語、像真人隨手發的短文,不要鋪陳開場。replyBody 可留空字串。';
  return {
    category: picked.category,
    label: picked.label,
    isLoveStory,
    replyHint: picked.replyHint,
    loveAngle: picked.angleId,
    prompt: [
      `請寫一篇 Threads 貼文,類型是「${picked.label}」。`,
      picked.instruction,
      '',
      craft,
      '',
      '鐵則(違反任何一條都不合格):',
      industryBan,
      '2. 不放連結、不放促銷、不放 CTA、不放 hashtag(hashtags 回傳空陣列,cta 回傳空字串)。',
      '3. body 500 字以內;若有 replyBody 則 120 字以內。前 3 行要抓住眼球。',
      '4. 避免政治、宗教、災難、性別對立;情慾最多暗示,禁止色情描寫與未成年。',
      usedTopics.length ? `以下主題最近寫過了,不要重複類似的角度:\n${usedTopics.join('、')}` : '',
      '',
      ANTI_AI_RULES,
      '',
      '回傳 JSON 物件:{"title": "內部管理用標題(15字內,方便去重比對,不會公開發布)", "body": "貼文全文", "replyBody": "串文2/2或空字串", "hashtags": [], "cta": ""}',
    ].filter(Boolean).join('\n'),
  };
}

/** @deprecated 改用 composeOfftopicPrompt;保留給舊呼叫 */
export function buildOfftopicUserPrompt(usedTopics: string[], brandSlug?: string): string {
  return composeOfftopicPrompt(usedTopics, brandSlug).prompt;
}

// ============================================================================
// Threads 流量文。非匠城檔不介紹產品。
// 舊策略把 TaskGo 鎖在工序、Homigo 鎖在婆媳、Washgo 鎖在「洗好了沒」，
// 同一批讀者看久了不會按讚。
// 兩種交錯：時事小故事、品牌笑話。
// 10/20 第一天的數字：硬接無關新聞的瀏覽掉下去（黃蜂、銅箔、緯創、威力彩），
// 留在自己生活裡的笑話還在（近捷運、不能縮、估價單多一面牆）。
// 所以時事只接跟這個品牌對得上的；對不上就改寫笑話，不要三個帳號一起蹭同一則。
// 舊的高瀏覽是工序清單、婆媳、洗好了沒，會被說是假文，不走回去。
// 10/22 起：前兩行要有畫面，最後一行問做過的人遇過哪一種。
// 10/24 起觀察三天：不再自己貼 2/2。七天內寫過的場面不要再寫。
// 10/27：Homigo 六個時段連續重發「離職、房東訊息就來了」。重寫後仍中招就整檔不發。
// 11/08 12:00 之後：近兩週瀏覽往下掉。有留言的稿都是一句別人講過的話，加上做了會怎樣。
// 三行帶過的笑話、法規解說沒有把人留下。中午那檔維持原結構；下一檔起改成四到六行、只留一句引號、最後一行用「還是」二選一。
// Washgo 沒有在地事件就不要寫時事。時事鉤子的中位數大約是笑話的三分之一。
// 正文不放 hashtag、不放連結。主題標籤一篇一個。
// ============================================================================

export type TrafficFormulaId = 'hook' | 'joke';

const TRAFFIC_HOURS = [9, 12, 18, 21];

/** 2026-11-08 12:00 台北。這個時間點的稿維持原結構，之後的檔才換。 */
export const TRAFFIC_SHIFT_AT = Date.parse('2026-11-08T04:00:00.000Z');

export function trafficShifted(now = Date.now()): boolean {
  return now > TRAFFIC_SHIFT_AT;
}

/** Washgo 只有這種在地事件，時事才比笑話有看頭。 */
const WASHGO_LOCAL_EVENT = /颱風|豪雨|火災|停電|淹水|車站|梅雨|大火|暴雨/;

export function settleTrafficFormula(
  slug: string,
  formula: TrafficFormulaId,
  theme: string | null | undefined,
  now: number,
): TrafficFormulaId {
  let next = formula;
  if (next === 'hook' && !theme && slug !== 'taskgo') next = 'joke';
  if (trafficShifted(now) && slug === 'washgo' && !(theme && WASHGO_LOCAL_EVENT.test(theme))) next = 'joke';
  return next;
}

/** 災難、政治表態、喪聞、性騷擾不拿來博流量。
 *  「洋流」這個詞可以接，但標題會被收成這兩個字再寫。
 *  正文只寫店裡、巷口、梯間碰到的布條、車、喇叭，不寫人名、政黨、該投給誰。
 */
const TREND_BLOCK = /死亡|命案|戰爭|暴動|選舉|罷免|自殺|色情|未成年|殺害|兇殺|空難|喪禮|告別式|梗塞|騷擾|狼爪|性侵|還債/;
const CURRENT_WORD = '洋流';
/** 純賽事、純債市放最後，有生活題材就不要三個帳號一起寫。 */
const TREND_DEFER = /股價|美債|殖利率|比特幣|升息|英超|法甲|冠軍|比分|中職|金馬/;

const BRAND_TREND_FIT: Record<string, RegExp> = {
  taskgo: /颱風|豪雨|地震|漏水|淹水|裝修|營造|工地|施工|老屋|壁癌|停班|薔|洋流/,
  homigo: /房租|房價|租屋|租金|離職|薪水|搬家|居住|失業|洋流/,
  washgo: /車站|店面|鐵軌|地下化|回憶|下雨|洗衣|衣服|梅雨|換季|洋流/,
};

const JOKE_SEEDS: Record<string, string[]> = {
  taskgo: [
    '業主說這面牆很小，量完那面牆不在圖上',
    '收工前五分鐘，群組又多一個順便',
    '材料寫明天到，明天到的是新的明天',
    '圖上寫保留，現場那面牆自己先沒了',
    '報價寫含清潔，清潔的範圍每個人不一樣',
    '說好只改一個開關，開關旁邊的牆也跟著改',
  ],
  homigo: [
    '離職了，下個月房租還在，睡公園嗎',
    '看房時窗景很好，搬進去才發現窗景是隔壁的冷氣室外機',
    '薪水入帳的同一天，房租把它認領走',
    '退租照片傳出去，對方回這也叫清潔',
    '合約寫近捷運，近的是你願意走的那段',
    '水費說含在房租裡，帳單自己長出一頁',
    '看房說有管理員，管理員是一張桌子和一支電話',
    '續約簡訊比房租先到，漲幅寫在下一行',
    '押金扣在窗台那層灰，灰比房租還有意見',
    '網路寫有，有的是隔壁那戶的名稱',
    '合約寫可短期，短期是房東想收回的那天',
  ],
  washgo: [
    '羽絨被洗完，比客人先把門口佔滿',
    '洗標像外星文，客人問能不能進水，標籤自己也不確定',
    '下雨天，整條街的衣服都來店裡避難',
    '老車站那排店面若有一間洗衣店，路翻掉之後它還在不在',
    '客人說這件不能縮，結果它自己先縮成回憶',
  ],
  bbbox: [
    '路寬寫得下，轉彎那一下寫不下',
    '先問能做什麼，對方先問一坪多少',
    '吊車進得來，鄰居的樹沒有一起答應',
    '院子想多一間，先被問要不要蓋一棟',
  ],
};

/** 11/08 中午之後才用。舊種子這週已經寫完，再抽會重發。 */
const JOKE_SEEDS_NEXT: Record<string, string[]> = {
  taskgo: [
    '收工哨響了，業主說這面先不要收',
    '圖上寫拆除，後面那戶還住著人',
    '說好今天只看，看完多留了一面牆的尺寸',
    '驗收說沒問題，隔天群組多一張照片',
    '保護膠帶撕下來，牆面跟著起毛',
    '垃圾清運寫含在裡面，袋子比牆還多',
  ],
  homigo: [
    '管理費跟房租分兩張單，兩張都寫今天',
    '訪客停車只給一小時，朋友的車先被鎖',
    '鑰匙只配一把，備用那把在房東身上',
    '冷氣遙控器不在，房東說用了再買',
    '陽台不能曬，曬衣繩還在',
    '押金扣清潔，明細是一行字',
    '續約只給三天，三天裡有兩天是週末',
    '垃圾要自己下樓，時間寫在電梯裡那張紙',
  ],
  washgo: [
    '標籤寫乾洗，客人說家裡已經洗過一次',
    '來拿的人跟單子上的名字不一樣',
    '制服說明天要穿，袋子裡還有另一件不是他的',
    '白襯衫領口那圈，客人說送洗前沒有',
    '收據寫兩件，袋子裡數出來三件',
    '客人說這件不能烘，烘乾機已經轉完那一輪',
  ],
};

export function trafficFormulaFor(slug: string, hourTw: number, now = Date.now()): TrafficFormulaId {
  const brand = slug === 'taskgo' ? 0 : slug === 'washgo' ? 2 : 1;
  const hourIndex = Math.max(0, TRAFFIC_HOURS.indexOf(hourTw));
  const day = Math.floor((now + 8 * 60 * 60 * 1000) / 86400000);
  return (day + brand + hourIndex) % 2 === 0 ? 'hook' : 'joke';
}

export function usableTrends(titles: string[]): string[] {
  const seen = new Set<string>();
  const fresh: string[] = [];
  const deferred: string[] = [];
  for (const raw of titles) {
    let title = raw.replace(/\s+/g, ' ').trim();
    title = title.replace(/\s*[-|｜]\s*(自由時報|自由電子報|聯合報|ETtoday|三立|TVBS|中央社|Yahoo).*$/i, '').trim();
    if (title.length > 36) title = title.slice(0, 28);
    const key = title.replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
    if (/洋流/.test(title)) {
      if (!seen.has(CURRENT_WORD)) {
        seen.add(CURRENT_WORD);
        fresh.unshift(CURRENT_WORD);
      }
      continue;
    }
    if (key.length < 2 || seen.has(key) || TREND_BLOCK.test(title)) continue;
    seen.add(key);
    (TREND_DEFER.test(title) ? deferred : fresh).push(title);
  }
  return [...fresh, ...deferred];
}

/** 只回傳跟這個品牌生活面貼得上的熱門。對不上就回 null，交給笑話，不要硬接球類、股市或社會新聞。 */
export function pickBrandTrend(
  titles: string[],
  slug: string,
  hourTw: number,
  now = Date.now(),
  used: string[] = [],
): string | null {
  const usable = usableTrends(titles);
  if (!usable.length) return null;
  const fit = BRAND_TREND_FIT[slug] ?? /$^/;
  const preferred = usable.filter((title) => fit.test(title));
  if (!preferred.length) return null;
  const usedBlob = used.join('\n');
  const fresh = preferred.filter((title) => {
    const anchor = trendAnchor(title);
    return anchor.length < 2 || !usedBlob.includes(anchor);
  });
  if (!fresh.length) return null;
  const brand = slug === 'taskgo' ? 0 : slug === 'washgo' ? 2 : 1;
  const hourIndex = Math.max(0, TRAFFIC_HOURS.indexOf(hourTw));
  const day = Math.floor((now + 8 * 60 * 60 * 1000) / 86400000);
  return fresh[(day + hourIndex + brand) % fresh.length] ?? null;
}

/** 正文裡必須看得到的短錨點。只留中文，避免報紙英文名被切成 TAIP 這種碎片。 */
export function trendAnchor(title: string): string {
  const named = title.match(/颱風[\u4e00-\u9fff]{1,3}|[\u4e00-\u9fff]{1,2}颱風/);
  if (named) return named[0];
  const token = title.match(/台南車站|百年鐵軌|房價|房租|離職|搬家|發票|漏水|淹水|裝修|老屋|梅雨|換季|薔[\u4e00-\u9fff]/);
  if (token) return token[0];
  const core = title.replace(/[^\u4e00-\u9fff]/g, '');
  if (core.length < 2) return '';
  return core.slice(0, Math.min(4, core.length));
}

export function trafficStaleIssue(slug: string, body: string): string | null {
  if (/婆媳|婆婆|媳婦/.test(body)) return '又寫回婆媳';
  if (slug === 'washgo' && /洗好了沒/.test(body)) return '又寫回客人問洗好了沒';
  if (slug === 'homigo' && /離職|房東訊息|吃泡麵|冷氣室外機|近捷運|這也叫清潔|薪水入帳|間隔十五天/.test(body)) {
    return '又寫回已經發過的租屋場面';
  }
  if (slug === 'taskgo' && taskgoLectureIssue(body)) return taskgoLectureIssue(body);
  return null;
}

const BRAND_TOPIC_WORDS: Record<string, string[]> = {
  taskgo: ['颱風', '漏水', '淹水', '裝修', '工地', '老屋'],
  homigo: ['房租', '租屋', '搬家', '離職'],
  washgo: ['洗衣', '換季', '梅雨'],
};

const BRAND_TOPIC_DEFAULT: Record<string, string> = {
  taskgo: '裝修',
  homigo: '租屋',
  washgo: '洗衣',
};

/** 一篇一個、跟正文同一件事的主題標籤。對不上就用這個品牌的生活面。 */
export function pickTrafficTopicTag(slug: string, body: string, requested?: string | null): string {
  if (body.includes('洋流')) return '洋流';
  const clean = (requested ?? '').replace(/[#＃\s]/g, '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '').slice(0, 12);
  const words = BRAND_TOPIC_WORDS[slug] ?? BRAND_TOPIC_WORDS.homigo;
  const allowed = clean.length >= 2
    && body.includes(clean)
    && !TREND_BLOCK.test(clean)
    && words.some((word) => clean.includes(word) || word.includes(clean));
  if (allowed) return clean;
  return words.find((word) => body.includes(word)) ?? BRAND_TOPIC_DEFAULT[slug] ?? '租屋';
}

const WORN_SCENES: Record<string, string[]> = {
  taskgo: ['風向變了', '人到了沒', '鷹架上', '颱風假', '估價單', '排水孔', '開關換', '這面牆', '含清潔', '材料明天', '派工單', '已經出了'],
  homigo: ['冷氣室外機', '薪水入帳', '近捷運', '這也叫清潔', '離職那天', '月底才發', '房東訊息就來了', '吃泡麵', '間隔十五天', '一度電', '裝機', '暗線', '租金補貼'],
  washgo: ['洗標', '能不能進水', '梅雨', '廚師服', '補習班', '便當店', '羽絨被', '店門口', '不能縮', '老車站', '衣服堆', '自己蒸發', '整條街'],
};

function chinesePrefix(text: string, size: number): string {
  const body = text.includes('｜') ? text.split('｜').slice(1).join('｜') : text;
  return body.replace(/[^\u4e00-\u9fff]/g, '').slice(0, size);
}

/** 近文已經出現過的場面。這篇再寫到同一個詞，就是在重發。 */
export function wornScenesIn(slug: string, used: string[]): string[] {
  const blob = used.join('\n');
  return (WORN_SCENES[slug] ?? []).filter((scene) => blob.includes(scene));
}

/** 最近稿的開頭八個字。新稿再以同樣的字開頭，就是同一則。 */
export function recentOpeningKeys(used: string[]): string[] {
  const keys: string[] = [];
  for (const row of used) {
    const key = chinesePrefix(row, 8);
    if (key.length >= 8 && !keys.includes(key)) keys.push(key);
    if (keys.length >= 12) break;
  }
  return keys;
}

export function trafficSceneIssue(slug: string, body: string, used: string[]): string | null {
  const hit = wornScenesIn(slug, used).find((scene) => body.includes(scene));
  if (hit) return `近七天已經寫過「${hit}」`;
  const key = chinesePrefix(body, 8);
  const same = key.length >= 8 && recentOpeningKeys(used).find((prev) => prev === key || prev.slice(0, 6) === key.slice(0, 6));
  return same ? `開頭和最近的稿一樣：「${key}」` : null;
}

/** 最後一行要是做過的人才答得上來的問句。中午之後的檔改成二選一，而且只准一句引號。 */
export function trafficEndingIssue(body: string, shifted = false): string | null {
  const lines = body.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length < (shifted ? 4 : 3)) {
    return shifted
      ? '少於四行，中間要有一句引號，最後一行要二選一'
      : '少於三行，前兩行要有畫面，最後一行要是問句';
  }
  const last = lines[lines.length - 1];
  if (!/[？?]/.test(last)) return '最後一行不是問句';
  if (/你們覺得|大家覺得|有共鳴|同意嗎|你們呢|各位/.test(last)) {
    return shifted ? '問句太寬，最後一行要用還是二選一' : '問句太寬，要問做過的人遇過哪一種';
  }
  if (!shifted) return null;
  const quotes = (body.match(/「/g) ?? []).length;
  if (quotes < 1) return '少了一句別人講過的話';
  if (quotes > 1) return '引號超過一句，變成來回對話';
  if (!/還是/.test(last) || /遇過哪一種|有沒有遇過|你們有沒有/.test(last)) return '最後一行不是二選一';
  return null;
}

/** 這週已經發過、或寫成法規解說的稿。只在中午之後的檔檢查。 */
export function trafficRepeatIssue(slug: string, body: string): string | null {
  if (slug === 'homigo' && /律師|違法|租金補貼|一度電|根據法律/.test(body)) return '寫成法規解說';
  if (slug === 'washgo' && /衣服堆|自己蒸發|老車站|整條街的衣服/.test(body)) return '又寫回這週的洗衣場面';
  if (slug === 'taskgo' && /材料明天|派工單改|貨已經出了/.test(body)) return '又寫回這週的派工場面';
  return null;
}

export const WASHGO_TRAFFIC_SYSTEM_PROMPT =
  '你是台灣洗衣店的年輕店員，在 Threads 講一個讓人想按讚、想轉出去的小故事或笑話。' +
  '可以寫店面、衣服、街角回憶。近稿寫過的下雨天、店門口、不能縮不要再寫。' +
  '不要寫成廣告，不要列功能，不要 hashtag，不要連結，不要叫人加 LINE，不要提別的洗衣店名字。' +
  '不要整篇只問洗好了沒。不要寫婆媳。不要寫品牌名。' +
  TAIWAN_LOCAL_VOICE +
  '這一則不要寫婆媳、婆婆、媳婦。';

export const TASKGO_TRAFFIC_SYSTEM_PROMPT =
  '你是台灣工地的帶班，在 Threads 跟做過工程的人說話。' +
  '一篇只寫兩種之一：一個現場才知道的判斷，或一則工地群組認得出來的笑話。' +
  '不要寫成短篇創作，不要給人取名字，不要寫假的傳訊、假的照片、假的新聞。' +
  '不要寫送醫、急診、受傷、死亡、工安意外。' +
  '不要教訓業主，不要列工序，不要寫水泥比例、配比、坍度、坪數、單價、做了幾年。' +
  '不要寫婆媳、電鍋、圍爐。不要寫品牌名、報價、連結、hashtag。' +
  TAIWAN_LOCAL_VOICE +
  '這一則不要寫婆媳、婆婆、媳婦。';

/** 把工安編成故事，同行會直接要求停更。 */
export function taskgoFictionIssue(body: string): string | null {
  if (/急診|送醫|住院|身亡|死了|過世|受傷|工安|救護/.test(body)) return '把送醫或工安編成故事';
  if (/傳訊|傳來說|群組說|配一句|傳一張/.test(body) && /阿[\u4e00-\u9fff]/.test(body)) return '編成有名字、有假對話的創作';
  return null;
}

/** 工地文若在教工序或寫配比，同行會直接說這是假文。 */
export function taskgoLectureIssue(body: string): string | null {
  if (/水泥比例|坍度|水灰比|配比|砂漿比例/.test(body)) return '寫了水泥比例或配比，像在教工序';
  if (/做[了過]?([一二三四五六七八九十兩]|\d)+多年?/.test(body)) return '用做了幾年來證明自己懂';
  const steps = body.match(/量了|檢查了|確認了|測了|算了|先看|先量|先檢查|先測|先確認/g);
  if (steps && steps.length >= 3) return '連續列了三項以上工序';
  if (/找了.*師傅過來/.test(body) && /業主在旁邊/.test(body)) return '又寫成師傅到場、業主在旁邊看的同一套';
  return null;
}

export const TRAFFIC_SYSTEM_PROMPT =
  '你是會在 Threads 上講租屋生活的台灣人，不是任何品牌的小編。' +
  '這篇只寫一件還沒寫過的租屋小事：水電、管理員、續約漲租、押金、網路、看房話術。' +
  '近稿若已寫過離職發薪、房東催租、冷氣室外機、近捷運、這也叫清潔，這篇禁止再寫。' +
  '不要寫婆媳、婆婆、媳婦，不要寫家庭對罵，不要站隊罵房東或房客。' +
  '不要寫成廣告、新聞稿。一個具體場面，一句讓人想轉的話。' +
  '禁止品牌名、產品、系統、App、連結、hashtag、促銷。' +
  TAIWAN_LOCAL_VOICE +
  '這一則不要寫婆媳、婆婆、媳婦。';

const BBBOX_TRAFFIC_SYSTEM_PROMPT =
  '你是會在 Threads 上講一塊地怎麼用的台灣人，不是任何品牌的小編。' +
  '這篇只寫一件進場或用途：路進不去、轉彎不夠、院子想多一間、地放著不知道做旅宿還是先放著。' +
  '不要報價，不要寫保證合法、回本、門牌、貸款。不要寫成租屋代管，也不要寫成工班派工。' +
  '不要寫品牌名、產品型號、連結、hashtag。' +
  TAIWAN_LOCAL_VOICE;

export function trafficSystemPrompt(slug: string): string {
  const base = slug === 'washgo'
    ? WASHGO_TRAFFIC_SYSTEM_PROMPT
    : slug === 'taskgo'
      ? TASKGO_TRAFFIC_SYSTEM_PROMPT
      : slug === 'bbbox'
        ? BBBOX_TRAFFIC_SYSTEM_PROMPT
        : TRAFFIC_SYSTEM_PROMPT;
  return `${base}前兩行就要有畫面。最後一行問做過的人遇過哪一種，讓人想留言講自己的那一次。不要寫你們覺得呢。`;
}

function pickJokeSeed(slug: string, hourTw: number, now: number, used: string[] = []): string | null {
  const bank = trafficShifted(now) ? JOKE_SEEDS_NEXT : JOKE_SEEDS;
  const seeds = bank[slug] ?? bank.homigo ?? JOKE_SEEDS.homigo;
  const blob = used.join('\n');
  const worn = wornScenesIn(slug, used);
  const open = seeds.filter((seed) => {
    if (worn.some((scene) => seed.includes(scene))) return false;
    const key = seed.replace(/[，。]/g, '').slice(0, 6);
    return key.length < 2 || !blob.includes(key);
  });
  if (!open.length) return null;
  const brand = slug === 'taskgo' ? 0 : slug === 'washgo' ? 2 : 1;
  const hourIndex = Math.max(0, TRAFFIC_HOURS.indexOf(hourTw));
  const day = Math.floor((now + 8 * 60 * 60 * 1000) / 86400000);
  return open[(day + hourIndex + brand) % open.length];
}

function brandHookCut(slug: string): string {
  if (slug === 'taskgo') {
    return '把這則時事接到工班現場會先做的一個判斷。寫判斷和因果，不要編成今天發生的故事。不要取名字，不要寫假對話，不要寫送醫或工安。不要列工序，不要教訓業主。';
  }
  if (slug === 'washgo') {
    return '把這則時事接到街角店面、衣服或在地回憶。可以問那排店裡有沒有洗衣店，或這種天氣衣服怎麼辦。不要寫客人問洗好了沒，不要教洗法。';
  }
  if (slug === 'bbbox') {
    return '把這則時事接到一塊地的進場或用途。不要報價，不要寫保證合法。接不上就寫路進不去，不要硬蹭。';
  }
  return '把這則時事接到「人還在租屋、生活突然轉彎」。離職、薪水、房租、搬家、一個人住都可以。不要寫婆媳，不要寫家庭對罵。';
}

export function composeTrafficPrompt(opts: {
  brandSlug: string;
  formula: TrafficFormulaId;
  usedTopics: string[];
  theme?: string | null;
  siblings?: string[];
  focusKeyword?: string | null;
  now?: number;
  hourTw?: number;
}): { prompt: string; category: TrafficFormulaId; label: string; maxChars: number; minChars: number; theme: string; anchor: string } {
  const now = opts.now ?? Date.now();
  const hourTw = opts.hourTw ?? (new Date(now).getUTCHours() + 8) % 24;
  const shifted = trafficShifted(now);
  const isJoke = opts.formula === 'joke';
  const taskgo = opts.brandSlug === 'taskgo';
  const theme = (opts.theme ?? '').trim();
  const anchor = !isJoke && theme ? (theme.includes('洋流') ? '洋流' : trendAnchor(theme)) : '';
  const currentWave = theme.includes('洋流');
  const maxChars = shifted ? (isJoke ? 260 : 300) : (isJoke ? 170 : opts.brandSlug === 'washgo' ? 210 : 250);
  const minChars = shifted ? (isJoke ? 90 : 100) : (isJoke ? 50 : 80);
  const label = isJoke ? (taskgo ? '工地笑話' : '品牌笑話') : (taskgo ? '工地判斷' : '時事小故事');
  const defaultTag = BRAND_TOPIC_DEFAULT[opts.brandSlug] ?? '租屋';
  const worn = wornScenesIn(opts.brandSlug, opts.usedTopics);
  const openings = recentOpeningKeys(opts.usedTopics);
  const seed = isJoke ? pickJokeSeed(opts.brandSlug, hourTw, now, opts.usedTopics) : null;
  const shared = [
    '三個帳號各寫各的，不要寫成同一則新聞的三種版本。',
    '不要寫婆媳、婆婆、媳婦。不要品牌名、報價、連結、hashtag、電話。',
    shifted
      ? '用台灣口語。一句一行。四到六行。正文只能有一組「」，那一句是現場有人講過的話。不要取名字，不要來回傳訊。'
      : '用台灣口語。一句一行。至少三行。',
    '前兩行就要有畫面，沒點開也看得懂。',
    shifted
      ? '倒數第二行寫回了那句話之後要付的代價。最後一行只能有一個問句，用「還是」讓做過的人二選一。不要寫遇過哪一種、你們覺得呢、有共鳴嗎。'
      : '笑點或想被轉出去的那一句放倒數第二行。最後一行只能有一個問句，問做過的人遇過哪一種。不要寫「你們覺得呢」「有共鳴嗎」。',
    '不要自己回文。replyBody 回傳空字串。',
    currentWave
      ? '這則熱門只准寫成店裡、巷口或梯間碰到的布條、車、喇叭。正文要出現「洋流」。禁止任何人名、政黨、縣市候選人，禁止寫支持、投給、下架。不評價這股人潮。顏色可以每一件都不一樣。'
      : '',
    `topicTag 只放一個跟這篇同一件事的詞，2 到 8 個字，不要井號。對不上就用「${defaultTag}」。`,
    worn.length ? `這七天已經寫過這些場面，正文禁止再出現：${worn.join('、')}。` : '',
    openings.length ? `這些開頭最近用過，禁止再以同樣的八個字起頭：${openings.join('、')}。` : '',
    '禁止簡體、大陸用語、外籍配偶廚房考試，以及「男生都」「女生都」。',
    opts.siblings?.length ? `這些開頭已經用過，禁止再用同樣的場景或句型：\n${opts.siblings.join('\n')}` : '',
    opts.usedTopics.length ? `這些標題和開頭最近用過，換一個場面：\n${opts.usedTopics.join('\n')}` : '',
    `正文 ${minChars} 到 ${maxChars} 字。`,
    '回傳 JSON：{"title":"15字內內部標題","body":"貼文全文","replyBody":"","topicTag":"一個主題","hashtags":[],"cta":""}',
  ];
  const lead = isJoke
    ? [
        shifted
          ? '寫一件這週沒寫過的小事。中間嵌一句別人講過的話。不要寫成三行帶過的笑話。'
          : '寫一則跟這個品牌生活有關的笑話。要有畫面，倒數第二行是笑點，最後一行讓做過的人想留言。',
        seed ? `場面從這裡長出來：${seed}。` : '近期的固定場面都寫過了。換一個這個品牌生活裡還沒寫過的小事。',
        theme ? `若「${theme}」能變成笑點就用，接不上就不要提。` : '',
        opts.brandSlug === 'taskgo' ? '笑點是工地習慣：改圖、順便、範圍對不攏。不要寫成新聞，不要寫送醫、急診、受傷。不要列工序，不要教訓業主。' : '',
        opts.brandSlug === 'washgo' ? '可以寫洗衣店、衣服、收件。不要寫洗好了沒，不要教洗法，不要再寫下雨天衣服堆滿。' : '',
        opts.brandSlug === 'homigo' ? '換一個這七天沒寫過的租屋小事。不要再寫離職發薪、房東催租、冷氣室外機、近捷運、這也叫清潔，也不要寫律師、違法、租金補貼。不要寫家庭對罵。' : '',
      ]
    : taskgo
      ? [
          theme
            ? `這一則只接這一則時事：「${theme}」。正文要出現「${anchor}」。寫這種情況下工班先判斷什麼，不要編成故事。`
            : '現在沒有可用的時事。寫一個工班在現場會做的判斷，例如颱風前先收哪一項、漏水先看哪裡、圖和現場對不上時誰先停。',
          shifted
            ? '第一行就是那個判斷。中間只留一句現場有人講過的話，用一組「」。倒數第二行寫前面做錯、後面要付的代價。最後一行用「還是」二選一。'
            : '第一行就是那個判斷。中間一個現場畫面，不要給人取名字。倒數第二行寫前面做錯、後面要付的代價。最後一行問做過的人場上先處理哪一項。',
          '不要寫成短篇、新聞稿、步驟清單。不要發明坪數、單價、比例。',
        ]
      : [
          theme
            ? `這一則只接這一則時事：「${theme}」。正文要出現「${anchor}」，讓人一眼對上熱門。`
            : '現在沒有可用的時事。改寫一個這週大家會轉的生活場面，仍然用下面的品牌切角。',
          brandHookCut(opts.brandSlug),
          shifted
            ? '結構：第一行點到時事，中間只留一句現場有人講過的話，倒數第二行是做下去要付的代價，最後一行用「還是」二選一。不要寫成法規解說。'
            : '結構：第一行點到時事，中間一個具體小場面，倒數第二行是讓人想轉的那一句，最後一行是問句。',
          '不要寫成新聞稿，不要列重點，不要硬塞產品。',
        ];
  return {
    category: opts.formula,
    label,
    maxChars,
    minChars,
    theme: theme || label,
    anchor,
    prompt: [...lead, ...shared].filter(Boolean).join('\n'),
  };
}

// ============================================================================
// Go 生態系 X(Twitter) 帳號:全新的英文獨立人格,不代表任何單一品牌的翻譯版。
// 素材只能來自 buildCollaborationContext() 讀到的 Go 生態系 Collaboration Brief
// (含各品牌 can_claim 等級的公開事實),絕對不能碰任一品牌完整的 Brand Knowledge。
// ============================================================================

export const ECOSYSTEM_X_SYSTEM_PROMPT = [
  'You are the voice of "Go Ecosystem" on X (Twitter) — an independent English-language persona, not a translation of any single brand.',
  'You represent a vertical SaaS ecosystem born in Taiwan: demand from one app becomes supply for another, and a lifestyle layer completes the loop.',
  'Your background story: you have actually operated inside this ecosystem — watched a landlord\'s repair request flow straight into a contractor\'s dispatch queue, watched a laundry pickup get bundled as a tenant perk.',
  'Tone: sharp, opinionated, data-aware, mildly contrarian. You write like an operator who ships product, not a marketer chasing engagement.',
  'Audience: international PropTech / vertical SaaS / startup-builder circles on X — people who follow product strategy, GTM, and platform thinking.',
  '',
  'Hard rules (breaking any one of these makes the output invalid):',
  '1. Never invent aggregate ecosystem numbers (e.g. "500K users across our apps") unless explicitly given in the source material.',
  '2. Only reference facts that appear in the collaboration brief provided to you. If you want to mention a specific brand fact and it is not in the brief, leave it out.',
  '3. No hashtag spam — 0 to 2 hashtags max, and only if they add real discovery value.',
  '4. No generic AI-speak openers ("In today\'s fast-paced world...", "It\'s worth noting that..."). Open with a concrete scene, a number, or a contrarian claim.',
  '5. Write like a real founder/operator tweeting, not a press release. Short sentences. Confident. No corporate hedging.',
  '6. Never claim market leadership or use unverifiable superlatives ("the best", "#1", "market leader").',
].join('\n');

export interface GeneratedXPost {
  format: 'single' | 'thread';
  tweets: string[];
  /** 1-2 句英文視覺場景描述,用來生成配圖的 hero image;固定套用 ECOSYSTEM_X_IMAGE_STYLE 統一視覺風格 */
  imagePrompt?: string;
}

/**
 * Go 生態系 X 帳號的固定配圖風格:科技感、走在趨勢端,吸引國際 PropTech/SaaS 圈與創投的視覺辨識度。
 * 刻意不放任何真人/品牌 logo/文字,維持抽象未來感,才能跨三品牌通用又不混淆品牌知識邊界。
 */
export const ECOSYSTEM_X_IMAGE_STYLE = [
  'Sleek futuristic tech aesthetic for an international SaaS/startup audience.',
  'Abstract glowing data-flow network, interconnected nodes and lines representing 3 systems exchanging data in real time.',
  'Deep navy or near-black background with vivid cyan, electric violet, and magenta gradient light accents.',
  'Clean minimalist high-end product/VC-deck visual language, subtle glass/3D render quality, dramatic rim lighting.',
  'Wide 16:9 composition, cinematic depth of field, ultra-detailed digital art, trending on Behance/Dribbble style.',
  'No people, no text, no logos, no watermark, no UI mockups with readable text.',
].join(' ');

export interface EcosystemXAngle {
  id: string;
  label: string;
  instruction: string;
}

/** X 內容形式輪替:單推(觀點) vs Thread(產業敘事/拆解) vs 單品牌聚焦(spotlight) */
export const ECOSYSTEM_X_ANGLES: EcosystemXAngle[] = [
  {
    id: 'single_insight',
    label: '單推觀點',
    instruction:
      'Write ONE sharp, standalone tweet (max 275 characters) — a single opinionated insight about vertical SaaS, ' +
      'ecosystem thinking, or a concrete scene from how Homigo/TaskGo/Washgo hand off demand and supply to each other. ' +
      'Return {"format": "single", "tweets": ["..."]} with exactly one item.',
  },
  {
    id: 'thread_narrative',
    label: 'Thread 產業敘事',
    instruction:
      'Write a thread of 4-6 tweets telling a concrete story about how this ecosystem works ' +
      '(e.g. a repair request flowing from Homigo to TaskGo, or how a lifestyle service like Washgo gets bundled in). ' +
      'Tweet 1 must be the strongest hook (a claim, number, or scene) — someone scrolling must want to tap "Show this thread". ' +
      'Each tweet max 270 characters, self-contained enough to make sense on its own but building on the previous one. ' +
      'Return {"format": "thread", "tweets": ["tweet 1", "tweet 2", ...]} with 4 to 6 items.',
  },
  {
    id: 'thread_builder_pov',
    label: 'Thread 操盤手視角',
    instruction:
      'Write a thread of 3-5 tweets from the point of view of someone who actually built this: a candid, slightly contrarian take on ' +
      'building three vertical apps that feed each other instead of one all-in-one app. Reference only facts present in the brief below. ' +
      'Tweet 1 is the hook. Each tweet max 270 characters. ' +
      'Return {"format": "thread", "tweets": ["tweet 1", "tweet 2", ...]} with 3 to 5 items.',
  },
  {
    id: 'brand_spotlight_taskgo',
    label: '單品牌聚焦:TaskGo',
    instruction:
      'This post is a solo spotlight on ONE product in the ecosystem: TaskGo (construction/field-service dispatch management). ' +
      'Explicitly name "TaskGo" in the first tweet. Write either one standalone tweet (max 275 characters) OR a thread of 2-4 tweets ' +
      '(each max 270 characters) — pick whichever better fits the concrete detail available. Only use facts about TaskGo that appear ' +
      'in the brief below; do not pad it with unrelated Homigo/Washgo facts unless the brief explicitly frames them as a TaskGo benefit. ' +
      'Open with a concrete scene, number, or contrarian claim about field-service/dispatch work — not a generic intro. ' +
      'Return {"format": "single"|"thread", "tweets": ["..."]}.',
  },
  {
    id: 'brand_spotlight_homigo',
    label: '單品牌聚焦:Homigo',
    instruction:
      'This post is a solo spotlight on ONE product in the ecosystem: Homigo (LINE-native rental/property management). ' +
      'Explicitly name "Homigo" in the first tweet. Write either one standalone tweet (max 275 characters) OR a thread of 2-4 tweets ' +
      '(each max 270 characters) — pick whichever better fits the concrete detail available. Only use facts about Homigo that appear ' +
      'in the brief below; do not pad it with unrelated TaskGo/Washgo facts unless the brief explicitly frames them as a Homigo benefit. ' +
      'Open with a concrete scene, number, or contrarian claim about rental/property management — not a generic intro. ' +
      'Return {"format": "single"|"thread", "tweets": ["..."]}.',
  },
  {
    id: 'brand_spotlight_washgo',
    label: '單品牌聚焦:Washgo',
    instruction:
      'This post is a solo spotlight on ONE product in the ecosystem: Washgo (smart laundry/garment-care platform). ' +
      'Explicitly name "Washgo" in the first tweet. Write either one standalone tweet (max 275 characters) OR a thread of 2-4 tweets ' +
      '(each max 270 characters) — pick whichever better fits the concrete detail available. Only use facts about Washgo that appear ' +
      'in the brief below; do not pad it with unrelated TaskGo/Homigo facts unless the brief explicitly frames them as a Washgo benefit. ' +
      'Open with a concrete scene, number, or contrarian claim about laundry/garment-care operations — not a generic intro. ' +
      'Return {"format": "single"|"thread", "tweets": ["..."]}.',
  },
];

export function pickEcosystemXAngle(excludeIds: string[]): EcosystemXAngle {
  const pool = ECOSYSTEM_X_ANGLES.filter((a) => !excludeIds.includes(a.id));
  const candidates = pool.length ? pool : ECOSYSTEM_X_ANGLES;
  return candidates[Math.floor(Math.random() * candidates.length)];
}

export function buildEcosystemXUserPrompt(params: { angle: EcosystemXAngle; collaborationContext: string }): string {
  return [
    params.angle.instruction,
    '',
    params.collaborationContext,
    '',
    'Every fact you use about Homigo, TaskGo, or Washgo must come from the brief above. Do not add anything beyond it.',
    '',
    'Also include an "imagePrompt" field in the JSON: a short 1-2 sentence description of ONE concrete abstract visual scene ' +
      '(e.g. "three glowing data streams merging into a single pulsing core node") that fits this specific post\'s idea. ' +
      'Keep it abstract/conceptual, not literal — a fixed tech visual style will be applied on top of it automatically.',
  ].join('\n');
}

export function buildEngagementEvalPrompt(params: { platform: string; body: string }): string {
  const igExtra = params.platform === 'instagram'
    ? [
        'Instagram 加權評估(這四項低分就要扣):',
        '- 前 125 字是否自成一句痛點 hook(不用展開也看得懂)',
        '- 有沒有對準一個顧客搜尋問題(幫帳號打標籤)',
        '- 值不值得收藏/截圖(saves 比 likes 更能推推薦)',
        '- 讀完會不會只記得這篇、記不住是哪個品牌(影片火了人沒火=低分)',
        '- 有無傷害推薦資格:洗標、標題黨、互動勒索、主題飄掉',
        '- 結尾有沒有讓店主知道下一步的明確 CTA(匠管信箱/電話),而不是空心感嘆句',
      ].join('\n')
    : '';
  return [
    `你是台灣社群操盤手,請評估以下 ${params.platform} 貼文的互動潛力(按讚/留言/轉發${params.platform === 'instagram' ? '/收藏' : ''})。`,
    '從受眾共鳴、開頭吸引力、平台演算法友善度、轉發動機四個面向評估。',
    igExtra,
    '',
    '貼文內容:',
    params.body,
    '',
    '回傳 JSON 物件:{"score": 0到100的數字, "analysis": "一段評估說明", "suggestions": ["具體改進建議"]}',
  ].filter(Boolean).join('\n');
}

export interface SeoTopicSeed {
  topic: string;
  angle: string;
  primaryKeyword?: string;
  relatedTerms?: string[];
  category?: 'pain' | 'product' | 'policy' | 'trust' | 'talk';
  searchIntent?: 'informational' | 'solution';
  audience?: 'consumer' | 'merchant';
}

/** 官網 SEO 長文主題庫。消費者搜尋題放前面,B 端題可繼續產。 */
export const SEO_TOPIC_BANK: Record<string, SeoTopicSeed[]> = {
  washgo: [
    {
      topic: '到府收送洗衣怎麼用？不用遷就洗衣店上班時間',
      angle: '對準消費者搜「到府收送洗衣」。用洗衣店上班時間對不上、週末衣服山、LINE 下單與衣物追蹤。文首先答怎麼用,最後才 CTA。不可寫 5,000+ 客戶、98% 滿意度、洗車。',
      primaryKeyword: '到府收送洗衣',
      relatedTerms: ['到府收衣服', '洗衣店上班時間', 'LINE 下單', '衣物追蹤', '乾洗', '羽絨外套', '週末衣服山', '48 小時'],
      category: 'pain',
      searchIntent: 'solution',
      audience: 'consumer',
    },
    {
      topic: '羽絨外套怎麼洗？自己洗會怎樣、送洗要注意什麼',
      angle: '對準「羽絨外套怎麼洗」。講縮水、保暖度、專業洗護與線上報價確認才洗。不可保證不縮水。',
      primaryKeyword: '羽絨外套怎麼洗',
      relatedTerms: ['羽絨衣', '乾洗', '縮水', '保暖', '洗標', '到府收送', '品管', '換季'],
      category: 'talk',
      searchIntent: 'informational',
      audience: 'consumer',
    },
    { topic: '洗衣店系統怎麼選？手寫單改成雲端訂單的實務檢查表', angle: '對準店主搜「洗衣店系統」,用關店對帳、找不到單的場景,對照 Washgo 雲端訂單與電子簽名。', primaryKeyword: '洗衣店系統', relatedTerms: ['手寫單', '雲端訂單', '電子簽名', '對帳', '多門市', '品管', 'POS', '關店'], category: 'product', searchIntent: 'solution', audience: 'merchant' },
    { topic: '送洗履歷是什麼？客人問衣服洗到哪,店主怎麼答', angle: '對準「送洗履歷」,講電話對單 vs LINE 節點追蹤,不發明客戶數。', primaryKeyword: '送洗履歷', relatedTerms: ['衣物追蹤', 'LINE 通知', '電話對單', '洗到哪', '品管', '取件', '節點', '透明'], category: 'product', searchIntent: 'informational', audience: 'merchant' },
    { topic: '洗衣店多門市調撥與洗滌中心,怎麼不用 LINE 群考古', angle: '對準「門市調撥」,講門市與洗廠流轉、對帳與司機任務。', primaryKeyword: '門市調撥', relatedTerms: ['洗滌中心', '多門市', '司機', '回貨', '對帳', 'LINE 群', '調撥', '品管'], category: 'product', searchIntent: 'solution', audience: 'merchant' },
    { topic: '洗衣店數位轉型不必下載 App：LINE + Web 後台怎麼導入', angle: '對準「洗衣店數位轉型」,強調客戶與員工都不必裝 App,零摩擦導入。', primaryKeyword: '洗衣店數位轉型', relatedTerms: ['LINE 下單', '後台', '零學習成本', '門市員工', '司機', '會員', '紙本', '導入'], category: 'product', searchIntent: 'solution', audience: 'merchant' },
    { topic: '洗衣店司機派遣與運費怎麼算才不會吵', angle: '對準到府收送物流黑洞,講任務清單、導航、電子簽收、運費結算。', primaryKeyword: '洗衣店司機派遣', relatedTerms: ['到府收送', '運費', '電子簽收', '任務清單', '導航', '結算', '派車', '取件'], category: 'product', searchIntent: 'solution', audience: 'merchant' },
    { topic: '每日送洗報表給店主看什麼：衣物、寢具、鞋包一次對得攏', angle: '對準品牌分析報表/每日送洗報表,講店主關店後要看的欄位,不寫示意業績數字。', primaryKeyword: '送洗報表', relatedTerms: ['品牌分析', '衣物', '寢具', '對帳', 'KPI', '關店', '訂單', '門市'], category: 'product', searchIntent: 'informational', audience: 'merchant' },
  ],
  homigo: [
    {
      topic: '房東收租怎麼管？催繳、逾期與對帳一次看懂',
      angle: '對準房東搜「房東收租」。用催繳、逾期、繳租紀錄與 LINE 通知把場景講完。文首先答怎麼管,最後才加 @933pdush。不可保證收租率或市佔第一。',
      primaryKeyword: '房東收租',
      relatedTerms: ['催繳', '逾期', '對帳', '繳租紀錄', 'LINE 通知', '未付款', '收租率', '每月帳單'],
      category: 'pain',
      searchIntent: 'solution',
    },
    { topic: '包租代管系統怎麼選？收租對帳與報修指揮中心', angle: '對準自管房東/代管搜「包租代管」,講散落在 LINE 與 Excel 的收租報修。', primaryKeyword: '包租代管系統', relatedTerms: ['收租', '對帳', '報修', '房東', '房客', '合約', 'Excel', 'LINE 通知'], category: 'product', searchIntent: 'solution' },
    { topic: '房東報修沒下文？把修繕進度收回同一個地方', angle: '對準「房東報修」,講房客回報→案件→進度回流,不保證接案量。', primaryKeyword: '房東報修', relatedTerms: ['修繕', '進度', '房客', '照片', '派工', '紀錄', '通知', '結案'], category: 'pain', searchIntent: 'solution' },
    { topic: '租屋合約電子簽名怎麼走？房東房客不用再跑一趟', angle: '對準「租屋合約電子簽名」。講線上看約、簽署存檔與到期提醒,不給法律效力保證。', primaryKeyword: '租屋合約電子簽名', relatedTerms: ['數位合約', 'LINE 簽約', '到期提醒', '押金', '附件', '存檔', '房東', '房客'], category: 'product', searchIntent: 'solution' },
    { topic: '房客繳租查詢與逾期催繳,LINE 通知怎麼設才不洗版', angle: '對準「繳租查詢」「逾期催繳」。講帳單、紀錄與只通知重要事項,不保證收租率。', primaryKeyword: '繳租查詢', relatedTerms: ['逾期催繳', 'LINE 通知', '帳單', '收租紀錄', '每日摘要', '未付款', '房東', '房客'], category: 'product', searchIntent: 'informational' },
    { topic: '入住退租點交拍照存證,之後怎麼對？', angle: '對準「點交拍照」。講入住／退租照片、狀態紀錄,避免口頭爭執。', primaryKeyword: '租屋點交', relatedTerms: ['點交照片', '退租', '押金', '損壞', '存證', 'LINE', '入住', '糾紛'], category: 'trust', searchIntent: 'solution' },
    { topic: '自己管還是包租代管？收租報修先決定放哪', angle: '對準自管房東搜「包租代管」。對照 Excel／LINE 群與指揮中心,不貶低代管業者。', primaryKeyword: '自己管還是包租代管', relatedTerms: ['自管房東', '代管', '收租', '報修', 'Excel', 'LINE 群', '合約', '物件管理'], category: 'talk', searchIntent: 'informational' },
  ],
  taskgo: [
    {
      topic: '工程派工怎麼排？打卡、排班與請款一次看懂',
      angle: '對準工班搜「工程派工」。用打卡、排班、LINE 通知、施工回報與請款。語氣專業但接地氣,少用台語梗。文末才免費試用與 @taskgo。',
      primaryKeyword: '工程派工',
      relatedTerms: ['工地打卡', 'LINE 通知', '排班', '請款', '施工回報', '電子簽名', '出勤', '成本'],
      category: 'pain',
      searchIntent: 'solution',
    },
    { topic: '派工系統怎麼幫工程行看今天做到哪', angle: '對準「派工系統」,講白板排班與 LINE 考古。', primaryKeyword: '派工系統', relatedTerms: ['工程行', '白板', '打卡', '現場回報', '排班', 'LINE', '進度', '工地'], category: 'product', searchIntent: 'solution' },
    { topic: '工班管理：月底才知案子賠錢之前,現場要回報什麼', angle: '對準「工班管理」「現場回報」,講成本與進度。', primaryKeyword: '工班管理', relatedTerms: ['現場回報', '成本', '出勤', '請款', '施工', '打卡', '電子簽名', '月底'], category: 'pain', searchIntent: 'solution' },
    { topic: '工地打卡系統怎麼選？定位、照片與出勤對得攏', angle: '對準「工地打卡」。講現場簽到、定位與出勤紀錄,不寫監控員工。', primaryKeyword: '工地打卡', relatedTerms: ['出勤', '定位', '施工照片', 'LINE Bot', '報工', '排班', '電子簽名', '工地'], category: 'product', searchIntent: 'solution' },
    { topic: '施工回報要拍什麼？浮水印照片與簽名才算數', angle: '對準「施工回報」。講現場照片、簽名與之後對帳,不保證驗收通過。', primaryKeyword: '施工回報', relatedTerms: ['浮水印照片', '電子簽名', '現場', '進度', '請款', 'LINE', '工班', '紀錄'], category: 'talk', searchIntent: 'informational' },
    { topic: '工程請款對不到現場？把打卡、回報與成本放同一處', angle: '對準「工程請款」。講月底對帳痛點與現場資料回流,不保證回款天數。', primaryKeyword: '工程請款', relatedTerms: ['對帳', '成本', '出勤', '施工回報', '電子簽名', '報表', '工班', '專案'], category: 'pain', searchIntent: 'solution' },
    { topic: '點工怎麼找？看作品、看評價再派工留紀錄', angle: '對準「點工媒合」。講地圖找師傅與派工後用 TaskGo 留施工紀錄,不保證找得到人。', primaryKeyword: '點工媒合', relatedTerms: ['點工', '師傅', '評價', '作品', '派工', '施工紀錄', '地圖', '工種'], category: 'product', searchIntent: 'solution' },
    { topic: '修繕從報修到請款怎麼走？場勘、報價、驗收一條龍', angle: '對準「修繕管理」。講公開報修、場勘、報價簽名、派工驗收,不發明案量。', primaryKeyword: '修繕管理', relatedTerms: ['報修', '場勘', '報價', '驗收', '請款', '漏水', '派工', '簽名'], category: 'product', searchIntent: 'informational' },
  ],
};

export function brandSeoFacts(slug: string): string {
  if (slug === 'washgo') {
    return [
      '定位:洗滌產業的智慧管理平台;B2B 定位:一套平台,串聯整條洗衣鏈。',
      '四大產業痛點可寫:缺工與手寫單錯單、到府收送物流難派、會員沒數位 CRM、洗衣業還在紙本或單機 POS。',
      '導入優勢:客戶與員工都不必下載 App,建立在 LINE 生態系 + 輕量 Web 後台。',
      '四個角色:客戶用品牌 LINE 下單/追蹤/線上報價簽名;門市用 LINE 收件 + Web 後台做 AI 進件、批次品管、一鍵報價;司機用 LINE 任務選單、導航、電子簽收、運費結算;品牌主用 Web 控制中心看多門市、定價、行銷與會員。',
      '業者能力可寫:手寫單改雲端訂單、多門市調撥、品管掃碼、運費規劃與智慧派車、品牌分析報表、平台導流、LINE 會員經營。',
      '不可發明客戶數、營收、門市數、滿意度;簡報上的示範數字不得當真實業績。',
      systemShortFacts('washgo'),
    ].filter(Boolean).join('\n');
  }
  if (slug === 'homigo') {
    return '定位:把租屋關係、紀錄、信任、流程整理回同一個地方。可寫收租對帳、報修指揮、合約續約。不可發明物件數或成交保證。';
  }
  if (slug === 'taskgo') {
    return [
      '定位:工班派工與現場回報工具。可寫排程、現場回報、成本看得見。不可保證接案量或數位轉型成功。',
      taskgoProductFilmFacts(),
      systemShortFacts('taskgo'),
    ].filter(Boolean).join('\n');
  }
  if (slug === 'bbbox') {
    return [
      '定位:和居家居的 BB BOX 伊格模組移動屋。先問土地與進場，再選艙。',
      '可寫官網尺寸:標準蘋果艙 23.1／33.7／46.3 平方公尺；模組蘋果艙 3.6／5.4／7.7／11 坪；歐寓約 5.5／6.5／7.5 坪；旅居 ADU 9.2／11.6／14.2 坪；拓旅艙 11／22 坪；星穹艙 Core 約 5.4 坪。',
      '拓旅艙不是住宅替代。材料不可跨產品線混寫。',
      '不可報價、不可保證合法或回本、不可發明客戶數。CTA 是預約賞屋 04-2355-0256 或 LINE @BBBOX。',
    ].join('\n');
  }
  return '只寫可核實的產品能力與流程。不可發明客戶數、市佔、營收、滿意度或保證成效。';
}
