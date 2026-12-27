/** 把 datetime-local（視為台北時間）轉成 ISO。已是 ISO 的值原樣解析。 */
export function taipeiInputToIso(value: string | null | undefined): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}:00+08:00`);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** ISO 轉成 datetime-local 用的台北時間字串。 */
export function isoToTaipeiInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 16);
}
