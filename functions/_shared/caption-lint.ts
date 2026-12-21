/**
 * 發文前的貼文檢查。規則取自 instagram-agent-skill：
 * 前 125 字要有鉤子、Hashtag 最多 5 個、只放一個行動呼籲。
 */

export interface CaptionIssue {
  code: 'hook_too_late' | 'too_many_hashtags' | 'multiple_cta' | 'too_long' | 'empty';
  level: 'warn' | 'error';
  message: string;
}

const CTA_PATTERNS = [
  /私訊/, /留言/, /點(擊|選)?連結/, /連結在/, /立即(預約|報名|下載|購買|諮詢)/, /來電/, /加入\s*LINE/i,
  /link in bio/i, /DM/, /報名/, /預約/, /下載/, /訂閱/, /追蹤/, /分享給/,
];

const PLATFORM_MAX: Record<string, number> = { threads: 500, instagram: 2200, facebook: 5000 };

export function countHashtags(text: string, extra: string[] = []): number {
  const inline = text.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  return new Set([...inline.map((t) => t.toLowerCase()), ...extra.map((t) => `#${t.replace(/^#/, '').toLowerCase()}`)]).size;
}

export function countCtas(text: string): number {
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  return lines.filter((line) => CTA_PATTERNS.some((p) => p.test(line))).length;
}

export function lintCaption(body: string, opts: { platform?: string; hashtags?: string[] } = {}): CaptionIssue[] {
  const text = (body ?? '').trim();
  if (!text) return [{ code: 'empty', level: 'error', message: '貼文是空的' }];
  const issues: CaptionIssue[] = [];
  const firstLine = text.split(/\n/)[0] ?? '';
  if (firstLine.length > 125 || text.slice(0, 125).split(/\n/).filter(Boolean).length === 0) {
    issues.push({ code: 'hook_too_late', level: 'warn', message: '第一句超過 125 字，動態牆會被折疊，鉤子要放前面' });
  }
  const tags = countHashtags(text, opts.hashtags ?? []);
  if (tags > 5) issues.push({ code: 'too_many_hashtags', level: 'warn', message: `Hashtag 有 ${tags} 個，建議最多 5 個` });
  if (countCtas(text) > 1) issues.push({ code: 'multiple_cta', level: 'warn', message: '行動呼籲超過一個，讀者會不知道要做哪個' });
  const max = PLATFORM_MAX[opts.platform ?? ''];
  if (max && text.length > max) issues.push({ code: 'too_long', level: 'error', message: `超過 ${opts.platform} 上限 ${max} 字` });
  return issues;
}
