import { useEffect, useMemo, useState } from 'react';
import { useParams, Navigate, Link } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ThreadsPostingRulesCard } from '@/pages/brand/ThreadsPostingRulesCard';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { PostingSlot, PostingSlotKind } from '@/types';

const PLATFORMS: Array<{ id: 'facebook' | 'instagram' | 'threads'; label: string }> = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'threads', label: 'Threads' },
];

const SOURCE_OPTIONS: Array<{ value: PostingSlotKind; label: string; hint: string }> = [
  { value: 'source_news', label: '時事', hint: '用最近相關新聞來寫。接不上就不要硬寫。' },
  { value: 'source_knowledge', label: '知識問答', hint: '回答客人常問的問題。一篇只講一件事。' },
  { value: 'source_case', label: '實戰案例', hint: '用真實做過的事來寫。沒有案例就先不產稿。' },
  { value: 'source_scene', label: '品牌現場', hint: '用照片或現場畫面來寫。沒有畫面就改選知識問答。' },
];

function sourceGuide(slug: string): Array<{ title: string; body: string }> {
  if (slug === 'taskgo') {
    return [
      { title: '時事', body: '例如法規、天氣或產業新聞，接到派工、現場回報、請款。' },
      { title: '知識問答', body: '例如「打卡為什麼要留現場照片」。' },
      { title: '實戰案例', body: '例如某工程行怎麼把 LINE 派工改成系統排班。沒案例就先不產。' },
      { title: '品牌現場', body: '用工地、師傅、系統畫面來寫一篇。' },
    ];
  }
  if (slug === 'washgo') {
    return [
      { title: '時事', body: '例如換季、下雨、連假，接到送洗和衣物照顧。' },
      { title: '知識問答', body: '例如「羽絨衣可以送洗嗎」。' },
      { title: '實戰案例', body: '例如一件衣服從收件到送回的過程。沒案例就先不產。' },
      { title: '品牌現場', body: '用門市、衣物、作業照片來寫一篇。' },
    ];
  }
  return [
    { title: '時事', body: '例如租屋新制、租金補貼，接到房東房客真正會遇到的事。' },
    { title: '知識問答', body: '例如「押金什麼時候可以扣」。' },
    { title: '實戰案例', body: '例如一次報修怎麼留下紀錄。沒案例就先不產。' },
    { title: '品牌現場', body: '用房屋、點交、修繕照片來寫一篇。' },
  ];
}

const SOURCE_VALUES = new Set(SOURCE_OPTIONS.map((o) => o.value));

type DraftSlot = {
  key: string;
  platform: 'facebook' | 'instagram' | 'threads';
  hourTw: number;
  slotKind: PostingSlotKind;
  mediaKind: 'text' | 'image' | 'video';
  enabled: boolean;
};

function toDraft(slots: PostingSlot[]): DraftSlot[] {
  return slots.map((s) => ({
    key: s.id,
    platform: s.platform,
    hourTw: s.hourTw,
    slotKind: SOURCE_VALUES.has(s.slotKind) ? s.slotKind : 'source_news',
    mediaKind: s.mediaKind === 'text' || s.mediaKind === 'video' ? s.mediaKind : (s.platform === 'threads' ? 'text' : 'image'),
    enabled: SOURCE_VALUES.has(s.slotKind) ? s.enabled : false,
  }));
}

