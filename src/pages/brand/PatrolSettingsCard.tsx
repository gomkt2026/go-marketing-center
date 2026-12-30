import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState } from '@/hooks/useAsyncData';

export function PatrolSettingsCard({ slug }: { slug: string }) {
  const { data, loading, error, reload } = useAsyncData(() => api.threadReplies(slug, 'pending'), [slug]);
  const { reloadBrands } = useBrand();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    canPatrol: false,
    times: '10:00, 16:00',
    dailyCount: 2,
    keywords: '',
    dailyCap: 12,
    hourlyCap: 5,
    searchDriver: 'agent' as 'go' | 'agent',
    threadsAccount: '',
  });

  useEffect(() => {
    if (!data || editing) return;
    setDraft({
      canPatrol: !!data.canPatrol,
      times: (data.patrolTimes ?? ['10:00', '16:00']).join(', '),
      dailyCount: data.patrolDailyCount ?? 2,
      keywords: (data.patrolKeywords ?? []).join('、'),
      dailyCap: data.replyDailyCap,
      hourlyCap: data.replyHourlyCap,
      searchDriver: data.patrolSearchDriver === 'go' ? 'go' : 'agent',
      threadsAccount: data.threadsUsername ? `@${data.threadsUsername.replace(/^@/, '')}` : '',
    });
  }, [data, editing]);

  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const res = await api.actThreadReply(slug, {
        action: 'save-patrol',
        canPatrol: draft.canPatrol,
        patrolDailyCount: draft.dailyCount,
        patrolTimes: draft.times.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        patrolKeywords: draft.keywords.split(/[、,，]/).map((s) => s.trim()).filter(Boolean),
        replyDailyCap: draft.dailyCap,
        replyHourlyCap: draft.hourlyCap,
        patrolSearchDriver: draft.searchDriver,
        threadsAccountName: draft.threadsAccount.replace(/^@/, '').trim() || undefined,
      });
      setNotice(res.detail ?? '已儲存海巡設定');
      setEditing(false);
      reload();
      void reloadBrands();
    } catch (e) {
      setNotice(`儲存失敗：${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setSaving(false);
    }
  }

  if (loading && !data) return <Card><LoadingState label="載入海巡設定…" /></Card>;
  if (error && !data) {
    return (
      <Card>
        <p style={{ color: '#B85454', margin: 0 }}>{error}</p>
      </Card>
    );
  }
  if (!data) return null;

  return (
    <Card className="settings-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <h2>Threads 海巡</h2>
        {!editing && <Button variant="secondary" onClick={() => { setNotice(null); setEditing(true); }}>編輯</Button>}
      </div>
      <p className="muted">到 Threads 找公開貼文，寫好回覆給你審。核准後才會回。審核請到 <Link to={`/${slug}/contents?queue=patrol`}>待審</Link>。</p>
      {notice && <p role="status" className={notice.startsWith('儲存失敗') ? 'notice-danger' : 'review-notice'} style={{ margin: 0 }}>{notice}</p>}
      {!editing ? (
        <>
          <ul className="row-list">
            <li><div>海巡</div><Badge tone={data.canPatrol ? 'success' : 'default'}>{data.canPatrol ? '已開啟' : '已關閉'}</Badge></li>
            <li><div>海巡 AI 的通知</div><span>{data.patrolNoticeReady ? '已接好' : <>還沒接好，請組織管理者到 <Link to="/settings/org-ai">組織 AI 設定</Link></>}</span></li>
            <li><div>Threads 帳號</div><span>{data.threadsUsername ? `@${data.threadsUsername.replace(/^@/, '')}` : '還沒填'}</span></li>
            <li><div>時段</div><span>每天 {data.patrolDailyCount ?? 2} 次・{(data.patrolTimes ?? ['10:00', '16:00']).join('、')}</span></li>
            <li><div>關鍵字</div><span>{(data.patrolKeywords ?? []).join('、') || '還沒設定'}</span></li>
            <li><div>誰搜尋</div><span>{data.patrolSearchDriver === 'go' ? 'Go' : '海巡 AI'}</span></li>
            <li><div>回覆上限</div><span>每小時 {data.replyHourlyCap} 則・每天 {data.replyDailyCap} 則</span></li>
            <li><div>今日已發</div><span>{data.usedToday ?? 0}／{data.dailyLimit ?? data.replyDailyCap} 則</span></li>
            <li><div>下一則可發</div><span>{data.nextAt ? new Date(data.nextAt).toLocaleString('zh-TW') : '停止發送'}{data.hint ? `・${data.hint}` : ''}</span></li>
          </ul>
          {!data.canPatrol && <p className="muted">關閉時不會搜尋，也不會送出回覆。</p>}
        </>
      ) : (
        <form className="settings-block" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="check-field">
            <input type="checkbox" checked={draft.canPatrol} onChange={(e) => setDraft((d) => ({ ...d, canPatrol: e.target.checked }))} />
            <span>開啟 Threads 海巡<small>要先填好帳號和關鍵字</small></span>
          </label>
          {draft.canPatrol && <p className="notice-warn">開啟前，請先在這個品牌的獨立瀏覽器登入同一個 Threads 帳號，避免用錯品牌回覆。</p>}
          <label className="field">Threads 帳號<input value={draft.threadsAccount} placeholder="@brand" onChange={(e) => setDraft((d) => ({ ...d, threadsAccount: e.target.value }))} /></label>
          <label className="field">關鍵字<input value={draft.keywords} onChange={(e) => setDraft((d) => ({ ...d, keywords: e.target.value }))} /><small>用頓號或逗號分開</small></label>
          <label className="field">每天次數<input type="number" min={1} max={6} value={draft.dailyCount} onChange={(e) => setDraft((d) => ({ ...d, dailyCount: Number(e.target.value) || 1 }))} /></label>
          <label className="field">時段<input value={draft.times} onChange={(e) => setDraft((d) => ({ ...d, times: e.target.value }))} /><small>台灣時間，用逗號分開，例如 10:00, 16:00</small></label>
          <div className="field">誰搜尋公開貼文
            <div className="chip-row" role="group" aria-label="誰搜尋公開貼文">
              <button type="button" className="chip" aria-pressed={draft.searchDriver === 'agent'} onClick={() => setDraft((d) => ({ ...d, searchDriver: 'agent' }))}>海巡 AI</button>
              <button type="button" className="chip" aria-pressed={draft.searchDriver === 'go'} onClick={() => setDraft((d) => ({ ...d, searchDriver: 'go' }))}>Go</button>
            </div>
          </div>
          <label className="field">每小時最多回幾則<input type="number" min={0} max={50} value={draft.hourlyCap} onChange={(e) => setDraft((d) => ({ ...d, hourlyCap: Math.max(0, Math.min(50, Number(e.target.value) || 0)) }))} /></label>
          <label className="field">每天最多回幾則<input type="number" min={0} max={50} value={draft.dailyCap} onChange={(e) => setDraft((d) => ({ ...d, dailyCap: Math.max(0, Math.min(50, Number(e.target.value) || 0)) }))} /><small>0 到 50。填 0 就不回</small></label>
          <div className="review-buttons">
            <Button type="submit" disabled={saving}>{saving ? '儲存中…' : '儲存'}</Button>
            <Button variant="ghost" disabled={saving} onClick={() => { setEditing(false); setNotice(null); }}>取消</Button>
          </div>
        </form>
      )}
    </Card>
  );
}
