import { pinyin } from 'pinyin-pro';

/** 圓形頭像用的八張嘴。smirk 只先載入，講話時不切過去，避免跟閉嘴微笑互閃。 */
export const AHAO_FACES = [
  { id: 'rest', src: '/brands/ahao-mouth/rest.png' },
  { id: 'aa', src: '/brands/ahao-mouth/aa.png' },
  { id: 'uw', src: '/brands/ahao-mouth/uw.png' },
  { id: 'oh', src: '/brands/ahao-mouth/oh.png' },
  { id: 'ee', src: '/brands/ahao-mouth/ee.png' },
  { id: 'ah', src: '/brands/ahao-mouth/ah.png' },
  { id: 'oh-wide', src: '/brands/ahao-mouth/oh-wide.png' },
  { id: 'smirk', src: '/brands/ahao-mouth/smirk.png' },
] as const;

export type Mouth = (typeof AHAO_FACES)[number]['id'];

export interface MouthPiece {
  shape: Mouth;
  /** 預期長度，毫秒。真正播出時會依有聲段伸縮。 */
  weight: number;
}

export interface MouthUnit {
  kind: 'syllable' | 'pause';
  pieces: MouthPiece[];
  weight: number;
}

const ATTACK = 32;
const VOWEL = 150;
const SHORT_PAUSE = 160;
const LONG_PAUSE = 280;
const DIGIT = '零一二三四五六七八九';
const CLOSED = new Set(['b', 'p', 'm']);
const TEETH = new Set(['f', 'j', 'q', 'x', 'zh', 'ch', 'sh', 'r', 'z', 'c', 's']);
const SHORT = new Set([',', '，', '、', ':', '：', ';', '；']);
const LONG = new Set(['.', '。', '!', '！', '?', '？', '…']);

function readUnder10000(n: number): string {
  const units = ['千', '百', '十', ''];
  let spoken = '';
  let zero = false;
  for (let i = 0; i < 4; i += 1) {
    const digit = Math.floor(n / 10 ** (3 - i)) % 10;
    if (digit === 0) {
      if (spoken) zero = true;
      continue;
    }
    if (zero) {
      spoken += '零';
      zero = false;
    }
    if (!(digit === 1 && i === 2 && spoken === '')) spoken += DIGIT[digit];
    spoken += units[i];
  }
  return spoken;
}

function readInteger(raw: string): string {
  if (raw.length > 12) return [...raw].map((ch) => DIGIT[Number(ch)] ?? '').join('');
  const n = Number(raw.replace(/^0+(?=\d)/, ''));
  if (!Number.isSafeInteger(n) || n < 0) return [...raw].map((ch) => DIGIT[Number(ch)] ?? '').join('');
  if (n === 0) return '零';
  const big = ['', '萬', '億'];
  const sections: number[] = [];
  let rest = n;
  while (rest > 0) {
    sections.push(rest % 10000);
    rest = Math.floor(rest / 10000);
  }
  let spoken = '';
  for (let i = sections.length - 1; i >= 0; i -= 1) {
    const section = sections[i];
    if (section === 0) continue;
    if (spoken && section < 1000) spoken += '零';
    spoken += readUnder10000(section) + (big[i] ?? '');
  }
  return spoken;
}

function readNumber(raw: string): string {
  const [whole, frac] = raw.split('.');
  const head = readInteger(whole || '0');
  if (!frac) return head;
  return `${head}點${[...frac].map((ch) => DIGIT[Number(ch)] ?? '').join('')}`;
}

/** 數字展開只給對嘴用，送給語音的原文不改。 */
export function expandSpoken(text: string): string {
  return text
    .replace(/(\d+(?:\.\d+)?)%/g, (_, n: string) => `百分之${readNumber(n)}`)
    .replace(/(\d+)\.(\d+)/g, (_, whole: string, frac: string) => `${readInteger(whole)}點${[...frac].map((ch) => DIGIT[Number(ch)] ?? '').join('')}`)
    .replace(/\d+/g, (n) => readInteger(n));
}

function normFinal(final: string): string {
  return final.replace(/ü/g, 'v');
}

