import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LocalLink } from '@/pages/public/locale';
import { AHAO_FACES, mouthUnits, type Mouth, type MouthUnit } from './ahao-mouth';
import {
  envelopeFromSamples,
  nextMouth,
  placeMouths,
  type EnvelopeFrame,
  type MouthHold,
  type PlacedMouth,
} from './ahao-lipsync';

type Scene = 'alliance' | 'taskgo';
type Lang = 'zh' | 'taigi';
type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface VideoClip {
  src: string;
  poster: string;
  vertical: boolean;
}

interface Reply {
  heard: string;
  say: string;
  taigi: string;
  deck: 'fixercowork' | 'alliance-1012' | '';
  at: number | null;
  title: string;
  image: string;
  video: VideoClip | null;
  next: string[];
  show: 'slide' | 'video';
}

interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

const DECK_LABEL = {
  fixercowork: '作業平台',
  'alliance-1012': '匠管簡報',
} as const;

const OPENING: Record<Scene, { say: string; next: string[] }> = {
  alliance: {
    say: '哩來。我站在作業平台簡報旁邊，你點下面，或直接跟我講。我會把那一頁翻出來。',
    next: ['一張單怎麼分', '商會跟平台怎麼配合', '馬桶更換那頁翻給我看'],
  },
  taskgo: {
    say: '今天講匠管。派工、回報、照片、請款，你點一句，我把那一頁翻給你看。',
    next: ['派工跟回報怎麼留在同一張單', '施工照片為什麼要留', '匠城那段放給我看'],
  },
};

async function askAhao(
  scene: Scene,
  lang: Lang,
  turns: Turn[],
  payload: { text?: string; audio?: Blob },
): Promise<Reply> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 45_000);
  try {
    let body: BodyInit;
    let headers: HeadersInit | undefined;
    if (payload.audio) {
      const form = new FormData();
      form.set('scene', scene);
      form.set('lang', lang);
      form.set('turns', JSON.stringify(turns));
      form.set('audio', payload.audio, 'question.webm');
      body = form;
    } else {
      headers = { 'Content-Type': 'application/json' };
      body = JSON.stringify({ scene, lang, text: payload.text ?? '', turns });
    }
    const res = await fetch('/api/public/ahao-stage', { method: 'POST', body, headers, signal: ctrl.signal });
    const data = await res.json().catch(() => ({})) as Reply & { error?: string };
    if (!res.ok) throw new Error(data.error || '阿豪這次沒接上，再講一次');
    return data;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new Error('等太久了，再講一次');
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

/** 24kHz 16-bit PCM 串流。第一段到了就排進去播，不用等整段聲音。 */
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
      /* 中途停下或連線中斷，下面收掉 */
    } finally {
      if (!stopped) cancelAnimationFrame(frame);
      finish();
    }
  })();

  return done;
}

