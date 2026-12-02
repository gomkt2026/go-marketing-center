import type { Mouth, MouthUnit } from './ahao-mouth';

export interface EnvelopeFrame {
  /** 這個 10ms 視窗的起點，秒，跟 AudioContext 同一條時間。 */
  t: number;
  rms: number;
  /** 低、中、高三個頻段的能量，用來分辨台語母音。 */
  low: number;
  mid: number;
  high: number;
}

export interface PlacedMouth {
  shape: Mouth;
  start: number;
  end: number;
  pause: boolean;
}

export interface MouthHold {
  shape: Mouth;
  until: number;
}

const FRAME = 0.01;
const VOICE = 0.032;
const MIN_ISLAND = 0.08;
const MIN_GAP = 0.12;
const LEAD = 0.05;
const HOLD = 0.05;
const OPEN = 0.04;
const CLOSE = 0.02;
/** 真的沒聲音才立刻閉嘴。小起伏先把上一張嘴留住，避免講到一半合上。 */
const CLOSE_FLOOR = 0.012;

interface Island {
  start: number;
  end: number;
  frames: EnvelopeFrame[];
}

export function envelopeFromSamples(samples: Float32Array, sampleRate: number, start: number): EnvelopeFrame[] {
  const size = Math.max(1, Math.round(sampleRate * FRAME));
  const lowC = Math.exp((-2 * Math.PI * 900) / sampleRate);
  const midC = Math.exp((-2 * Math.PI * 1800) / sampleRate);
  let lowY = 0;
  let midY = 0;
  let prev = 0;
  const frames: EnvelopeFrame[] = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    let lowE = 0;
    let midE = 0;
    let highE = 0;
    for (let j = 0; j < size; j += 1) {
      const sample = samples[i + j];
      const bright = sample - 0.95 * prev;
      prev = sample;
      lowY += (1 - lowC) * (bright - lowY);
      midY += (1 - midC) * (bright - midY);
      const low = lowY;
      const mid = midY - lowY;
      const high = bright - midY;
      sum += sample * sample;
      lowE += low * low;
      midE += mid * mid;
      highE += high * high;
    }
    frames.push({
      t: start + i / sampleRate,
      rms: Math.sqrt(sum / size),
      low: lowE,
      mid: midE,
      high: highE,
    });
  }
  return frames;
}

function islandsOf(frames: EnvelopeFrame[]): Island[] {
  const runs: Island[] = [];
  let index = 0;
  while (index < frames.length) {
    if (frames[index].rms < VOICE) {
      index += 1;
      continue;
    }
    const start = index;
    while (index < frames.length && frames[index].rms >= VOICE) index += 1;
    const last = frames[index - 1];
    runs.push({ start: frames[start].t, end: last.t + FRAME, frames: frames.slice(start, index) });
  }
  const merged: Island[] = [];
  for (const run of runs) {
    const prev = merged[merged.length - 1];
    if (prev && run.start - prev.end < MIN_GAP) {
      prev.end = run.end;
      prev.frames = frames.filter((frame) => frame.t >= prev.start && frame.t < prev.end);
    } else {
      merged.push({ ...run, frames: [...run.frames] });
    }
  }
  return merged.filter((island) => island.end - island.start >= MIN_ISLAND);
}

function findPeaks(island: Island): number[] {
  const frames = island.frames;
  const smooth = frames.map((frame, i) => {
    const prev = frames[i - 1]?.rms ?? frame.rms;
    const next = frames[i + 1]?.rms ?? frame.rms;
    return (prev + frame.rms + next) / 3;
  });
  const peaks: { t: number; rms: number }[] = [];
  for (let i = 1; i < frames.length - 1; i += 1) {
    if (smooth[i] < VOICE) continue;
    if (smooth[i] >= smooth[i - 1] && smooth[i] > smooth[i + 1]) {
      peaks.push({ t: frames[i].t + FRAME / 2, rms: smooth[i] });
    }
  }
  const kept: { t: number; rms: number }[] = [];
  for (const peak of peaks) {
    const prev = kept[kept.length - 1];
    if (prev && peak.t - prev.t < 0.09) {
      if (peak.rms > prev.rms) kept[kept.length - 1] = peak;
    } else {
      kept.push(peak);
    }
  }
  return kept.map((peak) => peak.t);
}

