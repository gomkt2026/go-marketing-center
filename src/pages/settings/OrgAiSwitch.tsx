import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { api, type OrgAiView, type OrgWork } from '@/lib/api';
import type { OrgAct } from './OrgAiSettings';

interface Props { view: OrgAiView; busy: boolean; act: OrgAct }

const nameOf = (view: OrgAiView, id: string | null) => view.bots.find((bot) => bot.id === id)?.name ?? null;

/** 切換預覽和清單。清單全部打勾才能完成，隨時可以取消。 */
export function SwitchCard({ view, busy, act }: Props) {
  const [unfinished, setUnfinished] = useState<'keep' | 'reassign'>('keep');
  const [revoked, setRevoked] = useState<string[]>([]);
  const [keyError, setKeyError] = useState<string | null>(null);
  const state = view.switching;
  if (!state) return null;
  const go = state.target === 'go';
  const moveAll = go && unfinished === 'reassign';
  // 選擇全部改由 Go 重做時，原本的 AI 不必再接新連線
  const checks = state.checks.filter((check) => !(moveAll && /^(connect:|notice:|key$|unknown$)/.test(check.id)));
  const left = checks.filter((check) => !check.done).length;
  const post = go ? 'Go' : nameOf(view, view.settings.botIds.produce) ?? '還沒選';
  const video = go ? '自己上傳' : nameOf(view, view.settings.botIds.video) ?? post;
  const review = go || view.settings.reviewChannel === 'line' ? 'LINE' : nameOf(view, view.settings.botIds.review) ?? '還沒選';
  const legacy = view.status === 'legacy';

  return (
    <Card className="settings-card">
      <h2>{view.status === 'switching' ? '切換中' : `改用${go ? '簡易版' : '外部 AI 版'}`}</h2>
      {view.status === 'switching'
        ? <p>已暫停派出新工作。已經領取的工作可以繼續完成，待審、LINE 審核和已排好的發布都照常。</p>
        : legacy && <p>按「開始切換」後會先暫停派出新工作，不會停掉任何連線。全部準備好、按「完成切換」才會停用舊的品牌連線。</p>}

      <div className="settings-block">
        <h3>會有什麼改變</h3>
        <ul className="row-list">
          {state.before.map((brand) => (
            <li key={brand.id}>
              <div>
                <strong>{brand.name}</strong>
                <small>圖文：{legacy || view.status === 'switching' ? `${brand.before.produce ?? '沒有設定'} → ` : ''}{post}</small>
                <small>短影音：{legacy || view.status === 'switching' ? `${brand.before.video ?? '沒有設定'} → ` : ''}{video}</small>
                <small>審核：{legacy || view.status === 'switching' ? `${brand.before.review ?? '只在待審頁'} → ` : ''}{review}</small>
                {brand.patrolEnabled && <small>海巡：保留開啟</small>}
              </div>
              {brand.aiPaused && <Badge tone="accent">暫停中，切換後仍暫停</Badge>}
            </li>
          ))}
        </ul>
      </div>

      {go && state.checks.length > 0 && view.work.length > 0 && (
        <div className="settings-block">
          <h3>還沒做完的 {view.work.length} 件工作</h3>
          <label className="check-field"><input type="radio" name="unfinished" checked={unfinished === 'keep'} onChange={() => setUnfinished('keep')} /><span>讓原本的 AI 做完<small>原本的 AI 要改用新的組織連線</small></span></label>
          <label className="check-field"><input type="radio" name="unfinished" checked={unfinished === 'reassign'} onChange={() => setUnfinished('reassign')} /><span>改由 Go 重做<small>短影音和獨立草稿不能由 Go 重做，會留下來並列出原因</small></span></label>
        </div>
      )}

      <div className="settings-block">
        <h3>切換清單{left ? `・還差 ${left} 項` : '・都完成了'}</h3>
        <ul className="row-list">
          {checks.map((check) => (
            <li key={check.id}><div>{check.label}{!check.done && <small>{check.hint}</small>}</div><Badge tone={check.done ? 'success' : 'accent'}>{check.done ? '完成' : '未完成'}</Badge></li>
          ))}
        </ul>
      </div>

      {state.oldBrandKeys > 0 && <p className="muted">完成切換時會停用 {state.oldBrandKeys} 把舊的品牌金鑰。之後請到你的 AI 工具，移除舊的品牌連線；其他組織的連線不要動。</p>}
      {state.personalKeys.filter((key) => !revoked.includes(key.id)).length > 0 && (
        <div className="settings-block">
          <h3>這些個人金鑰最近被拿來製作</h3>
          <p className="muted">個人金鑰不能再用來自動製作。確認 AI 已改用組織連線後，請撤銷。</p>
          <ul className="row-list">
            {state.personalKeys.filter((key) => !revoked.includes(key.id)).map((key) => (
              <li key={key.id}>
                <div>{key.name}・{key.keyPrefix}…<small>{key.owner}・最後使用 {new Date(key.lastAt).toLocaleString('zh-TW')}</small></div>
                {key.mine
                  ? <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm(`撤銷「${key.name}」？用這把金鑰的連線會立刻失效。`)) api.revokeMcpKey(key.id).then(() => setRevoked((ids) => [...ids, key.id])).catch((e) => setKeyError(e instanceof Error ? e.message : '撤銷失敗')); }}>撤銷</Button>
                  : <span className="muted">請{key.owner}自己撤銷</span>}
              </li>
            ))}
          </ul>
          {keyError && <p role="alert" className="notice-danger">{keyError}</p>}
        </div>
      )}

      <div className="review-buttons">
        {legacy ? (
          <Button disabled={busy} onClick={() => void act({ action: 'start_switch', target: state.target })}>開始切換</Button>
        ) : (
          <Button
            disabled={busy || left > 0}
            onClick={() => {
              if (window.confirm(`完成後，${view.organization.name}的品牌都改用${go ? '簡易版' : '外部 AI 版'}。${state.oldBrandKeys ? '舊的品牌金鑰會立刻停用。' : ''}確定切換？`)) {
                void act({ action: 'complete_switch', target: state.target, unfinished });
              }
            }}
          >完成切換</Button>
        )}
        {view.status === 'switching' && <Button variant="ghost" disabled={busy} onClick={() => { if (window.confirm('取消後恢復原本的運作方式。確定取消？')) void act({ action: 'cancel_switch' }); }}>取消切換</Button>}
        {view.status === 'active' && <Button variant="ghost" disabled={busy} onClick={() => void act({ action: 'save', settings: { targetMode: null } })}>先不改</Button>}
      </div>
    </Card>
  );
}

