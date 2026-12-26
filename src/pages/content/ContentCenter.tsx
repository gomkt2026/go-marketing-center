import { useEffect, useState } from 'react';
import { useParams, Navigate, Link, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { PageHeader } from '@/components/ui/PageHeader';
import { HubShortcuts } from '@/components/layout/HubShortcuts';
import { Card } from '@/components/ui/Card';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Tabs } from '@/components/ui/Tabs';
import { useBrand } from '@/context/BrandContext';
import { api, bufferApi } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { Content, ContentListItem, ContentStatus } from '@/types';
import { ThreadsDesk } from '@/pages/publishing/ThreadsDesk';

const WORK_QUEUES = [
  { id: 'posts', label: '貼文待審' },
  { id: 'website', label: '官網長文待審' },
  { id: 'patrol', label: 'Threads 回覆待審' },
] as const;

type WorkQueue = typeof WORK_QUEUES[number]['id'];

const statusTone: Record<ContentStatus, BadgeTone> = {
  draft: 'default', pending_review: 'accent', approved: 'primary', needs_revision: 'secondary',
  rejected: 'danger', scheduled: 'primary', published: 'primary', archived: 'default',
};
const statusLabel: Record<ContentStatus, string> = {
  draft: '草稿', pending_review: '待審閱', approved: '已批准', needs_revision: '修改中',
  rejected: '已退回', scheduled: '排程中', published: '已發布', archived: '已封存',
};

const QUEUE_TABS = [
  { id: 'review', label: '待審' },
  { id: 'archived', label: '已封存' },
];

const PLATFORM_FILTERS: { id: string; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'threads', label: 'Threads' },
  { id: 'seo', label: '官網長文' },
];

const platformTone: Record<string, BadgeTone> = {
  facebook: 'primary', instagram: 'secondary', threads: 'accent', website: 'primary',
};
const platformLabel: Record<string, string> = {
  facebook: 'FB', instagram: 'IG', threads: 'Threads', website: '官網',
};
const API_PUBLISH_PLATFORMS = ['threads', 'facebook', 'instagram', 'website'];
const apiPublishLabel: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', website: '官網',
};

function isWebsiteArticle(content: { contentType?: string | null; targetPlatform?: string | null }) {
  return content.contentType === 'article' && (content.targetPlatform === 'website' || !content.targetPlatform);
}

function latestVersion(content: Content) {
  return content.versions[content.versions.length - 1];
}

function zhLen(text?: string | null) {
  return (text || '').replace(/\s+/g, '').length;
}

/** 與官網 ingest 相同：Homigo／TaskGo 含換行，Washgo 不含空白。 */
function websiteBodyLen(text: string | null | undefined, slug?: string) {
  const trimmed = (text || '').trim();
  if (slug === 'washgo') return Array.from(trimmed.replace(/\s+/g, '')).length;
  return Array.from(trimmed).length;
}

function ZhCount({ n, min, max }: { n: number; min: number; max: number }) {
  const ok = n >= min && n <= max;
  return (
    <span style={{ color: ok ? 'var(--color-text-muted)' : 'var(--color-danger)', marginLeft: 6, fontSize: 11 }}>
      {n} 字（須 {min}–{max}）
    </span>
  );
}

