import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CopyButton } from '@/components/ui/CopyButton';
import type { OrgAiView, OrgBotKind, OrgKeyRole, ProductionMode } from '@/lib/api';
import { LineBindBox } from './LineBindBox';
import type { OrgAct } from './OrgAiSettings';

interface Props { view: OrgAiView; busy: boolean; act: OrgAct }

const time = (value: string | null) => (value ? new Date(value).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);
const money = (value: number) => `NT$${Math.round(value).toLocaleString('zh-TW')}`;

// ---------------------------------------------------------------- LINE 審核

export function LineReviewCard({ view, busy, act, onRefresh }: Props & { onRefresh: () => void }) {
  const { reviewUserId, reviewLineEnabled } = view.settings;
  const person = view.reviewers.find((row) => row.id === reviewUserId) ?? null;
  const tested = view.reviewTest?.userId === reviewUserId ? view.reviewTest : null;
  const quota = view.line.quota;
  return (
    <Card className="settings-card">
      <h2>LINE 審核</h2>
      <p>稿件做好後，Go 會傳到這個人的 LINE。可以直接按核准或退回，也可以到待審頁處理。</p>
      <label className="field">
        審核者
        <select value={reviewUserId ?? ''} disabled={busy} onChange={(e) => void act({ action: 'save', settings: { reviewUserId: e.target.value || null } })}>
          <option value="">還沒選</option>
          {view.reviewers.map((row) => <option key={row.id} value={row.id}>{row.name}{row.id === view.me ? '（我）' : ''}{row.bound ? '' : '・還沒綁定 LINE'}</option>)}
        </select>
        <small>整個組織用同一位審核者。名單是組織裡有審核權限的人，要增加請到 <Link to="/settings?tab=orgs">組織成員</Link>。</small>
      </label>
      {person && person.id === view.me && <LineBindBox onBound={onRefresh} />}
      {person && person.id !== view.me && !person.bound && <p className="notice-warn">請{person.name}用自己的帳號登入 Go，到「設定 → 通知」綁定 LINE。綁定要由本人完成。</p>}
      {person && (
        <div className="review-buttons" style={{ alignItems: 'center' }}>
          <Button variant="secondary" disabled={busy || !person.bound || !reviewLineEnabled} onClick={() => void act({ action: 'test_line' })}>傳送測試通知</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void act({ action: 'save', settings: { reviewLineEnabled: !reviewLineEnabled } })}>{reviewLineEnabled ? '停用 LINE 通知' : '啟用 LINE 通知'}</Button>
          {tested && <span className="muted">{tested.ok ? `測試成功${tested.at ? `・${time(tested.at)}` : ''}` : `測試失敗：${tested.error ?? '請再試一次'}`}</span>}
        </div>
      )}
      {!reviewLineEnabled && <p className="notice-warn">LINE 通知已停用。稿件只會留在待審頁。</p>}
      <label className="check-field">
        <input type="checkbox" checked={view.settings.notifyPublishSuccess} disabled={busy} onChange={(e) => void act({ action: 'save', settings: { notifyPublishSuccess: e.target.checked } })} />
        <span>發布成功也通知<small>平常只通知待審和發布失敗，減少 LINE 用量</small></span>
      </label>
      <p className={quota?.warn ? 'notice-warn' : 'muted'}>
        本月這個組織傳了 {view.line.sentThisMonth} 則 LINE。
        {quota && (quota.limit === null ? `官方帳號共用 ${quota.used} 則。` : `官方帳號額度 ${quota.used}／${quota.limit} 則，所有組織共用。`)}
        {quota?.warn && '額度快用完了，用完後稿件只會留在待審頁。'}
      </p>
    </Card>
  );
}

// ---------------------------------------------------------------- 每週建議、費用

