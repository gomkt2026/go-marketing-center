import type { OrgAiView, OrgKeyRole } from '@/lib/api';

export const mcpUrl = () => `${window.location.origin}/mcp`;

export function connectionName(slug: string, role: OrgKeyRole) {
  const suffix = role === 'produce' ? '' : `-${role}`;
  return `go-marketing-${slug}${suffix}`;
}

export function connectionSetup(slug: string, role: OrgKeyRole) {
  const name = connectionName(slug, role);
  return [
    '請新增一條 MCP 連線：',
    `連線名稱：${name}`,
    `MCP 網址：${mcpUrl()}`,
    '驗證方式：自訂標頭',
    '標頭名稱：x-api-key',
    '標頭的值：由我在連線設定的安全欄位自己填入，請不要叫我貼在對話裡。',
  ].join('\n');
}

function grokSteps(role: 'produce' | 'review', orgName: string, slug: string) {
  const name = connectionName(slug, role);
  if (role === 'produce') {
    return [
      `打開 Grok Bot 裡負責製作的對話，例如內容工坊、短劇生成編導。`,
      `請它新增一條 MCP 連線，名稱用 ${name}。`,
      '連線會加到這個 Grok Bot 帳號，加一次即可，其他製作 bot 也能使用。',
      '金鑰由對方在連線設定的安全欄位自己填，不要貼在對話裡。',
      '不要把審核連線交給製作 bot。',
    ];
  }
  return [
    `打開 Grok Bot 裡「品牌秘書」或 ${orgName} 的審核對話。`,
    `請它新增一條 MCP 連線，名稱用 ${name}。`,
    '審核連線只給品牌秘書，不要給製作 bot。',
    '金鑰由對方在連線設定的安全欄位自己填，不要貼在對話裡。',
    '使用者明確說核准後，它才能核准並讓 Go 排程發布。',
  ];
}

export function produceProbe(view: OrgAiView) {
  const produce = view.bots.find((bot) => bot.id === view.settings.botIds.produce);
  const video = view.bots.find((bot) => bot.id === view.settings.botIds.video);
  const target = video ?? produce;
  if (!target) return `請用「${connectionName(view.organization.slug, 'produce')}」這條連線，呼叫 ping_go 和 list_brands。確認這個組織看得到哪些品牌。`;
  return `請用「${connectionName(view.organization.slug, 'produce')}」這條連線，呼叫 ping_go 和 list_brands，兩個都帶 assignee_id：${target.id}。確認這個組織看得到哪些品牌。`;
}

export function reviewProbe(view: OrgAiView) {
  return `請用「${connectionName(view.organization.slug, 'review')}」這條連線，呼叫 list_brands。確認只看得到${view.organization.name}的品牌，並且不能上傳影片或送新稿。`;
}

export function handoffPack(view: OrgAiView, role: 'produce' | 'review') {
  const skill = role === 'produce' ? '/downloads/go-content-produce-SKILL.md' : '/downloads/go-content-review-SKILL.md';
  const skillName = role === 'produce' ? '內容製作 Skill' : '審核 Skill';
  const keyTitle = role === 'produce' ? '共用製作連線' : '審核連線';
  const steps = grokSteps(role, view.organization.name, view.organization.slug);
  const probe = role === 'produce' ? produceProbe(view) : reviewProbe(view);
  return [
    `# ${view.organization.name}｜交給${role === 'produce' ? '製作 AI' : '審核 bot'}`,
    '',
    '這份交接包不含金鑰。金鑰請對方在 Grok Bot 連線設定的安全欄位自己填。',
    '',
    `## 1. 下載 ${skillName}`,
    `請到 Go 下載：${window.location.origin}${skill}`,
    '把整份 Skill 交給對方的 Grok Bot。',
    '',
    `## 2. 接上${keyTitle}`,
    connectionSetup(view.organization.slug, role),
    '',
    '## 3. Grok Bot 操作',
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## 4. 測試',
    probe,
    '',
    '## 5. 不要做的事',
    '- 不要把金鑰寫進 Skill、聊天或交接檔',
    '- 不要把製作、審核、海巡合成一條連線',
    '- 製作 bot 只交稿，不能核准或發布',
    '- 審核 bot 只審核，不能上傳成片或自己做稿',
  ].join('\n');
}

export function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
