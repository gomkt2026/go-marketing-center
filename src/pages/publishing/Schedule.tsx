import { useMemo, useState } from 'react';
import { useParams, Navigate, Link } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { WeeklyPlanPanel } from '@/pages/publishing/WeeklyPlanPanel';
import { PublishDetail } from '@/pages/publishing/PublishDetail';
import { PLATFORM_NAME, statusOf, titleOf } from '@/pages/publishing/publish-entry';
import type { PublishEntry } from '@/types';

const DAY = 86_400_000;
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const PLATFORMS = ['all', 'facebook', 'instagram', 'threads', 'website'];
const SHORT_METHOD: Record<PublishEntry['method'], string> = {
  go: 'Go', buffer: 'Buffer', agent: '代發', manual: '人工', website: 'Go',
};

/** 台灣日期，例如 2026-12-27 */
const dayOf = (time: number) => new Date(time + 8 * 3600_000).toISOString().slice(0, 10);
const startOf = (day: string) => Date.parse(`${day}T00:00:00+08:00`);
const clock = (iso: string) => new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(11, 16);

export function Schedule() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  return <WeekBoard key={slug} slug={slug} brandName={brand.name} />;
}

function WeekBoard({ slug, brandName }: { slug: string; brandName: string }) {
  const today = dayOf(Date.now());
  const [weekOffset, setWeekOffset] = useState(0);
  const [platform, setPlatform] = useState('all');
  const [picked, setPicked] = useState(today); // 手機一次只看一天
  const [open, setOpen] = useState<PublishEntry | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const days = useMemo(() => {
    const base = startOf(today);
    const sunday = base - new Date(base + 8 * 3600_000).getUTCDay() * DAY + weekOffset * 7 * DAY;
    return Array.from({ length: 7 }, (_, i) => dayOf(sunday + i * DAY));
  }, [today, weekOffset]);

  const { data, error, loading, reload } = useAsyncData(
    () => api.schedule(slug, { from: new Date(startOf(days[0])).toISOString(), to: new Date(startOf(days[6]) + DAY).toISOString() }),
    [slug, days[0]],
  );

  const goWeek = (offset: number) => {
    setWeekOffset(offset);
    setPicked(offset === 0 ? today : dayOf(startOf(picked) + (offset - weekOffset) * 7 * DAY));
    setNotice(null);
  };

  const byDay = useMemo(() => {
    const map = new Map<string, PublishEntry[]>();
    for (const item of data?.items ?? []) {
      if (platform !== 'all' && item.platform !== platform) continue;
      const day = dayOf(Date.parse(item.at));
      map.set(day, [...(map.get(day) ?? []), item]);
    }
    return map;
  }, [data, platform]);

  const label = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

  return (
    <div>
      <PageHeader
        title={`${brandName} 行程表`}
        subtitle="Go 直接發文和 Buffer 的排程都在這裡。點一篇可以看內容、改時間或取消。"
        actions={<Link to={`/${slug}/posting-times`} style={{ fontSize: 14, alignSelf: 'center' }}>調整發文時段</Link>}
      />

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

      {notice && <p role="status" className="review-notice">{notice}</p>}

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
                {items.map((item) => {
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

      <div style={{ marginTop: 20 }}><WeeklyPlanPanel slug={slug} /></div>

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