export function WeeklyCard({ view, busy, act, mode }: Props & { mode: ProductionMode }) {
  const { weeklySuggestions, autoProduceWeekly } = view.settings;
  const maker = mode === 'go' ? 'Go' : '你的 AI';
  const noLimit = view.settings.monthlyBudgetTwd === null;
  return (
    <Card className="settings-card">
      <h2>每週行程</h2>
      <label className="check-field">
        <input type="checkbox" checked={weeklySuggestions} disabled={busy} onChange={(e) => void act({ action: 'save', settings: { weeklySuggestions: e.target.checked } })} />
        <span>每週自動排建議主題<small>放在各品牌的行程表</small></span>
      </label>
      {mode === 'external' && <p className="muted">你在行程表採用後，才會交給{maker}製作。</p>}
      {mode === 'go' && weeklySuggestions && (
        <div className="mode-choice">
          <button type="button" aria-pressed={!autoProduceWeekly} disabled={busy} onClick={() => { if (autoProduceWeekly) void act({ action: 'save', settings: { autoProduceWeekly: false } }); }}>
            <strong>我先確認主題</strong><span>你在行程表採用後，{maker}才開始做</span>
          </button>
          <button type="button" aria-pressed={autoProduceWeekly} disabled={busy || (noLimit && !autoProduceWeekly)} onClick={() => { if (!autoProduceWeekly) void act({ action: 'save', settings: { autoProduceWeekly: true } }); }}>
            <strong>自動製作</strong><span>排好主題就交給{maker}，做完送你審核{noLimit && '。要先在下面填每月上限'}</span>
          </button>
        </div>
      )}
    </Card>
  );
}

export function BudgetCard({ view, busy, act, mode }: Props & { mode: ProductionMode }) {
  const saved = view.settings.monthlyBudgetTwd;
  const [limit, setLimit] = useState(saved === null ? '' : String(saved));
  useEffect(() => { setLimit(saved === null ? '' : String(saved)); }, [saved]);
  const { usage, settings } = view;
  const over = usage.limitTwd !== null && usage.usedTwd + usage.reservedTwd >= usage.limitTwd;
  return (
    <Card className="settings-card">
      <h2>費用與暫停</h2>
      <p>
        本月 Go 的 AI 用了 <strong>{money(usage.usedTwd)}</strong>{usage.limitTwd !== null && `，上限 ${money(usage.limitTwd)}`}{usage.reservedTwd > 0 && `，製作中預留 ${money(usage.reservedTwd)}`}。
        {mode === 'external' && '你自己的 AI 費用不算在這裡。'}
      </p>
      {over && <p className="notice-warn">已達本月上限，Go 先停止新的製作。待審和已核准的稿件照常處理。</p>}
      {usage.brands.length > 0 && <p className="muted">{usage.brands.map((row) => `${row.name} ${money(row.twd)}`).join('・')}</p>}
      <form className="review-buttons" style={{ alignItems: 'end' }} onSubmit={(e) => { e.preventDefault(); void act({ action: 'save', settings: { monthlyBudgetTwd: limit.trim() === '' ? null : Number(limit) } }); }}>
        <label className="field">每月上限（新台幣）<input inputMode="numeric" value={limit} placeholder="不限制" onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ''))} /></label>
        <Button type="submit" variant="secondary" disabled={busy || limit === (saved === null ? '' : String(saved))}>儲存上限</Button>
      </form>
      <div className="review-buttons" style={{ alignItems: 'center' }}>
        <Button
          variant={settings.paused ? 'primary' : 'danger'}
          disabled={busy}
          onClick={() => { if (settings.paused || window.confirm('暫停後，整個組織都不會開始新的製作。待審和已核准的稿件照常處理。確定暫停？')) void act({ action: 'save', settings: { paused: !settings.paused } }); }}
        >{settings.paused ? '恢復製作' : '暫停整個組織的製作'}</Button>
        <span className="muted">{settings.paused ? '已暫停。個別品牌的暫停不會跟著解除。' : '只停一個品牌，請到該品牌的「AI 與通知」。'}</span>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 外部 AI

