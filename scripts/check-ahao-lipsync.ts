import assert from 'node:assert/strict';
import { expandSpoken, mouthUnits } from '../src/pages/briefings/ahao-mouth';
import { envelopeFromSamples, nextMouth, placeMouths } from '../src/pages/briefings/ahao-lipsync';

assert.equal(expandSpoken('15'), '十五');
assert.equal(expandSpoken('1012'), '一千零一十二');
assert.equal(expandSpoken('12%'), '百分之十二');
assert.equal(expandSpoken('3.5'), '三點五');
assert.equal(mouthUnits('15').filter((unit) => unit.kind === 'syllable').length, 2);
assert.equal(mouthUnits('1012').filter((unit) => unit.kind === 'syllable').length, 6);

const units = mouthUnits('哩來，這段我放給你看。');
const groups = units.filter((unit) => unit.kind === 'syllable');
assert.equal(groups.length, 9);

function tone(seconds: number, amp = 0.3): Float32Array {
  const n = Math.floor(seconds * 24000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin((2 * Math.PI * 180 * i) / 24000) * amp;
  return out;
}

function silence(seconds: number): Float32Array {
  return new Float32Array(Math.floor(seconds * 24000));
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const pcm = concat([tone(0.5), silence(0.3), tone(1)]);
const frames = envelopeFromSamples(pcm, 24000, 0);
const placed = placeMouths(units, frames, { streamEnded: true, lockedUntil: -1, previous: [] });

const pause = placed.find((cue) => cue.pause && cue.start < 0.7 && cue.end > 0.6);
assert.ok(pause, '逗號要落在中間的靜音');

function shapesBetween(start: number, end: number): string[] {
  return placed.filter((cue) => !cue.pause && cue.start < end && cue.end > start).map((cue) => cue.shape);
}

const first = shapesBetween(0, 0.5);
const second = shapesBetween(0.8, 1.8);
assert.ok(first.includes('ee') && first.includes('aa'), `前段要有ㄧ和ㄚ，實際是 ${first.join(',')}`);
assert.ok(second.includes('ee') && second.includes('aa'), `後段要有ㄧ和ㄚ，實際是 ${second.join(',')}`);
assert.equal(placed.filter((cue) => !cue.pause && cue.start < 0.78 && cue.end > 0.52).length, 0);

const quiet = nextMouth(placed, frames, 0.62, { shape: 'aa', until: 10 });
assert.equal(quiet.shape, 'rest');
const talking = nextMouth(placed, frames, 0.1, { shape: 'rest', until: 0 });
assert.notEqual(talking.shape, 'rest');
const held = nextMouth(placed, frames, 0.12, { shape: 'aa', until: 0.17 });
assert.equal(held.shape, 'aa');

const locked = placeMouths(units, frames, {
  streamEnded: true,
  lockedUntil: 0.15,
  previous: [{ shape: 'uw', start: 0, end: 0.15, pause: false }],
});
assert.equal(locked[0].shape, 'uw');
assert.equal(locked[0].end, 0.15);
assert.ok(locked[1].start >= 0.149);

function toneAt(seconds: number, freq: number, amp = 0.3): Float32Array {
  const n = Math.floor(seconds * 24000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin((2 * Math.PI * freq * i) / 24000) * amp;
  return out;
}

const heard = concat([toneAt(0.4, 220), silence(0.25), toneAt(0.4, 2800)]);
const heardFrames = envelopeFromSamples(heard, 24000, 0);
const audioMouths = placeMouths([], heardFrames, { streamEnded: true, lockedUntil: -1, previous: [], fromAudio: true });
const lowShape = audioMouths.find((cue) => !cue.pause && cue.start < 0.3)?.shape;
const highShape = audioMouths.find((cue) => !cue.pause && cue.start > 0.6)?.shape;
assert.ok(lowShape && lowShape !== 'rest', `低音要張嘴，實際是 ${lowShape}`);
assert.equal(highShape, 'ee', `高音要扁嘴，實際是 ${highShape}`);
assert.notEqual(lowShape, highShape);
assert.ok(audioMouths.some((cue) => cue.pause && cue.start < 0.6 && cue.end > 0.45), '中間靜音要閉嘴');

console.log('ahao lipsync ok');
