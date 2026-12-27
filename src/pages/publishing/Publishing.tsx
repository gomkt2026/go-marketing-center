import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useBrand } from '@/context/BrandContext';
import { LoadingState, ErrorState } from '@/hooks/useAsyncData';
import { api } from '@/lib/api';
import { formatTaipei } from '@/lib/time';
import { PublishDetail } from '@/pages/publishing/PublishDetail';
import { METHOD_LABEL, PLATFORM_NAME, STATUS_LABEL, problemText, statusOf, titleOf } from '@/pages/publishing/publish-entry';
import type { PublishEntry } from '@/types';

const DAY = 86_400_000;
const RANGES = [
  { id: '', label: '全部時間' }, { id: '7', label: '近 7 天' }, { id: '30', label: '近 30 天' }, { id: '90', label: '近 90 天' }, { id: 'custom', label: '自己選日期' },
];
const FILTER_KEYS = ['q', 'method', 'platform', 'status', 'range', 'from', 'to', 'scope'];

export function Publishing() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading, brands } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  if (!brand || !slug) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  const siblings = brand.organizationSlug ? brands.filter((b) => b.organizationSlug === brand.organizationSlug).length : 1;
  return <PublishLog key={slug} slug={slug} brandName={brand.name} orgName={siblings > 1 ? brand.organizationName ?? null : null} />;
}