const STAGE: Record<OrgWork['stage'], string> = { waiting: '等待領取', working: '製作中', returned: '待修改' };

/** 還在外部 AI 手上的工作。管理者可以指定改由誰做。 */
export function WorkCard({ view, busy, act }: Props) {
  const makers = view.bots.filter((bot) => bot.kind === 'produce' || bot.kind === 'video');
  return (
    <details className="fold" open={view.status === 'switching'}>
      <summary>外部 AI 手上的工作<span>{view.work.length} 件</span></summary>
      <div className="fold-body">
        <ul className="row-list">
          {view.work.map((work) => (
            <li key={`${work.kind}-${work.id}`}>
              <div>
                <Link to={`/${work.brandSlug}/${work.kind === 'plan' ? 'schedule' : work.kind === 'draft' ? 'contents' : 'media'}`}>{work.title || '未命名'}</Link>
                <small>{work.brandName}・{work.video ? '影片' : '圖文'}・{STAGE[work.stage]}・{work.assigneeName ?? '不知道由誰負責'}{work.stage === 'waiting' && !work.notified ? '・還沒通知' : ''}</small>
              </div>
              <select
                aria-label={`把「${work.title || '未命名'}」改派給`}
                value=""
                disabled={busy}
                onChange={(e) => {
                  const to = e.target.value;
                  const name = to === 'go' ? 'Go' : makers.find((bot) => bot.id === to)?.name;
                  if (to && window.confirm(`改由${name}處理？原本的 AI 就不能再交這件工作。`)) void act({ action: 'reassign', work: { kind: work.kind, id: work.id, to } });
                }}
              >
                <option value="">改派給…</option>
                {!work.video && work.kind !== 'draft' && <option value="go">Go</option>}
                {makers.filter((bot) => bot.id !== work.assigneeId && (work.video || bot.kind === 'produce')).map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
              </select>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
