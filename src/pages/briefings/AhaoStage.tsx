import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LocalLink } from '@/pages/public/locale';

type Scene = 'alliance' | 'taskgo';
type Lang = 'zh' | 'taigi';
type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface PageRef {
  deck: 'alliance-1012' | 'alliance-ai';
  at: number;
  title: string;
}

interface Reply {
  heard: string;
  say: string;
  taigi: string;
  deck: PageRef['deck'] | '';
  at: number | null;
  title: string;
  audioBase64: string | null;
}

const DECK_LABEL: Record<PageRef['deck'], string> = {
  'alliance-1012': '聯盟簡報',
  'alliance-ai': 'AI 簡報',
};

async function askAhao(scene: Scene, lang: Lang, payload: { text?: string; audio?: Blob }): Promise<Reply> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 70_000);
  try {
    let body: BodyInit;
    let headers: HeadersInit | undefined;
    if (payload.audio) {
      const form = new FormData();
      form.set('scene', scene);
      form.set('lang', lang);
      form.set('audio', payload.audio, 'question.webm');
      body = form;
    } else {
      headers = { 'Content-Type': 'application/json' };
      body = JSON.stringify({ scene, lang, text: payload.text ?? '' });
    }
    const res = await fetch('/api/public/ahao-stage', { method: 'POST', body, headers, signal: ctrl.signal });
    const data = await res.json().catch(() => ({})) as Reply & { error?: string };
    if (!res.ok) throw new Error(data.error || '阿豪這次沒答出來，再問一次');
    return data;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new Error('等太久了，再問一次');
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function playMp3(
  base64: string,
  audioCtx: AudioContext,
  onLevel: (level: number) => void,
): Promise<void> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return audioCtx.decodeAudioData(bytes.buffer.slice(0)).then((buffer) => new Promise((resolve) => {
    const source = audioCtx.createBufferSource();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 256;
    source.buffer = buffer;
    source.connect(analyser);
    analyser.connect(audioCtx.destination);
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
  const [pages, setPages] = useState<PageRef[]>([]);
  const [draft, setDraft] = useState('');
  const [heard, setHeard] = useState('');
  const [say, setSay] = useState('按住下面的按鈕，問簡報裡的事。');
  const [taigi, setTaigi] = useState('');
  const [cite, setCite] = useState('');
  const [error, setError] = useState('');
  const [canRecord, setCanRecord] = useState(true);
  const faceRef = useRef<HTMLImageElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stopTimerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const listeningRef = useRef(false);
  const holdGen = useRef(0);

  useEffect(() => {
    const previous = document.title;
    document.title = '阿豪現場對談';
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/public/ahao-stage?scene=${scene}`)
      .then((res) => res.json())
      .then((data: { pages?: PageRef[] }) => {
        if (!cancelled) setPages(data.pages ?? []);
      })
      .catch(() => {
        if (!cancelled) setPages([]);
      });
    return () => {
      cancelled = true;
    };
  }, [scene]);

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (stopTimerRef.current) window.clearTimeout(stopTimerRef.current);
    void audioCtxRef.current?.close();
  }, []);

  function setTalk(level: number) {
    const face = faceRef.current;
    if (!face) return;
    face.style.transform = level > 0.04
      ? `translateY(${level * 8}px) scale(${1 + level * 0.035})`
      : '';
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
    setCite(reply.at && reply.deck ? `出自${DECK_LABEL[reply.deck]}第 ${reply.at} 頁〈${reply.title}〉` : '');
    if (!reply.audioBase64) {
      setPhase('idle');
      return;
    }
    setPhase('speaking');
    try {
      const ctx = await ensureAudio();
      await playMp3(reply.audioBase64, ctx, setTalk);
    } catch {
      setError('聲音沒播出來，字幕在上面。');
    } finally {
      setTalk(0);
      setPhase('idle');
    }
  }

  async function submit(payload: { text?: string; audio?: Blob }) {
    if (busyRef.current) return;
    busyRef.current = true;
    setError('');
    setPhase('thinking');
    setTalk(0);
    try {
      const reply = await askAhao(scene, lang, payload);
      await speak(reply);
    } catch (err) {
      setPhase('idle');
      setError(err instanceof Error ? err.message : '阿豪這次沒答出來，再問一次');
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
      setError('麥克風沒開，改在下面打字。');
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

  const phaseLabel = phase === 'listening' ? '在聽' : phase === 'thinking' ? '在想' : phase === 'speaking' ? '在講' : '待命';

  return (
    <main className={`ahao-stage is-${phase}`}>
      <header className="ahao-bar">
        <LocalLink to="/briefings">回簡報</LocalLink>
        <div className="ahao-switch" role="group" aria-label="場面">
          <button type="button" className={scene === 'alliance' ? 'is-on' : ''} onClick={() => setScene('alliance')}>聯盟</button>
          <button type="button" className={scene === 'taskgo' ? 'is-on' : ''} onClick={() => setScene('taskgo')}>匠管</button>
        </div>
        <div className="ahao-switch" role="group" aria-label="語言">
          <button type="button" className={lang === 'zh' ? 'is-on' : ''} onClick={() => setLang('zh')}>國語</button>
          <button type="button" className={lang === 'taigi' ? 'is-on' : ''} onClick={() => setLang('taigi')}>台語</button>
        </div>
      </header>

      <section className="ahao-body">
        <div className="ahao-face-wrap">
          <img ref={faceRef} src="/brands/taskgo-ahao.png" alt="阿豪" />
        </div>
        <p className="ahao-phase">{phaseLabel}</p>
        {heard && <p className="ahao-heard">你問：{heard}</p>}
        <p className="ahao-say">{say}</p>
        {taigi && <p className="ahao-taigi">台語字幕　{taigi}</p>}
        {cite && <p className="ahao-cite">{cite}</p>}
        {error && <p className="ahao-error">{error}</p>}
      </section>

      <footer className="ahao-dock">
        {canRecord && (
          <button
            type="button"
            className="ahao-hold"
            disabled={phase === 'thinking' || phase === 'speaking'}
            onPointerDown={(event) => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              void startHold();
            }}
            onPointerUp={stopHold}
            onPointerCancel={stopHold}
          >
            {phase === 'listening' ? '放開，我來答' : '按住說話'}
          </button>
        )}
        <form onSubmit={onType}>
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="或打字問，例如：工程聯盟的價值是什麼"
            maxLength={300}
            aria-label="打字問阿豪"
          />
          <button type="submit" disabled={phase === 'thinking' || phase === 'speaking'}>送出</button>
        </form>
        <details>
          <summary>今天這包有 {pages.length} 頁</summary>
          <ol>
            {pages.map((page) => (
              <li key={`${page.deck}-${page.at}`}>{DECK_LABEL[page.deck]} {page.at}. {page.title}</li>
            ))}
          </ol>
        </details>
      </footer>
    </main>
  );
}