export function ContentCenter() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [searchParams, setSearchParams] = useSearchParams();
  const queueParam = searchParams.get('queue');
  const queue: WorkQueue = queueParam === 'website' || queueParam === 'patrol' ? queueParam : 'posts';
  const [tab, setTab] = useState('review');
  const [platform, setPlatform] = useState('all');
  const [query, setQuery] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [cleanupCount, setCleanupCount] = useState(0);
  const [items, setItems] = useState<ContentListItem[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [platformCounts, setPlatformCounts] = useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Content | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [regenError, setRegenError] = useState<string | null>(null);
  const [publishMessage, setPublishMessage] = useState<string | null>(null);
  const [apiPublishing, setApiPublishing] = useState(false);
  const [publishChannel, setPublishChannel] = useState<'go' | 'buffer'>('go');
  const [seoTopics, setSeoTopics] = useState<{ topic: string; angle: string; coverage?: string }[]>([]);
  const [seoGenerating, setSeoGenerating] = useState(false);
  const [seoError, setSeoError] = useState<string | null>(null);

  const { data, error, reload } = useAsyncData(
    () => slug && (queue === 'posts' || queue === 'website')
      ? api.contents(slug, { status: tab, platform: queue === 'website' ? 'seo' : platform, q: query })
      : Promise.resolve(null),
    [slug, tab, platform, queue, query],
  );

  useEffect(() => {
    if (!slug || (queue !== 'posts' && queue !== 'website')) return;
    void api.contentsArchivePreview(slug).then((res) => setCleanupCount(res.cleanupCount)).catch(() => setCleanupCount(0));
  }, [slug, queue, items.length]);

  useEffect(() => {
    if (!slug) return;
    void bufferApi.get(slug)
      .then((res) => setPublishChannel(res.settings.publishChannel === 'buffer' ? 'buffer' : 'go'))
      .catch(() => setPublishChannel('go'));
  }, [slug]);

  useEffect(() => {
    if (!data) return;
    if (data.counts) setCounts(data.counts);
    if (data.platformCounts) setPlatformCounts(data.platformCounts);
    const nextItems = queue === 'posts' ? data.contents.filter((c) => !isWebsiteArticle(c)) : data.contents;
    setItems(nextItems);
    setSelectedId((prev) => {
      if (prev && nextItems.some((c) => c.id === prev)) return prev;
      return nextItems[0]?.id ?? null;
    });
  }, [data, queue]);

  useEffect(() => {
    if (!selectedId) {
      setSelected(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api.contentDetail(selectedId).then((res) => {
      if (!cancelled) {
        setSelected(res.content);
        setDetailLoading(false);
      }
    }).catch((e) => {
      if (!cancelled) {
        setDetailLoading(false);
        setRegenError(e instanceof Error ? e.message : '載入內容失敗');
      }
    });
    return () => { cancelled = true; };
  }, [selectedId]);

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    api.seoTopics(slug).then((res) => {
      if (!cancelled) {
        const open = (res.recommended ?? res.topics ?? []).filter((t) => (t.coverage ?? 'open') === 'open').slice(0, 3);
        setSeoTopics(open);
      }
    }).catch(() => {
      if (!cancelled) setSeoTopics([]);
    });
    return () => { cancelled = true; };
  }, [slug]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if ((queue === 'posts' || queue === 'website') && error && !data && items.length === 0) return <ErrorState message={error} onRetry={reload} />;

  async function archiveIds(ids: string[]) {
    if (!slug || !ids.length) return;
    if (!window.confirm(`確定封存 ${ids.length} 篇？工作台會看不到，之後可在已封存還原。`)) return;
    await api.contentsArchive(slug, { action: 'archive', ids });
    setChecked([]);
    setSelectedId(null);
    setSelected(null);
    reload();
  }

  async function restoreIds(ids: string[]) {
    if (!slug || !ids.length) return;
    await api.contentsArchive(slug, { action: 'restore', ids });
    setChecked([]);
    setSelectedId(null);
    setSelected(null);
    reload();
  }

  async function cleanupOld() {
    if (!slug) return;
    const preview = await api.contentsArchivePreview(slug);
    if (!preview.cleanupCount) {
      window.alert('沒有超過 7 天或舊來源的待審稿。');
      return;
    }
    if (!window.confirm(`將封存 ${preview.cleanupCount} 篇超過 7 天或舊來源的待審稿。確定？`)) return;
    await api.contentsArchive(slug, { action: 'cleanup' });
    setChecked([]);
    setSelectedId(null);
    setSelected(null);
    reload();
  }

  async function review(action: 'approve' | 'modify' | 'return' | 'postpone' | 'reject' | 'unschedule') {
    if (!selected) return;
    if (action === 'unschedule' && !window.confirm('確定取消排程？文案會回到待審，不會自動發出。')) return;
    const version = latestVersion(selected);
    await api.reviewContent(selected.id, {
      action,
      contentVersionId: version?.id,
      comment: action === 'approve' ? '核准發布' : action === 'unschedule' ? '拉回工作台待審' : '',
    });
    reload();
    const res = await api.contentDetail(selected.id);
    setSelected(res.content);
  }

  async function copyBody() {
    if (!selected) return;
    const v = latestVersion(selected);
    const text = [
      v.body,
      v.hashtags.length ? v.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ') : '',
    ].filter(Boolean).join('\n\n');
    await navigator.clipboard.writeText(text);
    setPublishMessage('文案已複製,可貼到平台發布');
  }

  async function markPublished() {
    if (!selected) return;
    try {
      await api.manualPublishContent(selected.id);
      setPublishMessage('已標記為發布,發布紀錄已寫入發布管理');
      reload();
    } catch (e) {
      setPublishMessage(`標記失敗:${e instanceof Error ? e.message : '未知錯誤'}`);
    }
  }

  async function apiPublish() {
    if (!selected || apiPublishing) return;
    setApiPublishing(true);
    setPublishMessage(null);
    const label = isWebsiteArticle(selected) ? '官網' : (apiPublishLabel[selected.targetPlatform ?? ''] ?? selected.targetPlatform);
    try {
      const res = await api.apiPublishContent(selected.id);
      setPublishMessage(res.permalink ? `已發布到 ${label}:${res.permalink}` : `已發布到 ${label}`);
      reload();
    } catch (e) {
      setPublishMessage(`發布失敗:${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setApiPublishing(false);
    }
  }

  async function unpublishWebsite() {
    if (!selected || apiPublishing) return;
    if (!window.confirm('確定從官網下架？列表與 sitemap 會移除，該網址將 404。')) return;
    setApiPublishing(true);
    setPublishMessage(null);
    try {
      await api.unpublishWebsiteArticle(selected.id);
      setPublishMessage('已從官網下架');
      reload();
    } catch (e) {
      setPublishMessage(`下架失敗:${e instanceof Error ? e.message : '未知錯誤'}`);
    } finally {
      setApiPublishing(false);
    }
  }

  async function generateSeo(topic?: string) {
    if (!slug || seoGenerating) return;
    setSeoGenerating(true);
    setSeoError(null);
    try {
      const res = await api.generateSeoFromTopic(slug, topic ? { topic } : undefined);
      setPublishMessage(`已生成官網長文「${res.title}」,請審閱`);
      setPlatform('seo');
      setTab('review');
      setSelectedId(res.contentId);
      reload();
    } catch (e) {
      setSeoError(e instanceof Error ? e.message : 'SEO 長文生成失敗');
    } finally {
      setSeoGenerating(false);
    }
  }

  async function regenerate() {
    if (!selected || regenerating) return;
    if (selected.status === 'scheduled' && !window.confirm('重新生成會取消這則排程，新稿會回到待審。確定？')) return;
    const instruction = window.prompt('要給 AI 的修改方向?(可留空直接換角度重寫)') ?? undefined;
    setRegenerating(true);
    setRegenError(null);
    try {
      await api.regenerateContent(selected.id, instruction ? { instruction } : undefined);
      reload();
      const res = await api.contentDetail(selected.id);
      setSelected(res.content);
    } catch (e) {
      setRegenError(e instanceof Error ? e.message : '重新生成失敗');
    } finally {
      setRegenerating(false);
    }
  }

  return (
    <div>
      <PageHeader
        title={`${brand.name} 工作台`}
        subtitle="今天要處理的待辦：貼文待審、官網長文待審、Threads 回覆待審。時段、帳號與海巡規則在品牌設定。"
        actions={
          queue === 'posts' || queue === 'website' ? (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button variant="primary" disabled={seoGenerating} onClick={() => void generateSeo()}>
                {seoGenerating ? '⏳ 產生官網長文中...' : '產生官網長文'}
              </Button>
              <Link to={`/${brand.slug}/seo`} style={{ fontSize: 13, fontWeight: 700, color: 'var(--color-primary-dark)', textDecoration: 'none' }}>
                官網 SEO 報告 →
              </Link>
            </div>
          ) : undefined
        }
      />
      <HubShortcuts
        items={[
          { to: `/${brand.slug}/inspire`, label: '靈感' },
          { to: `/${brand.slug}/schedule`, label: '行程表' },
          { to: `/${brand.slug}/brand-settings`, label: '品牌設定' },
        ]}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
        {WORK_QUEUES.map((item) => (
          <Button
            key={item.id}
            variant={queue === item.id ? 'primary' : 'secondary'}
            onClick={() => setSearchParams(item.id === 'posts' ? {} : { queue: item.id })}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {queue === 'patrol' && <ThreadsDesk section="patrol" embedded />}
      {(queue === 'posts' || queue === 'website') && (
        <>
      {(seoGenerating || seoError) && (
        <Card style={{ marginBottom: 12, borderLeft: seoError ? '4px solid #B85454' : '4px solid var(--color-primary)' }}>
          <p style={{ fontSize: 13, color: seoError ? '#B85454' : 'var(--color-text)', margin: 0 }}>
            {seoGenerating ? '正在寫官網長文，大約需要半分鐘，請留在這頁。' : seoError}
          </p>
        </Card>
      )}

      <Card style={{ padding: 0, marginBottom: 16 }}>
        <div style={{ padding: '4px 16px 0' }}>
          <Tabs
            tabs={QUEUE_TABS.map((t) => ({
              ...t,
              label: `${t.label} ${t.id === 'review' ? (counts.pending_review ?? 0) + (counts.needs_revision ?? 0) : (counts[t.id] ?? 0)}`,
            }))}
            active={tab}
            onChange={(id) => { setTab(id); setSelectedId(null); setChecked([]); }}
          />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: '10px 16px 0', alignItems: 'center' }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜尋標題"
            style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, minWidth: 160 }}
          />
          {tab === 'review' && (
            <>
              <Button variant="secondary" disabled={!checked.length} onClick={() => void archiveIds(checked)}>封存所選</Button>
              <Button variant="ghost" onClick={() => void cleanupOld()}>清理舊稿{cleanupCount ? ` ${cleanupCount}` : ''}</Button>
            </>
          )}
          {tab === 'archived' && (
            <Button variant="secondary" disabled={!checked.length} onClick={() => void restoreIds(checked)}>還原所選</Button>
          )}
        </div>
        {queue === 'posts' && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '10px 16px 12px', borderTop: '1px solid var(--color-border)' }}>
          {PLATFORM_FILTERS.filter((p) => p.id !== 'seo').map((p) => {
            const count = platformCounts[p.id] ?? 0;
            const active = platform === p.id;
            return (
              <button
                key={p.id}
                onClick={() => { setPlatform(p.id); setSelectedId(null); }}
                style={{
                  border: active ? '1px solid var(--color-primary)' : '1px solid var(--color-border)',
                  background: active ? 'var(--color-primary-soft)' : 'var(--color-bg)',
                  color: active ? 'var(--color-primary-dark)' : 'var(--color-text-muted)',
                  fontWeight: active ? 700 : 500,
                  borderRadius: 999, padding: '4px 14px', fontSize: 12.5, cursor: 'pointer',
                }}
              >
                {p.label} {count}
              </button>
            );
          })}
        </div>
        )}
      </Card>

      <div className="grid-split">
        <div className="content-queue">
          {items.map((c) => {
            const created = c.createdAt ? new Date(c.createdAt) : null;
            const old = created ? Date.now() - created.getTime() > 3 * 24 * 60 * 60 * 1000 : false;
            return (
            <div
              key={c.id}
              style={{
                display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 8, alignItems: 'start',
                border: c.id === selectedId ? '2px solid var(--color-primary)' : '1px solid var(--color-border)',
                borderRadius: 10, padding: 10, background: 'var(--color-bg)',
              }}
            >
              <input
                type="checkbox"
                checked={checked.includes(c.id)}
                onChange={(e) => setChecked((prev) => e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id))}
              />
              <button
                onClick={() => setSelectedId(c.id)}
                style={{ textAlign: 'left', border: 'none', background: 'transparent', cursor: 'pointer', padding: 0 }}
              >
              <div style={{ fontSize: 13, fontWeight: 600 }}>{c.title}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                <Badge tone={platformTone[c.targetPlatform ?? ''] ?? 'default'}>
                  {isWebsiteArticle(c) ? '官網' : (platformLabel[c.targetPlatform ?? ''] ?? c.targetPlatform ?? 'SEO')}
                </Badge>
                {c.source && <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{c.source}</span>}
                {created && <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>{created.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>}
                {old && tab === 'review' && <span style={{ fontSize: 11, color: 'var(--color-danger)' }}>舊稿</span>}
              </div>
              </button>
            </div>
            );
          })}
          {items.length === 0 && !data && (
            <LoadingState label="載入列表…" />
          )}
          {items.length === 0 && data && (
            <div>
              <p style={{ fontSize: 13 }}>此分類目前沒有內容</p>
              {platform === 'seo' && seoTopics.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 8 }}>只產還沒寫過的搜尋題（最多 3 篇）:</p>
                  {seoTopics.map((t) => (
                    <button
                      key={t.topic}
                      disabled={seoGenerating}
                      onClick={() => void generateSeo(t.topic)}
                      style={{
                        display: 'block', width: '100%', textAlign: 'left', marginBottom: 6,
                        border: '1px solid var(--color-border)', borderRadius: 8, padding: 8,
                        background: 'var(--color-bg)', cursor: 'pointer', fontSize: 12.5,
                      }}
                    >
                      {t.topic}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <AnimatePresence mode="wait">
          {detailLoading && !selected ? (
            <Card><LoadingState label="載入這篇文案…" /></Card>
          ) : selected && latestVersion(selected) ? (
            <motion.div
              key={selected.id}
              initial={{ opacity: 0, x: 30 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -30 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
            >
              <Card>
                <div className="card-row" style={{ marginBottom: 14 }}>
                  <div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>{brand.name} · {selected.targetPlatform}</div>
                    <strong style={{ fontSize: 16 }}>{selected.title}</strong>
                    {selected.generationPromptMeta?.source && (
                      <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', margin: '6px 0 0' }}>
                        來源：{selected.generationPromptMeta.source}
                        {selected.generationPromptMeta.why ? ` · ${selected.generationPromptMeta.why}` : ''}
                      </p>
                    )}
                  </div>
                  <Badge tone={statusTone[selected.status]}>{statusLabel[selected.status]}</Badge>
                </div>

                {(latestVersion(selected).assets ?? []).filter((a) => a.assetType === 'image').map((a) => (
                  <img
                    key={a.id}
                    src={a.fileUrl}
                    alt="AI 生成配圖"
                    onError={(e) => { e.currentTarget.style.display = 'none'; }}
                    style={{ maxWidth: 320, width: '100%', borderRadius: 12, marginBottom: 14, border: '1px solid var(--color-border)' }}
                  />
                ))}
                {(latestVersion(selected).assets ?? []).filter((a) => a.assetType === 'video').map((a) => (
                  <video
                    key={a.id}
                    src={a.fileUrl}
                    controls
                    playsInline
                    style={{ maxWidth: 280, width: '100%', borderRadius: 12, marginBottom: 14, background: '#111' }}
                  />
                ))}

                <div
                  style={{
                    background: 'var(--color-bg-soft)', borderRadius: 12, padding: 18, marginBottom: 14,
                  }}
                >
                  {isWebsiteArticle(selected) && (
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
                      正文
                      <ZhCount n={websiteBodyLen(latestVersion(selected).body, slug)} min={800} max={1800} />
                    </div>
                  )}
                  <p style={{ fontSize: 14, color: 'var(--color-text)', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{latestVersion(selected).body}</p>
                  {selected.generationPromptMeta?.replyBody && (
                    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px dashed var(--color-border)' }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 6 }}>串文 2/2（發布後自動回覆）</div>
                      <p style={{ fontSize: 14, color: 'var(--color-text)', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
                        {selected.generationPromptMeta.replyBody}
                      </p>
                    </div>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                    {latestVersion(selected).hashtags.map((h) => <Badge key={h} tone="primary">{h}</Badge>)}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--color-secondary)', marginTop: 10, fontWeight: 700 }}>{latestVersion(selected).cta}</div>
                </div>

                {latestVersion(selected).seoMeta && (
                  <div style={{ marginBottom: 14, borderRadius: 12, border: '1px solid var(--color-border)', padding: 14 }}>
                    <strong style={{ fontSize: 13 }}>官網 SEO</strong>
                    <div style={{ fontSize: 12.5, marginTop: 8, lineHeight: 1.6 }}>
                      <div>
                        <strong>title:</strong> {latestVersion(selected).seoMeta?.seo_title || latestVersion(selected).seoMeta?.title}
                        <ZhCount n={zhLen(latestVersion(selected).seoMeta?.seo_title || latestVersion(selected).seoMeta?.title)} min={12} max={60} />
                      </div>
                      <div>
                        <strong>description:</strong> {latestVersion(selected).seoMeta?.description || latestVersion(selected).seoMeta?.seo_description}
                        <ZhCount n={zhLen(latestVersion(selected).seoMeta?.description || latestVersion(selected).seoMeta?.seo_description)} min={40} max={160} />
                      </div>
                      <div>
                        <strong>seo_description:</strong> {latestVersion(selected).seoMeta?.seo_description || latestVersion(selected).seoMeta?.description}
                        <ZhCount n={zhLen(latestVersion(selected).seoMeta?.seo_description || latestVersion(selected).seoMeta?.description)} min={70} max={160} />
                      </div>
                      <div><strong>slug:</strong> {latestVersion(selected).seoMeta?.slug}</div>
                      {latestVersion(selected).seoMeta?.primary_keyword ? (
                        <div><strong>主關鍵字:</strong> {latestVersion(selected).seoMeta?.primary_keyword}</div>
                      ) : null}
                      {(latestVersion(selected).seoMeta?.related_terms ?? latestVersion(selected).seoMeta?.keywords)?.length ? (
                        <div><strong>相關詞:</strong> {(latestVersion(selected).seoMeta?.related_terms ?? latestVersion(selected).seoMeta?.keywords)?.join('、')}</div>
                      ) : null}
                      {latestVersion(selected).seoMeta?.category ? (
                        <div><strong>分類:</strong> {latestVersion(selected).seoMeta?.category}{latestVersion(selected).seoMeta?.audience ? ` · ${latestVersion(selected).seoMeta?.audience}` : ''}</div>
                      ) : null}
                      {latestVersion(selected).seoMeta?.public_url ? (
                        <div>
                          <strong>已發佈連結:</strong>{' '}
                          <a href={latestVersion(selected).seoMeta?.public_url} target="_blank" rel="noreferrer">
                            {latestVersion(selected).seoMeta?.public_url}
                          </a>
                        </div>
                      ) : null}
                    </div>
                    {latestVersion(selected).seoMeta?.answer_box && (
                      <div style={{ marginTop: 10, background: 'var(--color-bg-soft)', borderRadius: 8, padding: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>
                          文首答案區
                          <ZhCount n={zhLen(latestVersion(selected).seoMeta?.answer_box)} min={80} max={150} />
                        </div>
                        <p style={{ fontSize: 13, lineHeight: 1.6, margin: 0 }}>{latestVersion(selected).seoMeta?.answer_box}</p>
                      </div>
                    )}
                    {!!latestVersion(selected).seoMeta?.faq?.length && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>FAQ</div>
                        {latestVersion(selected).seoMeta?.faq?.map((f, i) => (
                          <div key={i} style={{ fontSize: 12.5, marginBottom: 6 }}>
                            <strong>{f.question || f.q}</strong>
                            <div style={{ color: 'var(--color-text-muted)' }}>{f.answer || f.a}</div>
                          </div>
                        ))}
                      </div>
                    )}
                    {!!latestVersion(selected).seoMeta?.schema_recommendation?.length && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>建議 JSON-LD</div>
                        <p style={{ fontSize: 12.5 }}>{latestVersion(selected).seoMeta?.schema_recommendation?.join('、')}</p>
                      </div>
                    )}
                    {!!latestVersion(selected).seoMeta?.internal_links?.length && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>建議內部連結</div>
                        {latestVersion(selected).seoMeta?.internal_links?.map((link) => (
                          <div key={`${link.anchor}-${link.href}`} style={{ fontSize: 12.5 }}>
                            {link.anchor} → {link.href}
                          </div>
                        ))}
                      </div>
                    )}
                    {!!latestVersion(selected).seoMeta?.editorial_qa?.length && (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>發布前核對</div>
                        {latestVersion(selected).seoMeta?.editorial_qa?.map((item) => (
                          <div key={item} style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>▪ {item}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {selected.predictedEngagementScore != null && (
                  <div style={{ marginBottom: 14, borderRadius: 12, border: '1px solid var(--color-border)', padding: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                      <strong style={{ fontSize: 13 }}>AI 互動潛力評估</strong>
                      <Badge tone={Number(selected.predictedEngagementScore) >= 70 ? 'primary' : Number(selected.predictedEngagementScore) >= 40 ? 'accent' : 'danger'}>
                        {Number(selected.predictedEngagementScore).toFixed(0)} / 100
                      </Badge>
                    </div>
                    {selected.engagementAnalysis && (
                      <p style={{ fontSize: 12.5, color: 'var(--color-text-muted)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{selected.engagementAnalysis}</p>
                    )}
                  </div>
                )}

                {selected.reviews.length > 0 && (
                  <div style={{ marginBottom: 14, borderTop: '1px solid var(--color-border)', paddingTop: 12 }}>
                    <strong style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>審閱紀錄</strong>
                    {selected.reviews.map((r) => (
                      <div key={r.id} style={{ fontSize: 12.5, padding: '6px 0' }}>▪ {r.action} — {r.comment}</div>
                    ))}
                  </div>
                )}

                {(selected.status === 'approved' || selected.status === 'published') && (
                  <div style={{ marginBottom: 14, borderRadius: 12, background: 'var(--color-primary-soft)', padding: 14 }}>
                    <strong style={{ fontSize: 13 }}>發布</strong>
                    <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '4px 0 10px' }}>
                      {isWebsiteArticle(selected)
                        ? '批准後一鍵發到官網 /blog。摘要若差幾個字，發布時會用答案區補齊。更新再發一次同一篇，下架走下方按鈕。'
                        : publishChannel === 'buffer' && API_PUBLISH_PLATFORMS.includes(selected.targetPlatform ?? '')
                          ? '這個品牌目前由 Buffer 發文。請走待審與行程表，不要再用 Go 直接發到 Facebook、Instagram 或 Threads。'
                        : API_PUBLISH_PLATFORMS.includes(selected.targetPlatform ?? '')
                          ? `已連接 ${apiPublishLabel[selected.targetPlatform ?? '']} API 的品牌可一鍵發布;或複製文案手動貼文後標記已發布${selected.targetPlatform === 'instagram' ? '(IG 圖文需 JPEG,短影音走 Reels)' : ''}`
                          : `複製文案與下載配圖後貼到 ${selected.targetPlatform},再回來標記已發布`}
                    </p>
                    {isWebsiteArticle(selected) && !brand.hasIngestKey && (
                      <p style={{ fontSize: 12, color: 'var(--color-danger)', margin: '0 0 10px' }}>
                        尚未填入官網 ingest 金鑰，發布會失敗。請到{' '}
                        <Link to={`/${slug}/intelligence`}>品牌智慧</Link>
                        {' '}貼上對方提供的 X-Go-Marketing-Key 後再發。
                      </p>
                    )}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {(isWebsiteArticle(selected) || (publishChannel !== 'buffer' && API_PUBLISH_PLATFORMS.includes(selected.targetPlatform ?? ''))) && selected.status === 'approved' && (
                        <Button variant="primary" style={{ fontSize: 12, padding: '5px 12px' }} disabled={apiPublishing} onClick={() => void apiPublish()}>
                          {apiPublishing ? '⏳ 發布中...' : `🚀 發布到 ${isWebsiteArticle(selected) ? '官網' : apiPublishLabel[selected.targetPlatform ?? '']}`}
                        </Button>
                      )}
                      {isWebsiteArticle(selected) && selected.status === 'published' && (
                        <>
                          <Button variant="primary" style={{ fontSize: 12, padding: '5px 12px' }} disabled={apiPublishing} onClick={() => void apiPublish()}>
                            {apiPublishing ? '⏳ 發布中...' : '更新官網'}
                          </Button>
                          <Button variant="secondary" style={{ fontSize: 12, padding: '5px 12px' }} disabled={apiPublishing} onClick={() => void unpublishWebsite()}>
                            {apiPublishing ? '⏳ 處理中...' : '從官網下架'}
                          </Button>
                        </>
                      )}
                      <Button variant="secondary" style={{ fontSize: 12, padding: '5px 12px' }} onClick={() => void copyBody()}>📋 複製文案</Button>
                      {(latestVersion(selected).assets ?? []).filter((a) => a.assetType === 'image').map((a) => (
                        <a key={a.id} href={a.fileUrl} download target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                          <Button variant="secondary" style={{ fontSize: 12, padding: '5px 12px' }}>🖼 下載配圖</Button>
                        </a>
                      ))}
                      {(latestVersion(selected).assets ?? []).filter((a) => a.assetType === 'video').map((a) => (
                        <a key={a.id} href={a.fileUrl} download target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                          <Button variant="secondary" style={{ fontSize: 12, padding: '5px 12px' }}>下載短影音</Button>
                        </a>
                      ))}
                      {selected.status === 'approved' && (
                        <Button
                          variant={API_PUBLISH_PLATFORMS.includes(selected.targetPlatform ?? '') ? 'ghost' : 'primary'}
                          style={{ fontSize: 12, padding: '5px 12px' }}
                          onClick={() => void markPublished()}
                        >
                          ✓ 標記已發布
                        </Button>
                      )}
                    </div>
                    {publishMessage && <p style={{ fontSize: 12, marginTop: 8 }}>{publishMessage}</p>}
                  </div>
                )}

                {(regenError || seoError) && (
                  <p style={{ fontSize: 12.5, color: '#B85454', marginBottom: 10 }}>{regenError ?? seoError}</p>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--color-border)', paddingTop: 14 }}>
                  {selected.status === 'scheduled' ? (
                    <>
                      <Button variant="ghost" onClick={() => void review('unschedule')}>↩ 拉回待審</Button>
                      <Button variant="secondary" disabled={regenerating} onClick={() => void regenerate()}>
                        {regenerating ? '⏳ AI 生成中...' : '🔄 重新生成'}
                      </Button>
                      <Button variant="danger" onClick={() => void review('reject')}>✗ 否決</Button>
                      <Link to={`/${brand.slug}/schedule`} style={{ fontSize: 13, fontWeight: 700, alignSelf: 'center' }}>
                        去行程表改時間／文案 →
                      </Link>
                    </>
                  ) : (
                    <>
                      <Button variant="primary" onClick={() => void review('approve')}>✓ 批准</Button>
                      <Button variant="ghost" onClick={() => void review('modify')}>✎ 修改</Button>
                      <Button variant="secondary" onClick={() => void review('return')}>↩ 退回</Button>
                      <Button variant="secondary" disabled={regenerating} onClick={() => void regenerate()}>
                        {regenerating ? '⏳ AI 生成中...' : '🔄 重新生成'}
                      </Button>
                      <Button variant="ghost" onClick={() => void review('postpone')}>⏰ 延期</Button>
                      <Button variant="danger" onClick={() => void review('reject')}>✗ 否決</Button>
                      {selected.status === 'archived' ? (
                        <Button variant="secondary" onClick={() => void restoreIds([selected.id])}>還原</Button>
                      ) : selected.status !== 'published' ? (
                        <Button variant="danger" onClick={() => void archiveIds([selected.id])}>刪除</Button>
                      ) : null}
                    </>
                  )}
                </div>
              </Card>
            </motion.div>
          ) : (
            <Card>
              <p>此分類目前沒有內容可審閱</p>
              {platform === 'seo' && (
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 8 }}>
                  可按上方「產生官網長文」,依搜尋詞寫一篇給 Google / AI 收錄的長文。批准後再發到官網 /blog。
                </p>
              )}
            </Card>
          )}
        </AnimatePresence>
      </div>
        </>
      )}
    </div>
  );
}
