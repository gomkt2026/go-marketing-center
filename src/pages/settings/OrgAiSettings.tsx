import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { ErrorState, LoadingState } from '@/hooks/useAsyncData';
import { useBrand } from '@/context/BrandContext';
import { useAsyncData } from '@/hooks/useAsyncData';
import { orgAiApi, orgApi, type OrgAiSummary, type OrgAiView, type ProductionMode } from '@/lib/api';
import { BotCard, BudgetCard, ConnectionCard, KeyCard, LineReviewCard, ReviewMethodCard, WeeklyCard } from './OrgAiCards';
import { SwitchCard, WorkCard } from './OrgAiSwitch';

export type OrgAct = (body: Parameters<typeof orgAiApi.act>[1]) => Promise<OrgAiView | null>;

const MODES: Array<{ id: ProductionMode; name: string; lines: string[] }> = [
  { id: 'go', name: '簡易版（建議）', lines: ['Go 幫你寫文案、做圖。你在 LINE 按核准就會發布。', '不用另外接 AI。短影音由你自己上傳。'] },
  { id: 'external', name: '外部 AI 版', lines: ['Go 派工，由你自己的 AI（例如 Grok Bot）做圖文和影片。', '要先接好一條共用連線和通知。'] },
];

const FLOW: Record<ProductionMode, (review: string) => string[]> = {
  go: () => ['Go 排行程並製作', 'LINE 通知審核', '核准', '各品牌的 Buffer 發布'],
  external: (review) => ['Go 派工', '你的 AI 製作', `${review}審核`, '核准', '各品牌的 Buffer 發布'],
};

