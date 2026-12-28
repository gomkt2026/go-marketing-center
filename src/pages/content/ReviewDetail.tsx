import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { LoadingState } from '@/hooks/useAsyncData';
import { api, pendingApi, type PublishOptions } from '@/lib/api';
import { CHANNEL_LABEL } from '@/lib/connection';
import { formatTaipei, fromTaipeiInput, toTaipeiInput } from '@/lib/time';
import type { Content } from '@/types';
import { SeoMetaPanel } from '@/pages/content/SeoMetaPanel';
import { NoticeLine } from '@/pages/content/NoticeLine';
import { PLATFORM_LABEL, type ReviewItem } from '@/pages/content/review-items';

type Social = keyof PublishOptions['platforms'];

const REVIEW_ACTION: Record<string, string> = {
  approve: '核准', modify: '請修改', return: '退回', regenerate: 'AI 重寫', postpone: '延期', reject: '不採用',
};

interface Preview {
  body: string;
  reply?: string;
  hashtags: string[];
  media: Array<{ url: string; video: boolean }>;
  versionId?: string;
  content?: Content;
}

function previewOf(content: Content): Preview {
  const version = content.versions[content.versions.length - 1];
  return {
    body: version?.body ?? '',
    reply: content.generationPromptMeta?.replyBody || undefined,
    hashtags: version?.hashtags ?? [],
    media: (version?.assets ?? []).flatMap((a) => (
      a.fileUrl && (a.assetType === 'image' || a.assetType === 'video') ? [{ url: a.fileUrl, video: a.assetType === 'video' }] : []
    )),
    versionId: version?.id,
    content,
  };
}

