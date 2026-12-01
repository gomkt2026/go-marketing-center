import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LocalLink } from '@/pages/public/locale';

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
  deck: 'alliance-1012' | 'alliance-ai' | '';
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
  'alliance-1012': '聯盟簡報',
  'alliance-ai': 'AI 簡報',
} as const;

const OPENING: Record<Scene, { say: string; next: string[] }> = {
  alliance: {
    say: '哩來。我站在簡報旁邊，你點下面，或直接跟我講。我會把那一頁翻出來，有影片的我也放。',
    next: ['工程聯盟的價值是什麼', '案子怎麼走到請款', '有影片的那頁放給我看'],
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

function playBuffer(
  bytes: ArrayBuffer,
  audioCtx: AudioContext,
  onLevel: (level: number) => void,
  onSource: (source: AudioBufferSourceNode) => void,
): Promise<void> {
  return audioCtx.decodeAudioData(bytes.slice(0)).then((buffer) => new Promise((resolve) => {
    const source = audioCtx.createBufferSource();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.buffer = buffer;
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
    onSource(source);
    const samples = new Uint8Array(analyser.frequencyBinCount);
    let frame = 0;
    const tick = () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const n = (samples[i] - 128) / 128;
        sum += n * n;
      }
      onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4));
      frame = requestAnimationFrame(tick);
    };
    source.onended = () => {
      cancelAnimationFrame(frame);
      onLevel(0);
      resolve();
    };
    frame = requestAnimationFrame(tick);
    source.start();
  }));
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
  const faceRef = useRef<HTMLImageElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopTimerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const listeningRef = useRef(false);
  const holdGen = useRef(0);
  const turnsRef = useRef<Turn[]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const previous = document.title;
    document.title = '阿豪現場對談';
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    sourceRef.current?.stop();
    void audioCtxRef.current?.close();
  }, []);

  function setTalk(level: number) {
    const face = faceRef.current;
    if (!face) return;
    face.style.transform = level > 0.04
      ? `translateY(${level * 8}px) scale(${1 + level * 0.035})`
      : '';
  }

  function stopVoice() {
    try {
      sourceRef.current?.stop();
    } catch {
      /* 已經播完 */
    }
    sourceRef.current = null;
    setTalk(0);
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
      return;
    }
    setPhase('speaking');
    try {
      const ctx = await ensureAudio();
      const res = await fetch('/api/public/ahao-speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: reply.say }),
      });
      if (!res.ok) throw new Error('聲音這次沒出來');
      const bytes = await res.arrayBuffer();
      await playBuffer(bytes, ctx, setTalk, (source) => {
        sourceRef.current = source;
      });
    } catch {
      setError('聲音沒播出來，字跟畫面在。');
    } finally {
      setTalk(0);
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
    setTalk(0);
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
          <div className="ahao-face-wrap">
            <img ref={faceRef} src="/brands/taskgo-ahao.png" alt="阿豪" />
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

        <aside className="ahao-screen">
          {showVideo && video ? (
            <video
              ref={videoRef}
              key={video.src}
              src={video.src}
              poster={video.poster}
              controls
              autoPlay
              playsInline
              className={video.vertical ? 'is-vertical' : ''}
            />
          ) : image ? (
            <img src={image} alt={cite || '這一頁簡報'} />
          ) : (
            <p className="ahao-screen-empty">翻到有畫面的那一頁，投影片會出現在這裡。</p>
          )}
          {video && !showVideo && (
            <button type="button" className="ahao-play" onClick={() => setShowVideo(true)}>放這段影片</button>
          )}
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