const KEY_TEXT: Record<OrgKeyRole, { title: string; suffix: string; use: string }> = {
  produce: { title: '共用製作連線', suffix: '', use: '讀行程、領工作、交稿' },
  review: { title: '審核連線', suffix: '-review', use: '讀待審稿、核准或退回' },
  patrol: { title: '海巡連線', suffix: '-patrol', use: '讀海巡設定、送出找到的貼文' },
};
const mcpUrl = () => `${window.location.origin}/mcp`;

/** 一種角色一把金鑰。金鑰只在產生當下顯示一次。 */
export function KeyCard({ view, busy, act, role }: Props & { role: OrgKeyRole }) {
  const [token, setToken] = useState<string | null>(null);
  const text = KEY_TEXT[role];
  const keys = view.keys.filter((key) => key.role === role);
  const current = keys.find((key) => !key.superseded) ?? null;
  const name = `go-marketing-${view.organization.slug}${text.suffix}`;
  const setup = [
    '請新增一條 MCP 連線：', `連線名稱：${name}`, `MCP 網址：${mcpUrl()}`, '驗證方式：自訂標頭', '標頭名稱：x-api-key', '標頭的值：由我在連線設定的安全欄位自己填入，請不要叫我貼在對話裡。',
  ].join('\n');

  async function create(replace: boolean) {
    if (replace && !window.confirm('會產生新的金鑰。舊金鑰先保留，等你確認 AI 都改用新的之後再撤銷。繼續？')) return;
    const next = await act({ action: 'create_key', key: { role, replace } });
    if (next?.token) setToken(next.token);
  }

  return (
    <div className="settings-block">
      <div className="review-buttons" style={{ alignItems: 'center' }}>
        <h3>{text.title}</h3>
        {current && <Badge tone={current.pingAt ? 'success' : 'accent'}>{current.pingAt ? '已連線' : '等待連線'}</Badge>}
        {current && <span className="muted">{current.keyPrefix}…{current.pingAt ? `・最後連線 ${time(current.lastUsedAt ?? current.pingAt)}` : ''}</span>}
      </div>
      {!current && <Button disabled={busy} style={{ justifySelf: 'start' }} onClick={() => void create(false)}>建立{text.title}</Button>}
      {token && (
        <div className="notice-warn settings-block">
          <strong>金鑰只顯示這一次</strong>
          <code style={{ overflowWrap: 'anywhere' }}>{token}</code>
          <div><CopyButton text={token} label="複製金鑰" variant="primary" /></div>
          <p>貼到 AI 工具的連線設定或安全表單。不要貼進聊天訊息。</p>
        </div>
      )}
      {current && (
        <>
          <pre className="copy-box">{setup}</pre>
          <div className="review-buttons">
            <CopyButton text={setup} label="複製連線說明" />
            <Button variant="ghost" disabled={busy} onClick={() => void create(true)}>重新產生金鑰</Button>
          </div>
        </>
      )}
      {keys.filter((key) => key.superseded || key !== current).map((key) => (
        <div key={key.id} className="review-buttons" style={{ alignItems: 'center' }}>
          <span className="muted">舊金鑰 {key.keyPrefix}…{key.lastUsedAt ? `・最後使用 ${time(key.lastUsedAt)}` : ''}</span>
          <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm('撤銷後，還在用這把金鑰的 AI 會立刻斷線。確定撤銷？')) void act({ action: 'revoke_key', key: { id: key.id } }); }}>撤銷舊金鑰</Button>
        </div>
      ))}
    </div>
  );
}

