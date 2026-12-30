/** 把通知、發布、海巡的錯誤改成人看得懂的句子，並附建議動作。 */

const RULES: Array<{ test: RegExp; text: string }> = [
  { test: /對方回 401|對方回 403|驗證碼是空的|unauthorized|forbidden/i, text: '通知沒送到：驗證資料不對。請到組織 AI 設定重新貼上 webhook 驗證資料，再按重送。' },
  { test: /對方回 404/i, text: '通知沒送到：對方網址不存在。請到組織 AI 設定核對 webhook 網址，再按重送。' },
  { test: /對方回 429/i, text: '通知沒送到：對方暫時太忙。稍後會自動重送，也可以手動重送。' },
  { test: /對方回 5\d\d/i, text: '通知沒送到：對方服務暫時失敗。稍後會自動重送，也可以手動重送。' },
  { test: /對方回 \d+/i, text: '通知沒送到：對方沒有收下。請核對 webhook 網址與驗證資料後重送。' },
  { test: /連不上|fetch failed|network|ECONN|ENOTFOUND|timeout/i, text: '通知沒送到：連不到對方。請確認 webhook 網址可用，再按重送。' },
  { test: /還沒設定產稿通知|還沒設定通知網址|還沒設定海巡/i, text: '還沒設定通知網址。請組織管理者到組織 AI 設定接好 webhook。' },
  { test: /沒有負責的 AI|請在行程改派/i, text: '這件工作還沒指定負責的 AI。請到行程表改派後再通知。' },
  { test: /品牌已換到另一個組織/i, text: '品牌已換組織，這則舊通知不用再送。' },
  { test: /內容已送審|略過重送|同一內容已成功通知/i, text: '這件工作已經往下一步走了，舊通知不用再送。' },
  { test: /LINE 官方帳號本月訊息額度已用完/i, text: 'LINE 本月訊息額度已用完。請改在待審頁處理，或等下個月額度恢復。' },
  { test: /還沒綁定 LINE|還沒設定 LINE/i, text: '審核的人還沒綁定 LINE。請先完成綁定，或改在待審頁處理。' },
  { test: /本月 Go AI 費用/i, text: '本月 Go AI 費用已達上限。請到組織 AI 設定提高上限後再製作。' },
  { test: /暫停製作/i, text: '這件工作目前暫停製作。請等管理者開始後再處理。' },
  { test: /Buffer|buffer/i, text: '發布沒有成功。請到發布紀錄看原因，必要時重送。' },
  { test: /token|權杖|OAuth|expired/i, text: '社群帳號授權失效。請重新連接該平台帳號後再發。' },
  { test: /上限|quota|rate limit/i, text: '已達發送上限或間隔限制。請等到下一則可發時間再試。' },
];

export function humanizeError(raw: string | null | undefined, fallback = '發生錯誤。請稍後再試，或到通知紀錄看詳情。'): string {
  const text = String(raw ?? '').trim();
  if (!text) return fallback;
  for (const rule of RULES) {
    if (rule.test.test(text)) return rule.text;
  }
  if (/[\u4e00-\u9fff]/.test(text) && text.length <= 80) return text;
  return `${fallback}（${text.slice(0, 80)}）`;
}

export function noticeStatusLabel(row: {
  status: string; channel?: string | null; ackedAt?: string | null; workStatus?: string | null;
}): string {
  if (row.status === 'pending') return '等待送出';
  if (row.status === 'failed') return '沒送到';
  if (row.status === 'cancelled') return '已取消';
  if (row.channel === 'line') return '已送出';
  if (row.workStatus === 'done') return '已完成';
  if (row.workStatus === 'failed') return '處理失敗';
  if (row.workStatus === 'unanswered') return '未回應';
  if (row.ackedAt || row.workStatus === 'acknowledged') return 'AI 已接手';
  if (row.status === 'sent') return '已送出';
  return row.status;
}
