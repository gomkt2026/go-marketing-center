import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';

/** 通用剪輯 Skill 的下載。工班專用版不在這裡。 */
export function ShortsSkillCard({ slug }: { slug: string }) {
  return (
    <Card>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>剪輯 Skill（選用）</h2>
      <p style={{ fontSize: 14 }}>交給你電腦上的 AI，把訪談、口播原檔剪成 9:16 短影片。會用這個品牌的標誌、顏色和片尾，剪好直接傳到這裡待審。原檔不會離開你的電腦。</p>
      <ol style={{ margin: '10px 0', paddingLeft: 20, fontSize: 14, lineHeight: 1.8 }}>
        <li>下載後解壓縮，把資料夾交給你的 AI，請它先讀 <code>SKILL.md</code>。</li>
        <li>在 <Link to={`/${slug}/ai-connect`}>連接我的 AI</Link> 產生一把金鑰，給它上傳成品用。</li>
        <li>告訴它品牌代號：<code>{slug}</code></li>
      </ol>
      <a className="chip" href="/downloads/brand-shorts.zip" download>下載剪輯 Skill</a>
      <p style={{ fontSize: 13, marginTop: 10 }}>需要 Mac 或 Linux、Python 3.10 以上和 ffmpeg。語音模型、字型和套件會佔用約 1.3GB 空間。</p>
    </Card>
  );
}
