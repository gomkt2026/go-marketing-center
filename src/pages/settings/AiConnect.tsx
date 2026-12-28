import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { ErrorState, LoadingState } from '@/hooks/useAsyncData';
import { useBrand } from '@/context/BrandContext';
import { brandAiApi, type BrandAiView } from '@/lib/api';
import { BotNoticesCard } from './BotNoticesCard';
import { ContentProduceSkillCard } from './ContentProduceSkillCard';
import { LineBindBox } from './LineBindBox';
import { ShortsSkillCard } from '@/pages/shorts/ShortsSkillCard';

type Act = (body: Parameters<typeof brandAiApi.act>[1]) => Promise<void>;

/** AI 與通知：製作方式只在組織設定，這裡唯讀。品牌自己能調的只有暫停和額外的 LINE 通知。 */
export function AiConnect() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/home" replace />;
  return <Panel key={slug} slug={slug} brandName={brand.name} />;
}

function Panel({ slug, brandName }: { slug: string; brandName: string }) {
  const [view, setView] = useState<BrandAiView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    try { setView(await brandAiApi.get(slug)); setError(null); } catch (e) { setError(e instanceof Error ? e.message : '載入失敗'); }
  }
  useEffect(() => { void load(); }, [slug]);

  const act: Act = async (body) => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await brandAiApi.act(slug, body);
      setView(next);
      if (next.note) setMessage({ ok: true, text: next.note });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : '處理失敗，請再試一次' });
      if (body.action === 'test') void load();
    } finally {
      setBusy(false);
    }
  };

  const external = view?.production.mode === 'external';
  return (
    <div className="stack">
      <PageHeader title="AI 與通知" subtitle={`${brandName}由誰製作、在哪裡審核、誰會收到通知。`} />
      {error && !view && <ErrorState message={error} onRetry={() => void load()} />}
      {!view && !error && <LoadingState />}
      {message && <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'review-notice' : 'notice-danger'} style={{ margin: 0 }}>{message.text}</p>}
      {view && (
        <>
          <StatusCard view={view} busy={busy} act={act} />
          <SubscribersCard view={view} brandName={brandName} busy={busy} act={act} onRefresh={() => void load()} />
          <BotNoticesCard slug={slug} canManage={view.canManage} />
          {external && (
            <details className="fold">
              <summary>給你的 AI 用的 Skill<span>選用</span></summary>
              <div className="fold-body stack"><ContentProduceSkillCard /><ShortsSkillCard slug={slug} /></div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

const MODE = { go: '簡易版', external: '外部 AI 版' };

function StatusCard({ view, busy, act }: { view: BrandAiView; busy: boolean; act: Act }) {
  const { production, review, connection, paused, organization } = view;
  return (
    <Card className="settings-card">
      <div className="notice-warn settings-block">
        <p>{organization ? production.status === 'legacy'
          ? <><strong>{organization.name}</strong>還沒改用組織設定，這個品牌現在照原本的方式運作。</>
          : <>AI 由<strong>{organization.name}</strong>組織統一設定，這個品牌會自動使用。</> : '這個品牌還沒有組織，請聯絡 Go 管理者指定。'}</p>
        {organization && (view.canManageOrg
          ? <div><Link className="chip" to={`/settings/org-ai?org=${organization.id}`}>前往組織 AI 設定</Link></div>
          : <p className="muted">如需更改，請聯絡組織管理者。</p>)}
      </div>
      <h2>目前設定</h2>
      <ul className="row-list">
        <li><div>製作方式</div><span>{production.mode ? MODE[production.mode] : production.status === 'switching' ? '切換中，新工作會等切換完成再派出' : '還沒改用組織設定'}</span></li>
        <li><div>圖文</div><span>{production.post.name ?? (production.mode ? '還沒設定' : '照原本的設定')}</span></li>
        <li><div>短影音</div><span>{production.video.name ?? (production.mode === 'go' ? '自己上傳' : production.mode ? '還沒設定' : '照原本的設定')}</span></li>
        {!review && organization && <li><div>審核</div><span>照原本的設定</span></li>}
        {review && <li><div>審核</div><span>{review.channel === 'line' ? 'LINE' : '審核 bot'}{review.name ? `・${review.name}` : ''}{review.ready ? '' : '・還沒接好'}</span></li>}
        {connection && <li><div>AI 連線</div><span>{connection.connected ? '已連線' : '還沒連線'}{connection.lastAt ? `・${new Date(connection.lastAt).toLocaleString('zh-TW')}` : ''}</span></li>}
        {view.patrolEnabled && <li><div>海巡</div><span>已開啟{view.patrolName ? `・${view.patrolName}` : ''}</span></li>}
        <li>
          <div>製作狀態<small>{paused.brand ? '這個品牌已暫停。待審和已核准的稿件照常處理' : paused.organization ? '整個組織已暫停製作' : paused.reason ?? ''}</small></div>
          {paused.brand || paused.organization || paused.reason ? <Badge tone="accent">{paused.brand || paused.organization ? '暫停中' : '停止中'}</Badge> : <Badge tone="success">正常</Badge>}
        </li>
      </ul>
      {view.missing.length > 0 && <div className="notice-warn"><strong>還沒完成</strong>{view.missing.map((line) => <p key={line}>{line}</p>)}</div>}
      {organization && view.canManage && (paused.brand
        ? view.canManageOrg
          ? <div><Button disabled={busy} onClick={() => void act({ action: 'pause', paused: false })}>恢復這個品牌的製作</Button></div>
          : <p className="muted">恢復製作要由組織管理者確認。</p>
        : <div><Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm('暫停後，這個品牌不會開始新的製作。待審和已核准的稿件照常處理。確定暫停？')) void act({ action: 'pause', paused: true }); }}>暫停這個品牌的製作</Button></div>)}
    </Card>
  );
}

const SUB_STATE = { pending: '等本人綁定 LINE', active: '使用中', paused: '已停用' } as const;

function SubscribersCard({ view, brandName, busy, act, onRefresh }: { view: BrandAiView; brandName: string; busy: boolean; act: Act; onRefresh: () => void }) {
  const [userId, setUserId] = useState('');
  const mine = view.subscribers.find((row) => row.userId === view.line.me.id);
  const choices = view.people.filter((person) => !view.subscribers.some((row) => row.userId === person.id));
  return (
    <Card className="settings-card">
      <h2>這個品牌的額外 LINE 通知或審核</h2>
      <p className="muted">
        這個品牌目前由組織的審核方式處理（例如審核 bot）。若{brandName}想另外用 LINE 接收通知或審核，可在下方新增接收者。
        有審核權限者可在 LINE 直接核准或退回；沒有權限者只會收到通知（僅供查看）。
      </p>
      {view.subscribers.length === 0 && <p>還沒有人。</p>}
      {view.subscribers.length > 0 && (
        <ul className="row-list">
          {view.subscribers.map((row) => (
            <li key={row.id}>
              <div>
                <strong>{row.name}</strong>
                <small>
                  {!row.bound && row.status !== 'paused' ? '還沒綁定 LINE，請本人登入後到「設定 → 通知」綁定' : row.statusReason ?? SUB_STATE[row.status]}
                  {row.lastTestAt ? `・${row.lastTestOk ? '測試成功' : `測試失敗：${row.lastTestError ?? '請再試一次'}`}` : ''}
                </small>
                {view.canManage && row.status !== 'paused' && (
                  <div className="review-buttons" style={{ marginTop: 6 }}>
                    <label className="check-field"><input type="checkbox" checked={row.notifyReview} disabled={busy} onChange={(e) => void act({ action: 'update', subscriberId: row.id, notifyReview: e.target.checked })} />待審</label>
                    <label className="check-field"><input type="checkbox" checked={row.notifyFailed} disabled={busy} onChange={(e) => void act({ action: 'update', subscriberId: row.id, notifyFailed: e.target.checked })} />發布失敗</label>
                  </div>
                )}
              </div>
              {view.canManage && (
                <div className="review-buttons">
                  {row.status !== 'paused' && <Button variant="secondary" disabled={busy || !row.bound} onClick={() => void act({ action: 'test', subscriberId: row.id })}>測試</Button>}
                  <Button variant="ghost" disabled={busy} onClick={() => void act({ action: row.status === 'paused' ? 'enable' : 'disable', subscriberId: row.id })}>{row.status === 'paused' ? '啟用' : '停用'}</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm(`把${row.name}從額外通知移除？`)) void act({ action: 'remove', subscriberId: row.id }); }}>移除</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {mine && !mine.bound && <LineBindBox onBound={onRefresh} />}
      {view.canManage && view.organization && (
        <form className="review-buttons" style={{ alignItems: 'end' }} onSubmit={(e) => { e.preventDefault(); if (userId) void act({ action: 'add', userId }).then(() => setUserId('')); }}>
          <label className="field">
            加入通知
            <select value={userId} disabled={busy || !choices.length} onChange={(e) => setUserId(e.target.value)}>
              <option value="">{choices.length ? '選擇看得到這個品牌的人' : '沒有其他人可以加入'}</option>
              {choices.map((person) => <option key={person.id} value={person.id}>{person.name}{person.bound ? '' : '・還沒綁定 LINE'}</option>)}
            </select>
          </label>
          <Button type="submit" variant="secondary" disabled={busy || !userId}>加入</Button>
        </form>
      )}
    </Card>
  );
}
