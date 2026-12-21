import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { brandSettingsApi, type BrandSettings } from '@/lib/api';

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
  const [reviewAgent, setReviewAgent] = useState<'muse' | 'grokbot'>(settings.reviewAgent ?? 'grokbot');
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
        reviewAgent,
        museReviewIntervalMin: intervalMin,
        ...(webhookUrl || webhookAuth ? { grokbotWebhookUrl: webhookUrl, grokbotWebhookAuth: webhookAuth } : {}),
      });
      setWebhookUrl('');
      setWebhookAuth('');
      setNotice('已儲存主審與 Grokbot 設定');
      onChanged();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  async function copyPrompt() {
    const text = settings.museReviewPrompt ?? '';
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
      <h3 style={{ fontSize: 16, margin: 0 }}>主審與 Grokbot</h3>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.7 }}>
        圖文齊了之後，由主審 Agent 拿給品牌主看。Grokbot 用 webhook 即時叫醒；Muse 依間隔定時來查。
      </p>
      <label style={{ fontSize: 14 }}>
        主審 Agent
        <select
          value={reviewAgent}
          disabled={!canManage}
          onChange={(e) => setReviewAgent(e.target.value === 'muse' ? 'muse' : 'grokbot')}
          style={{ marginLeft: 8, padding: '6px 8px' }}
        >
          <option value="grokbot">Grokbot</option>
          <option value="muse">Muse</option>
        </select>
      </label>
      {reviewAgent === 'muse' && (
        <label style={{ fontSize: 14 }}>
          Muse 待審檢查間隔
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
        <strong style={{ fontSize: 13 }}>Grokbot webhook</strong>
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
          placeholder="Authorization: Bearer ..."
          onChange={(e) => setWebhookAuth(e.target.value)}
          style={{ padding: '8px 10px' }}
        />
      </div>
      {reviewAgent === 'muse' && settings.museReviewPrompt && (
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--color-bg-soft)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>給 Muse 的待審設定文</strong>
            <Button variant="secondary" onClick={() => void copyPrompt()}>{copied ? '已複製' : '複製設定文'}</Button>
          </div>
          <pre style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.7 }}>
            {settings.museReviewPrompt}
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