function plainFinal(final: string): Mouth[] {
  switch (normFinal(final)) {
    case 'a': case 'ai': case 'an': case 'ang':
      return ['aa'];
    case 'ao':
      return ['aa', 'oh'];
    case 'o': case 'uo':
      return ['oh-wide'];
    case 'ou': case 'ong':
      return ['oh'];
    case 'e': case 'ei': case 'en': case 'eng': case 'er':
      return ['ah'];
    case 'i': case 'in': case 'ing': case 'ie':
      return ['ee'];
    case 'ia': case 'ian': case 'iang': case 'iao':
      return ['ee', 'aa'];
    case 'iu': case 'iou':
      return ['ee', 'uw'];
    case 'u': case 'un':
      return ['uw'];
    case 'ua': case 'uai': case 'uan': case 'uang':
      return ['uw', 'aa'];
    case 'ui': case 'uei':
      return ['uw', 'ee'];
    case 'iong':
      return ['uw', 'oh'];
    case 'v': case 'vn':
      return ['uw'];
    case 've': case 'ue':
      return ['uw', 'ee'];
    case 'van':
      return ['uw', 'aa'];
    default:
      return ['ah'];
  }
}

/** y、w 是介音，不是子音起音。玩要先圓再張，有要先扁再圓。 */
function glideFinal(initial: string, final: string): Mouth[] {
  const vowel = normFinal(final);
  if (initial === 'y') {
    switch (vowel) {
      case 'i': case 'in': case 'ing': case 'e':
        return ['ee'];
      case 'u': case 'v':
        return ['uw'];
      case 'ue': case 've':
        return ['uw', 'ee'];
      case 'ou':
        return ['ee', 'uw'];
      case 'a': case 'an': case 'ang': case 'ao':
        return ['ee', 'aa'];
      case 'ong':
        return ['uw', 'oh'];
      case 'uan':
        return ['uw', 'aa'];
      default:
        return plainFinal(vowel);
    }
  }
  switch (vowel) {
    case 'u':
      return ['uw'];
    case 'o':
      return ['uw', 'oh-wide'];
    case 'a': case 'ai': case 'an': case 'ang': case 'ao':
      return ['uw', 'aa'];
    case 'ei':
      return ['uw', 'ee'];
    case 'en': case 'eng':
      return ['uw'];
    default:
      return plainFinal(vowel);
  }
}

function syllable(initial: string, final: string): MouthUnit {
  const vowels = initial === 'y' || initial === 'w' ? glideFinal(initial, final) : plainFinal(final);
  const pieces: MouthPiece[] = [];
  if (CLOSED.has(initial)) pieces.push({ shape: 'rest', weight: ATTACK });
  else if (TEETH.has(initial)) pieces.push({ shape: 'ee', weight: ATTACK });
  const first = Math.round(VOWEL * 0.4);
  vowels.forEach((shape, index) => {
    const weight = vowels.length === 1 ? VOWEL : (index === 0 ? first : VOWEL - first);
    pieces.push({ shape, weight });
  });
  const merged: MouthPiece[] = [];
  for (const piece of pieces) {
    const prev = merged[merged.length - 1];
    if (prev && prev.shape === piece.shape) prev.weight += piece.weight;
    else merged.push({ ...piece });
  }
  const weight = merged.reduce((sum, piece) => sum + piece.weight, 0);
  return { kind: 'syllable', pieces: merged, weight };
}

function pushPause(units: MouthUnit[], weight: number) {
  const prev = units[units.length - 1];
  if (prev?.kind === 'pause') {
    prev.weight += weight;
    prev.pieces[0].weight += weight;
    return;
  }
  units.push({ kind: 'pause', pieces: [{ shape: 'rest', weight }], weight });
}

/** 一句要念的話，拆成聲母起音、韻母，以及標點停頓。 */
export function mouthUnits(text: string): MouthUnit[] {
  const tokens = pinyin(expandSpoken(text), { type: 'all', toneType: 'none', v: true });
  const units: MouthUnit[] = [];
  for (const token of tokens) {
    if (token.isZh) {
      units.push(syllable(token.initial, token.final));
      continue;
    }
    const origin = token.origin;
    if (!origin.trim()) continue;
    if ([...origin].every((ch) => SHORT.has(ch))) {
      pushPause(units, SHORT_PAUSE * [...origin].length);
      continue;
    }
    if ([...origin].every((ch) => LONG.has(ch))) {
      pushPause(units, LONG_PAUSE);
      continue;
    }
    if (/^[A-Za-z]$/.test(origin)) units.push(syllable('', 'a'));
  }
  return units;
}
