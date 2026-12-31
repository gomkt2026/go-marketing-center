import { Card } from '@/components/ui/Card';

/** 外部 AI 版才需要。同一份給組織所有製作 AI 用。 */
export function ContentProduceSkillCard() {
  return (
    <Card className="settings-card">
      <h2>內容製作 Skill</h2>
      <p>教製作 AI 怎麼收通知、領工作、交回待審和處理退回。產稿和影片都用同一份，換品牌不用改。接線時請對方在 Grok Bot 連線設定自己填組織的共用製作金鑰，不要把金鑰寫進 Skill。</p>
      <div className="review-buttons">
        <a className="chip" href="/downloads/go-content-produce-SKILL.md" download>下載內容製作 Skill</a>
        <a className="chip" href="/downloads/go-content-review-SKILL.md" download>下載審核 Skill</a>
      </div>
    </Card>
  );
}
