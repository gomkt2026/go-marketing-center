import { useState } from 'react';
import { useParams, Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { StatCard } from '@/components/ui/StatCard';
import { useBrand } from '@/context/BrandContext';
import { api, brandSettingsApi, pendingApi, type PendingConfirmation } from '@/lib/api';
import { CHANNEL_LABEL, CONNECTION_LABEL } from '@/lib/connection';
import { fromPending, PLATFORM_LABEL } from '@/pages/content/review-items';
import { formatTaipei } from '@/lib/time';
import type { BrandUsage } from '@/types';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import {
  ChartCard, DonutChart, PipelineBarChart, PlatformBarChart, StackedPostsChart, CHART,
} from '@/components/charts/KpiCharts';

export function BrandWorkspace() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [retrying, setRetrying] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const workspaceQuery = useAsyncData(() => slug ? api.brandWorkspace(slug) : Promise.reject(new Error('no slug')), [slug]);
  const usageQuery = useAsyncData(() => slug ? api.brandUsage(slug) : Promise.reject(new Error('no slug')), [slug]);
  const pendingQuery = useAsyncData(
    () => slug === 'homigo' ? pendingApi.list(slug) : Promise.resolve({ items: [] as PendingConfirmation[] }),
    [slug],
  );
  const settingsQuery = useAsyncData(() => slug ? brandSettingsApi.get(slug) : Promise.reject(new Error('no slug')), [slug]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (workspaceQuery.error && !workspaceQuery.data) {
    return <ErrorState message={workspaceQuery.error} onRetry={workspaceQuery.reload} />;
  }
  if (!workspaceQuery.data) {
    return (
      <div>
        <PageHeader title={`${brand.name} 總覽`} subtitle="正在載入發文成敗…" />
        <LoadingState label="載入總覽…" />
      </div>
    );
  }

  const connection = settingsQuery.data?.connection;
  const data = workspaceQuery.data;
  const { stats, histories, pressCoverages = [] } = data;
  // Homigo 的稿由執行端送來，資料來源不同，畫面一樣
  const pendingItems = brand.slug === 'homigo'
    ? (pendingQuery.data?.items ?? []).map(fromPending)
      .map((item) => ({ id: item.id, title: item.title, kind: item.website ? '官網文章' : item.platforms.map((p) => PLATFORM_LABEL[p]).join('、') }))
    : (data.pendingItems ?? []).map((item) => ({
      id: item.id, title: item.title || '(無標題)', kind: !item.platform || item.platform === 'website' ? '官網文章' : PLATFORM_LABEL[item.platform] ?? item.platform,
    }));
  const upcomingItems = data.upcomingItems ?? [];
  const failedItems = data.failedItems ?? [];

  async function retry(jobId: string) {
    if (!slug) return;
    setRetrying(jobId);
    setActionError(null);
    try {
      await api.retrySchedule(slug, jobId);
      workspaceQuery.reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '操作失敗，請再試一次');
    } finally {
      setRetrying(null);
    }
  }

  async function dismiss(jobId: string) {
    if (!slug) return;
    setDismissing(jobId);
    setActionError(null);
    try {
      await api.dismissFailedJob(slug, jobId);
      workspaceQuery.reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '操作失敗，請再試一次');
    } finally {
      setDismissing(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={`${brand.name} 總覽`}
        subtitle="先看待審、即將發布和發布失敗的內容。"
        actions={connection && (
          <Link to={`/${brand.slug}/brand-settings`} style={{ textDecoration: 'none' }}>
            <Badge tone={connection.state === 'connected' ? 'primary' : CONNECTION_LABEL[connection.state].tone}>
              {CHANNEL_LABEL[connection.channel]}：{CONNECTION_LABEL[connection.state].label}
            </Badge>
          </Link>
        )}
      />

      <div className="grid-3 stat-links">
        <Link to={`/${brand.slug}/contents`}>
          <StatCard label="待審" value={stats.pendingContents} suffix=" 篇" tone={stats.pendingContents ? 'var(--color-accent)' : undefined} />
        </Link>
        <Link to={`/${brand.slug}/schedule`}>
          <StatCard label="即將發布" value={stats.upcoming ?? 0} suffix=" 篇" tone="var(--color-primary)" />
        </Link>
        <a href="#failed">
          <StatCard label="近 7 天失敗" value={stats.failedRecent ?? 0} suffix=" 篇" tone={stats.failedRecent ? 'var(--color-danger)' : undefined} />
        </a>
      </div>

      <Card style={{ marginBottom: 16 }}>
        <div className="section-head">
          <h2>待審內容</h2>
          <Link to={`/${brand.slug}/contents`}>前往待審</Link>
        </div>
        {pendingQuery.error && <p style={{ fontSize: 13 }}>待審內容載入失敗：{pendingQuery.error}</p>}
        {pendingItems.slice(0, 6).map((item) => (
          <Link key={item.id} to={`/${brand.slug}/contents?id=${item.id}`} className="line-item">
            <span>{item.title}</span>
            <small>{item.kind}</small>
          </Link>
        ))}
        {!pendingQuery.error && !pendingQuery.loading && pendingItems.length === 0 && <p style={{ fontSize: 14 }}>目前沒有待審內容。</p>}
      </Card>

      <div className="grid-2" style={{ gap: 16, marginBottom: 24 }}>
        <Card>
          <div className="section-head">
            <h2>即將發布</h2>
            <Link to={`/${brand.slug}/schedule`}>看行程表</Link>
          </div>
          {upcomingItems.map((item) => (
            <div key={item.id} className="line-item">
              <span>{item.title || '(無標題)'}</span>
              <small>{PLATFORM_LABEL[item.platform] ?? item.platform} · {formatTaipei(item.scheduledAt)}</small>
            </div>
          ))}
          {upcomingItems.length === 0 && <p style={{ fontSize: 14 }}>目前沒有排好的貼文。</p>}
        </Card>
        <Card>
          <div className="section-head" id="failed">
            <h2>發布失敗</h2>
            <Link to={`/${brand.slug}/publishing?status=failed`}>看全部失敗</Link>
          </div>
          {actionError && <p role="alert" style={{ fontSize: 13, color: 'var(--color-danger-text)' }}>{actionError}</p>}
          {failedItems.map((item) => (
            <div key={item.id} style={{ padding: '10px 0', borderTop: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{item.title || '(無標題)'} · {PLATFORM_LABEL[item.platform] ?? item.platform}</div>
              {item.lastLogDetail && <p style={{ fontSize: 13, marginTop: 4, overflowWrap: 'anywhere' }}>{item.lastLogDetail.slice(0, 140)}</p>}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <Button variant="secondary" disabled={retrying === item.id} onClick={() => void retry(item.id)}>
                  {retrying === item.id ? '重試中…' : '重新發布'}
                </Button>
                <Button variant="ghost" disabled={dismissing === item.id} onClick={() => void dismiss(item.id)}>
                  {dismissing === item.id ? '處理中…' : '不用再提醒'}
                </Button>
              </div>
            </div>
          ))}
          {failedItems.length === 0 && <p style={{ fontSize: 14 }}>近 7 天沒有發布失敗。</p>}
        </Card>
      </div>

      <h2 style={{ fontSize: 18, marginBottom: 12 }}>近期成效</h2>
      <div className="grid-3" style={{ gap: 16, marginBottom: 16 }}>
        <Card>
          <ChartCard title="本月每日發文">
            <StackedPostsChart data={data.monthDaily ?? []} />
          </ChartCard>
        </Card>
        <Card>
          <ChartCard title="本月各平台互動">
            <PlatformBarChart data={data.platformEngagement ?? []} />
          </ChartCard>
        </Card>
        <Card>
          <ChartCard title="本月發布成功率">
            <DonutChart
              value={data.monthOutcome?.published ?? 0}
              total={(data.monthOutcome?.published ?? 0) + (data.monthOutcome?.failed ?? 0)}
              label="成功"
              color={CHART.primary}
            />
          </ChartCard>
        </Card>
        <Card>
          <ChartCard title="今日管線">
            <PipelineBarChart data={[{
              name: '今天',
              published: data.todayPipeline?.published ?? 0,
              scheduled: data.todayPipeline?.scheduled ?? 0,
              pending: data.todayPipeline?.pending ?? 0,
              failed: data.todayPipeline?.failed ?? 0,
            }]} pendingLabel="待審" />
          </ChartCard>
        </Card>
        <Card>
          <strong style={{ display: 'block', marginBottom: 12, fontSize: 13 }}>近 28 天互動</strong>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 13 }}>
            <span>按讚 {Number(data.last28?.likes ?? 0).toLocaleString()}</span>
            <span>留言 {Number(data.last28?.comments ?? 0).toLocaleString()}</span>
            <span>分享 {Number(data.last28?.shares ?? 0).toLocaleString()}</span>
            <span>收藏 {Number(data.last28?.saves ?? 0).toLocaleString()}</span>
          </div>
        </Card>
        <Card>
          <ChartCard title="今日時段覆蓋">
            <DonutChart
              value={data.slotCoverage?.filled ?? 0}
              total={data.slotCoverage?.expected || 1}
              label={`${data.slotCoverage?.filled ?? 0}/${data.slotCoverage?.expected ?? 0} 檔`}
              color={CHART.accent}
            />
          </ChartCard>
        </Card>
      </div>

      <UsageStrip usage={usageQuery.data ?? undefined} />

      {brand.slug === 'homigo' && data.homigoStatus && (
        <Card style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>AI 執行端狀態</div>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span>目前執行端：{data.homigoStatus.executorAgent === 'muse' ? 'Muse' : 'Grokbot'}</span>
            <span>
              Homigo 產品說明：
              {!data.homigoStatus.configured
                ? '尚未設定'
                : data.homigoStatus.connected
                  ? `已連線${data.homigoStatus.version ? ` · ${data.homigoStatus.version}` : ''}`
                  : data.homigoStatus.usingCache
                    ? 'MCP 中斷，使用最後一版說明'
                    : '尚未同步'}
            </span>
          </div>
          {data.homigoStatus.lastError && !data.homigoStatus.connected && (
            <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '8px 0 0' }}>{data.homigoStatus.lastError}</p>
          )}
        </Card>
      )}

      <button
        type="button"
        onClick={() => setHistoryOpen((v) => !v)}
        style={{ border: 'none', background: 'transparent', color: 'var(--color-text-muted)', cursor: 'pointer', fontSize: 13, marginBottom: 8 }}
      >
        {historyOpen ? '收合里程碑與媒體露出' : '展開里程碑與媒體露出'}
      </button>
      {historyOpen && (
        <div className="grid-2" style={{ gap: 16 }}>
          <Card>
            <strong style={{ display: 'block', marginBottom: 12 }}>品牌里程碑</strong>
            {histories.map((h) => (
              <div key={h.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{new Date(h.happenedOn).toLocaleDateString('zh-TW')}</div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{h.title}</div>
                <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{h.description}</div>
              </div>
            ))}
            {histories.length === 0 && <p>尚無里程碑紀錄</p>}
          </Card>
          <Card>
            <strong style={{ display: 'block', marginBottom: 12 }}>最新媒體露出</strong>
            {pressCoverages.map((c) => (
              <div key={c.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  {c.publishedOn ? new Date(c.publishedOn).toLocaleDateString('zh-TW') : ''} · {c.outlet}
                </div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{c.headline}</div>
              </div>
            ))}
            {pressCoverages.length === 0 && <p style={{ fontSize: 13 }}>尚無已核准的媒體報導</p>}
          </Card>
        </div>
      )}
    </div>
  );
}

function usdText(value: number) {
  return `US$${value.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

function twdText(value: number, rate: number) {
  return `NT$${Math.round(value * rate).toLocaleString('zh-TW')}`;
}

function UsageStrip({ usage }: { usage?: BrandUsage }) {
  if (!usage) return null;
  return (
    <Card style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 10 }}>
        AI 花費
        {usage.pendingMigration
          ? '。花費表尚未建立'
          : `。台幣依參考匯率 1 美元 = ${usage.rate} 元，從開始記帳之後累計`}
      </div>
      <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
        <UsageFigure label="累計 Token" value={Math.round(usage.tokens).toLocaleString('zh-TW')} />
        <UsageFigure label="累計美元" value={usdText(usage.costUsd)} />
        <UsageFigure label="累計台幣" value={twdText(usage.costUsd, usage.rate)} />
        <UsageFigure label="本月 Token" value={Math.round(usage.monthTokens).toLocaleString('zh-TW')} />
        <UsageFigure label="本月美元" value={usdText(usage.monthCostUsd)} />
        <UsageFigure label="本月台幣" value={twdText(usage.monthCostUsd, usage.rate)} />
      </div>
    </Card>
  );
}

function UsageFigure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800 }}>{value}</div>
    </div>
  );
}