/** 組織 AI 設定：整個組織的品牌共用這一份。 */
export function OrgAiSettings() {
  const [params, setParams] = useSearchParams();
  const { currentBrand, brandsLoading } = useBrand();
  const { data: orgs, loading: orgsLoading, error: orgsError, reload: reloadOrgs } = useAsyncData(() => orgApi.list(), []);
  // 只管理單一品牌的人不在組織名單裡，也要看得到自己品牌所屬組織的摘要
  const own = currentBrand?.organizationId ? { id: currentBrand.organizationId, name: currentBrand.organizationName ?? '目前組織' } : null;
  const joined = orgs?.organizations ?? [];
  const list = own && orgs && !joined.some((org) => org.id === own.id) ? [own, ...joined] : joined;
  const wanted = params.get('org') ?? currentBrand?.organizationId ?? '';
  const orgId = list.some((org) => org.id === wanted) ? wanted : params.get('org') ? '' : list[0]?.id ?? '';

  return (
    <div className="stack">
      <PageHeader title="組織 AI 設定" subtitle="這裡設定一次，組織裡的品牌都會用。每個品牌只需要接自己的 Buffer。" />
      {(orgsLoading || brandsLoading) && list.length === 0 && <LoadingState />}
      {orgsError && !orgs && <ErrorState message={orgsError} onRetry={reloadOrgs} />}
      {orgs && !brandsLoading && list.length === 0 && <Card><p>你還沒有加入任何組織。請聯絡組織管理者把你加進來。</p></Card>}
      {list.length > 0 && (list.length > 1 || !orgId) && (
        <label className="field">
          組織
          <select value={orgId} onChange={(e) => setParams({ org: e.target.value }, { replace: true })}>
            {!orgId && <option value="">請選擇組織</option>}
            {list.map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>
          {!orgId && <small>連結裡的組織找不到，或你沒有權限。請改選一個。</small>}
        </label>
      )}
      {orgId && <OrgPanel key={orgId} orgId={orgId} />}
    </div>
  );
}

function OrgPanel({ orgId }: { orgId: string }) {
  const { reloadBrands } = useBrand();
  const [view, setView] = useState<OrgAiView | OrgAiSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setView(await orgAiApi.get(orgId)); setError(null); } catch (e) { setError(e instanceof Error ? e.message : '載入失敗'); }
  }, [orgId]);
  useEffect(() => { void load(); }, [load]);

  // 等外部 AI 連線或收到測試時，畫面自己更新，不用一直按重新整理
  const waiting = view?.canManage ? (view.switching?.checks ?? view.todo).some((check) => !check.done && check.id.startsWith('connect:')) : false;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  const act: OrgAct = async (body) => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await orgAiApi.act(orgId, body);
      setView(next);
      if (next.note) setMessage({ ok: true, text: next.note });
      // 選單會依製作方式變化
      if (body.action === 'complete_switch') void reloadBrands();
      return next;
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : '處理失敗，請再試一次' });
      if (body.action.startsWith('test_') || body.action.endsWith('_switch')) void load();
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (!view) return error ? <ErrorState message={error} onRetry={() => void load()} /> : <LoadingState />;
  if (!view.canManage) return <Summary view={view} />;

  // 既有組織還沒選之前，不替它預選任何一種
  const undecided = view.status === 'legacy' && !view.targetMode;
  const chosen = view.targetMode ?? view.mode;
  const hasExternal = view.switching?.before.some((brand) => brand.before.produce || brand.before.video) ?? false;
  const channel = chosen === 'go' ? 'line' : view.settings.reviewChannel;
  const shared = { view, busy, act };
  const reviewer = channel === 'line' ? 'LINE ' : `${view.bots.find((bot) => bot.id === view.settings.botIds.review)?.name ?? '審核 bot '}`;

  return (
    <div className="stack">
      {message && <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'review-notice' : 'notice-danger'} style={{ margin: 0 }}>{message.text}</p>}
      {view.settings.paused && view.status === 'active' && (
        <p className="notice-warn" style={{ margin: 0 }}><strong>這個組織已暫停製作。</strong>待審和已核准的稿件照常處理。要恢復，到下方「費用與暫停」。</p>
      )}
      {view.status === 'legacy' && (
        <p className="notice-warn" style={{ margin: 0 }}>
          <strong>{view.organization.name}還沒改用組織設定。</strong>現在照原本的方式運作。先選方式、把下面的項目準備好，再按「開始切換」。
        </p>
      )}

      <Card className="settings-card">
        <h2>{view.organization.name}要由誰製作？</h2>
        <div className="mode-choice">
          {MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={!undecided && chosen === mode.id}
              disabled={busy || view.status === 'switching'}
              onClick={() => { if (undecided || chosen !== mode.id) void act({ action: 'save', settings: { targetMode: mode.id === view.mode && view.status === 'active' ? null : mode.id } }); }}
            >
              <strong>{mode.name}{view.status === 'active' && view.mode === mode.id ? '・使用中' : ''}</strong>
              {mode.lines.map((line) => <span key={line}>{line}</span>)}
            </button>
          ))}
        </div>
        {undecided
          ? <p>{hasExternal ? '你們現在有外部 AI 在製作，建議選「外部 AI 版」，工作不會中斷。' : '請先選一種。'}選了之後會列出每個品牌的改變，還不會切換。</p>
          : <ol className="flow-line" aria-label="流程">{FLOW[chosen](reviewer).map((step) => <li key={step}>{step}</li>)}</ol>}
        {view.status === 'active' && chosen !== view.mode && <p className="muted">現在還是用{view.mode === 'go' ? '簡易版' : '外部 AI 版'}。把下面的項目準備好，再按「完成切換」才會改。</p>}
      </Card>

      {view.switching && !undecided && <SwitchCard {...shared} />}

      {!view.switching && (view.todo.length > 0 || view.brands.length === 0) && (
        <Card className="settings-card">
          <h2>還沒完成的項目</h2>
          <ul className="row-list">
            {view.todo.map((check) => <li key={check.id}><div>{check.label}<small>{check.hint}</small></div><Badge tone="accent">未完成</Badge></li>)}
            {view.brands.length === 0 && (
              <li><div>新增第一個品牌<small>品牌會自動使用這份設定</small></div><Link className="chip" to={`/settings?tab=brands&org=${view.organization.id}`}>新增品牌</Link></li>
            )}
          </ul>
          <p className="muted">可以先離開，之後再回來完成。</p>
        </Card>
      )}

      {!undecided && chosen === 'external' && (
        <>
          <ConnectionCard {...shared} />
          <BotCard {...shared} kind="produce" />
          <BotCard {...shared} kind="video" />
          <ReviewMethodCard {...shared} />
        </>
      )}
      {!undecided && channel === 'line' && <LineReviewCard {...shared} onRefresh={() => void load()} />}
      {!undecided && <WeeklyCard {...shared} mode={chosen} />}
      {!undecided && <BudgetCard {...shared} mode={chosen} />}
      {!undecided && chosen === 'external' && (
        <details className="fold">
          <summary>海巡 AI（選用）<span>{view.brands.filter((brand) => brand.patrolEnabled).map((brand) => brand.name).join('、') || '沒有品牌開啟'}</span></summary>
          <div className="fold-body stack">
            <BotCard {...shared} kind="patrol" />
            {view.settings.botIds.patrol && <KeyCard {...shared} role="patrol" />}
          </div>
        </details>
      )}
      {view.work.length > 0 && <WorkCard {...shared} />}

      <Card className="settings-card">
        <h2>品牌準備好了嗎？</h2>
        {view.brands.length === 0 ? <p className="muted">還沒有品牌。</p> : (
          <ul className="row-list">
            {view.brands.map((brand) => (
              <li key={brand.id}>
                <div>
                  <Link to={`/${brand.slug}/ai-connect`}><strong>{brand.name}</strong></Link>
                  <small>{brand.publishSummary}{brand.aiPaused ? '・已暫停製作' : ''}</small>
                </div>
                <div className="review-buttons">
                  {brand.publishReady ? <Badge tone="success">可以發布</Badge> : <Link className="chip" to={`/${brand.slug}/brand-settings`}>去接發文帳號</Link>}
                  {brand.knowledgeReady ? <Badge tone="success">品牌智慧完成</Badge> : <Link className="chip" to={`/${brand.slug}/intelligence`}>補品牌智慧</Link>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {!undecided && chosen === 'go' && view.brands.some((brand) => !brand.patrolEnabled) && (
          <p className="muted">
            要用 Threads 海巡（選用）：{view.brands.filter((brand) => !brand.patrolEnabled).map((brand, i) => <span key={brand.id}>{i > 0 && '、'}<Link to={`/${brand.slug}/patrol`}>{brand.name}</Link></span>)}
          </p>
        )}
      </Card>
    </div>
  );
}

function Summary({ view }: { view: OrgAiSummary }) {
  return (
    <Card className="settings-card">
      <h2>{view.organization.name}</h2>
      <ul className="row-list">
        <li><div>製作方式</div><span>{view.status === 'active' ? (view.mode === 'go' ? '簡易版' : '外部 AI 版') : '還沒改用組織設定'}</span></li>
        <li><div>圖文</div><span>{view.makers.post ?? '還沒設定'}</span></li>
        <li><div>短影音</div><span>{view.makers.video ?? '自己上傳'}</span></li>
        <li><div>審核</div><span>{view.reviewChannel === 'line' ? 'LINE' : '審核 bot'}</span></li>
        <li><div>狀態</div><span>{view.paused ? '已暫停製作' : '正常'}</span></li>
      </ul>
      <p className="muted">如需更改，請聯絡組織管理者。</p>
    </Card>
  );
}
