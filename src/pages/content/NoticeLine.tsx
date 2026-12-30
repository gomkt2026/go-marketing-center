import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { brandSettingsApi, type ReviewNotice } from '@/lib/api';
import { formatTaipei } from '@/lib/time';

/** 審核通知送到哪裡、有沒有送到。沒送到可以重送，不影響在這裡審核。 */
export function NoticeLine({ slug, notice, canReview }: { slug: string; notice?: ReviewNotice | null; canReview: boolean }) {
  const [state, setState] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null });
  if (!notice) return null;
  const to = `${notice.channel === 'line' ? 'LINE' : '審核 bot'}${notice.to ? `（${notice.to}）` : ''}`;
  const failed = notice.status === 'failed' || notice.status === 'cancelled' || notice.status === 'unanswered';
  async function resend() {
    setState({ busy: true, text: null });
    try {
      await brandSettingsApi.resendBotNotice(slug, notice!.id);
      setState({ busy: false, text: '已重送' });
    } catch (e) {
      setState({ busy: false, text: e instanceof Error ? e.message : '重送沒有成功' });
    }
  }
  return (
    <div className={failed ? 'notice-warn' : 'muted'}>
      {notice.status === 'acknowledged' ? `審核 AI 已接手${notice.at ? `・${formatTaipei(notice.at)}` : ''}` : notice.status === 'unanswered' ? `${to} 尚未回報接手${notice.error ? `：${notice.error}` : ''}。可以直接在這裡審核。` : notice.status === 'sent' ? `已通知 ${to}${notice.at ? `・${formatTaipei(notice.at)}` : ''}` : notice.status === 'pending' ? `正在通知 ${to}` : `沒通知到 ${to}${notice.error ? `：${notice.error}` : ''}。可以直接在這裡審核。`}
      {canReview && notice.status !== 'sent' && notice.status !== 'acknowledged' && !state.text && <> <Button variant="secondary" disabled={state.busy} onClick={() => void resend()}>{state.busy ? '送出中…' : '重送通知'}</Button></>}
      {state.text && <span role="status">　{state.text}</span>}
    </div>
  );
}
