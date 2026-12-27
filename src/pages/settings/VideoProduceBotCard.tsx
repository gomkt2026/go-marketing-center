import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { brandSettingsApi, type BrandSettings } from '@/lib/api';
import { api } from '@/lib/api';

/** 影片製作通知：影片行程交給外部 AI、影片被退回修改。未設定時沿用產稿 grokbot webhook。 */
export function VideoProduceBotCard({ slug, settings, canManage, onChanged }: {
  slug: string; settings: BrandSettings; canManage: boolean; onChanged: () => void;
}) {
  const bots = settings.videoProduceBots ?? [];
  const current = settings.videoProduceBot;
  const [botId, setBotId] = useState(current?.id ?? '');
  const [name, setName] = useState(current?.name ?? '影片製作');
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, botId
        ? { videoProduceBotId: botId, ...(url || auth ? { videoProduceBotWebhookUrl: url, videoProduceBotWebhookAuth: auth } : {}) }
        : { videoProduceBotName: name, videoProduceBotWebhookUrl: url, videoProduceBotWebhookAuth: auth });
      setUrl('');
      setAuth('');
      setNotice('已儲存影片製作通知');
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  async function testNotify() {
    setNotice(null);
    try {
      await api.testBotWebhook(slug, 'video_produce');
      setNotice('測試通知已傳送成功');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '測試失敗');
    }
  }

  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>影片製作通知（選填）</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        影片行程交給外部 AI 製作，或影片被退回修改時通知這裡。沒設定時沿用產稿 grokbot webhook。影片完成後仍會通知審核 bot。
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>
        {current?.id
          ? `目前：${current.name}${current.hasUrl && current.hasAuth ? '，已接上' : '，還沒貼 webhook'}`
          : '未指定（將沿用產稿通知）'}
      </p>
      {bots.length > 0 && (
        <label style={{ fontSize: 14 }}>
          使用哪個影片製作 bot
          <select value={botId} disabled={!canManage} onChange={(e) => setBotId(e.target.value)} style={{ display: 'block', marginTop: 6, padding: '6px 8px' }}>
            <option value="">新增一個</option>
            {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
      )}
      {!botId && (
        <input value={name} disabled={!canManage} placeholder="名稱，例如影片製作" onChange={(e) => setName(e.target.value)} style={{ padding: '8px 10px' }} />
      )}
      <input value={url} disabled={!canManage} placeholder="Webhook URL" onChange={(e) => setUrl(e.target.value)} style={{ padding: '8px 10px' }} />
      <input value={auth} disabled={!canManage} placeholder="只貼 token，不要加 Authorization 或 Bearer" onChange={(e) => setAuth(e.target.value)} style={{ padding: '8px 10px' }} />
      {canManage && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button disabled={saving || (!botId && (!name.trim() || !url.trim() || !auth.trim()))} onClick={() => void save()}>{saving ? '儲存中…' : '儲存影片製作通知'}</Button>
          <Button variant="secondary" disabled={saving} onClick={() => void testNotify()}>測試通知</Button>
        </div>
      )}
      {notice && <p style={{ fontSize: 13, margin: 0, color: notice.includes('失敗') ? 'var(--color-danger)' : undefined }}>{notice}</p>}
    </Card>
  );
}