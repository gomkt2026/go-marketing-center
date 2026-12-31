import { useEffect, useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { brandSettingsApi } from '@/lib/api';

type NoticeRow = {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
  entityId: string | null;
  channel?: string | null;
  recipientName?: string | null;
  ackedAt?: string | null;
  workStatus?: string | null;
  payload?: { event?: string } | null;
};

const KIND: Record<string, string> = {
  review: '待審', produce: '行程製作', video_produce: '影片製作', task: '任務', content_revise: '稿件修改', video_revise: '影片修改', publish_result: '發布結果',
  publish_failed: '發布失敗', patrol: '海巡', social_inbox: '留言', reply: '回覆', reply_review: '回覆待審', budget: '費用提醒', podcast: 'Podcast', account_paused: '帳號暫停', test: '測試',
};
const STATUS: Record<string, string> = { pending: '等待送出', sent: '已送出', failed: '沒送到', cancelled: '已取消', acknowledged: 'AI 已接手', unanswered: '未回應', done: '已完成' };

function noticeLabel(n: NoticeRow): string {
  if (n.status === 'pending') return STATUS.pending;
  if (n.status === 'failed') return STATUS.failed;
  if (n.status === 'cancelled') return STATUS.cancelled;
  if (n.channel === 'line') return '已送出';
  if (n.workStatus === 'done') return STATUS.done;
  if (n.workStatus === 'failed') return '處理失敗';
  if (n.workStatus === 'unanswered') return STATUS.unanswered;
  if (n.ackedAt || n.workStatus === 'acknowledged') return STATUS.acknowledged;
  return STATUS.sent;
}

type MissedPlan = {
  id: string; title: string | null; scheduledAt: string | null; status: string; revision: number;
  noticeId?: string; noticeStatus?: string; lastError?: string | null;
};

export function BotNoticesCard({ slug, canManage }: { slug: string; canManage: boolean }) {
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [missedPlan, setMissedPlan] = useState<MissedPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const data = await brandSettingsApi.botNotices(slug);
      setNotices(data.notices as NoticeRow[]);
      setMissedPlan(data.missedPlan as MissedPlan[]);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '載入失敗');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [slug]);

  async function resend(noticeId: string) {
    setBusyId(noticeId);
    setMessage(null);
    try {
      await brandSettingsApi.resendBotNotice(slug, noticeId);
      setMessage('已重送');
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '重送失敗');
    } finally {
      setBusyId(null);
    }
  }

  async function resendPlan(planItemId: string) {
    setBusyId(planItemId);
    setMessage(null);
    try {
      await brandSettingsApi.resendPlanNotice(slug, planItemId);
      setMessage('已重送這筆行程通知');
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '重送失敗');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="settings-card">
      <h2>通知紀錄</h2>
      {message && <p role="status" className="muted">{message}</p>}
      {missedPlan.length > 0 && (
        <div className="settings-block">
          <h3>還沒通知到 AI 的行程</h3>
          <ul className="row-list">
            {missedPlan.map((m) => (
              <li key={m.id}>
                <div>{m.title ?? '未命名'}<small>{m.scheduledAt ? new Date(m.scheduledAt).toLocaleString('zh-TW') : '還沒排時間'}{m.lastError ? `・${m.lastError}` : ''}</small></div>
                {canManage && <Button variant="secondary" disabled={busyId === m.id} onClick={() => void resendPlan(m.id)}>重送通知</Button>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {loading && notices.length === 0 ? <p className="muted">載入中…</p> : notices.length === 0 ? <p className="muted">還沒有通知。</p> : (
        <ul className="row-list">
          {notices.slice(0, all ? undefined : 8).map((n) => (
            <li key={n.id}>
              <div>
                {n.payload?.event === 'help_ticket' ? '官網留言' : KIND[n.kind] ?? '其他通知'}{n.recipientName ? ` → ${n.recipientName}` : ''}{n.channel === 'line' ? '（LINE）' : ''}
                <small>{new Date(n.sentAt ?? n.createdAt).toLocaleString('zh-TW')}{n.ackedAt ? `・接手 ${new Date(n.ackedAt).toLocaleString('zh-TW')}` : ''}{n.lastError && (n.status !== 'sent' || n.workStatus === 'unanswered') ? `・${n.lastError}` : ''}</small>
              </div>
              <div className="review-buttons" style={{ alignItems: 'center' }}>
                <Badge tone={n.workStatus === 'unanswered' || n.status === 'failed' ? 'danger' : n.ackedAt || n.status === 'sent' ? 'success' : 'default'}>{noticeLabel(n)}</Badge>
                {canManage && (n.status === 'failed' || n.status === 'pending' || n.workStatus === 'unanswered') && <Button variant="ghost" disabled={busyId === n.id} onClick={() => void resend(n.id)}>重送</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {!all && notices.length > 8 && <div><Button variant="ghost" onClick={() => setAll(true)}>看全部 {notices.length} 則</Button></div>}
    </Card>
  );
}
