import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { LoadingState } from '@/hooks/useAsyncData';
import { api, ApiError, bufferApi, type BufferChannel, type BufferSettings, type PublishChannelSwitchPreview } from '@/lib/api';
import { CHANNEL_LABEL, CONNECTION_LABEL } from '@/lib/connection';
import { formatTaipei } from '@/lib/time';
import { BufferChannelPicker, pickedIds, picksOf, type ChannelPicks } from '@/pages/brand/BufferChannelPicker';

const PLATFORM: Record<string, string> = { facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads' };

function errorText(e: unknown, fallback: string) {
  return e instanceof ApiError || e instanceof Error ? e.message : fallback;
}

/** 更換發文方式的六個步驟。最後一步按下確認之前，都照原本的方式發文。 */
export function ChannelSwitchGuide({ slug, onDone, onCancel }: {
  slug: string;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState(0);
  const [settings, setSettings] = useState<BufferSettings | null>(null);
  const [preview, setPreview] = useState<PublishChannelSwitchPreview | null>(null);
  const [available, setAvailable] = useState<BufferChannel[] | null>(null);
  const [picks, setPicks] = useState<ChannelPicks>({});
  const [apiKey, setApiKey] = useState('');
  const [replaceKey, setReplaceKey] = useState(false);
  const [tests, setTests] = useState<Record<string, { ok: boolean; detail: string }>>({});
  const [choice, setChoice] = useState<'move' | 'wait' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const load = async () => {
    const data = await bufferApi.get(slug);
    setSettings(data.settings);
    setPreview(data.switchPreview);
    return data;
  };

  useEffect(() => { void load().catch((e) => setMessage(errorText(e, '載入失敗'))); }, [slug]);
  useEffect(() => { if (step > 0) titleRef.current?.focus(); }, [step]);

  if (!settings || !preview) {
    return <Card>{message ? <p role="alert" style={{ color: 'var(--color-danger-text)' }}>{message}</p> : <LoadingState />}</Card>;
  }

  const from = preview.publishChannel;
  const to = from === 'go' ? 'buffer' : 'go';
  const toBuffer = to === 'buffer';
  const steps = ['說明', toBuffer ? '連接 Buffer' : 'Go 帳號', toBuffer ? '選擇帳號' : '測試連線', '檢查', '未發排程', '確認改用'];
  const keyReady = settings.keySet && settings.keyStatus === 'valid';
  const connected = preview.goAccounts.filter((a) => a.state === 'connected' || a.state === 'unchecked');
  const waiting = preview.unpublished;
  const lastAt = waiting.length ? waiting[waiting.length - 1].scheduledAt : null;

  const run = async (fn: () => Promise<void>, fallback: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  };
  const goTo = (next: number) => { setMessage(null); setStep(next); };

  const openPicker = async (current: BufferSettings) => {
    const { channels } = await bufferApi.listChannels(slug);
    setAvailable(channels);
    setPicks(picksOf(current.channels, channels));
    setStep(2);
  };

  const next = () => run(async () => {
    if (step === 1 && toBuffer) {
      let current = settings;
      if (!keyReady || replaceKey) {
        current = (await bufferApi.saveKey(slug, apiKey.trim())).settings;
        setSettings(current);
        setApiKey('');
        setReplaceKey(false);
      }
      await openPicker(current);
      return;
    }
    if (step === 2) {
      if (toBuffer) {
        await bufferApi.bindChannels(slug, pickedIds(picks));
        await bufferApi.refresh(slug);
      }
      await load();
    }
    if (step === 3 || step === 4) {
      const data = await load();
      if (step === 3 && data.switchPreview.blockers.length) return;
      if (step === 4 && data.switchPreview.publishingNow > 0) return;
    }
    setStep(step + 1);
  }, '這一步沒有完成，請再試一次');

  const testAll = () => run(async () => {
    const results: typeof tests = {};
    for (const account of connected) {
      results[account.id] = await api.testSocialAccount(slug, account.platform, account.id)
        .then((r) => ({ ok: r.ok, detail: r.detail }))
        .catch((e) => ({ ok: false, detail: errorText(e, '測試失敗') }));
    }
    setTests(results);
    await load();
  }, '測試失敗');

  const confirm = () => run(async () => {
    const result = await bufferApi.switchChannel(slug, to, choice === 'move');
    onDone(`已改用 ${CHANNEL_LABEL[to]}${result.moved ? `，${result.moved} 篇排程已照原本的時間改排` : ''}。`);
  }, '切換失敗，仍照原本的方式發文');

  const nextDisabled = busy
    || (step === 1 && toBuffer && (!keyReady || replaceKey) && !apiKey.trim())
    || (step === 1 && !toBuffer && !connected.length)
    || (step === 2 && (toBuffer ? !pickedIds(picks).length : !connected.every((a) => tests[a.id])))
    || (step === 3 && preview.blockers.length > 0)
    || (step === 4 && (preview.publishingNow > 0 || (waiting.length > 0 && choice !== 'move')));

  return (
    <Card style={{ display: 'grid', gap: 18 }}>
      <ol className="guide-steps" aria-label="更換發文方式的步驟">
        {steps.map((label, i) => (
          <li key={label} aria-current={i === step ? 'step' : undefined} data-state={i < step ? 'done' : i === step ? 'now' : 'todo'}>
            <span>{i + 1}</span>{label}
          </li>
        ))}
      </ol>

      <div className="guide-body">
        <h2 ref={titleRef} tabIndex={-1} style={{ fontSize: 18, outline: 'none' }}>
          {[
            `改用 ${CHANNEL_LABEL[to]}`,
            toBuffer ? '貼上 Buffer Key' : '確認 Go 直接發文的帳號',
            toBuffer ? '每個平台要用哪個帳號' : '測試帳號連線',
            '檢查能不能發文',
            waiting.length ? `還有 ${waiting.length} 篇排程沒發出` : '沒有未發的排程',
            `確認改用 ${CHANNEL_LABEL[to]}`,
          ][step]}
        </h2>

        {step === 0 && (
          <ul className="guide-notes">
            <li>更換後，審核通過的貼文、排程和重試都改用「{CHANNEL_LABEL[to]}」。</li>
            <li>發文失敗時會顯示失敗，不會自動改回「{CHANNEL_LABEL[from]}」。</li>
            <li>最後一步按下確認之前，都維持「{CHANNEL_LABEL[from]}」。</li>
            <li>兩邊的連線都會保留。官網文章不受影響。</li>
          </ul>
        )}

        {step === 1 && toBuffer && (keyReady && !replaceKey ? (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 14 }}>
            <Badge tone="success">Key 有效</Badge>
            <span>已經存好 Key，可以直接下一步。</span>
            <Button variant="ghost" onClick={() => setReplaceKey(true)}>換一把 Key</Button>
          </div>
        ) : (
          <>
            <p style={{ fontSize: 14, lineHeight: 1.7 }}>
              先在 Buffer 接好這個品牌的 Facebook、Instagram、Threads，再到 Buffer 的 Settings → API 產生 Personal API Key，
              勾選 posts、assets、engagements、insights。Key 存進 Go 之後不會再顯示。
            </p>
            <label className="field">
              Buffer Personal API Key
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
            </label>
          </>
        ))}

        {step === 2 && toBuffer && available && (
          <BufferChannelPicker available={available} picks={picks} onChange={setPicks} disabled={busy} />
        )}

        {!toBuffer && (step === 1 || step === 2) && (
          <>
            {!preview.goAccounts.length && <p style={{ fontSize: 14 }}>還沒連上任何帳號，請先連線再回來更換。</p>}
            <ul className="plain-list">
              {preview.goAccounts.map((account) => (
                <li key={account.id}>
                  <strong>{PLATFORM[account.platform]}</strong>
                  <span>{account.name ?? '沒有名稱'}</span>
                  <Badge tone={CONNECTION_LABEL[account.state].tone}>{CONNECTION_LABEL[account.state].label}</Badge>
                  {tests[account.id] && <small>{tests[account.id].detail}</small>}
                </li>
              ))}
            </ul>
            {step === 1 && <Link to={`/${slug}/social`} style={{ fontSize: 14 }}>連線或重新連線帳號</Link>}
            {step === 2 && (
              <div>
                <Button variant="secondary" disabled={busy} onClick={() => void testAll()}>{busy ? '測試中…' : '測試全部帳號'}</Button>
                <p style={{ fontSize: 13, marginTop: 8 }}>只檢查連線，不會發文。</p>
              </div>
            )}
          </>
        )}

        {step === 3 && (
          <>
            <ul className="plain-list">
              {toBuffer && (
                <li><strong>Buffer Key</strong><span /><Badge tone={keyReady ? 'success' : 'danger'}>{keyReady ? '有效' : '無效'}</Badge></li>
              )}
              {(['facebook', 'instagram', 'threads'] as const).map((platform) => {
                const name = toBuffer
                  ? settings.channels.find((c) => c.platform === platform)?.name
                  : preview.goAccounts.find((a) => a.platform === platform && a.state === 'connected')?.name;
                return (
                  <li key={platform}>
                    <strong>{PLATFORM[platform]}</strong>
                    <span>{name ?? '不會發到這個平台'}</span>
                    <Badge tone={name ? 'success' : 'default'}>{name ? '可以發文' : '沒有帳號'}</Badge>
                  </li>
                );
              })}
            </ul>
            {preview.blockers.length > 0 && (
              <div className="notice-danger" role="alert">
                <strong>要先處理才能繼續</strong>
                {preview.blockers.map((text) => <p key={text}>{text}</p>)}
                <p><Link to={`/${slug}/schedule`}>去行程表看排程</Link></p>
              </div>
            )}
          </>
        )}

        {step === 4 && (
          <>
            {preview.publishingNow > 0 && (
              <div className="notice-danger" role="alert">
                <strong>有 {preview.publishingNow} 篇貼文正在發送</strong>
                <p>請等它發完，再按「重新檢查」。</p>
              </div>
            )}
            {waiting.length > 0 && (
              <>
                <ul className="plain-list">
                  {waiting.slice(0, 6).map((item) => (
                    <li key={item.id}>
                      <strong>{PLATFORM[item.platform]}</strong>
                      <span>{item.title}</span>
                      <small>{formatTaipei(item.scheduledAt)}</small>
                    </li>
                  ))}
                </ul>
                {waiting.length > 6 && <p style={{ fontSize: 13 }}>另外還有 {waiting.length - 6} 篇。</p>}
                <fieldset className="choice-list">
                  <legend>這些排程要怎麼處理？</legend>
                  <label>
                    <input type="radio" name="unpublished" checked={choice === 'move'} onChange={() => setChoice('move')} />
                    <span>
                      <strong>取消這些排程，改用「{CHANNEL_LABEL[to]}」重新安排</strong>
                      <small>最後按下確認才會動作，發文時間不變。只要有一篇取消失敗，就不會切換，原本的排程照舊。</small>
                    </span>
                  </label>
                  <label>
                    <input type="radio" name="unpublished" checked={choice === 'wait'} onChange={() => setChoice('wait')} />
                    <span>
                      <strong>保留原排程，等它們發完再切換</strong>
                      <small>最後一篇預計 {formatTaipei(lastAt)}。設定都已存好，到時再回來切換。</small>
                    </span>
                  </label>
                </fieldset>
              </>
            )}
            {!waiting.length && !preview.publishingNow && <p style={{ fontSize: 14 }}>可以直接切換。</p>}
          </>
        )}

        {step === 5 && (
          <ul className="guide-notes">
            <li>現在：{CHANNEL_LABEL[from]}。更換後：{CHANNEL_LABEL[to]}。</li>
            {waiting.length > 0 && <li>{waiting.length} 篇未發排程會照原本的時間改排。</li>}
            <li>之後要換回來，一樣走這六個步驟。</li>
          </ul>
        )}

        {message && <p role="alert" style={{ color: 'var(--color-danger-text)', fontSize: 14 }}>{message}</p>}
      </div>

      <div className="guide-actions">
        {step > 0 && <Button variant="secondary" disabled={busy} onClick={() => goTo(step - 1)}>上一步</Button>}
        <Button variant="ghost" disabled={busy} onClick={onCancel}>先不更換</Button>
        <span style={{ flex: 1 }} />
        {step === 4 && preview.publishingNow > 0 && (
          <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await load(); }, '檢查失敗')}>重新檢查</Button>
        )}
        {step === 4 && choice === 'wait' && waiting.length > 0 ? (
          <Button disabled={busy} onClick={() => onDone(`先不切換，仍用 ${CHANNEL_LABEL[from]}。最後一篇排程預計 ${formatTaipei(lastAt)} 發出。`)}>等發完再切換</Button>
        ) : step === 5 ? (
          <Button disabled={busy} onClick={() => void confirm()}>{busy ? '切換中…' : `確認改用 ${CHANNEL_LABEL[to]}`}</Button>
        ) : (
          <Button disabled={nextDisabled} onClick={() => void next()}>{busy ? '處理中…' : '下一步'}</Button>
        )}
      </div>
    </Card>
  );
}