/** 音峰數量跟音節差不多時，用聲音的節奏對上去，不要改成平均切。 */
function matchPeaks(peaks: number[], count: number): number[] | null {
  if (count < 1 || !peaks.length) return null;
  const ratio = peaks.length / count;
  if (ratio < 0.55 || ratio > 1.6) return null;
  const next = [...peaks];
  while (next.length > count) {
    let drop = 0;
    let closest = Infinity;
    for (let i = 0; i < next.length; i += 1) {
      const neighbors = [next[i - 1], next[i + 1]].filter((t): t is number => t !== undefined);
      const gap = neighbors.length ? Math.min(...neighbors.map((t) => Math.abs(next[i] - t))) : 0;
      if (gap < closest) {
        closest = gap;
        drop = i;
      }
    }
    next.splice(drop, 1);
  }
  while (next.length < count) {
    if (next.length < 2) return null;
    let gapAt = 0;
    let widest = -1;
    for (let i = 0; i < next.length - 1; i += 1) {
      const gap = next[i + 1] - next[i];
      if (gap > widest) {
        widest = gap;
        gapAt = i;
      }
    }
    if (widest < 0.12) return null;
    next.splice(gapAt + 1, 0, (next[gapAt] + next[gapAt + 1]) / 2);
  }
  return next;
}

function windowsByWeight(island: Island, group: MouthUnit[]): Array<[number, number]> {
  const total = group.reduce((sum, unit) => sum + unit.weight, 0) || 1;
  const duration = island.end - island.start;
  let cursor = island.start;
  return group.map((unit) => {
    const width = duration * (unit.weight / total);
    const window: [number, number] = [cursor, cursor + width];
    cursor += width;
    return window;
  });
}

function windowsFromPeaks(island: Island, peaks: number[]): Array<[number, number]> {
  const bounds = [island.start];
  for (let i = 0; i < peaks.length - 1; i += 1) bounds.push((peaks[i] + peaks[i + 1]) / 2);
  bounds.push(island.end);
  const windows: Array<[number, number]> = [];
  for (let i = 0; i < bounds.length - 1; i += 1) windows.push([bounds[i], bounds[i + 1]]);
  return windows;
}

function placePieces(unit: MouthUnit, start: number, end: number, pause: boolean, peak?: number): PlacedMouth[] {
  const duration = end - start;
  if (duration <= 0.005) return [];
  const vowelAt = unit.pieces.findIndex((piece, index) => index > 0 && piece.weight >= unit.pieces[index - 1].weight);
  if (peak !== undefined && vowelAt > 0 && duration > 0.06) {
    const split = Math.min(end - 0.045, Math.max(start + 0.02, peak - 0.025));
    return [
      ...spreadPieces(unit.pieces.slice(0, vowelAt), start, split, pause),
      ...spreadPieces(unit.pieces.slice(vowelAt), split, end, pause),
    ];
  }
  return spreadPieces(unit.pieces, start, end, pause);
}

function spreadPieces(pieces: MouthUnit['pieces'], start: number, end: number, pause: boolean): PlacedMouth[] {
  const duration = end - start;
  if (duration <= 0.005 || !pieces.length) return [];
  const total = pieces.reduce((sum, piece) => sum + piece.weight, 0) || 1;
  let cursor = start;
  return pieces.map((piece) => {
    const width = duration * (piece.weight / total);
    const placed = { shape: piece.shape, start: cursor, end: cursor + width, pause };
    cursor += width;
    return placed;
  });
}

function placeGroup(group: MouthUnit[], island: Island): PlacedMouth[] {
  const peaks = matchPeaks(findPeaks(island), group.length);
  const windows = peaks ? windowsFromPeaks(island, peaks) : windowsByWeight(island, group);
  return group.flatMap((unit, index) => {
    const window = windows[index];
    if (!window) return [];
    return placePieces(unit, window[0], window[1], false, peaks?.[index]);
  });
}

