import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LocalLink } from '@/pages/public/locale';
import { mouthUnits, type Mouth, type MouthUnit } from './ahao-mouth';
import {
  envelopeFromSamples,
  nextMouth,
  placeMouths,
  type EnvelopeFrame,
  type MouthHold,
  type PlacedMouth,
} from './ahao-lipsync';
import {
  SINYI_FILMS,
  SINYI_PATH,
  SINYI_SLIDES,
  sinyiClip,
  sinyiImage,
  sinyiNarration,
  sinyiSlide,
  type SinyiClip,
} from '@/data/sinyi-deck';

type Lang = 'zh' | 'taigi';
type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Reply {
  heard: string;
  say: string;
  taigi: string;
  at: number | null;
  title: string;
  image: string;
  video: SinyiClip | null;
  next: string[];
}

interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

const FACES = [
  { id: 'rest', src: '/brands/helper/rest.jpg' },
  { id: 'open', src: '/brands/helper/open.jpg' },
] as const;

const OPENING = {
  say: '我是小幫手。這份是給信義房屋的，三個系統怎麼接、怎麼落地。你點下面，或直接問。有系統影片的，我會把簡報和影片一起放出來。',
  taigi: '我是小幫手。這份是給信義房屋的，三個系統按怎接、按怎落地。你點下面，抑是直接問。有系統影片的，我會把簡報佮影片做伙放出來。',
  next: ['從頭講這份', '今天三句話', '報修進工單', '衣服轉去洗'],
};

const JUMPS: Record<string, { at: number; video: string | null; tour?: boolean }> = {
  從頭講這份: { at: 1, video: null, tour: true },
  今天三句話: { at: 6, video: null },
  報修進工單: { at: 16, video: 'online-repair' },
  衣服轉去洗: { at: 18, video: 'washlink' },
  四個客戶是誰: { at: 6, video: null },
};

function pageReply(at: number, heard: string, videoId: string | null): Reply {
  const slide = sinyiSlide(at);
  const narration = sinyiNarration(at, videoId);
  return {
    heard,
    say: narration.say,
    taigi: narration.taigi,
    at: slide ? at : null,
    title: slide?.title ?? '',
    image: slide ? sinyiImage(at) : '',
    video: sinyiClip(videoId),
    next: [],
  };
}

