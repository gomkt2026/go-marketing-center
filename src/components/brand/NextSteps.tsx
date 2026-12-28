import { Link } from 'react-router-dom';
import { useAsyncData } from '@/hooks/useAsyncData';
import { brandAiApi, brandSettingsApi } from '@/lib/api';

const LABEL: Record<string, string> = { knowledge: '品牌問答', image: '產圖風格', channel: '接上 Buffer 或社群帳號' };

/** 新品牌還缺哪些項目。AI 用組織設定，品牌只要完成問答和發文帳號。 */
export function NextSteps({ slug }: { slug: string }) {
  const { data } = useAsyncData(() => Promise.all([brandSettingsApi.get(slug), brandAiApi.get(slug)]), [slug]);
  if (!data) return null;
  const [settings, ai] = data;
  const left = settings.checklist.filter((item) => item.required && !item.done);
  return (
    <div className="notice-warn settings-block">
      <p>{ai.organization ? <>這個品牌會使用<strong>{ai.organization.name}</strong>組織的 AI 設定，不用另外接 AI。</> : '這個品牌還沒有組織，請先指定。'}</p>
      {left.length + ai.missing.length === 0 ? <strong>都準備好了，可以開始排行程。</strong> : (
        <>
          <strong>還缺這些</strong>
          <ul className="step-list">
            {left.map((item) => <li key={item.id}><Link to={item.link}>{LABEL[item.id] ?? item.label}</Link><span className="muted">　{item.hint}</span></li>)}
            {ai.missing.map((line) => <li key={line}>{line}{ai.organization && ai.canManageOrg && <>　<Link to={`/settings/org-ai?org=${ai.organization.id}`}>去組織 AI 設定</Link></>}</li>)}
          </ul>
        </>
      )}
      <div className="review-buttons"><Link className="chip" to={`/${slug}/schedule`}>前往行程</Link></div>
    </div>
  );
}
