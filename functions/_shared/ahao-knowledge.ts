import { ALLIANCE_AI_SLIDES, type AllianceAiSlide } from '../../src/data/alliance-ai-deck';
import { zh } from '../../src/data/briefing-copy/zh';

export type AhaoScene = 'alliance' | 'taskgo';
export type AhaoLang = 'zh' | 'taigi';
export type AhaoDeck = 'alliance-1012' | 'alliance-ai';

export interface AhaoVideo {
  src: string;
  poster: string;
  vertical: boolean;
}

export interface AhaoPage {
  deck: AhaoDeck;
  at: number;
  title: string;
  body: string;
  image: string;
  video: AhaoVideo | null;
}

/** 匠管上場只帶派工、回報、請款、施工紀錄、媒體成績、匠城。用標題對頁，避免簡報插頁後對錯。 */
const TASKGO_TITLES = [
  '案源送上門，案子管得清楚',
  '你是不是也這樣',
  'TaskGo 媒體與社群成績單',
  '匠城出任務',
  '三個入口，案子自己送上門',
  '一張報修單走到請款',
  'PART 3｜案子怎麼管',
  '一個連結，師傅打開就能做',
  '施工前、中、後',
  '施工照片與結案畫面',
  '後台看每案做到哪',
  '報價與簽名',
  '做完就變成作品集',
  '客戶評分，廠商也評工班',
  '四個好處',
];

const ALLIANCE_VIDEO_BY_TITLE: Record<string, { src: string; vertical?: boolean }> = {
  操作示範: { src: '/briefings/alliance-1012/washgo.mp4?v=20261015c' },
  施工照片與結案畫面: { src: '/briefings/alliance-1012/jiangcheng.mp4', vertical: true },
};

function allianceImage(at: number): string {
  return `/briefings/alliance-1012/slides/s-${String(at).padStart(2, '0')}.jpg`;
}

function alliancePages(): AhaoPage[] {
  return zh.alliance.slides.map((slide, index) => {
    const at = index + 1;
    const clip = ALLIANCE_VIDEO_BY_TITLE[slide.title];
    const image = allianceImage(at);
    return {
      deck: 'alliance-1012' as const,
      at,
      title: slide.title,
      body: slide.notes,
      image,
      video: clip ? { src: clip.src, poster: image, vertical: Boolean(clip.vertical) } : null,
    };
  });
}

function taskgoPages(alliance: AhaoPage[]): AhaoPage[] {
  return TASKGO_TITLES.map((title) => {
    const page = alliance.find((item) => item.title === title);
    if (!page) throw new Error(`匠管簡報找不到：${title}`);
    return page;
  });
}

function aiBody(slide: AllianceAiSlide): string {
  const lines = [slide.notes];
  switch (slide.kind) {
    case 'cover':
      lines.push(slide.headline, slide.lead, slide.chips.join('、'));
      break;
    case 'points':
      lines.push(...slide.items.map((item) => `${item.title}：${item.body}`));
      break;
    case 'quote':
      lines.push(slide.quote, ...slide.aside);
      break;
    case 'brands':
      lines.push(slide.lead, slide.foot);
      for (const brand of slide.brands) {
        lines.push(`${brand.name}（${brand.role}）：${brand.items.join('、')}`);
      }
      break;
    case 'flow':
      lines.push(slide.foot, ...slide.steps.map((step) => `${step.title}：${step.body}`));
      break;
    case 'film':
      lines.push(slide.lead, ...slide.points);
      break;
    case 'shots':
      lines.push(slide.lead, ...slide.shots.map((shot) => shot.caption));
      break;
    case 'split':
      for (const column of slide.columns) {
        lines.push(column.title, ...column.items);
      }
      break;
    case 'editors':
      lines.push(slide.lead, ...slide.editors.map((editor) => `${editor.name}：${editor.line}`));
      break;
    case 'close':
      lines.push(slide.headline, ...slide.lines, ...slide.contact.map((item) => `${item.label} ${item.value}`));
      break;
    default:
      break;
  }
  return lines.filter(Boolean).join('\n');
}

function aiMedia(slide: AllianceAiSlide): { image: string; video: AhaoVideo | null } {
  if (slide.kind === 'film') {
    return {
      image: slide.poster,
      video: { src: slide.src, poster: slide.poster, vertical: true },
    };
  }
  if (slide.kind === 'shots') return { image: slide.shots[0]?.src ?? '', video: null };
  if (slide.kind === 'editors') return { image: slide.editors[0]?.portrait ?? '', video: null };
  return { image: '', video: null };
}

function aiPages(): AhaoPage[] {
  return ALLIANCE_AI_SLIDES.map((slide, index) => ({
    deck: 'alliance-ai' as const,
    at: index + 1,
    title: slide.title,
    body: aiBody(slide),
    ...aiMedia(slide),
  }));
}

const ALLIANCE_DECK = alliancePages();
const TASKGO_DECK = taskgoPages(ALLIANCE_DECK);
const AI_DECK = aiPages();

export function ahaoPages(scene: AhaoScene): AhaoPage[] {
  if (scene === 'taskgo') return TASKGO_DECK;
  return [...ALLIANCE_DECK, ...AI_DECK];
}

export function ahaoManuscript(scene: AhaoScene): string {
  return ahaoPages(scene).map((page) => (
    `[${page.deck} 第${page.at}頁] ${page.title}\n${page.video ? '這頁有影片，可以放給台下看。' : '這頁有投影片。'}\n${page.body}`
  )).join('\n\n');
}

export function findAhaoPage(scene: AhaoScene, deck: string, at: number): AhaoPage | undefined {
  return ahaoPages(scene).find((page) => page.deck === deck && page.at === at);
}
