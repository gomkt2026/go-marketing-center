import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api, brandSettingsApi, type BrandSettings } from '@/lib/api';

/** 海巡專員通知：核准後發送、回報結果，與審核／產稿 bot 分開。 */
export function PatrolBotCard({ slug, settings, canManage, onChanged }: {
  slug: string; settings: BrandSettings; canManage: boolean; onChanged: () => void;
}) {
  const bots = settings.patrolBots ?? [];
  const current = settings.patrolBot;
  const [botId, setBotId] = useState(current?.id ?? '');
  const [name, setName] = useState(current?.name ?? '海巡專員');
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
        ? { patrolBotId: botId, ...(url || auth ? { patrolBotWebhookUrl: url, patrolBotWebhookAuth: auth } : {}) }
        : { patrolBotName: name, patrolBotWebhookUrl: url, patrolBotWebhookAuth: auth });
      setUrl('');
      setAuth('');
      setNotice('已儲存海巡通知');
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
      await api.testBotWebhook(slug, 'patrol');
      setNotice('已送出測試通知（請看海巡 bot 是否收到）');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '測試失敗');
    }
  }

  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>海巡專員通知</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        留言核准後會通知這裡，由海巡專員用品牌 Threads 帳號回覆並回報。與手機審核、產稿通知分開。
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>
        {current?.id ? `目前：${current.name}${current.hasUrl && current.hasAuth ? '，已接上' : '，還沒貼 webhook'}` : '還沒指定海巡 bot'}
      </p>
      {bots.length > 0 && (
        <label style={{ fontSize: 14 }}>
          使用哪個海巡 bot
          <select value={botId} disabled={!canManage} onChange={(e) => setBotId(e.target.value)} style={{ display: 'block', marginTop: 6, padding: '6px 8px' }}>
            <option value="">新增一個</option>
            {bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
      )}
      {!botId && (
        <input value={name} disabled={!canManage} placeholder="名稱，例如海巡專員" onChange={(e) => setName(e.target.value)} style={{ padding: '8px 10px' }} />
      )}
      <input value={url} disabled={!canManage} placeholder="海巡 bot 的 Webhook URL" onChange={(e) => setUrl(e.target.value)} style={{ padding: '8px 10px' }} />
      <input value={auth} disabled={!canManage} placeholder="只貼 token，不要加 Authorization 或 Bearer" onChange={(e) => setAuth(e.target.value)} style={{ padding: '8px 10px' }} />
      {canManage && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button disabled={saving || (!botId && (!name.trim() || !url.trim() || !auth.trim()))} onClick={() => void save()}>{saving ? '儲存中…' : '儲存海巡通知'}</Button>
          {current?.hasUrl && current?.hasAuth && (
            <Button variant="secondary" disabled={saving} onClick={() => void testNotify()}>測試 webhook</Button>
          )}
        </div>
      )}
      {canManage && current?.id && (
        <div style={{ display: 'grid', gap: 6 }}>
          <Button variant="secondary" disabled={saving} onClick={() => void api.createPatrolKey(slug, current.name || '海巡專員').then((res) => { setToken(res.token); setNotice(`這把金鑰只負責${res.organization.name ?? '這個組織'}海巡，只顯示這一次。`); }).catch((e) => setNotice(e instanceof Error ? e.message : '金鑰產生失敗'))}>產生海巡金鑰</Button>
          {token && <code style={{ fontSize: 12, wordBreak: 'break-all' }}>{token}</code>}
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>海巡 bot 用這把金鑰連 Go，只能列已核准、領取發送、回報結果。</p>
        </div>
      )}
      {notice && <p style={{ fontSize: 13, margin: 0 }}>{notice}</p>}
    </Card>
  );
}