function placeOpen(group: MouthUnit[], island: Island): PlacedMouth[] {
  const natural = group.reduce((sum, unit) => sum + unit.weight, 0) / 1000;
  const duration = island.end - island.start;
  if (duration >= natural * 0.9) return placeGroup(group, island);
  let cursor = island.start;
  const placed: PlacedMouth[] = [];
  for (const unit of group) {
    for (const piece of unit.pieces) {
      if (cursor >= island.end - 0.005) return placed;
      const end = Math.min(island.end, cursor + piece.weight / 1000);
      placed.push({ shape: piece.shape, start: cursor, end, pause: false });
      cursor = end;
    }
  }
  return placed;
}

function speechGroups(units: MouthUnit[]): MouthUnit[][] {
  const groups: MouthUnit[][] = [];
  let current: MouthUnit[] = [];
  for (const unit of units) {
    if (unit.kind === 'pause') {
      if (current.length) {
        groups.push(current);
        current = [];
      }
      continue;
    }
    current.push(unit);
  }
  if (current.length) groups.push(current);
  return groups;
}

function pausesBetween(islands: Island[]): PlacedMouth[] {
  const pauses: PlacedMouth[] = [];
  for (let i = 0; i < islands.length - 1; i += 1) {
    const start = islands[i].end;
    const end = islands[i + 1].start;
    if (end - start > 0.02) pauses.push({ shape: 'rest', start, end, pause: true });
  }
  return pauses;
}

function fitFresh(units: MouthUnit[], frames: EnvelopeFrame[], streamEnded: boolean): PlacedMouth[] {
  const groups = speechGroups(units);
  const islands = islandsOf(frames);
  if (!groups.length || !islands.length) return [];
  const last = islands[islands.length - 1];
  const trailing = frames[frames.length - 1].t + FRAME - last.end;
  const open = !streamEnded && trailing < MIN_GAP ? last : null;
  const done = open ? islands.slice(0, -1) : islands;
  let usedGroups = groups;
  let usedIslands = done;
  if (!open && done.length > groups.length) usedIslands = done.slice(0, groups.length);
  if (!open && done.length > 0 && done.length < groups.length) {
    const head = groups.slice(0, done.length - 1);
    const tail = groups.slice(done.length - 1).flat();
    usedGroups = tail.length ? [...head, tail] : head;
    usedIslands = done.slice(0, usedGroups.length);
  }
  const pair = Math.min(usedGroups.length, usedIslands.length);
  const placed = usedIslands.slice(0, pair).flatMap((island, index) => placeGroup(usedGroups[index], island));
  placed.push(...pausesBetween(usedIslands.slice(0, pair)));
  if (open) {
    const prev = usedIslands[pair - 1];
    if (prev && open.start - prev.end > 0.02) {
      placed.push({ shape: 'rest', start: prev.end, end: open.start, pause: true });
    }
    const next = groups[pair];
    if (next) placed.push(...placeOpen(next, open));
  }
  placed.sort((a, b) => a.start - b.start);
  return compact(placed);
}

function compact(cues: PlacedMouth[]): PlacedMouth[] {
  const out: PlacedMouth[] = [];
  for (const cue of cues) {
    const prev = out[out.length - 1];
    if (prev && prev.shape === cue.shape && prev.pause === cue.pause && cue.start - prev.end < 0.02) {
      prev.end = Math.max(prev.end, cue.end);
    } else {
      out.push({ ...cue });
    }
  }
  return out;
}

/** 台語的韻母跟國語拼音不一樣，改聽聲音本身的高低來選嘴。 */
function shapeFromSound(frames: EnvelopeFrame[]): Mouth {
  const loud = [...frames].sort((a, b) => b.rms - a.rms).slice(0, Math.max(1, Math.ceil(frames.length * 0.45)));
  let low = 0;
  let mid = 0;
  let high = 0;
  for (const frame of loud) {
    low += frame.low;
    mid += frame.mid;
    high += frame.high;
  }
  const total = low + mid + high || 1;
  const l = low / total;
  const h = high / total;
  if (l >= 0.7 && h <= 0.22) return 'uw';
  if (l >= 0.55 && h <= 0.34) return 'oh';
  if (h >= 0.55 && h > l + 0.08) return 'ee';
  if (l >= 0.4 && h >= 0.28 && h <= 0.52) return 'aa';
  if (h >= 0.48) return 'ah';
  return 'oh-wide';
}

