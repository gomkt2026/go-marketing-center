import { useState } from 'react';
import { useParams, Navigate, Link } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { HubShortcuts } from '@/components/layout/HubShortcuts';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { useBrand } from '@/context/BrandContext';
import { useMeta } from '@/context/MetaContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { PublishingJobStatus, ContentStatus } from '@/types';

/** 點擊展開的貼文內容(內文 + hashtags + 配圖) */
function PostBody({ body, hashtags, imageUrl }: { body?: string | null; hashtags?: string[] | null; imageUrl?: string | null }) {
  if (!body && !imageUrl) {
    return <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', marginTop: 8 }}>這筆內容沒有可顯示的內文</p>;
  }
  return (
    <div style={{ marginTop: 10, borderTop: '1px solid var(--color-border)', paddingTop: 10 }}>
      {imageUrl && (
        <img
          src={imageUrl}
          alt="貼文配圖"
          style={{ width: '100%', maxHeight: 220, objectFit: 'cover', borderRadius: 8, marginBottom: 8 }}
        />
      )}
      {body && (
        <p style={{ fontSize: 13, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{body}</p>
      )}
      {!!hashtags?.length && (
        <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 6 }}>
          {hashtags.map((h) => `#${h}`).join(' ')}
        </div>
      )}
    </div>
  );
}

const statusTone: Record<PublishingJobStatus, BadgeTone> = {
  queued: 'default', scheduled: 'accent', publishing: 'accent', published: 'primary', failed: 'danger', cancelled: 'default', pending_reconcile: 'danger',
};
const statusLabel: Record<PublishingJobStatus, string> = {
  queued: '排隊中', scheduled: '已排程', publishing: '發布中', published: '已發布', failed: '失敗', cancelled: '已取消', pending_reconcile: '待對帳',
};
const contentStatusLabel: Partial<Record<ContentStatus, string>> = {
  draft: '草稿', pending_review: '待審閱', approved: '已批准', needs_revision: '修改中', scheduled: '已排程',
};
const contentStatusTone: Partial<Record<ContentStatus, BadgeTone>> = {
  draft: 'default', pending_review: 'accent', approved: 'primary', needs_revision: 'danger', scheduled: 'accent',
};
const genSourceLabel: Record<string, string> = {
  threads_30min: '30分熱議', threads_hourly: '流量文', threads_offtopic: '流量文',
  threads_love: '感情散文', threads_weather: '天氣季節', threads_entertainment: '娛樂影視',
  threads_sports: '運動賽事', threads_emotion: '人際視角',
  threads_workplace: '行業現場', threads_qa: '互動提問', threads_image: '實績畫面',
  threads_game: '匠城出任務',
  daily_theme: '每日主題',
  auto_signal: '情報自動', market_signal: '市場情報', meeting_plan: '會議計畫',
};

const PLATFORM_COLUMNS: { id: 'facebook' | 'instagram' | 'threads' | 'website'; label: string; note: string }[] = [
  { id: 'facebook', label: 'Facebook', note: '每天台灣 19:00 一則業者主題;帳號需 API 已連線並開啟自動發布' },
  { id: 'instagram', label: 'Instagram', note: '與 FB 同一主題、每天 19:00 一則;必須有配圖才會自動發' },
  { id: 'threads', label: 'Threads', note: '主題在品牌設定的發文時段自訂；日常請到工作台的 Threads 今日發文批准後才發' },
  { id: 'website', label: '官網長文', note: '批准後一鍵發到 /blog。Washgo / Homigo / TaskGo 依品牌 ingest。沒有金鑰會發布失敗。' },
];