function PublishLog({ slug, brandName, orgName }: { slug: string; brandName: string; orgName: string | null }) {
  const [params, setParams] = useSearchParams();
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const [items, setItems] = useState<PublishEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<PublishEntry | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const get = (key: string) => params.get(key) ?? '';
  const set = (key: string, value: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (value) next.set(key, value); else next.delete(key);
    if (key === 'range' && value !== 'custom') { next.delete('from'); next.delete('to'); }
    return next;
  }, { replace: true });

  useEffect(() => {
    const timer = setTimeout(() => { if (typed.trim() !== get('q')) set('q', typed.trim()); }, 350);
    return () => clearTimeout(timer);
  }, [typed]);

  const query = useMemo(() => {
    const out: Record<string, string> = {};
    for (const key of ['q', 'method', 'platform', 'status', 'scope']) if (get(key)) out[key] = get(key);
    const range = get('range');
    if (range === 'custom') {
      if (get('from')) out.from = `${get('from')}T00:00:00+08:00`;
      if (get('to')) out.to = new Date(Date.parse(`${get('to')}T00:00:00+08:00`) + DAY).toISOString();
    } else if (Number(range) > 0) {
      out.from = new Date(Date.now() - Number(range) * DAY).toISOString();
      out.to = new Date().toISOString();
    }
    return out;
  }, [params.toString(), tick]);

  useEffect(() => {
    let gone = false;
    setBusy(true);
    setError(null);
    api.publishing(slug, query)
      .then((res) => { if (!gone) { setItems(res.items); setTotal(res.total); setHasMore(res.hasMore); } })
      .catch((e) => { if (!gone) setError(e instanceof Error ? e.message : '載入失敗'); })
      .finally(() => { if (!gone) setBusy(false); });
    return () => { gone = true; };
  }, [slug, query]);

  const more = async () => {
    const shown = items ?? [];
    setBusy(true);
    try {
      const res = await api.publishing(slug, { ...query, offset: String(shown.length) });
      setItems((prev) => (prev === items ? [...shown, ...res.items.filter((row) => !shown.some((old) => old.id === row.id))] : prev));
      setHasMore(res.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : '載入失敗');
    } finally {
      setBusy(false);
    }
  };

  const filtered = FILTER_KEYS.some((key) => key !== 'scope' && get(key));
  const org = get('scope') === 'org';

  return (
    <div>
      <PageHeader title={`${org && orgName ? orgName : brandName} 發布紀錄`} subtitle="所有發文方式合在一起。直接在社群平台或其他網站發的內容不會自動匯入。" />

      <div className="log-filters">
        <input type="search" aria-label="搜尋標題或內文" placeholder="搜尋標題或內文" value={typed} onChange={(e) => setTyped(e.target.value)} />
        {orgName && (
          <select aria-label="品牌" value={get('scope')} onChange={(e) => set('scope', e.target.value)}>
            <option value="">只看 {brandName}</option>
            <option value="org">{orgName}全部品牌</option>
          </select>
        )}
        <select aria-label="發文方式" value={get('method')} onChange={(e) => set('method', e.target.value)}>
          <option value="">全部方式</option>
          {Object.entries(METHOD_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <select aria-label="平台" value={get('platform')} onChange={(e) => set('platform', e.target.value)}>
          <option value="">全部平台</option>
          {['facebook', 'instagram', 'threads', 'website'].map((id) => <option key={id} value={id}>{PLATFORM_NAME[id]}</option>)}
        </select>
        <select aria-label="狀態" value={get('status')} onChange={(e) => set('status', e.target.value)}>
          <option value="">全部狀態</option>
          {(['published', 'failed', 'scheduled', 'publishing', 'cancelled'] as const).map((id) => <option key={id} value={id}>{STATUS_LABEL[id]}</option>)}
        </select>
        <select aria-label="日期" value={get('range')} onChange={(e) => set('range', e.target.value)}>
          {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
        {get('range') === 'custom' && (
          <span className="log-dates">
            <input type="date" aria-label="從哪天" value={get('from')} max={get('to') || undefined} onChange={(e) => set('from', e.target.value)} />
            到
            <input type="date" aria-label="到哪天" value={get('to')} min={get('from') || undefined} onChange={(e) => set('to', e.target.value)} />
          </span>
        )}
      </div>

      {notice && <p role="status" className="review-notice">{notice}</p>}
      {error && items && <p role="alert" style={{ color: 'var(--color-danger-text)', marginBottom: 12 }}>{error}</p>}

      {!items ? (error ? <ErrorState message={error} onRetry={() => setTick((n) => n + 1)} /> : <LoadingState label="載入發布紀錄…" />) : (
        <>
          <p className="log-count" aria-live="polite">
            {busy ? '載入中…' : `共 ${total} 筆`}
            {filtered && (
              <button type="button" onClick={() => { setTyped(''); setParams(org ? { scope: 'org' } : {}, { replace: true }); }}>清除篩選</button>
            )}
          </p>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div className="log-head" aria-hidden="true"><span>時間</span><span>內容</span><span>平台</span><span>發文方式</span><span>狀態</span></div>
            {items.map((item) => {
              const status = statusOf(item);
              return (
                <button key={item.id} type="button" className="log-row" onClick={() => { setNotice(null); setOpen(item); }}>
                  <span className="log-time">{formatTaipei(item.at)}</span>
                  <span className="log-title">
                    <strong>{titleOf(item)}</strong>
                    {org && <small>{item.brandName}</small>}
                    <small className="log-where">{PLATFORM_NAME[item.platform] ?? item.platform} · {METHOD_LABEL[item.method]}</small>
                    {item.status === 'failed' && item.problem && <small className="log-problem">{problemText(item.problem)}</small>}
                  </span>
                  <span className="log-platform">{PLATFORM_NAME[item.platform] ?? item.platform}</span>
                  <span className="log-method">{METHOD_LABEL[item.method]}</span>
                  <span className="log-status"><Badge tone={status.tone}>{status.label}</Badge></span>
                </button>
              );
            })}
            {!items.length && <p style={{ padding: 20, fontSize: 14 }}>{filtered ? '沒有符合的紀錄。' : '還沒有發布紀錄。'}</p>}
          </Card>
          {hasMore && (
            <div style={{ marginTop: 14, textAlign: 'center' }}>
              <Button variant="secondary" disabled={busy} onClick={() => void more()}>{busy ? '載入中…' : `再看 50 筆（還有 ${total - items.length} 筆）`}</Button>
            </div>
          )}
        </>
      )}

      {open && (
        <PublishDetail
          key={open.id}
          entry={open}
          onClose={() => setOpen(null)}
          onDone={(message) => { setOpen(null); setNotice(message); setTick((n) => n + 1); }}
        />
      )}
    </div>
  );
}
