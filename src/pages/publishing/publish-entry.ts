import type { BadgeTone } from '@/components/ui/Badge';
import type { PublishEntry } from '@/types';

export const METHOD_LABEL: Record<PublishEntry['method'], string> = {
  go: 'Go 直接發文', buffer: 'Buffer', agent: 'Muse／Grokbot 代發', manual: '人工標記', website: 'Go 官網',
};
export const PLATFORM_NAME: Record<string, string> = {
  facebook: 'Facebook', instagram: 'Instagram', threads: 'Threads', website: '官網', x: 'X',
};
export const STATUS_LABEL: Record<PublishEntry['status'], string> = {
  scheduled: '已排程', publishing: '發送中', published: '已發布', failed: '失敗', cancelled: '已取消', pending_reconcile: '待確認結果',
};
const TONE: Record<PublishEntry['status'], BadgeTone> = {
  scheduled: 'primary', publishing: 'accent', published: 'success', failed: 'danger', cancelled: 'default', pending_reconcile: 'accent',
};

export function statusOf(entry: PublishEntry): { label: string; tone: BadgeTone } {
  if (entry.status === 'publishing' && entry.method === 'buffer') return { label: '等 Buffer 回報', tone: 'accent' };
  if (entry.status === 'cancelled' && entry.platform === 'website') return { label: '已下架', tone: 'default' };
  return { label: STATUS_LABEL[entry.status], tone: TONE[entry.status] };
}

export function titleOf(entry: PublishEntry): string {
  return entry.title?.trim() || entry.body?.trim().split('\n')[0].slice(0, 40) || '(無標題)';
}

/** 平台回傳的錯誤常是一整段 JSON，只留看得懂的那句 */
export function problemText(raw: string): string {
  const at = raw.indexOf('{');
  if (at === -1) return raw;
  try {
    const parsed = JSON.parse(raw.slice(at)) as { error?: { error_user_msg?: string; message?: string } };
    const text = parsed.error?.error_user_msg ?? parsed.error?.message;
    if (text) return `${raw.slice(0, at).trim()} ${text}`.trim();
  } catch { /* 不是 JSON，原樣顯示 */ }
  return raw;
}