async function askHelper(lang: Lang, turns: Turn[], payload: { text?: string; audio?: Blob }): Promise<Reply> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 45_000);
  try {
    let body: BodyInit;
    let headers: HeadersInit | undefined;
    if (payload.audio) {
      const form = new FormData();
      form.set('lang', lang);
      form.set('turns', JSON.stringify(turns));
      form.set('audio', payload.audio, 'question.webm');
      body = form;
    } else {
      headers = { 'Content-Type': 'application/json' };
      body = JSON.stringify({ lang, text: payload.text ?? '', turns });
    }
    const res = await fetch('/api/public/helper-stage', { method: 'POST', body, headers, signal: ctrl.signal });
    const data = await res.json().catch(() => ({})) as Reply & { error?: string };
    if (!res.ok) throw new Error(data.error || '小幫手這次沒接上，再問一次');
    return data;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new Error('等太久了，再問一次');
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function copyBytes(source: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(source.byteLength);
  out.set(source);
  return out;
}

function concatBytes(left: Uint8Array<ArrayBufferLike>, right: Uint8Array<ArrayBufferLike>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

interface PcmHooks {
  onChunk: (chunk: { start: number; samples: Float32Array }) => void;
  onFlushed: () => void;
  onPlayhead: (time: number) => void;
  onStart: () => void;
  onStop: (stop: () => void) => void;
}

function playPcmStream(
  body: ReadableStream<Uint8Array>,
  audioCtx: AudioContext,
  sampleRate: number,
  hooks: PcmHooks,
): Promise<void> {
  const reader = body.getReader();
  const sources: AudioBufferSourceNode[] = [];
  let pending = new Uint8Array(0);
  let nextAt = 0;
  let started = false;
  let stopped = false;
  let frame = 0;
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const tick = () => {
    hooks.onPlayhead(audioCtx.currentTime);
    frame = requestAnimationFrame(tick);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    void reader.cancel().catch(() => {});
    for (const source of sources) {
      try { source.stop(); } catch { /* 這段已經播完 */ }
    }
    finish();
  };
  hooks.onStop(stop);
  const schedule = (pcm: Uint8Array) => {
    const count = pcm.byteLength / 2;
    if (count < 1) return;
    const buffer = audioCtx.createBuffer(1, count, sampleRate);
    const channel = buffer.getChannelData(0);
    const bytes = copyBytes(pcm);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768;
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(audioCtx.destination);
    const startAt = Math.max(audioCtx.currentTime + 0.02, nextAt || audioCtx.currentTime + 0.02);
    source.start(startAt);
    nextAt = startAt + buffer.duration;
    sources.push(source);
    hooks.onChunk({ start: startAt, samples: channel });
    if (!started) {
      started = true;
      frame = requestAnimationFrame(tick);
      hooks.onStart();
    }
  };
  const take = (extra: Uint8Array<ArrayBufferLike>, flush: boolean): Uint8Array<ArrayBuffer> | null => {
    const merged = pending.length ? concatBytes(pending, extra) : extra;
    const even = merged.byteLength - (merged.byteLength % 2);
    const minBytes = started ? 2 : 7200;
    if (!flush && even < minBytes) {
      pending = copyBytes(merged);
      return null;
    }
    if (even < 2) {
      pending = copyBytes(merged);
      return null;
    }
    pending = copyBytes(merged.subarray(even));
    return copyBytes(merged.subarray(0, even));
  };
  void (async () => {
    try {
      while (!stopped) {
        const { done: end, value } = await reader.read();
        if (end) break;
        if (value) {
          const ready = take(value, false);
          if (ready) schedule(ready);
        }
      }
      if (!stopped) {
        const tail = take(new Uint8Array(0), true);
        if (tail) schedule(tail);
        hooks.onFlushed();
        const wait = Math.max(0, (nextAt - audioCtx.currentTime) * 1000);
        await new Promise((resolve) => window.setTimeout(resolve, wait + 40));
      }
    } catch {
      /* 中途停下 */
    } finally {
      if (!stopped) cancelAnimationFrame(frame);
      finish();
    }
  })();
  return done;
}

export function HelperStage() {
  const [lang, setLang] = useState<Lang>('zh');
  const [phase, setPhase] = useState<Phase>('idle');
  const [heard, setHeard] = useState('');
  const [say, setSay] = useState(OPENING.say);
  const [taigi, setTaigi] = useState('');
  const [cite, setCite] = useState('');
  const [image, setImage] = useState(sinyiImage(1));
  const [video, setVideo] = useState<SinyiClip | null>(null);
  const [next, setNext] = useState(OPENING.next);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [canRecord, setCanRecord] = useState(true);
  const [touring, setTouring] = useState(false);
  const [mouth, setMouth] = useState<Mouth>('rest');
  const audioCtxRef = useRef<AudioContext | null>(null);
  const stopAudioRef = useRef<(() => void) | null>(null);
  const speakGen = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopTimerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const listeningRef = useRef(false);
  const holdGen = useRef(0);
  const turnsRef = useRef<Turn[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const unitsRef = useRef<MouthUnit[]>([]);
  const framesRef = useRef<EnvelopeFrame[]>([]);
  const placedRef = useRef<PlacedMouth[]>([]);
  const holdRef = useRef<MouthHold>({ shape: 'rest', until: 0 });
  const mouthRef = useRef<Mouth>('rest');
  const reducedMotion = useRef(false);
  const tourRef = useRef(false);
  const langRef = useRef<Lang>('zh');
  const jobRef = useRef(0);
  langRef.current = lang;

  useEffect(() => {
    const previous = document.title;
    document.title = '小幫手講信義簡報';
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.current = motion.matches;
    const onMotion = () => {
      reducedMotion.current = motion.matches;
    };
    motion.addEventListener('change', onMotion);
    if (!navigator.mediaDevices?.getUserMedia) setCanRecord(false);
    return () => {
      document.title = previous;
      motion.removeEventListener('change', onMotion);
    };
  }, []);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    stopAudioRef.current?.();
    void audioCtxRef.current?.close();
  }, []);

  function showMouth(nextMouthShape: Mouth) {
    mouthRef.current = nextMouthShape;
    setMouth(nextMouthShape);
  }

  function resetLips() {
    unitsRef.current = [];
    framesRef.current = [];
    placedRef.current = [];
    holdRef.current = { shape: 'rest', until: 0 };
    showMouth('rest');
  }

  function stopVoice() {
    speakGen.current += 1;
    stopAudioRef.current?.();
    stopAudioRef.current = null;
    videoRef.current?.pause();
    resetLips();
  }

  function halt() {
    tourRef.current = false;
    setTouring(false);
    stopVoice();
    setPhase('idle');
  }

  async function ensureAudio(): Promise<AudioContext> {
    if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
    if (audioCtxRef.current.state === 'suspended') await audioCtxRef.current.resume();
    return audioCtxRef.current;
  }

  async function speak(reply: Reply) {
    const gen = ++speakGen.current;
    const spoken = langRef.current === 'taigi' && reply.taigi.trim() ? reply.taigi : reply.say;
    setHeard(reply.heard);
    setSay(reply.say);
    setTaigi(langRef.current === 'taigi' ? reply.taigi : '');
    setCite(reply.at ? `第 ${reply.at} 頁　${reply.title}${reply.video ? `　·　${reply.video.label}` : ''}` : '');
    setImage(reply.image);
    setVideo(reply.video);
    setNext(reply.next.length ? reply.next : OPENING.next);
    if (reply.heard) {
      const remembered: Turn[] = [
        ...turnsRef.current,
        { role: 'user', text: reply.heard },
        { role: 'assistant', text: reply.say },
      ];
      turnsRef.current = remembered.slice(-6);
    }
    unitsRef.current = mouthUnits(spoken);
    framesRef.current = [];
    placedRef.current = [];
    holdRef.current = { shape: 'rest', until: 0 };
    let spoke = false;
    try {
      const ctx = await ensureAudio();
      const res = await fetch('/api/public/ahao-speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken.slice(0, 340), lang: langRef.current }),
      });
      const type = res.headers.get('content-type') || '';
      if (!res.ok || type.includes('json') || !res.body) {
        const data = type.includes('json') ? await res.json().catch(() => ({})) as { error?: string } : {};
        throw new Error(data.error || '聲音這次沒出來');
      }
      const rate = Number(res.headers.get('X-Audio-Sample-Rate')) || 24000;
      const refit = (streamEnded: boolean) => {
        if (gen !== speakGen.current) return;
        placedRef.current = placeMouths(unitsRef.current, framesRef.current, {
          streamEnded,
          lockedUntil: ctx.currentTime - 0.08,
          previous: placedRef.current,
          fromAudio: langRef.current === 'taigi',
        });
      };
      await playPcmStream(res.body, ctx, rate, {
        onChunk: (chunk) => {
          if (gen !== speakGen.current) return;
          framesRef.current = framesRef.current.concat(envelopeFromSamples(chunk.samples, rate, chunk.start));
          refit(false);
        },
        onFlushed: () => refit(true),
        onPlayhead: (time) => {
          if (gen !== speakGen.current || reducedMotion.current) return;
          const step = nextMouth(placedRef.current, framesRef.current, time, holdRef.current);
          holdRef.current = step;
          if (step.shape !== mouthRef.current) showMouth(step.shape);
        },
        onStart: () => setPhase('speaking'),
        onStop: (stop) => {
          stopAudioRef.current = stop;
        },
      });
      spoke = true;
    } catch (err) {
      if (gen === speakGen.current) setError(err instanceof Error ? err.message : '聲音沒播出來，字跟畫面在。');
    } finally {
      if (gen !== speakGen.current) return;
      stopAudioRef.current = null;
      showMouth('rest');
      setPhase('idle');
      if (spoke && tourRef.current && reply.at && reply.at < SINYI_SLIDES.length) {
        const follow = reply.at + 1;
        const slide = sinyiSlide(follow);
        await speak(pageReply(follow, '', slide?.video ?? null));
      } else {
        tourRef.current = false;
        setTouring(false);
      }
    }
  }

  async function submit(payload: { text?: string; audio?: Blob }) {
    if (busyRef.current && phase === 'thinking') return;
    const jump = payload.text ? JUMPS[payload.text] : undefined;
    const job = ++jobRef.current;
    tourRef.current = Boolean(jump?.tour);
    setTouring(Boolean(jump?.tour));
    stopVoice();
    setError('');
    busyRef.current = true;
    try {
      if (jump) {
        const videoId = jump.tour ? (sinyiSlide(jump.at)?.video ?? null) : jump.video;
        await speak(pageReply(jump.at, payload.text ?? '', videoId));
        return;
      }
      setPhase('thinking');
      const reply = await askHelper(langRef.current, turnsRef.current, payload);
      if (job !== jobRef.current) return;
      await speak(reply);
    } catch (err) {
      if (job !== jobRef.current) return;
      setPhase('idle');
      setError(err instanceof Error ? err.message : '小幫手這次沒接上，再問一次');
    } finally {
      if (job === jobRef.current) busyRef.current = false;
    }
  }

  function playFilm(at: number, videoId: string, label: string) {
    if (busyRef.current && phase === 'thinking') return;
    const job = ++jobRef.current;
    tourRef.current = false;
    setTouring(false);
    stopVoice();
    setError('');
    busyRef.current = true;
    void speak(pageReply(at, label, videoId)).finally(() => {
      if (job === jobRef.current) busyRef.current = false;
    });
  }

  async function startHold() {
    if (busyRef.current || listeningRef.current) return;
    if (stopTimerRef.current) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    const gen = holdGen.current;
    listeningRef.current = true;
    setError('');
    tourRef.current = false;
    setTouring(false);
    stopVoice();
    try {
      await ensureAudio();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gen !== holdGen.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size < 800) {
          setPhase('idle');
          setError('沒聽清楚，按久一點再講。');
          return;
        }
        void submit({ audio: blob });
      };
      recorderRef.current = recorder;
      recorder.start();
      setPhase('listening');
      stopTimerRef.current = window.setTimeout(() => stopHold(), 12_000);
    } catch {
      if (gen === holdGen.current) listeningRef.current = false;
      setCanRecord(false);
      setPhase('idle');
      setError('麥克風沒開，改在下面打字，或直接點一句。');
    }
  }

  function stopHold() {
    if (stopTimerRef.current) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    holdGen.current += 1;
    listeningRef.current = false;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  function onType(event: FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void submit({ text });
  }

  function unmute() {
    const node = videoRef.current;
    if (!node) return;
    node.muted = false;
    void node.play();
  }

  const phaseLabel = phase === 'listening' ? '在聽' : phase === 'thinking' ? '在翻這一頁' : phase === 'speaking' ? '在講' : '你先點，或直接問';
  const face = mouth === 'rest' ? 'rest' : 'open';
  const prompts = touring ? ['停一下'] : next;

  return (
    <main className={`ahao-stage helper-stage is-${phase}`}>
      <header className="ahao-bar">
        <LocalLink to="/briefings">回簡報</LocalLink>
        <LocalLink to={SINYI_PATH}>只看投影片</LocalLink>
        <div className="ahao-switch" role="group" aria-label="語言">
          <button type="button" className={lang === 'zh' ? 'is-on' : ''} onClick={() => setLang('zh')}>國語</button>
          <button type="button" className={lang === 'taigi' ? 'is-on' : ''} onClick={() => setLang('taigi')}>台語</button>
        </div>
      </header>

      <section className="ahao-body">
        <div className="ahao-talk">
          <div className="ahao-face-wrap" role="img" aria-label="小幫手">
            {FACES.map((item) => (
              <img key={item.id} src={item.src} alt="" className={face === item.id ? 'is-on' : ''} />
            ))}
          </div>
          <p className="ahao-phase">{phaseLabel}</p>
          {heard && <p className="ahao-heard">{heard}</p>}
          <p className="ahao-say">{say}</p>
          {taigi && <p className="ahao-taigi">{taigi}</p>}
          {cite && <p className="ahao-cite">{cite}</p>}
          {error && <p className="ahao-error">{error}</p>}
          <div className="ahao-next">
            {prompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => {
                  if (prompt === '停一下') {
                    halt();
                    return;
                  }
                  void submit({ text: prompt });
                }}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>

        <aside className={`ahao-screen${video ? ' is-with-video' : ''}${video && !video.vertical ? ' is-wide' : ''}`}>
          <div className="ahao-frame">
            {image ? <img src={image} alt={cite || '這一頁簡報'} /> : <p className="ahao-screen-empty">翻到有畫面的那一頁，投影片會出現在這裡。</p>}
          </div>
          {video && (
            <div className="ahao-frame helper-film">
              <video
                key={video.src}
                ref={videoRef}
                src={video.src}
                poster={video.poster}
                controls
                autoPlay
                muted
                playsInline
              />
              <button type="button" className="helper-sound" onClick={unmute}>開聲音</button>
              <p className="helper-film-label">{video.label}</p>
            </div>
          )}
        </aside>
      </section>

      <footer className="ahao-dock">
        <details className="helper-films">
          <summary>系統影片</summary>
          <div className="ahao-next">
            {SINYI_FILMS.map((film) => (
              <button key={film.video} type="button" onClick={() => playFilm(film.at, film.video, film.label)}>
                {film.label}
              </button>
            ))}
          </div>
        </details>
        {canRecord && (
          <button
            type="button"
            className="ahao-hold"
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              void startHold();
            }}
            onPointerUp={stopHold}
            onPointerCancel={stopHold}
          >
            {phase === 'listening' ? '放開，我來接' : '按住跟我說'}
          </button>
        )}
        <form onSubmit={onType}>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="或打一句，例如：報修怎麼進工單"
            maxLength={300}
            aria-label="跟小幫手說"
          />
          <button type="submit">送出</button>
        </form>
      </footer>
    </main>
  );
}
