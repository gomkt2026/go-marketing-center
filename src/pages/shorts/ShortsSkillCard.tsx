import { Link } from 'react-router-dom';
import { Card } from '@/components/ui/Card';
import { useAsyncData } from '@/hooks/useAsyncData';
import { brandAiApi } from '@/lib/api';

/** 通用剪輯 Skill 的下載。工班專用版不在這裡。 */
export function ShortsSkillCard({ slug }: { slug: string }) {
  const { data } = useAsyncData(() => brandAiApi.get(slug), [slug]);
  const external = data?.production.mode === 'external';
  return (
    <Card>
      <h2 style={{ fontSize: 17, marginBottom: 6 }}>剪輯 Skill（選用）</h2>
      <p style={{ fontSize: 14 }}>交給你電腦上的 AI，把訪談、口播原檔剪成 9:16 短影片。會用這個品牌的標誌、顏色和片尾。原檔不會離開你的電腦。</p>
      <ol style={{ margin: '10px 0', paddingLeft: 20, fontSize: 14, lineHeight: 1.8 }}>
        <li>下載後解壓縮，把資料夾交給你的 AI，請它先讀 <code>SKILL.md</code>。</li>
        <li>告訴它品牌代號：<code>{slug}</code></li>
        {external
          ? <li>剪好後，AI 用組織的共用製作連線上傳到待審。連線在 <Link to={`/settings/org-ai${data?.organization ? `?org=${data.organization.id}` : ''}`}>組織 AI 設定</Link>，不用另外產生品牌金鑰。</li>
          : <li>剪好後，在「剪短影音」頁上傳成品，就會進待審。</li>}
      </ol>
      <a className="chip" href="/downloads/brand-shorts.zip" download>下載剪輯 Skill</a>
      <p style={{ fontSize: 13, marginTop: 10 }}>需要 Mac 或 Linux、Python 3.10 以上和 ffmpeg。語音模型、字型和套件會佔用約 1.3GB 空間。</p>
    </Card>
  );
}
