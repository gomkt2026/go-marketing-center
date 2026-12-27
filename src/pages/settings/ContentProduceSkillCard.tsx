import { Card } from '@/components/ui/Card';

export function ContentProduceSkillCard({ slug }: { slug: string }) {
  return (
    <Card>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>通用內容製作 Skill</h2>
      <p style={{ fontSize: 14, lineHeight: 1.7 }}>
        交給你自己的 AI：讀行程、領單、交回待審。新組織開通後可直接下載，不必沿用匠管內部 Skill。
      </p>
      <ol style={{ margin: '10px 0', paddingLeft: 20, fontSize: 14, lineHeight: 1.8 }}>
        <li>下載後把 <code>SKILL.md</code> 交給製作 AI。</li>
        <li>品牌代號：<code>{slug}</code></li>
        <li>手動任務通知格式是 <code>agent_task</code>，請用 <code>list_tasks</code>／<code>claim_task</code>，不要當成行程。</li>
      </ol>
      <a className="chip" href="/downloads/go-content-produce-SKILL.md" download>下載內容製作 Skill</a>
    </Card>
  );
}