export function AhaoStage() {
  const [scene, setScene] = useState<Scene>('alliance');
  const [lang, setLang] = useState<Lang>('zh');
  const [phase, setPhase] = useState<Phase>('idle');
  const [heard, setHeard] = useState('');
  const [say, setSay] = useState(OPENING.alliance.say);
  const [taigi, setTaigi] = useState('');
  const [cite, setCite] = useState('');
  const [image, setImage] = useState('');
  const [video, setVideo] = useState<VideoClip | null>(null);
  const [showVideo, setShowVideo] = useState(false);
  const [next, setNext] = useState(OPENING.alliance.next);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [canRecord, setCanRecord] = useState(true);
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

  useEffect(() => {
    const previous = document.title;
    document.title = '阿豪現場對談';
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotion.current = motion.matches;
    const onMotion = () => {
      reducedMotion.current = motion.matches;
    };
    motion.addEventListener('change', onMotion);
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

  function showMouth(next: Mouth) {
    mouthRef.current = next;
    setMouth(next);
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
    resetLips();
    videoRef.current?.pause();
  }

  function pickScene(nextScene: Scene) {
    if (busyRef.current) return;
    stopVoice();
    setScene(nextScene);
    setHeard('');
    setSay(OPENING[nextScene].say);
    setTaigi('');
    setCite('');
    setImage('');
    setVideo(null);
    setShowVideo(false);
    setNext(OPENING[nextScene].next);
    setError('');
    setPhase('idle');
    turnsRef.current = [];
  }

  async function ensureAudio(): Promise<AudioContext> {
    if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
    if (audioCtxRef.current.state === 'suspended') await audioCtxRef.current.resume();
    return audioCtxRef.current;
  }

  async function speak(reply: Reply) {
    const gen = ++speakGen.current;
    setHeard(reply.heard);
    setSay(reply.say);
    setTaigi(reply.taigi);
    setCite(reply.at && reply.deck ? `${DECK_LABEL[reply.deck]}第 ${reply.at} 頁　${reply.title}` : '');
    setImage(reply.image || reply.video?.poster || '');
    setVideo(reply.video);
    setShowVideo(false);
    setNext(reply.next.length ? reply.next : OPENING[scene].next);
    const remembered: Turn[] = [
      ...turnsRef.current,
      { role: 'user', text: reply.heard },
      { role: 'assistant', text: reply.say },
    ];
    turnsRef.current = remembered.slice(-6);
    if (!reply.say) {
      setPhase('idle');
      if (reply.show === 'video' && reply.video) setShowVideo(true);
      return;
    }
    const spoken = lang === 'taigi' && reply.taigi.trim() ? reply.taigi : reply.say;
    unitsRef.current = mouthUnits(spoken);
    framesRef.current = [];
    placedRef.current = [];
    holdRef.current = { shape: 'rest', until: 0 };
    try {
      const ctx = await ensureAudio();
      const res = await fetch('/api/public/ahao-speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, lang }),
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
          fromAudio: lang === 'taigi',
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
          const next = nextMouth(placedRef.current, framesRef.current, time, holdRef.current);
          holdRef.current = next;
          if (next.shape !== mouthRef.current) showMouth(next.shape);
        },
        onStart: () => setPhase('speaking'),
        onStop: (stop) => {
          stopAudioRef.current = stop;
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '聲音沒播出來，字跟畫面在。');
    } finally {
      if (gen !== speakGen.current) return;
      stopAudioRef.current = null;
      showMouth('rest');
      setPhase('idle');
      if (reply.show === 'video' && reply.video) setShowVideo(true);
    }
  }

  async function submit(payload: { text?: string; audio?: Blob }) {
    if (busyRef.current) return;
    busyRef.current = true;
    stopVoice();
    setShowVideo(false);
    setError('');
    setPhase('thinking');
    showMouth('rest');
    try {
      const reply = await askAhao(scene, lang, turnsRef.current, payload);
      await speak(reply);
    } catch (err) {
      setPhase('idle');
      setError(err instanceof Error ? err.message : '阿豪這次沒接上，再講一次');
    } finally {
      busyRef.current = false;
    }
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

  const phaseLabel = phase === 'listening' ? '在聽' : phase === 'thinking' ? '在翻這一頁' : phase === 'speaking' ? '在講' : '你先點，或直接說';
  const busy = phase === 'thinking' || phase === 'speaking';

  return (
    <main className={`ahao-stage is-${phase}`}>
      <header className="ahao-bar">
        <LocalLink to="/briefings">回簡報</LocalLink>
        <div className="ahao-switch" role="group" aria-label="場面">
          <button type="button" className={scene === 'alliance' ? 'is-on' : ''} onClick={() => pickScene('alliance')}>聯盟</button>
          <button type="button" className={scene === 'taskgo' ? 'is-on' : ''} onClick={() => pickScene('taskgo')}>匠管</button>
        </div>
        <div className="ahao-switch" role="group" aria-label="語言">
          <button type="button" className={lang === 'zh' ? 'is-on' : ''} onClick={() => setLang('zh')}>國語</button>
          <button type="button" className={lang === 'taigi' ? 'is-on' : ''} onClick={() => setLang('taigi')}>台語</button>
        </div>
      </header>

      <section className="ahao-body">
        <div className="ahao-talk">
          <div className="ahao-face-wrap" role="img" aria-label="阿豪">
            {AHAO_FACES.map((face) => (
              <img key={face.id} src={face.src} alt="" className={mouth === face.id ? 'is-on' : ''} />
            ))}
          </div>
          <p className="ahao-phase">{phaseLabel}</p>
          {heard && <p className="ahao-heard">{heard}</p>}
          <p className="ahao-say">{say}</p>
          {taigi && <p className="ahao-taigi">{taigi}</p>}
          {cite && <p className="ahao-cite">{cite}</p>}
          {error && <p className="ahao-error">{error}</p>}
          <div className="ahao-next">
            {next.map((prompt) => (
              <button key={prompt} type="button" disabled={busy} onClick={() => { void submit({ text: prompt }); }}>
                {prompt}
              </button>
            ))}
          </div>
        </div>

        <aside className={`ahao-screen${showVideo && video?.vertical ? ' is-portrait' : ''}`}>
          <div className="ahao-frame">
            {showVideo && video ? (
              <video
                ref={videoRef}
                key={video.src}
                src={video.src}
                poster={video.poster}
                controls
                autoPlay
                playsInline
              />
            ) : image ? (
              <img src={image} alt={cite || '這一頁簡報'} />
            ) : (
              <p className="ahao-screen-empty">翻到有畫面的那一頁，投影片會出現在這裡。</p>
            )}
            {video && !showVideo && (
              <button type="button" className="ahao-play" onClick={() => setShowVideo(true)}>放這段影片</button>
            )}
          </div>
        </aside>
      </section>

      <footer className="ahao-dock">
        {canRecord && (
          <button
            type="button"
            className="ahao-hold"
            disabled={busy}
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
            placeholder="或打一句，例如：把有影片的那頁放給我看"
            maxLength={300}
            aria-label="跟阿豪說"
          />
          <button type="submit" disabled={busy}>送出</button>
        </form>
      </footer>
    </main>
  );
}
