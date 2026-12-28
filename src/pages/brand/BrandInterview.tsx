import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { NextSteps } from '@/components/brand/NextSteps';
import {
  ApiError,
  api,
  interviewApi,
  type BrandInterview,
  type BrandProfile,
  type InterviewField,
  type InterviewMode,
} from '@/lib/api';

const inputStyle: CSSProperties = {
  width: '100%',
  padding: '10px 12px',
  border: '1px solid var(--color-border)',
  borderRadius: 8,
  fontSize: 14,
  fontFamily: 'inherit',
  resize: 'vertical',
};

function hasValue(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'string') return value.trim().length > 0;
  return value != null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('讀取檔案失敗'));
    reader.readAsDataURL(file);
  });
}

function fieldValue(profile: BrandProfile, key: keyof BrandProfile): string {
  const value = profile[key];
  if (!hasValue(value)) return '';
  if (key === 'services') return (profile.services ?? []).map((s) => `${s.name}${s.price ? `（${s.price}）` : ''}`).join('、');
  if (key === 'audiences') {
    return (profile.audiences ?? []).map((a) => `${a.name}${a.painPoints?.length ? `：${a.painPoints.join('、')}` : ''}`).join('；');
  }
  if (key === 'contentPillars') return (profile.contentPillars ?? []).map((p) => `${p.title}${p.weight ? ` ${p.weight}%` : ''}`).join('、');
  if (Array.isArray(value)) return value.join('、');
  return String(value);
}