export function PostingTimes() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const query = useAsyncData(() => slug ? api.postingSlots(slug) : Promise.reject(new Error('no slug')), [slug]);
  const [draft, setDraft] = useState<DraftSlot[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (query.data?.slots) setDraft(toDraft(query.data.slots));
  }, [query.data]);

  const grouped = useMemo(() => {
    return PLATFORMS.map((p) => ({
      ...p,
      slots: draft.filter((s) => s.platform === p.id).sort((a, b) => a.hourTw - b.hourTw),
    }));
  }, [draft]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (query.loading) return <LoadingState />;
  if (query.error || !query.data) return <ErrorState message={query.error ?? '載入失敗'} onRetry={query.reload} />;

  function addSlot(platform: 'facebook' | 'instagram' | 'threads') {
    const used = new Set(draft.filter((s) => s.platform === platform).map((s) => s.hourTw));
    let hour = platform === 'threads' ? 12 : 19;
    while (used.has(hour) && hour < 23) hour += 1;
    if (used.has(hour)) hour = [...Array(24).keys()].find((h) => !used.has(h)) ?? 19;
    setDraft((prev) => [
      ...prev,
      {
        key: `${platform}-${hour}-${Date.now()}`,
        platform,
        hourTw: hour,
        slotKind: 'source_knowledge',
        mediaKind: platform === 'threads' ? 'text' : 'image',
        enabled: true,
      },
    ]);
  }

  async function save() {
    if (!slug) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.savePostingSlots(slug, draft.map((s) => ({
        platform: s.platform,
        hourTw: s.hourTw,
        slotKind: s.slotKind,
        mediaKind: s.mediaKind,
        enabled: s.enabled,
      })));
      setDraft(toDraft(res.slots));
      setMessage('已儲存發文時段。沒有來源或未啟用的時段不會產稿。');
      query.reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '儲存失敗');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader
        title={`${brand.name} 發文時段`}
        subtitle="每一檔只要決定兩件事：幾點發，以及這篇要寫什麼。不確定就先選「知識問答」。"
        actions={
          <div style={{ display: 'flex', gap: 8 }}>
            <Link to={`/${brand.slug}/schedule`} style={{ textDecoration: 'none' }}>
              <Button variant="ghost">看行程表</Button>
            </Link>
            <Button variant="primary" disabled={saving} onClick={save}>
              {saving ? '儲存中…' : '儲存時段'}
            </Button>
          </div>
        }
      />

      {message && (
        <Card style={{ marginBottom: 16, borderLeft: '4px solid var(--color-primary)' }}>
          <p style={{ fontSize: 13 }}>{message}</p>
        </Card>
      )}

      <Card style={{ marginBottom: 16 }}>
        <strong style={{ fontSize: 14 }}>這一檔要寫什麼？</strong>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '6px 0 10px', lineHeight: 1.7 }}>
          不用想流量或主題名稱。選一種寫法即可。建議一天不要四種都開，先各挑一種輪流用。
        </p>
        <div style={{ display: 'grid', gap: 8 }}>
          {sourceGuide(brand.slug).map((item) => (
            <p key={item.title} style={{ fontSize: 13, margin: 0, lineHeight: 1.6 }}>
              <strong>{item.title}：</strong>{item.body}
            </p>
          ))}
        </div>
      </Card>

      <div className="grid-3" style={{ gap: 16 }}>
        {grouped.map((group) => (
          <Card key={group.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong>{group.label}</strong>
              <Button variant="ghost" onClick={() => addSlot(group.id)}>＋ 時段</Button>
            </div>
            {group.slots.length === 0 && (
              <p style={{ fontSize: 13 }}>尚未設定，這個平台不會自動產稿。</p>
            )}
            <div style={{ display: 'grid', gap: 10 }}>
              {group.slots.map((slot) => {
                const selected = SOURCE_OPTIONS.find((o) => o.value === slot.slotKind);
                return (
                <div
                  key={slot.key}
                  style={{
                    display: 'grid',
                    gap: 4,
                    minWidth: 0,
                  }}
                >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '72px minmax(0, 1fr) 88px auto auto',
                    gap: 8,
                    alignItems: 'center',
                    minWidth: 0,
                  }}
                >
                  <select
                    value={slot.hourTw}
                    onChange={(e) => setDraft((prev) => prev.map((s) => s.key === slot.key ? { ...s, hourTw: Number(e.target.value) } : s))}
                    style={{ padding: '7px 6px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                  >
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                    ))}
                  </select>
                  <select
                    value={slot.slotKind}
                    onChange={(e) => setDraft((prev) => prev.map((s) => s.key === slot.key ? { ...s, slotKind: e.target.value as PostingSlotKind } : s))}
                    style={{ padding: '7px 8px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, width: '100%', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
                  >
                    {SOURCE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                  <select
                    value={slot.mediaKind}
                    onChange={(e) => setDraft((prev) => prev.map((s) => s.key === slot.key ? { ...s, mediaKind: e.target.value as DraftSlot['mediaKind'] } : s))}
                    style={{ padding: '7px 6px', borderRadius: 8, border: '1px solid var(--color-border)', fontSize: 13, width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                  >
                    <option value="text">純文字</option>
                    <option value="image">需要圖</option>
                    <option value="video">需要影片</option>
                  </select>
                  <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                    <input
                      type="checkbox"
                      checked={slot.enabled}
                      onChange={(e) => setDraft((prev) => prev.map((s) => s.key === slot.key ? { ...s, enabled: e.target.checked } : s))}
                    />
                    啟用
                  </label>
                  <button
                    type="button"
                    onClick={() => setDraft((prev) => prev.filter((s) => s.key !== slot.key))}
                    style={{ border: 'none', background: 'transparent', color: 'var(--color-danger)', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}
                  >
                    刪除
                  </button>
                </div>
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: 0, lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {selected?.hint}
                </p>
                </div>
                );
              })}
            </div>
          </Card>
        ))}
      </div>

      {brand.slug !== 'homigo' && (
        <div style={{ marginTop: 16 }}>
          <ThreadsPostingRulesCard key={brand.slug} slug={brand.slug} />
        </div>
      )}
    </div>
  );
}
