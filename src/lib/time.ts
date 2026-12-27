/** 畫面上的時間一律用台灣時間，不看使用者電腦的時區。 */
export function formatTaipei(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** datetime-local 欄位用的值 */
export function toTaipeiInput(iso: string): string {
  return new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 16);
}

export function fromTaipeiInput(value: string): string | null {
  const date = new Date(`${value}:00+08:00`);
  return value && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}
