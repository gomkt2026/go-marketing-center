import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api, brandSettingsApi, type BrandSettings } from '@/lib/api';

/** 審核通知和產稿通知分開。同一個組織的品牌可以送到同一個審核 bot。 */
export function ReviewBotCard({ slug, settings, canManage, onChanged }: {
  slug: string; settings: BrandSettings; canManage: boolean; onChanged: () => void;
}) {
  const bots = settings.reviewBots ?? [];
  const current = settings.reviewBot;
  const [botId, setBotId] = useState(current?.id ?? '');
  const [name, setName] = useState(current?.name ?? '品牌秘書');
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, botId
        ? { reviewBotId: botId, ...(url || auth ? { reviewBotWebhookUrl: url, reviewBotWebhookAuth: auth } : {}) }
        : { reviewBotName: name, reviewBotWebhookUrl: url, reviewBotWebhookAuth: auth });
      setUrl('');
      setAuth('');
      setNotice('已儲存審核通知');
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>手機審核</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        新的待審稿會通知這裡的審核 bot，和產稿通知分開。同一個組織的其他品牌可以選同一個 bot。不同組織不能共用。
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>
        {current?.id ? `目前：${current.name}${current.hasUrl && current.hasAuth ? '，已接上' : '，還沒貼 webhook'}` : '還沒指定審核 bot'}
      </p>
      {bots.length > 0 && (
        <label style={{ fontSize: 14 }}>
          使用哪個審核 bot
          <select value={botId} disabled={!canManage} onChange={(e) => setBotId(e.target.value)} style={{ display: 'block', marginTop: 6, padding: '6px 8px' }}>
            <option value="">新增一個</option>
            {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
      )}
      {!botId && (
        <input value={name} disabled={!canManage} placeholder="名稱，例如品牌秘書" onChange={(e) => setName(e.target.value)} style={{ padding: '8px 10px' }} />
      )}
      <input value={url} disabled={!canManage} placeholder="審核 bot 的 Webhook URL" onChange={(e) => setUrl(e.target.value)} style={{ padding: '8px 10px' }} />
      <input value={auth} disabled={!canManage} placeholder="只貼 token，不要加 Authorization 或 Bearer" onChange={(e) => setAuth(e.target.value)} style={{ padding: '8px 10px' }} />
      {canManage && <div><Button disabled={saving || (!botId && (!name.trim() || !url.trim() || !auth.trim()))} onClick={() => void save()}>{saving ? '儲存中…' : '儲存審核通知'}</Button></div>}
      {canManage && current?.id && (
        <div style={{ display: 'grid', gap: 6 }}>
          <Button variant="secondary" disabled={saving} onClick={() => void api.createReviewKey(slug, current.name || '品牌秘書').then((res) => { setToken(res.token); setNotice(`這把金鑰只負責${res.organization.name ?? '這個組織'}，只顯示這一次。`); }).catch((e) => setNotice(e instanceof Error ? e.message : '金鑰產生失敗'))}>產生審核金鑰</Button>
          {token && <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{token}</code>}
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>審核 bot 請用這把金鑰連 Go。它只能讀取和審核這個組織的品牌，看不到其他組織。</p>
        </div>
      )}
      {notice && <p style={{ fontSize: 13, margin: 0 }}>{notice}</p>}
    </Card>
  );
}
