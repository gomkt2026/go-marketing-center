import { useEffect, useState, type CSSProperties } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { ApiError, bufferApi, type BufferChannel, type BufferSettings } from '@/lib/api';
import { BufferChannelPicker, pickedIds, picksOf, type ChannelPicks } from '@/pages/brand/BufferChannelPicker';

const inputStyle: CSSProperties = {
  padding: '8px 10px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
  width: '100%',
};

export function BufferSettingsCard({ slug, canManage, onChanged }: { slug: string; canManage: boolean; onChanged?: () => void }) {
  const [settings, setSettings] = useState<BufferSettings | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [available, setAvailable] = useState<BufferChannel[] | null>(null);
  const [picks, setPicks] = useState<ChannelPicks>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    const data = await bufferApi.get(slug);
    setSettings(data.settings);
  };

  useEffect(() => { void load().catch(() => setSettings(null)); }, [slug]);

  const openPicker = async (chosen: BufferChannel[]) => {
    const { channels } = await bufferApi.listChannels(slug);
    setAvailable(channels);
    setPicks(picksOf(chosen, channels));
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      await load();
      onChanged?.();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ fontSize: 16, margin: 0 }}>Buffer 連線</h2>
        <Badge tone={settings?.keySet && settings.keyStatus === 'valid' ? 'success' : 'default'}>
          {settings?.keySet ? (settings.keyStatus === 'valid' ? 'Key 有效' : 'Key 無效') : '還沒設定 Key'}
        </Badge>
      </div>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        每個品牌用自己的免費 Buffer 帳號。請在 Buffer 後台接好 Facebook、Instagram、Threads，再到 Settings → API 產生 Personal API Key。
        請勾選 posts、assets、engagements、insights。Key 只存在 GO，畫面不會再顯示完整金鑰。
        儲存 Key 或換帳號都不會切換發文方式。
        免費方案每個社群網路終身最多換 8 個頻道，不要拿正式帳號亂綁測試粉專。
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>
        {settings?.channels?.length ? '已綁定的帳號' : '還沒綁定帳號'}
      </p>
      {settings?.channels?.length ? (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
          {settings.channels.map((channel) => (
            <li key={channel.channelId}>{channel.platform}：{channel.name}</li>
          ))}
        </ul>
      ) : null}
      {canManage && available && (
        <div style={{ display: 'grid', gap: 12, padding: 14, border: '1px solid var(--color-border)', borderRadius: 10 }}>
          <strong style={{ fontSize: 14 }}>選擇要發文的帳號</strong>
          <BufferChannelPicker available={available} picks={picks} onChange={setPicks} disabled={busy} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={busy || !pickedIds(picks).length} onClick={() => void run(async () => {
              await bufferApi.bindChannels(slug, pickedIds(picks));
              setAvailable(null);
            })}>儲存帳號</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setAvailable(null)}>取消</Button>
          </div>
        </div>
      )}
      {canManage && (
        <>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="貼上 Buffer Personal API Key"
            style={inputStyle}
            autoComplete="off"
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={busy || !apiKey.trim()} onClick={() => void run(async () => {
              const saved = await bufferApi.saveKey(slug, apiKey.trim());
              setApiKey('');
              await openPicker(saved.settings.channels);
            })}>儲存 Key</Button>
            <Button variant="secondary" disabled={busy || !settings?.keySet} onClick={() => void run(() => openPicker(settings?.channels ?? []))}>更換帳號</Button>
            <Button variant="secondary" disabled={busy || !settings?.keySet} onClick={() => void run(async () => { await bufferApi.refresh(slug); })}>重新檢查連線</Button>
            <Button variant="ghost" disabled={busy || !settings?.keySet} onClick={() => {
              if (!window.confirm('清除 Key 後，Go 就不能再把貼文送到 Buffer，要重新貼上 Key 才會恢復。已經排進 Buffer 的貼文，請到 Buffer 後台確認。確定清除？')) return;
              void run(async () => { await bufferApi.clearKey(slug); });
            }}>清除 Key（暫停 Buffer 發布）</Button>
          </div>
        </>
      )}
      {settings?.lastError && <p style={{ color: 'var(--color-danger-text)', fontSize: 13, margin: 0 }}>{settings.lastError}</p>}
      {message && <p style={{ color: 'var(--color-danger-text)', fontSize: 13, margin: 0 }}>{message}</p>}
    </Card>
  );
}
