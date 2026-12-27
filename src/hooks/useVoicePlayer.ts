import { useCallback, useEffect, useRef, useState } from 'react';

/** 很短的無聲音檔：按下按鈕時先播一次，手機瀏覽器之後才肯播合成好的聲音。 */
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

export interface VoiceItem {
  id: string;
  load: (signal: AbortSignal) => Promise<Blob>;
}

/** 按了才載入聲音；可以播一句，也可以接著播，隨時能停。 */
export function useVoicePlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    audioRef.current?.pause();
    setActiveId(null);
    setPhase('idle');
  }, []);

  useEffect(() => () => { abortRef.current?.abort(); audioRef.current?.pause(); }, []);

  const play = useCallback(async (items: VoiceItem[]) => {
    stop();
    if (!items.length) return;
    const control = new AbortController();
    abortRef.current = control;
    setError(null);
    const audio = audioRef.current ?? new Audio();
    audioRef.current = audio;
    audio.src = SILENCE;
    audio.play().catch(() => undefined);
    try {
      for (const item of items) {
        setActiveId(item.id);
        setPhase('loading');
        const url = URL.createObjectURL(await item.load(control.signal));
        try {
          if (control.signal.aborted) return;
          audio.src = url;
          setPhase('playing');
          await new Promise<void>((resolve, reject) => {
            audio.onended = () => resolve();
            audio.onerror = () => reject(new Error('這段聲音播不出來'));
            control.signal.addEventListener('abort', () => resolve(), { once: true });
            audio.play().catch(reject);
          });
          if (control.signal.aborted) return;
        } finally {
          audio.onended = null;
          audio.onerror = null;
          URL.revokeObjectURL(url);
        }
      }
      stop();
    } catch (e) {
      if (control.signal.aborted) return;
      stop();
      setError(e instanceof Error ? e.message : '聲音播不出來');
    }
  }, [stop]);

  return { activeId, phase, error, play, stop };
}
