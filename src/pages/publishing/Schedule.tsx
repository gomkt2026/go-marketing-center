import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate, Link, useNavigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/context/AuthContext';
import { useBrand } from '@/context/BrandContext';
import { api, planApi, type ProductionInfo } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { formatTaipei } from '@/lib/time';
import { PlanDetail } from '@/pages/publishing/PlanDetail';
import { FORMAT_NAME, MODE_NAME, makerOf, stageOf } from '@/pages/publishing/plan-entry';
import { PublishDetail } from '@/pages/publishing/PublishDetail';
import { PLATFORM_NAME, statusOf, titleOf } from '@/pages/publishing/publish-entry';
import type { PlanEntry, PlanMode, PublishEntry } from '@/types';

const DAY = 86_400_000;
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
/** 最多先排到四週後 */
const MAX_AHEAD = 4;
const PLATFORMS = ['all', 'facebook', 'instagram', 'threads', 'website'];
const SHORT_METHOD: Record<PublishEntry['method'], string> = {
  go: 'Go', buffer: 'Buffer', agent: '代發', manual: '人工', website: 'Go',
};

/** 台灣日期，例如 2026-12-27 */
const dayOf = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
const startOf = (day: string) => Date.parse(`${day}T00:00:00+08:00`);
const mondayOf = (day: string, offset: number) => {
  const base = startOf(day);
  return base - ((new Date(base + 8 * 3600_000).getUTCDay() + 6) % 7) * DAY + offset * 7 * DAY;
};
const rangeOf = (monday: number) => ({ from: new Date(monday).toISOString(), to: new Date(monday + 7 * DAY).toISOString() });

type Cell = { at: string; post: PublishEntry; plan?: undefined } | { at: string; plan: PlanEntry; post?: undefined };
const clock = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(11, 16);

export function Schedule() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  return <WeekBoard key={slug} slug={slug} brandName={brand.name} hidePatrol={brand.hidePatrol} />;
}

/** 目前由誰製作。缺設定或暫停時說清楚要去哪裡處理。 */
function ProductionLine({ slug, production: p }: { slug: string; production: ProductionInfo }) {
  const link = <Link to={`/${slug}/ai-connect`}>AI 與通知</Link>;
  if (p.stopped) return <p className="notice-warn" style={{ marginBottom: 14 }}><strong>{p.stopped}。</strong>{p.status !== 'switching' && '可以先排行程、放自己的素材。'}{link}</p>;
  if (p.status !== 'active') return null;
  if (!p.post.name) return <p className="notice-warn" style={{ marginBottom: 14 }}><strong>{p.post.problem}。</strong>{link}</p>;
  return <p style={{ marginBottom: 14, fontSize: 14 }}>圖文由<strong> {p.post.name} </strong>製作，短影音{p.video.name ? <>由<strong> {p.video.name} </strong>製作</> : '請自己上傳'}。{link}</p>;
}

