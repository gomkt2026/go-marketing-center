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

type FailedProduce = { id: string; kind: string; status: string; lastError: string | null; createdAt: string };

type MissedPlan = { id: string; title: string | null; scheduledAt: string; status: string; revision: number };

export function BotNoticesCard({ slug, canManage }: { slug: string; canManage: boolean }) {
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [failedProduce, setFailedProduce] = useState<FailedProduce[]>([]);
  const [missedPlan, setMissedPlan] = useState<MissedPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const data = await brandSettingsApi.botNotices(slug);
      setNotices(data.notices as NoticeRow[]);
      setFailedProduce(data.failedProduce as FailedProduce[]);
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

  return (
    <Card style={{ display: 'grid', gap: 12 }}>
      <div>
        <h3 style={{ fontSize: 16, margin: 0 }}>通知紀錄與漏送</h3>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '6px 0 0' }}>
          審核／製作／海巡 webhook 送出的最近紀錄。失敗可重送；漏送行程請到行程頁處理或重送製作通知。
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
          {(failedProduce.length > 0 || missedPlan.length > 0) && (
            <div style={{ fontSize: 12.5 }}>
              {failedProduce.length > 0 && (
                <p style={{ margin: '0 0 6px' }}>
                  <strong>製作通知失敗 {failedProduce.length} 則</strong>
                  {failedProduce.slice(0, 5).map((f) => (
                    <span key={f.id} style={{ display: 'block', color: 'var(--color-text-muted)' }}>
                      {new Date(f.createdAt).toLocaleString('zh-TW')} · {f.lastError ?? f.status}
                    </span>
                  ))}
                </p>
              )}
              {missedPlan.length > 0 && (
                <p style={{ margin: 0 }}>
                  <strong>近兩週待處理行程 {missedPlan.length} 筆</strong>
                  {missedPlan.slice(0, 5).map((m) => (
                    <span key={m.id} style={{ display: 'block', color: 'var(--color-text-muted)' }}>
                      {m.title ?? '（無標題）'} · {new Date(m.scheduledAt).toLocaleString('zh-TW')} · {m.status}
                    </span>
                  ))}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}