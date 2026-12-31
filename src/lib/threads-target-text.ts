const RELATIVE_TIME = /^(?:just now|剛剛|\d+\s*(?:s|m|h|d|w|秒|分鐘|分|小時|時|天|週|周))$/i;
const TRANSLATE_LINE = /^(?:translate|see translation|see original|翻譯|查看翻譯|查看原文)$/i;
const ENGAGEMENT_WORD = /^(?:like|likes|reply|replies|repost|reposts|share|shares|讚|回覆|轉發|分享)$/i;
const ENGAGEMENT_COUNT = /^(?:\/|[\d.,]+[KkMm萬]?)$/;
const USERNAME_LINE = /^@?[A-Za-z0-9._]{2,30}$/;

function normalizeUsername(username?: string | null): string {
  return (username ?? '').replace(/^@/, '').trim().toLowerCase();
}

function isBlank(line: string | undefined): boolean {
  return !line;
}

function isEngagementLine(line: string): boolean {
  return ENGAGEMENT_COUNT.test(line) || ENGAGEMENT_WORD.test(line);
}

function looksLikeTopic(line: string): boolean {
  return line.length > 0 && line.length <= 24 && !/[。！？!?，,：:]/.test(line);
}

/** 顯示用：去掉 Threads 畫面殘字，只留對方真正寫的內容。 */
export function cleanThreadsTargetText(raw: string | null | undefined, username?: string | null): string {
  const original = (raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!original) return '';

  const lines = original.split('\n').map((line) => line.trim());
  let start = 0;
  let end = lines.length;
  const user = normalizeUsername(username);

  while (start < end && isBlank(lines[start])) start += 1;
  while (end > start && isBlank(lines[end - 1])) end -= 1;

  if (start < end) {
    const first = lines[start].replace(/^@/, '').toLowerCase();
    const next = lines[start + 1] ?? '';
    const afterNext = lines[start + 2] ?? '';
    const matchedUser = Boolean(user) && first === user;
    const guessedUser = !user
      && USERNAME_LINE.test(lines[start])
      && (RELATIVE_TIME.test(next) || (looksLikeTopic(next) && RELATIVE_TIME.test(afterNext)));
    if (matchedUser || guessedUser) start += 1;
  }

  while (start < end && isBlank(lines[start])) start += 1;

  if (start < end && RELATIVE_TIME.test(lines[start])) {
    start += 1;
  } else if (
    start + 1 < end
    && looksLikeTopic(lines[start])
    && RELATIVE_TIME.test(lines[start + 1])
  ) {
    start += 2;
  }

  while (start < end && (isBlank(lines[start]) || TRANSLATE_LINE.test(lines[start]))) start += 1;

  let sawTranslate = false;
  let engagementCount = 0;
  let scan = end;
  while (scan > start) {
    const line = lines[scan - 1];
    if (isBlank(line)) {
      scan -= 1;
      continue;
    }
    if (TRANSLATE_LINE.test(line)) {
      sawTranslate = true;
      scan -= 1;
      continue;
    }
    if (isEngagementLine(line)) {
      engagementCount += 1;
      scan -= 1;
      continue;
    }
    break;
  }
  if (sawTranslate || engagementCount >= 2) end = scan;

  while (end > start && isBlank(lines[end - 1])) end -= 1;

  const cleaned = lines.slice(start, end).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return cleaned || original;
}
