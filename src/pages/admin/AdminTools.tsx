import { Link } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';

const GROUPS: { title: string; items: { to: string; label: string; hint: string }[] }[] = [
  {
    title: '帳號與系統',
    items: [
      { to: '/settings?tab=brands', label: '新增組織和品牌', hint: '建立組織、品牌，或看現有品牌' },
      { to: '/settings/org-ai', label: '組織 AI 設定', hint: '各組織由誰製作、在哪裡審核' },
      { to: '/settings?tab=accounts', label: '品牌帳號', hint: '誰可以登入哪個品牌' },
      { to: '/settings?tab=orgs', label: '組織成員', hint: '組織裡有哪些人' },
      { to: '/settings/usage', label: 'AI 費用', hint: '各品牌用掉多少 Token' },
      { to: '/settings/ai-models', label: 'AI 模型', hint: '寫稿和產圖用哪個模型' },
      { to: '/timeline', label: '操作紀錄', hint: '誰在什麼時候做了什麼' },
      { to: '/chief', label: '平台建議', hint: '跨組織的發文健康與建議' },
    ],
  },
  {
    title: '已收起的功能',
    items: [
      { to: '/office', label: '行銷中心', hint: 'AI 同事的辦公室畫面' },
      { to: '/decisions', label: '決策中心', hint: '批准或退回 AI 的提案' },
      { to: '/inquiries', label: '發文需求', hint: '公開頁送來的需求' },
      { to: '/settings/game', label: '匠城遊戲', hint: '賽季與獎項' },
    ],
  },
];

export function AdminTools() {
  return (
    <div>
      <PageHeader title="管理工具" subtitle="只有總管理員看得到。收起的功能都還能用，資料也都在。" />
      {GROUPS.map((group) => (
        <section key={group.title} style={{ marginBottom: 24 }}>
          <h2 style={{ fontSize: 16, marginBottom: 10 }}>{group.title}</h2>
          <div className="grid-auto">
            {group.items.map((item) => (
              <Link key={item.to} to={item.to} className="tool-link">
                <strong>{item.label}</strong>
                <span>{item.hint}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
