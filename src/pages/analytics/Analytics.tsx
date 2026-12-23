import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useParams, Navigate } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { HubShortcuts } from '@/components/layout/HubShortcuts';
import { Card } from '@/components/ui/Card';
import { StatCard } from '@/components/ui/StatCard';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { AnalyticsPost, LearningRecord, LearningRecordType } from '@/types';
import { ChartCard, PlatformBarChart, TrendLineChart } from '@/components/charts/KpiCharts';

const typeLabel: Record<LearningRecordType, string> = {
  content_performance: '內容成效', cta_effectiveness: 'CTA 成效',
  audience_engagement: '受眾互動', channel_insight: '渠道洞察', other: '其他',
};

const genSourceLabel: Record<string, string> = {
  threads_30min: '30分熱議', threads_hourly: '流量文', threads_offtopic: '流量文',
  threads_love: '感情散文', threads_weather: '天氣季節', threads_entertainment: '娛樂影視',
  threads_sports: '運動賽事', threads_emotion: '人際視角',
  threads_workplace: '行業現場', threads_qa: '互動提問', threads_image: '實績畫面',
  threads_game: '匠城出任務',
  daily_theme: '每日主題', auto_signal: '情報自動', market_signal: '市場情報',
  meeting_plan: '會議計畫',
};
const genCategoryLabel: Record<string, string> = {
  love_story: '生活散文', love_view: '生活散文', emotion: '感情/人際',
};

const platformLabel: Record<string, string> = {
  threads: 'Threads', facebook: 'Facebook', instagram: 'Instagram', x: 'X',
};

const platformTone: Record<string, BadgeTone> = {
  threads: 'secondary', facebook: 'accent', instagram: 'primary', x: 'default',
};

const inputStyle: CSSProperties = {
  width: '100%', padding: '7px 12px', borderRadius: 8, border: '1px solid var(--color-border)',
  fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box',
};

function formatRate(rate: number): string {
  return `${(Number(rate) * 100).toFixed(2)}%`;
}

function interactionsOf(perf: { likes?: number; comments?: number; shares?: number; saves?: number; clicks?: number } | null | undefined) {
  if (!perf) return 0;
  return Number(perf.likes ?? 0) + Number(perf.comments ?? 0) + Number(perf.shares ?? 0) + Number(perf.saves ?? 0) + Number(perf.clicks ?? 0);
}

function isQuietPost(post: AnalyticsPost) {
  return Boolean(post.perf) && interactionsOf(post.perf) === 0;
}

function isVisiblePost(post: AnalyticsPost) {
  return !isQuietPost(post);
}

function doMore(record: LearningRecord): string[] {
  return record.supportingData?.doMore ?? record.supportingData?.do_more ?? [];
}
function doLess(record: LearningRecord): string[] {
  return record.supportingData?.doLess ?? record.supportingData?.do_less ?? [];
}

