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
};

type MissedPlan = {
  id: string; title: string | null; scheduledAt: string | null; status: string; revision: number;
  noticeId?: string; noticeStatus?: string; lastError?: string | null;
};

export function BotNoticesCard({ slug, canManage }: { slug: string; canManage: boolean }) {
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [missedPlan, setMissedPlan] = useState<MissedPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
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
      setMessage('已排入重送');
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
    <Card style={{ display: 'grid', gap: 12 }}>
      <div>
        <h3 style={{ fontSize: 16, margin: 0 }}>通知紀錄與漏送</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '6px 0 0' }}>
          只列出通知未送達、且行程仍有效的項目。可逐筆重送。
        </p>
      </div>
      {message && <p style={{ fontSize: 13, margin: 0 }}>{message}</p>}
      {loading ? <p style={{ fontSize: 13, margin: 0 }}>載入中…</p> : (
        <>
          <div>
            <strong style={{ fontSize: 13 }}>最近通知</strong>
            {notices.length === 0 ? (
              <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>尚無紀錄</p>
            ) : (
              <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'grid', gap: 8 }}>
                {notices.map((n) => (
                  <li key={n.id} style={{ fontSize: 12.5, borderBottom: '1px solid var(--color-border)', paddingBottom: 6 }}>
                    <Badge tone={n.status === 'sent' ? 'primary' : n.status === 'failed' ? 'danger' : 'accent'}>{n.status}</Badge>
                    {' '}{n.kind} · {new Date(n.createdAt).toLocaleString('zh-TW')}
                    {n.lastError && <span style={{ color: '#B85454' }}> · {n.lastError}</span>}
                    {canManage && n.status !== 'sent' && (
                      <Button variant="ghost" disabled={busyId === n.id} onClick={() => void resend(n.id)} style={{ marginLeft: 8 }}>
                        重送
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {missedPlan.length > 0 && (
            <div style={{ fontSize: 12.5 }}>
              <strong>漏送且仍有效的行程 {missedPlan.length} 筆</strong>
              {missedPlan.map((m) => (
                <div key={m.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--color-text-muted)' }}>
                    {m.title ?? '（無標題）'} · {m.scheduledAt ? new Date(m.scheduledAt).toLocaleString('zh-TW') : '未排時間'} · {m.noticeStatus ?? m.status}
                    {m.lastError ? ` · ${m.lastError}` : ''}
                  </span>
                  {canManage && (
                    <Button variant="ghost" disabled={busyId === m.id} onClick={() => void resendPlan(m.id)}>重送</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}