function vowelsOn(island: Island): PlacedMouth[] {
  const peaks = findPeaks(island);
  const nuclei = peaks.length ? peaks : [(island.start + island.end) / 2];
  const bounds = [island.start];
  for (let i = 0; i < nuclei.length - 1; i += 1) bounds.push((nuclei[i] + nuclei[i + 1]) / 2);
  bounds.push(island.end);
  const placed: PlacedMouth[] = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const start = bounds[i];
    const end = bounds[i + 1];
    const frames = island.frames.filter((frame) => frame.t >= start && frame.t < end);
    if (!frames.length || end - start <= 0.02) continue;
    placed.push({ shape: shapeFromSound(frames), start, end, pause: false });
  }
  return placed;
}

function fitFromAudio(frames: EnvelopeFrame[], streamEnded: boolean): PlacedMouth[] {
  const islands = islandsOf(frames);
  if (!islands.length) return [];
  const last = islands[islands.length - 1];
  const trailing = frames[frames.length - 1].t + FRAME - last.end;
  const open = !streamEnded && trailing < MIN_GAP ? last : null;
  const done = open ? islands.slice(0, -1) : islands;
  const placed = done.flatMap((island) => vowelsOn(island));
  placed.push(...pausesBetween(done));
  if (open) {
    const prev = done[done.length - 1];
    if (prev && open.start - prev.end > 0.02) {
      placed.push({ shape: 'rest', start: prev.end, end: open.start, pause: true });
    }
    placed.push(...vowelsOn(open));
  }
  placed.sort((a, b) => a.start - b.start);
  return compact(placed);
}

/** 已播過的嘴型留著，只重排還沒到的。台語改聽聲音選嘴。 */
export function placeMouths(
  units: MouthUnit[],
  frames: EnvelopeFrame[],
  opts: { streamEnded: boolean; lockedUntil: number; previous: PlacedMouth[]; fromAudio?: boolean },
): PlacedMouth[] {
  const fresh = opts.fromAudio ? fitFromAudio(frames, opts.streamEnded) : fitFresh(units, frames, opts.streamEnded);
  const kept = opts.previous.filter((cue) => cue.start <= opts.lockedUntil);
  if (!kept.length) return fresh;
  const seam = kept[kept.length - 1].end;
  const future = fresh.flatMap((cue) => {
    if (cue.end <= seam + 0.005) return [];
    if (cue.start < seam) return [{ ...cue, start: seam }];
    return [cue];
  });
  return compact([...kept, ...future]);
}

function rmsAt(frames: EnvelopeFrame[], time: number): number {
  if (!frames.length) return 0;
  if (time <= frames[0].t) return frames[0].rms;
  const last = frames[frames.length - 1];
  if (time >= last.t) return last.rms;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t < time) lo = mid + 1;
    else hi = mid;
  }
  const prev = frames[Math.max(0, lo - 1)];
  const next = frames[lo];
  return Math.abs(prev.t - time) <= Math.abs(next.t - time) ? prev.rms : next.rms;
}

/** 嘴型比聲音早一點。沒聲音立刻閉嘴；停頓處如果還很響，就張中等嘴。 */
export function nextMouth(placed: PlacedMouth[], frames: EnvelopeFrame[], time: number, hold: MouthHold): MouthHold {
  const look = time + LEAD;
  const rms = rmsAt(frames, look);
  const loud = hold.shape === 'rest' ? rms >= OPEN : rms >= CLOSE;
  const cue = placed.find((item) => look >= item.start && look < item.end);
  let shape: Mouth = 'rest';
  if (loud) {
    if (!cue || cue.pause) shape = 'ah';
    else shape = cue.shape;
  }
  if (shape === 'rest') {
    if (hold.shape !== 'rest' && time < hold.until && rms >= CLOSE_FLOOR) return hold;
    return { shape: 'rest', until: time };
  }
  if (time < hold.until && hold.shape !== 'rest') return hold;
  return { shape, until: time + HOLD };
}
