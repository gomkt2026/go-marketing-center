import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api, brandSettingsApi, type BrandSettings } from '@/lib/api';

/** 產稿通知：行程交給外部 AI、稿件被退回修改。測試結果會直接顯示在這張卡。 */
export function ProduceNoticeCard({ slug, settings, canManage, onChanged }: {
  slug: string; settings: BrandSettings; canManage: boolean; onChanged: () => void;
}) {
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const ready = Boolean(settings.grokbotWebhook?.hasUrl && settings.grokbotWebhook?.hasAuth);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, { grokbotWebhookUrl: url, grokbotWebhookAuth: auth });
      setUrl('');
      setAuth('');
      setNotice('已儲存產稿通知');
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
      await api.testBotWebhook(slug, 'produce');
      setNotice('測試成功：產稿通知已送達，不會觸發製作');
    } catch (e) {
      setNotice(`測試失敗：${e instanceof Error ? e.message : '未知錯誤'}`);
    }
  }

  return (
    <Card style={{ display: 'grid', gap: 10 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>產稿通知</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        行程交給外部 AI，或稿件被退回修改時通知這裡。審核通知請用上面的審核 bot。
      </p>
      <p style={{ fontSize: 13, margin: 0 }}>{ready ? '已接上產稿 webhook' : '還沒設定產稿 webhook'}</p>
      <input value={url} disabled={!canManage} placeholder="Webhook URL" onChange={(e) => setUrl(e.target.value)} style={{ padding: '8px 10px' }} />
      <input value={auth} disabled={!canManage} placeholder="只貼 token，不要加 Authorization 或 Bearer" onChange={(e) => setAuth(e.target.value)} style={{ padding: '8px 10px' }} />
      {canManage && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button disabled={saving || !url.trim() || !auth.trim()} onClick={() => void save()}>{saving ? '儲存中…' : '儲存產稿通知'}</Button>
          <Button variant="secondary" disabled={saving} onClick={() => void testNotify()}>測試產稿通知</Button>
        </div>
      )}
      {notice && (
        <p style={{ fontSize: 13, margin: 0, color: notice.startsWith('測試失敗') || notice.includes('失敗') ? 'var(--color-danger)' : undefined }}>
          {notice}
        </p>
      )}
    </Card>
  );
}
