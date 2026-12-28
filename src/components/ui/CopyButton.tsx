import { useEffect, useRef, useState } from 'react';
import { copyText } from '@/lib/copy';
import { Button } from './Button';

export function CopyButton({ text, label = '複製', variant = 'secondary' }: { text: string; label?: string; variant?: 'primary' | 'secondary' | 'ghost' }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <Button
      variant={variant}
      onClick={async () => {
        setState(await copyText(text) ? 'ok' : 'fail');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 1800);
      }}
    >
      {state === 'ok' ? '已複製' : state === 'fail' ? '複製失敗，請手動選取' : label}
    </Button>
  );
}
