/** 把使用者貼上的驗證字串收成純 token，避免重複加 Authorization／Bearer 造成 401。 */
export function normalizeWebhookAuth(raw: string | null | undefined): string {
  let value = String(raw ?? '').trim();
  value = value.replace(/^Authorization:\s*/i, '');
  value = value.replace(/^Bearer\s+/i, '');
  return value.trim();
}

export function webhookAuthorizationHeader(raw: string | null | undefined): string {
  const token = normalizeWebhookAuth(raw);
  return token ? `Bearer ${token}` : '';
}