function WeekBoard({ slug, brandName, hidePatrol }: { slug: string; brandName: string; hidePatrol?: boolean }) {
  const today = dayOf(Date.now());
  const [weekOffset, setWeekOffset] = useState(0);
  const [platform, setPlatform] = useState('all');
  const [picked, setPicked] = useState(today); // 手機一次只看一天
  const [open, setOpen] = useState<PublishEntry | null>(null);
  const [planOpen, setPlanOpen] = useState<PlanEntry | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [limits, setLimits] = useState({ weekly: '14', daily: '2', replies: '5' });
  const { user } = useAuth();
  const navigate = useNavigate();
  const canEdit = user?.role !== 'viewer';

  const days = useMemo(() => {
    const monday = mondayOf(today, weekOffset);
    return Array.from({ length: 7 }, (_, i) => dayOf(monday + i * DAY));
  }, [today, weekOffset]);

  const { data, error, loading, reload } = useAsyncData(
    () => api.schedule(slug, rangeOf(startOf(days[0]))),
    [slug, days[0]],
  );

  useEffect(() => {
    if (!data) return;
    setLimits({
      weekly: String(data.weeklyPlanCount ?? 14),
      daily: String(data.dailyPostCap ?? 2),
      replies: String(data.replyDailyLimit ?? 5),
    });
  }, [data?.weeklyPlanCount, data?.dailyPostCap, data?.replyDailyLimit]);

  const goWeek = (offset: number) => {
    setWeekOffset(offset);
    setPicked(offset === 0 ? today : dayOf(startOf(picked) + (offset - weekOffset) * 7 * DAY));
    setNotice(null);
    setProblem(null);
  };

  const replaceable = (plan: PlanEntry[] | undefined) => (plan ?? []).filter((p) => p.stage === 'suggested' && p.origin === 'weekly' && !p.edited).length;

  async function fillWeek() {
    setBusy('fill');
    setNotice(null);
    setProblem(null);
    try {
      const res = await planApi.fill(slug, dayOf(mondayOf(today, 0)));
      reload();
      setNotice(res.created ? `補了 ${res.created} 篇建議，現有行程都保留。` : (res.summary || '這週篇數已經夠了'));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '沒有補上，請再試一次');
    } finally {
      setBusy(null);
    }
  }

  async function saveLimits() {
    const weeklyPlanCount = Math.round(Number(limits.weekly));
    const dailyPostCap = Math.round(Number(limits.daily));
    const replyDailyLimit = Math.round(Number(limits.replies));
    if (weeklyPlanCount === (data?.weeklyPlanCount ?? 14) && dailyPostCap === (data?.dailyPostCap ?? 2) && replyDailyLimit === (data?.replyDailyLimit ?? 5)) return;
    try {
      await planApi.saveLimits(slug, { weeklyPlanCount, dailyPostCap, replyDailyLimit });
      setNotice('上限已更新');
      reload();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '設定沒有存上');
      setLimits({
        weekly: String(data?.weeklyPlanCount ?? 14),
        daily: String(data?.dailyPostCap ?? 2),
        replies: String(data?.replyDailyLimit ?? 5),
      });
    }
  }

  /** 看本週或以前時，產的是下一週，產完直接帶過去看 */
  async function generate() {
    const target = Math.max(1, weekOffset);
    const monday = mondayOf(today, target);
    setBusy('generate');
    setNotice(null);
    setProblem(null);
    try {
      const old = replaceable(target === weekOffset ? data?.plan : (await api.schedule(slug, rangeOf(monday))).plan);
      if (old && !window.confirm(`${label(dayOf(monday))} 那一週有 ${old} 篇還沒採用的建議，會換成新的。你改過或採用的會保留。要繼續嗎？`)) return;
      const res = await planApi.generate(slug, dayOf(monday));
      if (target === weekOffset) reload();
      else goWeek(target);
      setNotice(`已排出 ${res.created} 篇建議。${res.summary}`);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '建議沒有產生，請再試一次');
      if (target === weekOffset) reload();
    } finally {
      setBusy(null);
    }
  }

  /** mode 是空的代表照組織設定 */
  async function adoptWeek(mode: PlanMode | null) {
    const name = mode ? `用「${MODE_NAME[mode]}」` : maker?.label ?? '';
    const extra = !mode ? `${maker?.hint ?? ''}${production?.mode === 'go' ? '短影音要自己上傳，會留在建議。' : ''}` : mode === 'go' ? 'Go 會陸續產出，完成後送待審。' : mode === 'external' ? '會開放給你連接的 AI 領取。' : '之後逐篇放素材。';
    if (!window.confirm(`這一週 ${suggested} 篇建議都${mode ? name : '採用'}？${extra}`)) return;
    setBusy(mode ?? 'maker');
    setNotice(null);
    setProblem(null);
    try {
      const res = await planApi.adopt(slug, mode, rangeOf(startOf(days[0])));
      setNotice(`已採用 ${res.adopted.length} 篇。${res.skipped.length ? `略過 ${res.skipped.length} 篇：${res.skipped.map((s) => `「${s.title}」${s.reason}`).join('；')}` : ''}`);
      reload();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '沒有採用成功，請再試一次');
    } finally {
      setBusy(null);
    }
  }

  const openPlan = (plan: PlanEntry) => {
    setNotice(null);
    if (plan.stage === 'review' || plan.source === 'content') navigate(`/${slug}/contents?id=${plan.id}`);
    else setPlanOpen(plan);
  };

  const byDay = useMemo(() => {
    const map = new Map<string, Cell[]>();
    const cells: Cell[] = [
      ...(data?.items ?? []).filter((item) => platform === 'all' || item.platform === platform).map((post) => ({ at: post.at, post })),
      ...(data?.plan ?? []).filter((item) => platform === 'all' || item.platforms.includes(platform)).map((plan) => ({ at: plan.at, plan })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const cell of cells) {
      const day = dayOf(Date.parse(cell.at));
      map.set(day, [...(map.get(day) ?? []), cell]);
    }
    return map;
  }, [data, platform]);

  const label = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;
  const suggested = (data?.plan ?? []).filter((p) => p.stage === 'suggested' && Date.parse(p.at) > Date.now()).length;
  const production = data?.production;
  const maker = makerOf(production, null);
  const run = data?.weeklyRun;
  /** 新增時先帶選到的那一天晚上 8 點；已經過了就帶一小時後 */
  const newAt = () => {
    const evening = startOf(days.includes(picked) ? picked : days[0]) + 20 * 3600_000;
    return new Date(evening > Date.now() ? evening : Math.ceil(Date.now() / 3600_000 + 1) * 3600_000).toISOString();
  };

  return (
    <div>
      <PageHeader
        title={`${brandName} 行程表`}
        subtitle="建議、製作中、待審和已排程都在這一份。建議和待審要等你核准才會發布。"
        actions={canEdit && (
          <>
            <Button variant="secondary" onClick={() => { setNotice(null); setPlanOpen('new'); }}>新增行程</Button>
            <Button disabled={busy !== null || weekOffset > MAX_AHEAD} onClick={() => void generate()}>{busy === 'generate' ? 'AI 正在排…' : weekOffset > 1 ? '產生這週建議' : '產生下週建議'}</Button>
            <Button variant="secondary" disabled={busy !== null || weekOffset !== 0} onClick={() => void fillWeek()}>{busy === 'fill' ? '正在補…' : '補足這週建議'}</Button>
          </>
        )}
      />

      {production && <ProductionLine slug={slug} production={production} />}

      {canEdit && data && (
        <section className="schedule-limits" aria-label="發文上限">
          <label className="schedule-limit" title="所有平台合計，一篇多平台算一篇。自動和手動產生都用這個數字">
            <span>每週建議</span>
            <input type="number" min={1} max={35} inputMode="numeric" value={limits.weekly} onChange={(e) => setLimits((cur) => ({ ...cur, weekly: e.target.value }))} onBlur={() => void saveLimits()} />
            <em>篇</em>
          </label>
          <label className="schedule-limit" title="文章和影片合計，一篇多平台算一篇，最高 5 篇">
            <span>每天最多</span>
            <input type="number" min={1} max={5} inputMode="numeric" value={limits.daily} onChange={(e) => setLimits((cur) => ({ ...cur, daily: e.target.value }))} onBlur={() => void saveLimits()} />
            <em>篇</em>
          </label>
          {!hidePatrol && <label className="schedule-limit" title="核准後才會回覆">
            <span>每天海巡</span>
            <input type="number" min={0} max={50} inputMode="numeric" value={limits.replies} onChange={(e) => setLimits((cur) => ({ ...cur, replies: e.target.value }))} onBlur={() => void saveLimits()} />
            <em>則</em>
          </label>}
          <small className="schedule-limits-note">減少篇數不會刪掉現有行程</small>
        </section>
      )}

      <div className="review-filters">
        <div className="chip-row" role="group" aria-label="平台">
          {PLATFORMS.map((id) => (
            <button key={id} type="button" className="chip" aria-pressed={platform === id} onClick={() => setPlatform(id)}>
              {id === 'all' ? '全部' : PLATFORM_NAME[id]}
            </button>
          ))}
        </div>
        <div className="week-nav">
          <Button variant="secondary" onClick={() => goWeek(weekOffset - 1)}>上一週</Button>
          <strong>{label(days[0])} – {label(days[6])}</strong>
          <Button variant="secondary" onClick={() => goWeek(weekOffset + 1)}>下一週</Button>
          {weekOffset !== 0 && <Button variant="ghost" onClick={() => goWeek(0)}>回本週</Button>}
        </div>
      </div>

      {busy === 'generate' && <p role="status" className="review-notice">AI 正在看品牌資料、成效和市場情報來排行程，請先不要關掉這一頁。</p>}
      {notice && <p role="status" className="review-notice">{notice}</p>}
      {problem && <p role="alert" className="notice-danger" style={{ marginBottom: 14 }}>{problem}</p>}
      {run && !run.ok && !problem && <p className="notice-warn" style={{ marginBottom: 14 }}>{formatTaipei(run.at)} 自動排這一週時沒有成功，可以按「產生建議」再試一次。</p>}
      {run?.ok && run.summary && !notice && <p style={{ marginBottom: 14, fontSize: 14 }}><strong>這週方向</strong>　{run.summary}</p>}

      {canEdit && suggested > 0 && (
        <section className="plan-adopt" aria-label="整週採用">
          <span>這一週有 <strong>{suggested} 篇建議</strong>。可以點一篇逐篇決定，或整週採用：</span>
          <div className="chip-row">
            {maker ? maker.label && <Button disabled={busy !== null || Boolean(maker.problem)} onClick={() => void adoptWeek(null)}>{busy === 'maker' ? '處理中…' : production?.status === 'switching' ? '整週採用' : `整週${maker.label}`}</Button>
              : (['go', 'external', 'existing'] as PlanMode[]).map((mode) => (
              <Button key={mode} variant="secondary" disabled={busy !== null} onClick={() => void adoptWeek(mode)}>{busy === mode ? '處理中…' : MODE_NAME[mode]}</Button>
            ))}
          </div>
        </section>
      )}

      <div className="day-tabs" role="group" aria-label="選擇日期">
        {days.map((day, i) => (
          <button key={day} type="button" aria-pressed={day === picked} data-today={day === today || undefined} onClick={() => setPicked(day)}>
            <span>{WEEKDAYS[i]}</span><strong>{Number(day.slice(8))}</strong><small>{byDay.get(day)?.length ?? 0} 篇</small>
          </button>
        ))}
      </div>

      {error && !data ? <ErrorState message={error} onRetry={reload} /> : !data ? <LoadingState label="載入行程表…" /> : (
        <div className="week-grid" aria-busy={loading}>
          {days.map((day, i) => {
            const items = byDay.get(day) ?? [];
            return (
              <section key={day} className="week-day" data-picked={day === picked || undefined} aria-label={`週${WEEKDAYS[i]} ${label(day)}`}>
                <h2 data-today={day === today || undefined}>週{WEEKDAYS[i]} {label(day)}</h2>
                {items.map(({ post: item, plan }) => {
                  if (plan) {
                    const stage = stageOf(plan);
                    return (
                      <button key={plan.id} type="button" className="week-item" data-plan={plan.stage} onClick={() => openPlan(plan)}>
                        <span className="week-item-top"><strong>{clock(plan.at)}</strong><em>{stage.label}</em></span>
                        <span className="week-item-title">{plan.title}</span>
                        <small>{plan.platforms.length === 3 ? '三個平台' : plan.platforms.map((p) => PLATFORM_NAME[p] ?? p).join('、')}{plan.format ? ` · ${FORMAT_NAME[plan.format]}` : ''}</small>
                      </button>
                    );
                  }
                  const status = statusOf(item);
                  return (
                    <button key={item.id} type="button" className="week-item" data-status={item.status} onClick={() => { setNotice(null); setOpen(item); }}>
                      <span className="week-item-top"><strong>{clock(item.at)}</strong><em>{status.label}</em></span>
                      <span className="week-item-title">{titleOf(item)}</span>
                      <small>{PLATFORM_NAME[item.platform] ?? item.platform} · {SHORT_METHOD[item.method]}</small>
                    </button>
                  );
                })}
                {!items.length && <p>沒有貼文</p>}
              </section>
            );
          })}
        </div>
      )}

      <p style={{ marginTop: 20, fontSize: 14 }}>
        {Boolean(data?.unscheduled) && <>另有 {data?.unscheduled} 篇待審還沒排時間，<Link to={`/${slug}/contents`}>到待審處理</Link>。　</>}
        每週五到週日會自動排下一週的建議。<Link to={`/${slug}/posting-times`}>設定偏好的發文時段</Link>
      </p>

      {planOpen && (
        <PlanDetail
          key={planOpen === 'new' ? 'new' : planOpen.id}
          slug={slug}
          entry={planOpen === 'new' ? null : planOpen}
          startAt={newAt()}
          production={production}
          reassignTo={data?.reassignTo}
          onClose={() => setPlanOpen(null)}
          onDone={(message, at) => {
            setPlanOpen(null);
            if (at) {
              // 改到別週時跟著過去，不會看起來像不見了
              const offset = Math.round((mondayOf(dayOf(Date.parse(at)), 0) - mondayOf(today, 0)) / (7 * DAY));
              if (offset !== weekOffset) setWeekOffset(offset);
              setPicked(dayOf(Date.parse(at)));
            }
            setNotice(message);
            reload();
          }}
        />
      )}

      {open && (
        <PublishDetail
          key={open.id}
          entry={open}
          onClose={() => setOpen(null)}
          onDone={(message) => { setOpen(null); setNotice(message); reload(); }}
        />
      )}
    </div>
  );
}