export function ReviewDetail({ slug, item, publish, canReview, hasIngestKey, refreshing, onBack, onDone }: {
  slug: string;
  item: ReviewItem;
  publish: PublishOptions | null;
  canReview: boolean;
  hasIngestKey: boolean;
  refreshing: boolean;
  onBack: () => void;
  onDone: (message: string, stay?: boolean) => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(item.pending ? {
    body: item.pending.body,
    hashtags: item.pending.hashtags ?? [],
    media: (item.pending.media ?? []).map((m) => ({ url: m.url, video: m.kind === 'video' })),
  } : null);
  const [mode, setMode] = useState<'idle' | 'revise' | 'reject'>('idle');
  const [comment, setComment] = useState('');
  const [when, setWhen] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadContent = () => api.contentDetail(item.id).then((res) => setPreview(previewOf(res.content)));

  useEffect(() => {
    if (item.pending) return;
    let gone = false;
    api.contentDetail(item.id)
      .then((res) => { if (!gone) setPreview(previewOf(res.content)); })
      .catch((e) => { if (!gone) setMessage(e instanceof Error ? e.message : '載入內容失敗'); });
    return () => { gone = true; };
  }, [item.id]);

  // 產稿時預定的時間還沒過就沿用，過了就帶入下一個沒排文的時段
  useEffect(() => {
    const planned = item.plannedAt && Date.parse(item.plannedAt) > Date.now() + 10 * 60_000 ? item.plannedAt : null;
    const suggested = publish?.platforms[item.platforms[0] as Social]?.suggestedAt;
    const value = planned ?? suggested;
    if (value) setWhen((prev) => prev || toTaipeiInput(value));
  }, [item.id, publish]);

  const variants = (item.pending?.payload?.variants ?? []).filter((v) => item.platforms.includes(v.platform) && v.body !== item.pending?.body);
  // Facebook 一篇不能同時放圖片和影片，後端會只送圖片
  const facebookImagesOnly = item.platforms.includes('facebook') && Boolean(preview?.media.some((m) => m.video) && preview.media.some((m) => !m.video));
  const dryRun = Boolean(item.pending?.payload?.dryRun);
  const reasons = item.platforms.flatMap((p) => publish?.platforms[p as Social]?.reason ?? []);
  const needMedia = item.platforms.includes('instagram') && preview !== null && !preview.media.length;
  const canSchedule = !item.website && publish !== null && !reasons.length && !needMedia;
  const at = fromTaipeiInput(when);
  const late = at !== null && Date.parse(at) < Date.now();
  const reviewing = item.status === 'pending_review' || item.status === 'needs_revision';
  const waitingSchedule = item.status === 'approved' && !item.website;

  async function run(label: string, fn: () => Promise<string>, stay = false) {
    setBusy(label);
    setMessage(null);
    try {
      const text = await fn();
      setMode('idle');
      setComment('');
      onDone(text, stay);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '操作失敗，請再試一次');
    } finally {
      setBusy(null);
    }
  }

  const approve = () => run('approve', async () => {
    if (item.pending) {
      const res = await pendingApi.decide(slug, item.id, 'approve', { ...(at && !item.website && !dryRun ? { scheduledAt: at } : {}), revision: item.pending?.revision });
      if (dryRun) return '測試稿已核准，不會對外發文';
      return res.sendLabel ?? (item.website ? '已發送' : '已核准，發送中');
    }
    const res = await api.reviewContent(item.id, {
      action: 'approve', contentVersionId: preview?.versionId, comment: '核准發布',
      ...(canSchedule && at ? { scheduledAt: at } : {}),
    });
    return res.sendLabel ?? (res.scheduledAt ? '已核准，等待排程' : item.website ? '已核准' : '已核准，發送中');
  });

  const revise = () => run('revise', async () => {
    const text = comment.trim();
    if (item.pending) {
      await pendingApi.decide(slug, item.id, 'revise', { comment: text, revision: item.pending?.revision });
      return item.pending.source === 'existing' ? '已退回。改好再按送待審，會在這份清單等你' : item.pending.source === 'go' ? '已退回，Go 會照意見重做，完成後再送來' : '已退回修改，改好會再送來待審';
    }
    await api.reviewContent(item.id, { action: 'modify', contentVersionId: preview?.versionId, comment: text });
    await api.regenerateContent(item.id, { instruction: text });
    await loadContent();
    return 'AI 已照意見修改，請再看一次';
  }, !item.pending);

  const reject = () => run('reject', async () => {
    if (item.pending) await pendingApi.decide(slug, item.id, 'reject', { revision: item.pending.revision });
    else await api.reviewContent(item.id, { action: 'reject', contentVersionId: preview?.versionId, comment: comment.trim() });
    return '已標記不採用';
  });

  const website = (action: 'publish' | 'unpublish') => run(action, async () => {
    if (action === 'unpublish') {
      await api.unpublishWebsiteArticle(item.id);
      return '已從官網下架';
    }
    const res = await api.apiPublishContent(item.id);
    return res.permalink ? `已發布到官網：${res.permalink}` : '已發布到官網';
  }, true);

  const copy = async () => {
    if (!preview) return;
    const tags = preview.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ');
    await navigator.clipboard.writeText([preview.body, tags].filter(Boolean).join('\n\n'));
    setMessage('已複製文案');
  };

  const seoMeta = preview?.content?.versions[preview.content.versions.length - 1]?.seoMeta;
  const score = preview?.content?.predictedEngagementScore;
  const locked = busy !== null || refreshing;

  return (
    <Card style={{ display: 'grid', gap: 16 }}>
      <div>
        <button type="button" className="review-back" onClick={onBack}>回清單</button>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          {item.website ? <Badge>官網文章</Badge> : item.platforms.map((p) => <Badge key={p}>{PLATFORM_LABEL[p] ?? p}</Badge>)}
          {item.status === 'needs_revision' && <Badge tone="accent">待修改</Badge>}
          {item.status === 'published' && <Badge tone="success">已發布</Badge>}
          {!dryRun && <Badge tone="primary">{item.source}</Badge>}
          {dryRun && <Badge tone="accent">測試稿</Badge>}
        </div>
        <h2 style={{ fontSize: 18, lineHeight: 1.5, overflowWrap: 'anywhere' }}>{item.title}</h2>
        {item.pending?.expiresAt && <p style={{ fontSize: 13 }}>{formatTaipei(item.pending.expiresAt)} 前沒審，這篇會自動失效。</p>}
        {item.pending?.payload?.lastComment && <p style={{ fontSize: 13 }}>上次退回的意見：{item.pending.payload.lastComment}</p>}
        <NoticeLine slug={slug} notice={item.notice} canReview={canReview} />
      </div>

      {!preview ? (message ? null : <LoadingState label="載入內容…" />) : (
        <>
          {preview.media.length > 0 && (
            <div className="review-media" data-multi={preview.media.length > 1 || undefined}>
              {preview.media.map((m, i) => (
                <figure key={`${i}-${m.url}`}>
                  {m.video
                    ? <video src={m.url} controls playsInline preload="metadata" />
                    : <img src={m.url} alt={preview.media.length > 1 ? `第 ${i + 1} 個，圖片` : '這篇的配圖'} loading="lazy" />}
                  {preview.media.length > 1 && <figcaption>{i + 1}</figcaption>}
                </figure>
              ))}
            </div>
          )}
          {facebookImagesOnly && <p className="notice-warn">Facebook 一篇不能同時放圖片和影片，所以 Facebook 只會放圖片。其他平台會照順序全部放。</p>}
          <div className="review-body">
            <p>{preview.body}</p>
            {preview.reply && <p className="review-reply"><small>第二則串文</small>{preview.reply}</p>}
            {preview.hashtags.length > 0 && <p style={{ color: 'var(--color-primary)' }}>{preview.hashtags.map((h) => `#${h.replace(/^#/, '')}`).join(' ')}</p>}
          </div>
          {variants.map((v) => (
            <div key={v.platform} className="review-body">
              <p><strong>{PLATFORM_LABEL[v.platform]} 用這一版</strong></p>
              <p>{v.body}</p>
            </div>
          ))}
        </>
      )}

      {message && <p role="alert" style={{ fontSize: 14, color: message === '已複製文案' ? 'var(--color-text)' : 'var(--color-danger-text)' }}>{message}</p>}

      {canReview && preview && (reviewing || waitingSchedule) && (
        <div className="review-decide">
          {mode === 'idle' && (
            <>
              {!item.website && !dryRun && (canSchedule ? (
                <label className="field">
                  預計發布時間
                  <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
                  <small>
                    {late ? '這個時間已經過了，請改晚一點。'
                      : `核准後用「${CHANNEL_LABEL[publish!.channel]}」發到 ${item.platforms.map((p) => {
                        const account = publish!.platforms[p as Social]?.account;
                        return `${PLATFORM_LABEL[p]}${account ? `（${account}）` : ''}`;
                      }).join('、')}`}
                  </small>
                </label>
              ) : (
                <div className="notice-warn">
                  <strong>{needMedia && !reasons.length ? '這篇 Instagram 貼文沒有圖片' : '現在還不能排程'}</strong>
                  <p>
                    {reasons.length ? `${reasons.join('、')}。` : item.pending ? '按「請修改」，請送稿的 AI 補圖再送一次。' : '按「請修改」，寫「補一張圖」，AI 就會配圖。'}
                    {reasons.length > 0 && <> <Link to={`/${slug}/brand-settings`}>去社群發文設定</Link></>}
                  </p>
                </div>
              ))}
              {item.website && <p style={{ fontSize: 13 }}>{item.pending ? '核准後會直接發布到官網。' : '核准後，到「已核准」按發布才會上官網。'}</p>}
              {dryRun && <p style={{ fontSize: 13 }}>這是測試稿，核准也不會對外發文。</p>}
              <div className="review-buttons">
                <Button
                  disabled={locked || (canSchedule && !dryRun && (!at || late)) || (Boolean(item.pending) && !item.website && !dryRun && !canSchedule) || (waitingSchedule && !canSchedule)}
                  onClick={() => void approve()}
                >
                  {busy === 'approve' ? '處理中…' : waitingSchedule ? '排程發布' : canSchedule || item.website || dryRun ? '核准' : '核准，先不排程'}
                </Button>
                {reviewing && <Button variant="secondary" disabled={locked} onClick={() => setMode('revise')}>請修改</Button>}
                <Button variant="ghost" disabled={locked} onClick={() => setMode('reject')}>不採用</Button>
              </div>
            </>
          )}
          {mode === 'revise' && (
            <>
              <label className="field">
                要怎麼改
                <textarea autoFocus rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
                <small>{item.pending ? (item.pending.source === 'go' ? 'Go 會照意見重做，完成後再送來。' : item.pending.source === 'existing' ? '會留在待審清單，由上傳的人修改後重新送審。' : `會通知${item.pending.assigneeName ? `「${item.pending.assigneeName}」` : '送稿的 AI '}修改，改好再送來。`) : item.website ? 'AI 會照意見重寫整篇，留在待審。' : 'AI 會照意見修改，留在待審。圖片會沿用，要換圖請寫「換圖」。'}</small>
              </label>
              <div className="review-buttons">
                <Button disabled={locked || !comment.trim()} onClick={() => void revise()}>{busy === 'revise' ? '修改中，請稍候…' : '送出'}</Button>
                <Button variant="ghost" disabled={locked} onClick={() => setMode('idle')}>取消</Button>
              </div>
            </>
          )}
          {mode === 'reject' && (
            <>
              <p style={{ fontSize: 14 }}>這篇不採用，會從待審移除，也不會發文。</p>
              <div className="review-buttons">
                <Button variant="danger" disabled={locked} onClick={() => void reject()}>{busy === 'reject' ? '處理中…' : '確定不採用'}</Button>
                <Button variant="ghost" disabled={locked} onClick={() => setMode('idle')}>取消</Button>
              </div>
            </>
          )}
        </div>
      )}

      {canReview && item.website && !item.pending && (item.status === 'approved' || item.status === 'published') && (
        <div className="review-decide">
          {!hasIngestKey && (
            <p style={{ fontSize: 13 }}>還沒設定官網金鑰，發布會失敗。<Link to={`/${slug}/intelligence`}>去品牌智慧設定</Link></p>
          )}
          <div className="review-buttons">
            <Button disabled={locked} onClick={() => void website('publish')}>
              {busy === 'publish' ? '發布中…' : item.status === 'published' ? '更新官網' : '發布到官網'}
            </Button>
            {item.status === 'published' && (
              <Button variant="ghost" disabled={locked} onClick={() => { if (window.confirm('要從官網下架嗎？文章網址會變成找不到頁面。')) void website('unpublish'); }}>
                從官網下架
              </Button>
            )}
          </div>
        </div>
      )}

      {preview && (
        <details className="fold">
          <summary>更多<span>複製文案、下載圖片{seoMeta && item.website ? '、SEO 資料' : ''}{preview.content ? '、審核紀錄' : ''}</span></summary>
          <div className="fold-body">
            <div className="review-buttons">
              <Button variant="secondary" onClick={() => void copy()}>複製文案</Button>
              {preview.media.map((m, i) => (
                <a key={`${i}-${m.url}`} href={m.url} download target="_blank" rel="noreferrer" style={{ fontSize: 14, alignSelf: 'center' }}>下載{m.video ? '影片' : '圖片'}{preview.media.length > 1 ? ` ${i + 1}` : ''}</a>
              ))}
              {canReview && waitingSchedule && (
                <Button variant="ghost" disabled={locked} onClick={() => void run('manual', async () => { await api.manualPublishContent(item.id); return '已標記為發布'; })}>
                  我已手動貼文，標記已發布
                </Button>
              )}
            </div>
            {seoMeta && item.website && <SeoMetaPanel meta={seoMeta} />}
            {score != null && (
              <section>
                <h3 style={{ fontSize: 14 }}>AI 預估互動 {Number(score).toFixed(0)} / 100</h3>
                {preview.content?.engagementAnalysis && <p style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{preview.content.engagementAnalysis}</p>}
              </section>
            )}
            {(preview.content?.reviews.length ?? 0) > 0 && (
              <section>
                <h3 style={{ fontSize: 14 }}>審核紀錄</h3>
                {preview.content!.reviews.map((r) => (
                  <p key={r.id} style={{ fontSize: 13 }}>{formatTaipei(r.reviewedAt)} {REVIEW_ACTION[r.action] ?? r.action}{r.comment ? `：${r.comment}` : ''}</p>
                ))}
              </section>
            )}
          </div>
        </details>
      )}
    </Card>
  );
}
