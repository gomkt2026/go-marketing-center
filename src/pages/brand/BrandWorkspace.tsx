import { useState } from 'react';
import { useParams, Link, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { StatCard } from '@/components/ui/StatCard';
import { HubShortcuts } from '@/components/layout/HubShortcuts';
import { useBrand } from '@/context/BrandContext';
import { api, pendingApi, type PendingConfirmation } from '@/lib/api';
import type { BrandUsage } from '@/types';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import {
  ChartCard, DonutChart, PipelineBarChart, PlatformBarChart, StackedPostsChart, CHART,
} from '@/components/charts/KpiCharts';

const platformLabel: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', website: '官網',
};

export function BrandWorkspace() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [retrying, setRetrying] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);

  const brandQuery = useAsyncData(() => slug ? api.brand(slug) : Promise.reject(new Error('no slug')), [slug]);
  const workspaceQuery = useAsyncData(() => slug ? api.brandWorkspace(slug) : Promise.reject(new Error('no slug')), [slug]);
  const usageQuery = useAsyncData(() => slug ? api.brandUsage(slug) : Promise.reject(new Error('no slug')), [slug]);
  const pendingQuery = useAsyncData(
    () => slug === 'homigo' ? pendingApi.list(slug) : Promise.resolve({ items: [] as PendingConfirmation[] }),
    [slug],
  );
  const [deciding, setDeciding] = useState<string | null>(null);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (workspaceQuery.error && !workspaceQuery.data) {
    return <ErrorState message={workspaceQuery.error} onRetry={workspaceQuery.reload} />;
  }
  if (!workspaceQuery.data) {
    return (
      <div>
        <PageHeader title={brand.slug === 'homigo' ? `${brand.name} 總覽` : `${brand.name} 行銷儀表板`} subtitle="正在載入發文成敗…" />
        <LoadingState label="載入儀表板…" />
      </div>
    );
  }

  const versionNumber = brandQuery.data?.version?.versionNumber ?? brand.versionNumber;
  const data = workspaceQuery.data;
  const { stats, histories, pressCoverages = [] } = data;

  async function retry(jobId: string) {
    if (!slug) return;
    setRetrying(jobId);
    try {
      await api.retrySchedule(slug, jobId);
      workspaceQuery.reload();
    } finally {
      setRetrying(null);
    }
  }

  async function dismiss(jobId: string) {
    if (!slug) return;
    setDismissing(jobId);
    try {
      await api.dismissFailedJob(slug, jobId);
      workspaceQuery.reload();
    } finally {
      setDismissing(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={brand.slug === 'homigo' ? `${brand.name} 總覽` : `${brand.name} 行銷儀表板`}
        subtitle={brand.slug === 'homigo' ? '先看待確認、即將發布與失敗。成效與學習在上方分頁。' : '一眼看發文成敗、待審與近月互動。時段與單篇時間分別在發文時段、行程表調整。'}
        actions={<Badge tone="primary">v{versionNumber ?? '-'} 已發布</Badge>}
      />
      <HubShortcuts
        items={brand.slug === 'homigo' ? [
          { to: `/${brand.slug}/schedule`, label: '社群' },
          { to: `/${brand.slug}/website`, label: '官網' },
          { to: `/${brand.slug}/help`, label: '客服' },
          { to: `/${brand.slug}/analytics`, label: '成效' },
          { to: `/${brand.slug}/intelligence`, label: '品牌' },
        ] : [
          { to: `/${brand.slug}/contents`, label: '工作台' },
          { to: `/${brand.slug}/contents?queue=threads`, label: 'Threads 今日' },
          { to: `/${brand.slug}/publishing`, label: '發布' },
          { to: `/${brand.slug}/schedule`, label: '行程表' },
          { to: `/${brand.slug}/analytics`, label: '成果' },
          { to: `/${brand.slug}/intelligence`, label: '品牌智慧' },
        ]}
      />

      <div className="grid-4" style={{ marginBottom: 16 }}>
        <StatCard label="本月已發" value={stats.publishedMonth ?? 0} delay={0} tone="var(--color-primary-dark)" />
        <StatCard label="本月失敗" value={stats.failedMonth ?? 0} delay={0.03} tone="var(--color-danger)" />
        <StatCard label={brand.slug === 'homigo' ? '待確認' : '待審閱'} value={brand.slug === 'homigo' ? (pendingQuery.data?.items.length ?? 0) : stats.pendingContents} delay={0.06} tone="var(--color-accent)" />
        <StatCard label="近 28 天曝光" value={data.last28?.impressions ?? 0} delay={0.09} />
      </div>

      {brand.slug === 'homigo' && data.homigoStatus && (
        <Card style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>連線狀態</div>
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

      {brand.slug === 'homigo' && (
        <Card style={{ marginBottom: 16 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>待確認</div>
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
            執行端送來、尚未核准的稿。可在這裡或之後的手機審核窗口確認一次。核准後由 GO 送 Buffer。
          </p>
          {(pendingQuery.data?.items ?? []).length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>目前沒有待確認的稿。</div>
          )}
          <div style={{ margin: '8px 0' }}>
            <Button
              variant="secondary"
              onClick={async () => {
                await pendingApi.createTest(brand.slug);
                pendingQuery.reload();
              }}
            >
              建立測試稿
            </Button>
            <span style={{ marginLeft: 8, fontSize: 12, color: 'var(--color-text-muted)' }}>
              測試稿核准後不會對外發文。
            </span>
          </div>
          {(pendingQuery.data?.items ?? []).map((item) => (
            <div key={item.id} style={{ borderTop: '1px solid var(--color-border)', padding: '10px 0' }}>
              <div style={{ fontWeight: 600 }}>{item.title || item.body.slice(0, 40)}</div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '4px 0 8px' }}>
                {item.kind === 'seo_article' ? '官網長文' : item.platform || item.kind}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  disabled={deciding === item.id}
                  onClick={async () => {
                    setDeciding(item.id);
                    try {
                      await pendingApi.decide(brand.slug, item.id, 'approve');
                      pendingQuery.reload();
                    } finally {
                      setDeciding(null);
                    }
                  }}
                >
                  核准
                </Button>
                <Button
                  variant="secondary"
                  disabled={deciding === item.id}
                  onClick={async () => {
                    const comment = window.prompt('請寫要修改的地方');
                    if (comment == null) return;
                    setDeciding(item.id);
                    try {
                      await pendingApi.decide(brand.slug, item.id, 'revise', comment.trim() || '請修改後再送');
                      pendingQuery.reload();
                    } finally {
                      setDeciding(null);
                    }
                  }}
                >
                  修改
                </Button>
                <Button
                  variant="secondary"
                  disabled={deciding === item.id}
                  onClick={async () => {
                    setDeciding(item.id);
                    try {
                      await pendingApi.decide(brand.slug, item.id, 'reject');
                      pendingQuery.reload();
                    } finally {
                      setDeciding(null);
                    }
                  }}
                >
                  不要
                </Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <UsageStrip usage={usageQuery.data ?? undefined} />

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
            }]} pendingLabel={brand.slug === 'homigo' ? '待確認' : '待審'} />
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

      <div className="grid-2" style={{ gap: 16, marginBottom: 16 }}>
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
            <strong>{brand.slug === 'homigo' ? '待確認' : '待審閱內容'}</strong>
            {brand.slug === 'homigo'
              ? <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>在上方待確認處理</span>
              : <Link to={`/${brand.slug}/contents`} style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-primary-dark)', textDecoration: 'none' }}>去審閱 →</Link>}
          </div>
          {brand.slug === 'homigo'
            ? ((pendingQuery.data?.items ?? []).length === 0
              ? <p style={{ fontSize: 13 }}>目前沒有待確認的稿。</p>
              : (pendingQuery.data?.items ?? []).map((item) => (
                <div key={item.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', fontSize: 13 }}>
                  {item.title ?? '(無標題)'}
                  <span style={{ color: 'var(--color-text-muted)' }}> · {item.platform ?? item.kind}</span>
                </div>
              )))
            : (
              <>
                {(data.pendingItems ?? []).map((item) => (
                  <div key={item.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', fontSize: 13 }}>
                    {item.title ?? '(無標題)'}
                    <span style={{ color: 'var(--color-text-muted)' }}> · {platformLabel[item.platform ?? ''] ?? item.platform}</span>
                  </div>
                ))}
                {(data.pendingItems ?? []).length === 0 && <p style={{ fontSize: 13 }}>目前沒有待審內容。</p>}
              </>
            )}
        </Card>
        <Card>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
            <strong>最近發文失敗</strong>
            <Link to={`/${brand.slug}/schedule`} style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-primary-dark)', textDecoration: 'none' }}>看行程表 →</Link>
          </div>
          {(data.failedItems ?? []).map((item) => (
            <div key={item.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{item.title ?? '(無標題)'} · {platformLabel[item.platform] ?? item.platform}</div>
              {brand.slug === 'homigo' && item.platform === 'facebook' && item.lastLogDetail?.includes('憑證失效') && (
                <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
                  這是 12 月初的舊失敗。Facebook 粉專目前已重新連線，之後的貼文已可發出。舊稿內容已過時，不要直接重發。
                </div>
              )}
              {item.lastLogDetail && (
                <p style={{ fontSize: 12, marginTop: 4 }}>{item.lastLogDetail.slice(0, 140)}</p>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                {!(brand.slug === 'homigo' && item.platform === 'facebook' && item.lastLogDetail?.includes('憑證失效')) && (
                  <Button
                    variant="ghost"
                    disabled={retrying === item.id}
                    onClick={() => retry(item.id)}
                  >
                    {retrying === item.id ? '重試中…' : '重新排入'}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  disabled={dismissing === item.id}
                  onClick={() => dismiss(item.id)}
                >
                  {dismissing === item.id ? '處理中…' : '從總覽拿掉'}
                </Button>
              </div>
            </div>
          ))}
          {(data.failedItems ?? []).length === 0 && <p style={{ fontSize: 13 }}>近期待發都成功。</p>}
        </Card>
      </div>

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
