import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CopyButton } from '@/components/ui/CopyButton';
import { api, type OrgAiView } from '@/lib/api';
import { downloadText, handoffPack, produceProbe, reviewProbe } from './org-handoff';

interface Props { view: OrgAiView; busy: boolean }

function currentKey(view: OrgAiView, role: 'produce' | 'review') {
  return view.keys.find((key) => key.role === role && !key.superseded) ?? null;
}

/** 把 Skill、連線說明和測試指令一次交給對方的 Grok Bot。金鑰不放進交接包。 */
export function HandoffCard({ view, busy }: Props) {
  const [revoked, setRevoked] = useState<string[]>([]);
  const [keyError, setKeyError] = useState<string | null>(null);
  const produceKey = currentKey(view, 'produce');
  const reviewKey = currentKey(view, 'review');
  const produceBot = view.bots.find((bot) => bot.id === view.settings.botIds.produce) ?? null;
  const videoBot = view.bots.find((bot) => bot.id === view.settings.botIds.video) ?? null;
  const reviewBot = view.bots.find((bot) => bot.id === view.settings.botIds.review) ?? null;
  const maker = videoBot ?? produceBot;
  const personalKeys = (view.personalKeys ?? []).filter((key) => !revoked.includes(key.id));
  const unpublished = view.brands.filter((brand) => !brand.publishReady);

  const checks = [
    { id: 'produce-key', label: '共用製作連線已建立', done: Boolean(produceKey), hint: '先在上面建立共用製作連線' },
    { id: 'produce-ping', label: '製作 AI 已連上 Go', done: Boolean(maker?.pingAt && maker.listAt), hint: '請製作 bot 呼叫 ping_go 和 list_brands' },
    { id: 'review-bot', label: '審核 bot 已接通知', done: Boolean(reviewBot?.hasUrl && reviewBot.hasAuth && reviewBot.testOk), hint: '登記品牌秘書的通知網址並傳送測試' },
    { id: 'review-key', label: '審核連線已建立', done: Boolean(reviewKey), hint: '先建立審核連線，只給品牌秘書' },
    { id: 'publish', label: '品牌發文帳號已就緒', done: view.brands.length > 0 && unpublished.length === 0, hint: unpublished.length ? `${unpublished.map((brand) => brand.name).join('、')} 還沒接好發文帳號` : '先新增品牌' },
  ];
  const left = checks.filter((check) => !check.done).length;

  return (
    <Card className="settings-card">
      <h2>交給對方的 Grok Bot</h2>
      <p className="muted">一次給 Skill、連線說明和測試指令。金鑰不要放進交接包，也不要貼在聊天裡。製作和審核仍分開。</p>
      <div className="review-buttons">
        <CopyButton text={handoffPack(view, 'produce')} label="複製製作交接包" variant="primary" />
        <Button variant="secondary" onClick={() => downloadText(`${view.organization.slug}-produce-handoff.md`, handoffPack(view, 'produce'))}>下載製作交接包</Button>
        <a className="chip" href="/downloads/go-content-produce-SKILL.md" download>下載內容製作 Skill</a>
      </div>
      <div className="review-buttons">
        <CopyButton text={handoffPack(view, 'review')} label="複製審核交接包" />
        <Button variant="secondary" onClick={() => downloadText(`${view.organization.slug}-review-handoff.md`, handoffPack(view, 'review'))}>下載審核交接包</Button>
        <a className="chip" href="/downloads/go-content-review-SKILL.md" download>下載審核 Skill</a>
      </div>
      <details className="fold">
        <summary>測試指令</summary>
        <div className="fold-body stack">
          <pre className="copy-box">{produceProbe(view)}</pre>
          <CopyButton text={produceProbe(view)} label="複製製作測試指令" />
          <pre className="copy-box">{reviewProbe(view)}</pre>
          <CopyButton text={reviewProbe(view)} label="複製審核測試指令" />
        </div>
      </details>

      <div className="settings-block">
        <h3>交接檢查{left ? `・還差 ${left} 項` : '・都完成了'}</h3>
        <ul className="row-list">
          {checks.map((check) => (
            <li key={check.id}>
              <div>{check.label}{!check.done && <small>{check.hint}</small>}</div>
              <Badge tone={check.done ? 'success' : 'accent'}>{check.done ? '完成' : '未完成'}</Badge>
            </li>
          ))}
        </ul>
      </div>

      {personalKeys.length > 0 && (
        <div className="settings-block">
          <h3>這些個人金鑰最近被拿來製作</h3>
          <p className="notice-warn">個人金鑰只能查資料，不能上傳或送審。請改接共用製作連線後再撤銷。</p>
          <ul className="row-list">
            {personalKeys.map((key) => (
              <li key={key.id}>
                <div>{key.name}・{key.keyPrefix}…<small>{key.owner}・最後使用 {new Date(key.lastAt).toLocaleString('zh-TW')}</small></div>
                {key.mine
                  ? <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm(`撤銷「${key.name}」？用這把金鑰的連線會立刻失效。`)) api.revokeMcpKey(key.id).then(() => setRevoked((ids) => [...ids, key.id])).catch((e) => setKeyError(e instanceof Error ? e.message : '撤銷失敗')); }}>撤銷</Button>
                  : <span className="muted">請{key.owner}自己撤銷</span>}
              </li>
            ))}
          </ul>
          {keyError && <p role="alert" className="notice-danger">{keyError}</p>}
          <p className="muted">撤銷後請到對方的 Grok Bot，把舊的個人連線換成組織連線。可到 <Link to="/settings/mcp">個人金鑰</Link> 查看自己的金鑰。</p>
        </div>
      )}
    </Card>
  );
}
