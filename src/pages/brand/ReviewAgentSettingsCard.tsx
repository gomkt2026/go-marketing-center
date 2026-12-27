import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api, brandSettingsApi, type BrandSettings } from '@/lib/api';

export function ReviewAgentSettingsCard({
  slug,
  settings,
  canManage,
  onChanged,
}: {
  slug: string;
  settings: BrandSettings;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [mediaAgent, setMediaAgent] = useState<'muse' | 'grokbot'>(settings.mediaAgent ?? 'grokbot');
  const [executorAgent, setExecutorAgent] = useState<'muse' | 'grokbot'>(settings.executorAgent ?? settings.reviewAgent ?? 'grokbot');
  const [intervalMin, setIntervalMin] = useState(settings.museReviewIntervalMin ?? 5);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookAuth, setWebhookAuth] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      await brandSettingsApi.update(slug, {
        reviewAgent: executorAgent,
        executorAgent,
        mediaAgent,
        museReviewIntervalMin: intervalMin,
        ...(webhookUrl || webhookAuth ? { grokbotWebhookUrl: webhookUrl, grokbotWebhookAuth: webhookAuth } : {}),
      });
      setWebhookUrl('');
      setWebhookAuth('');
      setNotice('已儲存審核與圖影設定');
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  async function copyPrompt() {
    const text = [
      '請建立一個重複任務，名稱：GO 圖影任務。',
      '',
      `每 ${intervalMin} 分鐘執行一次。`,
      '每次只做這些事：',
      '1. 呼叫 GO 的 list_tasks。',
      '2. 若有 kind 為 card 或 video 的任務，就 claim_task。',
      '3. 依任務說明做圖或影片，完成後用 report_asset 交回。',
      '4. 不要自己發布，也不要自己決定審核結果。',
      '5. 沒有任務就安靜結束。',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setNotice('複製失敗，請手動選取設定文');
    }
  }

  return (
    <Card style={{ display: 'grid', gap: 12 }}>
      <h3 style={{ fontSize: 16, margin: 0 }}>審核與圖影</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        {slug === 'homigo'
          ? '確認可在執行端或 GO 總覽完成，同一篇只確認一次。圖和影片由目前執行端製作。Grokbot 用 webhook 叫醒；另一執行端依間隔來領任務。'
          : '審核固定由 Grokbot 推給品牌主。圖和影片可選目前可用的執行端來做。'}
      </p>
      {slug === 'homigo' && (
        <label style={{ fontSize: 14 }}>
          目前執行端
          <select
            value={executorAgent}
            disabled={!canManage}
            onChange={(e) => setExecutorAgent(e.target.value === 'muse' ? 'muse' : 'grokbot')}
            style={{ marginLeft: 8, padding: '6px 8px' }}
          >
            <option value="grokbot">Grokbot</option>
            <option value="muse">Muse</option>
          </select>
        </label>
      )}
      <label style={{ fontSize: 14 }}>
        圖影製作者
        <select
          value={mediaAgent}
          disabled={!canManage}
          onChange={(e) => setMediaAgent(e.target.value === 'muse' ? 'muse' : 'grokbot')}
          style={{ marginLeft: 8, padding: '6px 8px' }}
        >
          <option value="grokbot">Grokbot</option>
          <option value="muse">Muse</option>
        </select>
      </label>
      {mediaAgent === 'muse' && (
        <label style={{ fontSize: 14 }}>
          領圖影任務間隔
          <select
            value={intervalMin}
            disabled={!canManage}
            onChange={(e) => setIntervalMin(Number(e.target.value))}
            style={{ marginLeft: 8, padding: '6px 8px' }}
          >
            <option value={5}>每 5 分鐘</option>
            <option value={10}>每 10 分鐘</option>
            <option value={15}>每 15 分鐘</option>
          </select>
        </label>
      )}
      <div style={{ display: 'grid', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>產稿通知 webhook</strong>
        <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: 0 }}>
          {settings.grokbotWebhook?.hasUrl && settings.grokbotWebhook?.hasAuth
            ? '已儲存 webhook。若要更換，再貼一次新的 URL 與 Authorization。'
            : '到 Grokbot 例行任務複製 webhook URL 與 Authorization，貼在這裡。'}
        </p>
        <input
          value={webhookUrl}
          disabled={!canManage}
          placeholder="Webhook URL"
          onChange={(e) => setWebhookUrl(e.target.value)}
          style={{ padding: '8px 10px' }}
        />
        <input
          value={webhookAuth}
          disabled={!canManage}
          placeholder="只貼 token，不要加 Authorization 或 Bearer"
          onChange={(e) => setWebhookAuth(e.target.value)}
          style={{ padding: '8px 10px' }}
        />
        {canManage && (
          <Button variant="secondary" onClick={() => void api.testBotWebhook(slug, 'produce').then(() => setNotice('產稿測試通知已送出，不會觸發製作')).catch((e) => setNotice(e instanceof Error ? e.message : '測試失敗'))}>
            測試產稿通知
          </Button>
        )}
      </div>
      {mediaAgent === 'muse' && (
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--color-bg-soft)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>給 Muse 的圖影設定文</strong>
            <Button variant="secondary" onClick={() => void copyPrompt()}>{copied ? '已複製' : '複製設定文'}</Button>
          </div>
          <pre style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.7 }}>
            {[
              '請建立一個重複任務，名稱：GO 圖影任務。',
              '',
              `每 ${intervalMin} 分鐘執行一次。`,
              '每次只做這些事：',
              '1. 呼叫 GO 的 list_tasks。',
              '2. 若有 kind 為 card 或 video 的任務，就 claim_task。',
              '3. 依任務說明做圖或影片，完成後用 report_asset 交回。',
              '4. 不要自己發布，也不要自己決定審核結果。',
              '5. 沒有任務就安靜結束。',
            ].join('\n')}
          </pre>
        </div>
      )}
      {canManage && (
        <div>
          <Button disabled={saving} onClick={() => void save()}>{saving ? '儲存中…' : '儲存'}</Button>
        </div>
      )}
      {notice && <p style={{ fontSize: 13, margin: 0 }}>{notice}</p>}
    </Card>
  );
}