export function Publishing() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const { userName } = useMeta();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const { data, loading, error, reload } = useAsyncData(
    () => slug ? api.publishing(slug) : Promise.reject(new Error('no slug')),
    [slug],
  );

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (loading) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? '載入失敗'} onRetry={reload} />;

  const queue = data.queue ?? [];

  return (
    <div>
      <PageHeader
        title={`${brand.name} 發布管理`}
        subtitle="FB / IG / Threads / 官網長文；發布保留時間、平台、版本、發布人"
      />
      <HubShortcuts
        items={[
          { to: `/${brand.slug}/schedule`, label: '行程表' },
          { to: `/${brand.slug}/brand-settings`, label: '品牌設定' },
        ]}
      />
      <div className="grid-auto" style={{ gap: 14, alignItems: 'start' }}>
        {PLATFORM_COLUMNS.map((col) => {
          const colQueue = queue.filter((q) =>
            q.targetPlatform === col.id || (col.id === 'website' && (q.targetPlatform === 'website' || !q.targetPlatform))
          );
          const colJobs = data.jobs.filter((j) => (j.targetPlatform ?? j.platform) === col.id).slice(0, 10);
          return (
            <div key={col.id} style={{ display: 'grid', gap: 10 }}>
              <Card style={{ background: 'var(--color-bg-soft)' }}>
                <strong style={{ fontSize: 15 }}>{col.label}</strong>
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>{col.note}</p>
                <div style={{ fontSize: 12, marginTop: 6 }}>
                  待處理 {colQueue.length} · 近期發布 {colJobs.filter((j) => j.status === 'published').length}
                </div>
              </Card>

              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--color-text-muted)' }}>待發布佇列</div>
                {colQueue.length === 0 && (
                  <Card><p style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>目前沒有待發布內容</p></Card>
                )}
                {colQueue.slice(0, 12).map((item) => {
                  const key = `q-${item.id}`;
                  const isOpen = expanded.has(key);
                  return (
                    <Card key={item.id} style={{ cursor: 'pointer' }} onClick={() => toggle(key)}>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                        <Badge tone={contentStatusTone[item.status] ?? 'default'}>{contentStatusLabel[item.status] ?? item.status}</Badge>
                        {item.genSource && <Badge tone="secondary">{genSourceLabel[item.genSource] ?? item.genSource}</Badge>}
                        {item.predictedEngagementScore != null && (
                          <Badge tone={Number(item.predictedEngagementScore) >= 70 ? 'primary' : 'default'}>
                            互動 {Math.round(Number(item.predictedEngagementScore))}
                          </Badge>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                        <span style={{ fontSize: 13.5, fontWeight: 600, flex: 1 }}>{item.title}</span>
                        <span style={{ fontSize: 11, color: 'var(--color-text-muted)', flexShrink: 0 }}>
                          {isOpen ? '收合 ▲' : '展開 ▼'}
                        </span>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--color-text-muted)', marginTop: 4 }}>
                        {new Date(item.createdAt).toLocaleString('zh-TW')}
                      </div>
                      {isOpen && (
                        <>
                          <PostBody body={item.body} hashtags={item.hashtags} imageUrl={item.imageUrl} />
                          <div style={{ marginTop: 8 }}>
                            <Link
                              to={`/${slug}/contents`}
                              onClick={(e) => e.stopPropagation()}
                              style={{ fontSize: 12 }}
                            >
                              到內容中心審核 / 編輯 ↗
                            </Link>
                          </div>
                        </>
                      )}
                    </Card>
                  );
                })}
              </div>

              <div style={{ display: 'grid', gap: 8 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--color-text-muted)' }}>發布紀錄</div>
                {colJobs.length === 0 && (
                  <Card><p style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>尚無發布紀錄</p></Card>
                )}
                {colJobs.map((job) => {
                  const key = `j-${job.id}`;
                  const isOpen = expanded.has(key);
                  return (
                    <Card key={job.id} style={{ cursor: 'pointer' }} onClick={() => toggle(key)}>
                      <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                        <Badge tone={statusTone[job.status]}>{statusLabel[job.status]}</Badge>
                        <span style={{ fontSize: 11, color: 'var(--color-text-muted)', marginLeft: 'auto' }}>
                          {isOpen ? '收合 ▲' : '展開 ▼'}
                        </span>
                      </div>
                      <strong style={{ fontSize: 13.5 }}>{job.contentTitle ?? job.contentId}</strong>
                      <div style={{ fontSize: 11.5, color: 'var(--color-text-muted)', marginTop: 4 }}>
                        {job.publishedAt ? `發布於 ${new Date(job.publishedAt).toLocaleString('zh-TW')}` : job.scheduledAt ? `排程於 ${new Date(job.scheduledAt).toLocaleString('zh-TW')}` : ''}
                        {job.publishedBy ? ` · 發布人:${userName(job.publishedBy)}` : job.publishedAt ? ' · 排程自動發布' : ''}
                      </div>
                      {job.externalPostId && (
                        <div style={{ fontSize: 11.5, marginTop: 4 }}>
                          {job.externalPostId.startsWith('http')
                            ? <a href={job.externalPostId} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>查看貼文 ↗</a>
                            : `貼文 ID:${job.externalPostId}`}
                        </div>
                      )}
                      {isOpen && <PostBody body={job.body} imageUrl={job.imageUrl} />}
                    </Card>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