/** 右側品牌卡：即時顯示問到哪些欄位，補資料模式會標出和現有資料不同的地方。 */
function BrandCard({
  profile,
  fields,
  existing,
  showDiff,
}: {
  profile: BrandProfile;
  fields: InterviewField[];
  existing: BrandProfile;
  showDiff: boolean;
}) {
  const colors = profile.colors ?? [];
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {profile.logoUrl ? (
          <img src={profile.logoUrl} alt="Logo" style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 10, border: '1px solid var(--color-border)', background: '#fff' }} />
        ) : (
          <div style={{ width: 56, height: 56, borderRadius: 10, background: colors[0] ?? 'var(--color-primary-soft)' }} />
        )}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 16 }}>{profile.name || '品牌名稱'}</div>
          <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>{profile.tagline || '一句話介紹還沒問到'}</div>
        </div>
      </div>
      {colors.length > 0 && (
        <div style={{ display: 'flex', gap: 6 }}>
          {colors.map((c) => (
            <span key={c} title={c} style={{ width: 28, height: 28, borderRadius: 6, background: c, border: '1px solid var(--color-border)' }} />
          ))}
        </div>
      )}
      <div style={{ display: 'grid', gap: 6 }}>
        {fields.filter((f) => f.key !== 'name' && f.key !== 'tagline' && f.key !== 'logoUrl' && f.key !== 'colors').map((f) => {
          const value = fieldValue(profile, f.key);
          const before = fieldValue(existing, f.key);
          const changed = showDiff && value && value !== before;
          return (
            <div key={f.key} style={{ fontSize: 13, lineHeight: 1.6 }}>
              <span style={{ fontWeight: 700 }}>{f.label}</span>
              {f.required && !value && <span style={{ color: 'var(--color-accent)', marginLeft: 6 }}>必要</span>}
              {changed && <span style={{ color: 'var(--color-primary-dark)', marginLeft: 6 }}>{before ? '已更新' : '新增'}</span>}
              <div style={{ color: value ? 'var(--color-text)' : 'var(--color-text-muted)' }}>{value || '—'}</div>
              {changed && before && (
                <div style={{ color: 'var(--color-text-muted)', textDecoration: 'line-through', fontSize: 12 }}>{before}</div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ChatFrame({ header, children }: { header?: ReactNode; children: ReactNode }) {
  return (
    <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, overflow: 'hidden', minWidth: 0 }}>
      <div style={{ padding: '10px 16px', borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-soft, #F6F6F3)', display: 'grid', gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>AI 品牌顧問</div>
        {header}
      </div>
      <div style={{ padding: 16, display: 'grid', gap: 12, minHeight: 280, alignContent: 'start' }}>{children}</div>
    </div>
  );
}

function Bubble({ role, children }: { role: 'user' | 'assistant'; children: ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: role === 'user' ? 'flex-end' : 'flex-start' }}>
      <div style={{
        maxWidth: '85%',
        padding: '10px 14px',
        borderRadius: 14,
        fontSize: 14,
        lineHeight: 1.7,
        whiteSpace: 'pre-wrap',
        background: role === 'user' ? 'var(--color-primary-soft)' : 'var(--color-bg-soft, #F6F6F3)',
      }}>
        {children}
      </div>
    </div>
  );
}

export function BrandInterviewPanel({ slug, canEdit, canPublish, onCommitted }: {
  slug: string;
  canEdit: boolean;
  canPublish: boolean;
  onCommitted?: () => void;
}) {
  const [fields, setFields] = useState<InterviewField[]>([]);
  const [existing, setExisting] = useState<BrandProfile>({});
  const [existingProgress, setExistingProgress] = useState(0);
  const [existingMissing, setExistingMissing] = useState<string[]>([]);
  const [interview, setInterview] = useState<BrandInterview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [askPersona, setAskPersona] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await interviewApi.load(slug);
      setFields(data.fields);
      setExisting(data.existing);
      setExistingProgress(data.existingProgress);
      setExistingMissing(data.existingMissing);
      setInterview(data.interview);
    } catch (e) {
      setErrorText(e instanceof ApiError ? e.message : '品牌問答載入失敗');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [slug]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [interview?.messages.length]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErrorText(null);
    try {
      await fn();
    } catch (e) {
      setErrorText(e instanceof ApiError ? e.message : 'AI 暫時沒有回應，請再試一次');
    } finally {
      setBusy(false);
    }
  };

  const start = (mode: InterviewMode) => run(async () => {
    setMessage(null);
    const { interview: next } = await interviewApi.start(slug, mode);
    setInterview(next);
  });

  const send = (text: string, imageDataUrl?: string) => {
    if (!interview || (!text.trim() && !imageDataUrl)) return;
    const optimistic: BrandInterview = {
      ...interview,
      messages: [...interview.messages, { role: 'user', content: text || '這是我的 Logo', imageUrl: imageDataUrl, at: new Date().toISOString() }],
      quickReplies: [],
    };
    setInterview(optimistic);
    setInput('');
    void run(async () => {
      try {
        const { interview: next } = await interviewApi.reply(slug, interview.id, text, imageDataUrl);
        setInterview(next);
      } catch (e) {
        setInterview(interview);
        setInput(text);
        throw e;
      }
    });
  };

  const onPickLogo = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setErrorText('Logo 檔案請小於 4MB');
      return;
    }
    send(input.trim() || '這是我的 Logo', await readFileAsDataUrl(file));
  };

  const commit = () => run(async () => {
    if (!interview) return;
    const res = await interviewApi.commit(slug, interview.id);
    setInterview(null);
    setMessage([
      `已發布品牌智慧 v${res.versionNumber}。`,
      res.imagePromptsUpdated ? '產圖風格已依色系與 Logo 自動產生。' : '',
      res.faqDocumentId ? '已產生一份客服常見問題草稿，請到「品牌客服資料庫」確認後發布。' : '',
    ].filter(Boolean).join(''));
    const mine = await api.agents().then(({ agents }) => agents.find((a) => a.brandSlug === slug && a.roleCode === 'brand_ai')).catch(() => undefined);
    setAskPersona(!mine?.enabled);
    setCommitted(true);
    await load();
    onCommitted?.();
  });

  const abandon = () => run(async () => {
    if (!interview) return;
    await interviewApi.abandon(slug, interview.id);
    setInterview(null);
  });

  if (loading) return <p style={{ fontSize: 14, color: 'var(--color-text-muted)' }}>載入中…</p>;

  const labelOf = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  const requiredKeys = new Set(fields.filter((f) => f.required).map((f) => f.key as string));

  if (!interview) {
    const hasData = existingProgress > 20;
    const missingRequired = existingMissing.filter((k) => requiredKeys.has(k));
    const missingOptional = existingMissing.filter((k) => !requiredKeys.has(k));
    return (
      <div className="grid-split" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 16, alignItems: 'start' }}>
        <ChatFrame>
          {message && <Bubble role="assistant">{message}</Bubble>}
          {committed && <NextSteps slug={slug} />}
          {askPersona && (
            <div className="notice-warn">
              <strong>要不要幫這個品牌建立 AI 人物？</strong>
              <p>他會有自己的名字、個性和聲音，可以參加 AI 會議室和 Podcast。不建立也能照常寫稿、審稿、發文，之後隨時可以再加。</p>
              <div className="chip-row" style={{ marginTop: 10, alignItems: 'center' }}>
                <Link className="chip" to={`/${slug}/personas`}>要，去建立</Link>
                <Button variant="ghost" onClick={() => setAskPersona(false)}>先不要</Button>
              </div>
            </div>
          )}
          <Bubble role="assistant">
            {hasData ? (
              <>
                {`嗨！我是品牌顧問。這個品牌的資料目前完成 ${existingProgress}%。`}
                {existingMissing.length > 0 ? (
                  <>
                    {'\n\n還缺這幾項：'}
                    {missingRequired.map((k) => `\n・${labelOf(k)}（必要）`).join('')}
                    {missingOptional.map((k) => `\n・${labelOf(k)}`).join('')}
                    {`\n\n我一題一題問，大約 ${Math.max(2, Math.ceil(existingMissing.length * 0.6))} 分鐘。按下面「開始」就好。`}
                  </>
                ) : '\n\n資料都齊了。想改語氣、加服務或換色系，按「用對話微調」直接跟我說。'}
              </>
            ) : '嗨！我是品牌顧問。我會一題一題問你品牌名稱、在做什麼、主要服務、客群、個性和色系，大約 5 分鐘。聊完系統會自動整理好品牌資料、產圖風格和客服常見問題。'}
          </Bubble>
          {busy && <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>AI 正在準備第一題…</div>}
          {canEdit && !busy && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {hasData ? (
                <>
                  {existingMissing.length > 0 && <Button onClick={() => void start('backfill')}>開始補資料</Button>}
                  <Button variant={existingMissing.length > 0 ? 'secondary' : 'primary'} onClick={() => void start('tune')}>用對話微調</Button>
                  <Button variant="ghost" onClick={() => void start('create')}>從頭重新建立</Button>
                </>
              ) : (
                <Button onClick={() => void start('create')}>開始</Button>
              )}
            </div>
          )}
          {errorText && <p style={{ color: '#B85454', fontSize: 13, margin: 0 }}>{errorText}</p>}
        </ChatFrame>
        {fields.length > 0 && (
          <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 16 }}>
            <BrandCard profile={existing} fields={fields} existing={existing} showDiff={false} />
          </div>
        )}
      </div>
    );
  }

  const modeLabel = interview.mode === 'backfill' ? '補資料' : interview.mode === 'tune' ? '微調' : '新建';
  const lastIsUser = interview.messages[interview.messages.length - 1]?.role === 'user';

  return (
    <div className="grid-split" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 16, alignItems: 'start' }}>
      <ChatFrame
        header={(
          <div style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Badge tone="secondary">{modeLabel}</Badge>
              <span style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>完成度 {interview.progress}%</span>
              <div style={{ flex: 1, height: 6, background: 'var(--color-border)', borderRadius: 3, overflow: 'hidden' }}>
                <div style={{ width: `${interview.progress}%`, height: '100%', background: 'var(--color-primary)' }} />
              </div>
            </div>
            {interview.missing.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 12 }}>
                <span style={{ color: 'var(--color-text-muted)' }}>還缺：</span>
                {interview.missing.map((k) => (
                  <Badge key={k} tone={requiredKeys.has(k) ? 'accent' : 'default'}>{labelOf(k)}</Badge>
                ))}
              </div>
            )}
          </div>
        )}
      >
        <div style={{ display: 'grid', gap: 10, maxHeight: 460, overflowY: 'auto', padding: 4 }}>
          {interview.messages.map((m, i) => (
            <Bubble key={i} role={m.role}>
              {m.imageUrl && <img src={m.imageUrl} alt="上傳的圖片" style={{ maxWidth: 140, maxHeight: 140, display: 'block', marginBottom: 6, borderRadius: 8 }} />}
              {m.content}
            </Bubble>
          ))}
          {busy && lastIsUser && <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>AI 正在想下一題…</div>}
          <div ref={bottomRef} />
        </div>
        {interview.quickReplies.length > 0 && !busy && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {interview.quickReplies.map((q) => (
              <Button key={q} variant="ghost" style={{ padding: '6px 12px' }} onClick={() => send(q)}>{q}</Button>
            ))}
          </div>
        )}
        {canEdit && (
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea
              rows={3}
              value={input}
              placeholder="輸入回答，Enter 送出，Shift+Enter 換行"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send(input);
                }
              }}
              style={inputStyle}
              disabled={busy}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button disabled={busy || !input.trim()} onClick={() => send(input)}>送出</Button>
              <Button variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>上傳 Logo</Button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                style={{ display: 'none' }}
                onChange={(e) => { void onPickLogo(e.target.files?.[0]); e.target.value = ''; }}
              />
              <Button variant="ghost" disabled={busy} onClick={() => void abandon()}>結束這次問答</Button>
            </div>
          </div>
        )}
        {errorText && <p style={{ color: '#B85454', fontSize: 13, margin: 0 }}>{errorText}</p>}
      </ChatFrame>

      <div style={{ border: '1px solid var(--color-border)', borderRadius: 12, padding: 16, display: 'grid', gap: 14 }}>
        <BrandCard profile={interview.collected} fields={fields} existing={existing} showDiff={interview.mode !== 'create'} />
        {canPublish ? (
          <Button disabled={busy || !interview.ready} onClick={() => void commit()}>
            {busy ? '處理中…' : interview.ready ? '建立品牌智慧' : '必要欄位還沒問完'}
          </Button>
        ) : (
          <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: 0 }}>聊完後請品牌負責人按「建立品牌智慧」。</p>
        )}
      </div>
    </div>
  );
}