function ManualForm({
  post, slug, onSaved, onCancel,
}: {
  post: AnalyticsPost; slug: string; onSaved: () => void; onCancel: () => void;
}) {
  const [form, setForm] = useState({
    impressions: String(post.perf?.impressions ?? ''),
    clicks: String(post.perf?.clicks ?? ''),
    comments: String(post.perf?.comments ?? ''),
    shares: String(post.perf?.shares ?? ''),
    saves: String(post.perf?.saves ?? ''),
    likes: String(post.perf?.likes ?? ''),
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      await api.saveAnalyticsReport(slug, {
        jobId: post.job.id,
        impressions: Number(form.impressions || 0),
        clicks: Number(form.clicks || 0),
        comments: Number(form.comments || 0),
        shares: Number(form.shares || 0),
        saves: Number(form.saves || 0),
        likes: Number(form.likes || 0),
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  const fields: { key: keyof typeof form; label: string }[] = [
    { key: 'impressions', label: '曝光' }, { key: 'likes', label: '按讚' },
    { key: 'clicks', label: '點擊' }, { key: 'comments', label: '留言' },
    { key: 'shares', label: '分享' }, { key: 'saves', label: '收藏' },
  ];

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--color-border)' }}>
      <div className="grid-3" style={{ gap: 8 }}>
        {fields.map((f) => (
          <label key={f.key} style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            {f.label}
            <input
              type="number" min={0} style={{ ...inputStyle, marginTop: 4 }}
              value={form[f.key]}
              onChange={(e) => setForm((prev) => ({ ...prev, [f.key]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      {error && <p style={{ color: '#B85454', fontSize: 12, marginTop: 8 }}>{error}</p>}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <Button variant="primary" disabled={saving} onClick={submit}>{saving ? '儲存中…' : '儲存數字'}</Button>
        <Button variant="ghost" onClick={onCancel}>取消</Button>
      </div>
    </div>
  );
}

export function Analytics() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const { data, loading, error, reload } = useAsyncData(
    () => slug ? api.analytics(slug) : Promise.reject(new Error('no slug')),
    [slug],
  );
  const [platform, setPlatform] = useState('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [editingJob, setEditingJob] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [quietOpen, setQuietOpen] = useState(false);
  const autoSyncRef = useRef(false);

  async function syncUntilDone() {
    let synced = 0;
    let failed = 0;
    let remaining = 0;
    let lastError = '';
    for (let i = 0; i < 12; i++) {
      const res = await api.syncAnalytics(slug!);
      synced += res.synced;
      failed += res.failed;
      remaining = res.remaining;
      const err = res.results.find((r) => !r.ok)?.error;
      if (err) lastError = err;
      if (res.remaining <= 0) break;
      if (res.synced === 0) break;
    }
    if (!synced && !failed) return '近 28 天沒有可同步的已發布貼文(需有平台貼文 ID)';
    const failNote = failed ? `;失敗 ${failed} 篇${lastError ? `:${lastError}` : ',可改手動補登'}` : '';
    const more = remaining > 0 ? `;還有 ${remaining} 篇未回收` : '';
    return `已自動同步 ${synced} 篇${failNote}${more}`;
  }

  const chartPosts = useMemo(() => {
    const list = data?.posts ?? [];
    if (platform === 'all') return list;
    return list.filter((p) => p.job.platform === platform);
  }, [data, platform]);
  const posts = useMemo(() => chartPosts.filter(isVisiblePost), [chartPosts]);
  const quietPosts = useMemo(() => (data?.posts ?? []).filter(isQuietPost), [data]);

  /** 爆款倍數 = 這篇觀看 ÷ 同平台貼文觀看中位數（instagram-agent-skill 的 outlier 算法）。 */
  const medianByPlatform = useMemo(() => {
    const groups = new Map<string, number[]>();
    for (const p of data?.posts ?? []) {
      const views = Number(p.perf?.impressions ?? 0);
      if (views <= 0 || interactionsOf(p.perf) <= 0) continue;
      const list = groups.get(p.job.platform) ?? [];
      list.push(views);
      groups.set(p.job.platform, list);
    }
    const out = new Map<string, number>();
    for (const [key, list] of groups) {
      if (list.length < 3) continue;
      const sorted = [...list].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      out.set(key, sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
    }
    return out;
  }, [data]);

  useEffect(() => {
    if (!slug || !data || autoSyncRef.current) return;
    if (data.syncedCount >= data.publishedCount) return;
    autoSyncRef.current = true;
    setBusy('sync');
    setMessage('正在自動同步尚未回收的成效,不用一直按…');
    void syncUntilDone()
      .then((text) => { setMessage(text); reload(); })
      .catch((e) => setMessage(e instanceof Error ? e.message : '自動同步失敗'))
      .finally(() => setBusy(null));
  }, [slug, data]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (loading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? '載入失敗'} onRetry={reload} />;

  const { totals, totalsAll, publishedCount, syncedCount, suggestions } = data;
  const visibleAll = (data.posts ?? []).filter(isVisiblePost);
  const platforms = Array.from(new Set(visibleAll.map((p) => p.job.platform)));

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setMessage(null);
    try {
      setMessage(await fn());
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '操作失敗');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <PageHeader
        title={`${brand.name} 成效分析`}
        subtitle={brand.slug === 'homigo'
          ? '先看資料能不能用。曝光高、互動接近 0，就不能拿來學習或決定下次寫什麼。'
          : '排程每 3 小時自動回收成效;進頁也會一次補齊尚未回收的貼文,不用一直按同步'}
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button
              variant="secondary"
              disabled={busy !== null}
              onClick={() => run('sync', syncUntilDone)}
            >
              {busy === 'sync' ? '同步中…' : '同步成效'}
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || data.quality?.canLearn === false}
              onClick={() => run('learn', async () => {
                const res = await api.requestAnalyticsLearn(slug!);
                if (res.created) return `已產出 ${res.created} 則待核准建議`;
                return res.skipped ?? '目前沒有新的建議';
              })}
            >
              {busy === 'learn' ? '分析中…' : data.quality?.canLearn === false ? '資料不足，先不學習' : '產生 AI 建議'}
            </Button>
          </div>
        }
      />
      <HubShortcuts
        items={[{ to: `/${brand.slug}/learning`, label: '持續學習' }]}
      />

      {message && (
        <Card style={{ marginBottom: 12, borderLeft: '4px solid var(--color-primary)' }}>
          <p style={{ fontSize: 13 }}>{message}</p>
        </Card>
      )}

      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 12 }}>
        已發布 {publishedCount} 篇 · 已回收 {syncedCount} 篇 · 上方數字為近 28 天
        {publishedCount > syncedCount ? ' · 尚未回收的貼文可同步或手動補登' : ''}
      </p>

      {data.quality && (
        <Card style={{ marginBottom: 16, borderLeft: `4px solid ${data.quality.canLearn ? 'var(--color-primary)' : 'var(--color-danger)'}` }}>
          <strong style={{ fontSize: 14 }}>這批數字能不能拿來判斷</strong>
          <p style={{ fontSize: 13, margin: '8px 0 0', lineHeight: 1.7 }}>{data.quality.reason}</p>
          <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '8px 0 0' }}>
            已回收 {data.quality.synced} 篇 · 有互動 {data.quality.engagedPosts} 篇 · 完全沒互動 {data.quality.zeroEngagement} 篇 · 尚未回收 {data.quality.unsynced} 篇 · 總互動 {data.quality.interactions}
          </p>
          {quietPosts.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <Button variant="secondary" onClick={() => setQuietOpen((open) => !open)}>
                {quietOpen ? '收起這些文章' : '看這些文章'}
              </Button>
              {quietOpen && (
                <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                  {quietPosts.map((post) => (
                    <div key={post.job.id} style={{ fontSize: 13, padding: '8px 0', borderTop: '1px solid var(--color-border)' }}>
                      <div style={{ fontWeight: 600 }}>{post.content.title || '未命名貼文'}</div>
                      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
                        {platformLabel[post.job.platform] ?? post.job.platform}
                        {post.job.publishedAt ? ` · ${new Date(post.job.publishedAt).toLocaleString('zh-TW')}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </Card>
      )}

      <div className="grid-2" style={{ gap: 16, marginBottom: 16 }}>
        <Card>
          <ChartCard title="近 28 天曝光／互動趨勢">
            <TrendLineChart data={(() => {
              const map = new Map<string, { impressions: number; likes: number; comments: number }>();
              for (const post of chartPosts) {
                if (!post.recent || !post.job.publishedAt || !post.perf) continue;
                const key = post.job.publishedAt.slice(5, 10);
                const cur = map.get(key) ?? { impressions: 0, likes: 0, comments: 0 };
                cur.impressions += post.perf.impressions;
                cur.likes += post.perf.likes ?? 0;
                cur.comments += post.perf.comments;
                map.set(key, cur);
              }
              return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, v]) => ({ label, ...v }));
            })()} />
          </ChartCard>
        </Card>
        <Card>
          <ChartCard title="平台互動分布">
            <PlatformBarChart data={(() => {
              const map = new Map<string, { impressions: number; likes: number; comments: number }>();
              for (const post of chartPosts) {
                if (!post.perf) continue;
                const key = platformLabel[post.job.platform] ?? post.job.platform;
                const cur = map.get(key) ?? { impressions: 0, likes: 0, comments: 0 };
                cur.impressions += post.perf.impressions;
                cur.likes += post.perf.likes ?? 0;
                cur.comments += post.perf.comments;
                map.set(key, cur);
              }
              return [...map.entries()].map(([platform, v]) => ({ platform, ...v }));
            })()} />
          </ChartCard>
        </Card>
      </div>

      <div className="grid-5" style={{ marginBottom: 12 }}>
        <StatCard label="曝光" value={totals.impressions} delay={0} tone="var(--color-primary-dark)" />
        <StatCard label="點擊" value={totals.clicks} delay={0.03} />
        <StatCard label="留言" value={totals.comments} delay={0.06} />
        <StatCard label="分享" value={totals.shares} delay={0.09} />
        <StatCard label="收藏" value={totals.saves} delay={0.12} />
      </div>
      {totalsAll && totalsAll.impressions !== totals.impressions && (
        <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 20 }}>
          含 28 天以前的歷史貼文累計曝光 {totalsAll.impressions.toLocaleString()}、留言 {totalsAll.comments.toLocaleString()}、分享 {totalsAll.shares.toLocaleString()}
        </p>
      )}

      {suggestions.length > 0 && data.quality?.canLearn === false && (
        <Card style={{ marginBottom: 20 }}>
          <strong>舊的操盤建議先停用</strong>
          <p style={{ fontSize: 13, margin: '8px 0 0', lineHeight: 1.7 }}>
            目前有 {suggestions.length} 則待核准建議，但互動樣本不夠，這些內容不能回寫去影響之後寫稿。等有足夠按讚、留言或收藏後再產生新建議。
          </p>
        </Card>
      )}

      {suggestions.length > 0 && data.quality?.canLearn !== false && (
        <div style={{ display: 'grid', gap: 12, marginBottom: 20 }}>
          <h2 style={{ fontSize: 16 }}>待核准的操盤建議</h2>
          {suggestions.map((s) => (
            <Card key={s.id} style={{ background: 'var(--color-primary-soft)', border: 'none' }}>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                <Badge tone="accent">待核准</Badge>
                <Badge tone="secondary">{typeLabel[s.recordType]}</Badge>
              </div>
              <textarea
                style={{ ...inputStyle, minHeight: 88, resize: 'vertical' }}
                value={drafts[s.id] ?? s.insight}
                onChange={(e) => setDrafts((prev) => ({ ...prev, [s.id]: e.target.value }))}
              />
              {(doMore(s).length > 0 || doLess(s).length > 0) && (
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>
                  {doMore(s).length ? `多做:${doMore(s).join('、')} ` : ''}
                  {doLess(s).length ? `少做:${doLess(s).join('、')}` : ''}
                </p>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <Button
                  variant="primary"
                  disabled={busy !== null}
                  onClick={() => run(`approve-${s.id}`, async () => {
                    await api.decideLearning(slug!, s.id, { action: 'approve', insight: drafts[s.id] ?? s.insight });
                    return '已核准,下次生成會參考這則洞察';
                  })}
                >
                  核准回寫
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => run(`dismiss-${s.id}`, async () => {
                    await api.decideLearning(slug!, s.id, { action: 'dismiss' });
                    return '已駁回這則建議';
                  })}
                >
                  駁回
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Tabs
        tabs={[
          { id: 'all', label: `全部 ${visibleAll.length}` },
          ...platforms.map((p) => ({
            id: p,
            label: `${platformLabel[p] ?? p} ${visibleAll.filter((x) => x.job.platform === p).length}`,
          })),
        ]}
        active={platform}
        onChange={setPlatform}
      />

      <div style={{ display: 'grid', gap: 12, marginTop: 16 }}>
        {posts.map((post) => {
          const perf = post.perf;
          return (
            <Card key={post.job.id}>
              <div className="card-row" style={{ marginBottom: 10, alignItems: 'flex-start' }}>
                <div>
                  <strong style={{ fontSize: 14 }}>{post.content.title || '未命名貼文'}</strong>
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    <Badge tone={platformTone[post.job.platform] ?? 'default'}>
                      {platformLabel[post.job.platform] ?? post.job.platform}
                    </Badge>
                    {(() => {
                      const cat = post.content.genCategory;
                      const label = (cat && genCategoryLabel[cat])
                        || (post.content.genSource && (genSourceLabel[post.content.genSource] ?? post.content.genSource));
                      return label ? <Badge>{label}</Badge> : null;
                    })()}
                    {post.job.publishedAt && (
                      <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                        {new Date(post.job.publishedAt).toLocaleString('zh-TW')}
                      </span>
                    )}
                  </div>
                </div>
                {perf ? (
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-primary-dark)', display: 'flex', gap: 8, alignItems: 'center' }}>
                    {(() => {
                      const median = medianByPlatform.get(post.job.platform);
                      const multiple = median ? Number(perf.impressions) / median : 0;
                      if (!median || multiple < 1.5) return null;
                      return <Badge tone={multiple >= 3 ? 'danger' : 'accent'}>爆款 {multiple.toFixed(1)} 倍</Badge>;
                    })()}
                    {`互動率 ${formatRate(perf.engagementRate)}`}
                  </span>
                ) : (
                  <Badge tone="accent">尚未回收</Badge>
                )}
              </div>

              {post.content.body && (
                <p style={{ fontSize: 13, whiteSpace: 'pre-wrap', lineHeight: 1.6, marginBottom: 10 }}>
                  {post.content.body}
                </p>
              )}

              {perf ? (
                <div style={{ display: 'flex', gap: 12, fontSize: 12, color: 'var(--color-text-muted)', flexWrap: 'wrap' }}>
                  <span>曝光 {Number(perf.impressions).toLocaleString()}</span>
                  <span>點擊 {Number(perf.clicks).toLocaleString()}</span>
                  <span>留言 {perf.comments}</span>
                  <span>分享 {perf.shares}</span>
                  <span>收藏 {perf.saves}</span>
                  <span>按讚 {perf.likes ?? 0}</span>
                  {post.content.predictedScore != null && interactionsOf(perf) > 0 && (
                    <span>預測分 {post.content.predictedScore} vs 實際 {formatRate(perf.engagementRate)}</span>
                  )}
                </div>
              ) : (
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                  {post.job.externalPostId ? '已發到平台,但還沒有 Insights 數字。可同步或手動補登。' : '這篇沒有平台貼文 ID,請手動補登。'}
                </p>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                {post.job.externalPostId && (
                  <Button
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => run(`sync-${post.job.id}`, async () => {
                      const res = await api.syncAnalytics(slug!, post.job.id);
                      const first = res.results[0];
                      if (first && !first.ok) return first.error ?? '同步失敗,可改手動補登';
                      return '已同步這篇成效';
                    })}
                  >
                    同步這篇
                  </Button>
                )}
                <Button variant="ghost" onClick={() => setEditingJob(editingJob === post.job.id ? null : post.job.id)}>
                  {editingJob === post.job.id ? '收起補登' : '補登數字'}
                </Button>
              </div>

              {editingJob === post.job.id && (
                <ManualForm
                  post={post}
                  slug={slug!}
                  onSaved={() => { setEditingJob(null); setMessage('已補登成效'); reload(); }}
                  onCancel={() => setEditingJob(null)}
                />
              )}
            </Card>
          );
        })}
        {posts.length === 0 && (
          <Card>
            <p>
              {(data.posts ?? []).length === 0
                ? '這個品牌還沒有已發布貼文。確認並發布後，就會出現在這裡。'
                : '目前沒有可看的互動貼文。沒有互動的文章收在上方詳情。'}
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}
