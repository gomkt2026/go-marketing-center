import type { Env } from './env';
import { getSql } from './db';
import { canAccessBrand, getFreshAuthUser } from './auth';
import { ensureBotNoticeSchema, queueNotice } from './bot-notify';

/** 客服工單的 page_path 前綴，後台靠它認出官網表單 */
export const WEBSITE_PAGE_PREFIX = 'website:';

/** 每個品牌每小時最多推幾則，避免被灌單時用光 LINE 額度。超過的仍在待追蹤裡。 */
const HOURLY_LINE_CAP = 10;

/** 這個品牌官網綁的網域。客服白名單是事後才設定時，也不會擋掉自己的官網。 */
export async function websiteOrigins(env: Env, brandId: string): Promise<string[]> {
  const rows = await getSql(env)`
    SELECT d.hostname FROM website_domains d JOIN websites w ON w.id = d.website_id
    WHERE w.brand_id = ${brandId}::uuid
  `.catch(() => []);
  return (rows as Array<{ hostname: string }>).map((r) => `https://${r.hostname}`);
}

type Person = { id: string; display_name: string | null };

async function withBrandAccess(env: Env, brandId: string, people: Person[]): Promise<Person[]> {
  const out: Person[] = [];
  for (const person of people) {
    const user = await getFreshAuthUser(env, person.id);
    if (user && canAccessBrand(user, brandId)) out.push(person);
  }
  return out;
}

/** 組織的 LINE 審核者和品牌的額外接收者；都沒有就找有綁 LINE 的管理者。 */
async function recipients(env: Env, brandId: string): Promise<Person[]> {
  const sql = getSql(env);
  const chosen = await sql`
    SELECT u.id, u.display_name FROM users u
    JOIN user_line_bindings x ON x.user_id = u.id
    WHERE u.is_active = true AND u.id IN (
      SELECT s.review_user_id FROM organization_ai_settings s JOIN brands b ON b.organization_id = s.organization_id
      WHERE b.id = ${brandId}::uuid AND s.review_line_enabled AND s.review_user_id IS NOT NULL
      UNION
      SELECT l.user_id FROM brand_line_subscribers l JOIN brands b ON b.id = l.brand_id AND b.organization_id = l.organization_id
      WHERE l.brand_id = ${brandId}::uuid AND l.status = 'active' AND l.notify_review
    )
  ` as Person[];
  const allowed = await withBrandAccess(env, brandId, chosen);
  if (allowed.length) return allowed;
  const managers = await sql`
    SELECT u.id, u.display_name FROM brands b
    JOIN organization_members m ON m.organization_id = b.organization_id
    JOIN users u ON u.id = m.user_id AND u.is_active = true
    JOIN user_line_bindings x ON x.user_id = u.id
    WHERE b.id = ${brandId}::uuid AND m.role IN ('brand_manager', 'super_admin')
    LIMIT 5
  ` as Person[];
  return withBrandAccess(env, brandId, managers);
}

/** 官網有新留言就推 LINE。走既有的通知佇列，失敗由排程重送，通知紀錄看得到。 */
export async function notifyWebsiteLead(env: Env, brandId: string, ticketId: string): Promise<number> {
  await ensureBotNoticeSchema(env);
  const recent = await getSql(env)`
    SELECT count(DISTINCT entity_id)::int AS n FROM bot_notices
    WHERE brand_id = ${brandId}::uuid AND payload->>'event' = 'help_ticket' AND created_at > now() - interval '1 hour'
  `;
  if (Number((recent[0] as { n: number }).n) >= HOURLY_LINE_CAP) return 0;
  const people = await recipients(env, brandId);
  for (const person of people) {
    // 姓名電話不存進通知紀錄，送出時才讀工單
    await queueNotice(env, {
      brandId,
      kind: 'review',
      entityId: ticketId,
      versionKey: `lead@line:${person.id}`,
      payload: { event: 'help_ticket', headline: '官網有新留言' },
      line: { userId: person.id, name: person.display_name },
    });
  }
  return people.length;
}
