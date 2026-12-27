import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState } from '@/hooks/useAsyncData';

function shiftTime(hhmm: string, deltaMin: number): string {
  const [h, m] = hhmm.split(':').map((n) => Number(n));
  const total = Math.max(0, Math.min(23 * 60 + 59, h * 60 + m + deltaMin));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function buildMusePatrolPrompt(params: {
  brandName: string;
  times: string[];
  keywords: string[];
}): string {
  const windows = params.times.map((time) => `${shiftTime(time, -10)}–${shiftTime(time, 30)}`).join('、');
  return [
    `請建立一個重複任務，名稱：${params.brandName} GO 海巡檢查。`,
    '',
    `每 15 分鐘執行一次，時段限台灣時間 ${windows}。`,
    '每次只做這些事：',
    '1. 呼叫 GO 的 list_tasks。',
    '2. 若有「Threads 海巡回覆」任務，就 claim_task，並依任務說明完成。',
    '3. 搜尋公開貼文時，優先用這些關鍵字：' + (params.keywords.join('、') || '依 get_threads_reply_brief 回傳的關鍵字') + '。',
    '4. 寫好的回覆先拿給品牌主看。你不能核准；品牌主同意後由審核 bot 用 approve_threads_reply（須 revision），或直接在 GO 審。',
    '5. 只能略過 pending 時用 decide_threads_reply（decision=skip，須 revision）。核准後 list_approved_threads_replies，逐則 publish_threads_reply（須通知上的 revision）。',
    '6. 沒有任務就安靜結束，不要傳訊息給我，也不要重講一次。',
    '',
    '不要搜尋無關內容，不要自己發布未核准的回覆。',
    '這段檢查用的是目前執行端自己的資源，不是 GO 的模型。',
  ].join('\n');
}

async function copyText(text: string, fallbackEl?: HTMLElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (ok) return true;
  if (fallbackEl) {
    const range = document.createRange();
    range.selectNodeContents(fallbackEl);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return false;
}

export function PatrolSettingsCard({ slug, brandName, executorLabel = 'Grokbot' }: { slug: string; brandName: string; executorLabel?: string }) {
  const { data, loading, error, reload } = useAsyncData(() => api.threadReplies(slug, 'pending'), [slug]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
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

  const musePrompt = data ? buildMusePatrolPrompt({
    brandName,
    times: data.patrolTimes ?? ['10:00', '16:00'],
    keywords: data.patrolKeywords ?? [],
  }) : '';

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
    <Card style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <h2 style={{ fontSize: 16, margin: 0 }}>Threads 海巡</h2>
          <p style={{ fontSize: 13, margin: '6px 0 0', color: 'var(--color-text-muted)' }}>
            這裡設時段、關鍵字與上限。日常核准回覆請到
            {' '}
            <Link to={slug === 'homigo' ? `/${slug}/thread-replies` : `/${slug}/contents?queue=patrol`}>{slug === 'homigo' ? '留言紀錄' : '待審'}</Link>
            。回覆客人請到
            {' '}
            <Link to={`/${slug}/help`}>客服資料庫</Link>
            。
          </p>
        </div>
        {!editing && (
          <Button variant="secondary" onClick={() => { setNotice(null); setEditing(true); }}>
            編輯
          </Button>
        )}
      </div>
      {notice && (
        <p style={{ fontSize: 13, margin: 0, color: notice.startsWith('儲存失敗') ? '#B85454' : 'var(--color-primary-dark)' }}>
          {notice}
        </p>
      )}
      {!editing ? (
        <dl style={{ display: 'grid', gridTemplateColumns: '88px 1fr', gap: '6px 10px', fontSize: 13.5, margin: 0 }}>
          <dt style={{ color: 'var(--color-text-muted)' }}>海巡</dt>
          <dd style={{ margin: 0 }}>{data.canPatrol ? '已開啟' : '已關閉'}</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>每天次數</dt>
          <dd style={{ margin: 0 }}>{data.patrolDailyCount ?? 2} 次</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>時段</dt>
          <dd style={{ margin: 0 }}>{(data.patrolTimes ?? ['10:00', '16:00']).join('、')}（台灣時間）</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>關鍵字</dt>
          <dd style={{ margin: 0 }}>{(data.patrolKeywords ?? []).join('、') || '尚未設定'}</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>Threads 帳號</dt>
          <dd style={{ margin: 0 }}>{data.threadsUsername ? `@${data.threadsUsername}` : '尚未填寫'}</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>公開搜尋</dt>
          <dd style={{ margin: 0 }}>{data.patrolSearchDriver === 'go' ? '由 GO 關鍵字搜尋' : '由海巡專員／執行端搜尋'}</dd>
          <dt style={{ color: 'var(--color-text-muted)' }}>回覆上限</dt>
          <dd style={{ margin: 0 }}>每小時 {data.replyHourlyCap > 0 ? `${data.replyHourlyCap} 則` : '不限制'} · 每天 {data.replyDailyCap > 0 ? `${data.replyDailyCap} 則` : '不限制'}</dd>
        </dl>
      ) : (
        <div style={{ display: 'grid', gap: 10, fontSize: 14 }}>
          <label>
            <input
              type="checkbox"
              checked={draft.canPatrol}
              onChange={(e) => setDraft((d) => ({ ...d, canPatrol: e.target.checked }))}
            /> 開啟 Threads 海巡
          </label>
          <label>每天次數
            <input type="number" min={1} max={6} value={draft.dailyCount} onChange={(e) => setDraft((d) => ({ ...d, dailyCount: Number(e.target.value) || 1 }))} style={{ marginLeft: 8, width: 64 }} />
          </label>
          <label>海巡時段（台灣時間，逗號分隔，例如 10:00, 16:00）
            <input value={draft.times} onChange={(e) => setDraft((d) => ({ ...d, times: e.target.value }))} style={{ display: 'block', width: '100%', marginTop: 4, padding: '8px 10px' }} />
          </label>
          <label>關鍵字（頓號或逗號分隔）
            <input value={draft.keywords} onChange={(e) => setDraft((d) => ({ ...d, keywords: e.target.value }))} style={{ display: 'block', width: '100%', marginTop: 4, padding: '8px 10px' }} />
          </label>
          <label>Threads @帳號（海巡比對自家文用，可不填 OAuth）
            <input value={draft.threadsAccount} placeholder="@brand" onChange={(e) => setDraft((d) => ({ ...d, threadsAccount: e.target.value }))} style={{ display: 'block', width: '100%', marginTop: 4, padding: '8px 10px' }} />
          </label>
          <fieldset style={{ border: '1px solid var(--color-border)', borderRadius: 8, padding: '8px 12px', margin: 0 }}>
            <legend style={{ fontSize: 13, padding: '0 4px' }}>誰負責搜尋公開貼文？</legend>
            <label style={{ display: 'block', marginBottom: 6 }}>
              <input
                type="radio"
                name="patrol-search-driver"
                checked={draft.searchDriver === 'go'}
                onChange={() => setDraft((d) => ({ ...d, searchDriver: 'go' }))}
              /> GO 關鍵字搜尋（排程與「立即掃文」都由 GO 執行）
            </label>
            <label style={{ display: 'block' }}>
              <input
                type="radio"
                name="patrol-search-driver"
                checked={draft.searchDriver === 'agent'}
                onChange={() => setDraft((d) => ({ ...d, searchDriver: 'agent' }))}
              /> 海巡專員／執行端搜尋（GO 只派任務，不重複搜尋）
            </label>
          </fieldset>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <label>每小時上限 <input type="number" min={0} max={999} value={draft.hourlyCap} onChange={(e) => setDraft((d) => ({ ...d, hourlyCap: Math.max(0, Math.min(999, Number(e.target.value) || 0)) }))} style={{ width: 72 }} /></label>
            <label>每天上限 <input type="number" min={0} max={999} value={draft.dailyCap} onChange={(e) => setDraft((d) => ({ ...d, dailyCap: Math.max(0, Math.min(999, Number(e.target.value) || 0)) }))} style={{ width: 72 }} /></label>
            <small style={{ color: 'var(--color-text-muted)' }}>與品牌「每日海巡上限」連動；0 表示停止回覆。</small>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button disabled={saving} onClick={() => void save()}>
              {saving ? '儲存中...' : '儲存'}
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => { setEditing(false); setNotice(null); }}>
              取消
            </Button>
          </div>
        </div>
      )}
      {!editing && data.canPatrol && (
        <div style={{ padding: 12, borderRadius: 10, background: 'var(--color-bg-soft)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <strong style={{ fontSize: 13 }}>給 {executorLabel} 的設定文</strong>
            <Button
              variant="secondary"
              onClick={() => {
                void copyText(musePrompt, document.getElementById('muse-patrol-prompt')).then((ok) => {
                  setCopied(ok);
                  setNotice(ok ? `已複製給 ${executorLabel} 的設定文，請貼到 ${executorLabel} 對話。` : `複製失敗，已幫你選取設定文，請按 Cmd+C 再貼給 ${executorLabel}`);
                  window.setTimeout(() => setCopied(false), 1600);
                });
              }}
            >
              {copied ? '已複製' : '複製設定文'}
            </Button>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: '8px 0' }}>
            依目前海巡時段產生。貼給 {executorLabel} 後，它會在這些時段定時來 GO 領任務。
          </p>
          <pre id="muse-patrol-prompt" style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 12.5, lineHeight: 1.7 }}>{musePrompt}</pre>
        </div>
      )}
    </Card>
  );
}