export function ConnectionCard(props: Props) {
  const { view } = props;
  const makers = view.bots.filter((bot) => bot.id === view.settings.botIds.produce || bot.id === view.settings.botIds.video);
  const names = [...new Set(makers.map((bot) => bot.name))];
  const switching = view.switching && view.status !== 'active';
  return (
    <Card className="settings-card">
      <h2>第 1 步：讓你的 AI 連到 Go</h2>
      <p className="muted">這條連線讓 AI 讀寫 Go。Go 通知 AI 開工是另一個方向，在下面第 2 步設定。</p>
      <ol className="step-list">
        <li><strong>給誰用：</strong>{view.organization.name}所有負責製作的 AI 共用，包括圖文和影片{names.length ? `（${names.join('、')}）` : ''}。</li>
        <li>
          <strong>加到哪裡：</strong>打開 Grok Bot 裡負責產稿的 AI 對話，請它新增一條連線。連線會加到你的 Grok Bot 帳號，加一次即可，其他 bot 也能使用，不用每個 bot 各裝一次。
          <span className="muted"> 用其他 AI 工具，請在它的「連接器」或「MCP」設定新增同一條連線。</span>
        </li>
        <li><strong>要填什麼：</strong>產生金鑰後，把連線說明貼給 AI，金鑰自己填進連線設定。</li>
      </ol>
      <KeyCard {...props} role="produce" />
      {switching && <p className="muted">確認所有 AI 都改用新連線後，再移除舊的品牌連線。不要動其他組織的連線。</p>}
      <p className="muted">AI 還不知道怎麼領工作和交稿？把 <a href="/downloads/go-content-produce-SKILL.md" download>內容製作 Skill</a> 交給它。</p>
    </Card>
  );
}

const BOT_TEXT: Record<OrgBotKind, { title: string; hint: string; none: string }> = {
  produce: { title: '第 2 步：產稿 AI', hint: '有新工作時，Go 會通知這個 AI 來領取。', none: '還沒選' },
  video: { title: '影片製作 AI（選用）', hint: '不選就由產稿 AI 一起做影片。', none: '由產稿 AI 一起做' },
  review: { title: '審核 bot', hint: '稿件做好後，Go 會通知這個 bot。它會在自己的對話裡請你審核。', none: '還沒選' },
  patrol: { title: '海巡 AI', hint: '到了各品牌的海巡時間，Go 會通知這個 AI。各品牌要不要海巡，在品牌的「海巡設定」開啟。', none: '不使用' },
};

