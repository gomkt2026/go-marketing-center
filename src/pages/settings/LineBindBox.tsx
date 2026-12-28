import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { useAsyncData } from '@/hooks/useAsyncData';
import { api } from '@/lib/api';

/** 綁定登入者自己的 LINE。綁定碼只能由本人產生，不能替別人綁。 */
export function LineBindBox({ onBound }: { onBound?: () => void }) {
  const { data, loading, error, reload, reloadQuiet } = useAsyncData(() => api.lineBinding(), []);
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const bound = Boolean(data?.bound);
  const wasBound = useRef<boolean | null>(null);

  // 在 LINE 傳出綁定碼後，畫面自己更新
  useEffect(() => {
    if (!code || bound) return;
    const timer = window.setInterval(reloadQuiet, 5000);
    return () => window.clearInterval(timer);
  }, [code, bound, reloadQuiet]);
  useEffect(() => {
    if (!data) return;
    if (wasBound.current === false && data.bound) { setCode(null); setMessage('LINE 綁定完成'); onBound?.(); }
    wasBound.current = data.bound;
  }, [data]);

  if (loading && !data) return <p className="muted">讀取 LINE 綁定狀態…</p>;
  if (error && !data) return <p className="muted">{error} <button type="button" className="link-button" onClick={reload}>重試</button></p>;
  if (!data) return null;
  if (!data.configured) return <p className="notice-warn">伺服器還沒設定 LINE 官方帳號，請聯絡 Go 管理者。</p>;

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try { await work(); } catch (e) { setMessage(e instanceof Error ? e.message : '處理失敗，請再試一次'); } finally { setBusy(false); }
  }

  return (
    <div className="settings-block">
      <div className="review-buttons" style={{ alignItems: 'center' }}>
        <Badge tone={bound ? 'success' : 'accent'}>{bound ? '已綁定' : '還沒綁定'}</Badge>
        {bound && <span style={{ fontSize: 14 }}>{data.displayName ?? data.lineUserIdMasked}</span>}
        <Button variant={bound ? 'ghost' : 'primary'} disabled={busy} onClick={() => void run(async () => setCode(await api.createLineBindCode()))}>
          {bound ? '換一個 LINE' : '綁定我的 LINE'}
        </Button>
        {bound && <Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm('解除後就收不到 LINE 通知，也不能在 LINE 審核。確定解除？')) void run(async () => { await api.updateLineBinding({ unbind: true }); setCode(null); reload(); onBound?.(); }); }}>解除綁定</Button>}
      </div>
      {code && (
        <ol className="step-list">
          <li>{data.addFriendUrl ? <a href={data.addFriendUrl} target="_blank" rel="noreferrer">加 GO 行銷機器人為好友</a> : '在 LINE 打開 GO 行銷機器人，加為好友'}</li>
          <li>
            在聊天室傳出 <strong>綁定 {code.code}</strong>
            <span className="muted">（{new Date(code.expiresAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' })} 前有效）</span>{' '}
            <CopyButton text={`綁定 ${code.code}`} />
          </li>
          <li>收到綁定成功的回覆後，這裡會自動更新</li>
        </ol>
      )}
      {message && <p role="status" className="muted">{message}</p>}
    </div>
  );
}