export function BotCard({ view, busy, act, kind }: Props & { kind: OrgBotKind }) {
  const text = BOT_TEXT[kind];
  const options = view.bots.filter((bot) => bot.kind === kind);
  const picked = options.find((bot) => bot.id === view.settings.botIds[kind]) ?? null;
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null);
  const [draft, setDraft] = useState({ name: '', webhookUrl: '', webhookAuth: '' });
  const makes = kind === 'produce' || kind === 'video';
  const probe = picked && makes ? `請用「go-marketing-${view.organization.slug}」這條連線，呼叫 ping_go 和 list_brands，兩個都帶 assignee_id：${picked.id}。確認這個組織看得到哪些品牌。` : null;
  const listed = picked && makes && picked.pingAt && picked.listAt;

  function open(mode: 'new' | 'edit') {
    setDraft({ name: mode === 'edit' ? picked?.name ?? '' : '', webhookUrl: '', webhookAuth: '' });
    setEditing(mode);
  }

  return (
    <Card className="settings-card">
      <h2>{text.title}</h2>
      <p className="muted">{text.hint}</p>
      {options.length > 0 && (
        <label className="field">
          負責的 AI
          <select value={picked?.id ?? ''} disabled={busy} onChange={(e) => { setEditing(null); void act({ action: 'save', settings: { botIds: { [kind]: e.target.value || null } } }); }}>
            <option value="">{text.none}</option>
            {options.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
      )}
      {picked && (
        <ul className="row-list">
          <li>
            <div>Go 通知{picked.name}<small>{!picked.hasUrl || !picked.hasAuth ? '還沒填通知網址或驗證資料' : picked.testOk ? `測試成功・${time(picked.testAt)}` : picked.testError ? `測試失敗：${picked.testError}` : '還沒測試'}</small></div>
            <div className="review-buttons">
              <Button variant="secondary" disabled={busy || !picked.hasUrl || !picked.hasAuth} onClick={() => void act({ action: 'test_bot', bot: { kind, id: picked.id } })}>傳送測試通知</Button>
              <Button variant="ghost" disabled={busy} onClick={() => open('edit')}>修改</Button>
            </div>
          </li>
          {makes && (
            <li>
              <div>{picked.name}連到 Go<small>{listed ? `已連線・${time(picked.pingAt)}` : picked.pingAt ? '已呼叫 ping_go，還差 list_brands' : '等待連線。測試通知會請它自己連線，也可以複製下面的指令給它'}</small></div>
              {probe && <CopyButton text={probe} label="複製測試指令" />}
            </li>
          )}
        </ul>
      )}
      {editing ? (
        <form
          className="settings-block"
          onSubmit={async (e) => {
            e.preventDefault();
            const saved = await act({ action: 'save_bot', bot: { kind, id: editing === 'edit' ? picked?.id : null, name: draft.name, ...(draft.webhookUrl ? { webhookUrl: draft.webhookUrl } : {}), ...(draft.webhookAuth ? { webhookAuth: draft.webhookAuth } : {}) } });
            if (saved) setEditing(null);
          }}
        >
          <label className="field">AI 的名稱<input required maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <label className="field">通知網址<input type="url" required={editing === 'new'} autoComplete="off" value={draft.webhookUrl} placeholder={editing === 'edit' && picked?.hasUrl ? '已設定，不改就留空' : 'https://'} onChange={(e) => setDraft({ ...draft, webhookUrl: e.target.value })} /></label>
          <label className="field">
            通知驗證資料
            <input type="password" required={editing === 'new'} autoComplete="new-password" value={draft.webhookAuth} placeholder={editing === 'edit' && picked?.hasAuth ? '已設定，不改就留空' : ''} onChange={(e) => setDraft({ ...draft, webhookAuth: e.target.value })} />
            <small>網址和驗證資料都從這個 AI 的通知流程（webhook）取得。儲存後不會再顯示。</small>
          </label>
          <div className="review-buttons">
            <Button type="submit" disabled={busy}>儲存</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setEditing(null)}>取消</Button>
          </div>
        </form>
      ) : <Button variant={options.length ? 'ghost' : 'primary'} style={{ justifySelf: 'start' }} disabled={busy} onClick={() => open('new')}>新增 AI</Button>}
    </Card>
  );
}

export function ReviewMethodCard(props: Props) {
  const { view, busy, act } = props;
  const channel = view.settings.reviewChannel;
  // 簡易版還在使用時照樣用 LINE，選好的方式在切換完成後才生效
  const later = view.status === 'active' && view.mode === 'go';
  return (
    <>
      <Card className="settings-card">
        <h2>第 3 步：在哪裡審核</h2>
        <div className="mode-choice">
          <button type="button" aria-pressed={channel === 'line'} disabled={busy} onClick={() => { if (channel !== 'line') void act({ action: 'save', settings: { reviewChannel: 'line' } }); }}>
            <strong>LINE</strong><span>Go 傳到審核者的 LINE，直接按核准或退回</span>
          </button>
          <button type="button" aria-pressed={channel === 'review_bot'} disabled={busy} onClick={() => { if (channel !== 'review_bot') void act({ action: 'save', settings: { reviewChannel: 'review_bot' } }); }}>
            <strong>審核 bot</strong><span>由你的審核 bot 通知你，並代你核准或退回</span>
          </button>
        </div>
        {later && <p className="muted">現在還是用 LINE，完成切換後才會照這裡的選擇。</p>}
        <p className="muted">不管選哪一種，都可以在待審頁審核。</p>
      </Card>
      {channel === 'review_bot' && (
        <>
          <BotCard {...props} kind="review" />
          <Card className="settings-card"><KeyCard {...props} role="review" /></Card>
        </>
      )}
    </>
  );
}
