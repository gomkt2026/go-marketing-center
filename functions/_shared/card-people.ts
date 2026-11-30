import type { Env } from './env';
import { getSql } from './db';

export interface CardPerson {
  slug: string;
  name: string;
  role: string;
  employeeNo: string;
  phone: string;
  phoneDisplay: string;
  email: string;
  website: string;
  websiteLabel: string;
  lede: string;
  quote: string;
  quoteBy: string;
  photo: string;
}

const RESERVED = new Set(['staff', 'index', 'api', 'people', 'card', 'showcase']);

export function companyLine(person: CardPerson): string {
  if (person.employeeNo) return `匠管股份有限公司 · 員編 ${person.employeeNo}`;
  if (person.slug === 'chen') return '匠管股份有限公司（Inforcraft）';
  return '匠管股份有限公司';
}

export function cardPath(person: CardPerson): string {
  return person.slug === 'chen' ? '/card/' : `/card/${person.slug}`;
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanPhoto(value: unknown): string {
  const photo = clip(value, 300);
  if (!photo) return '';
  if (/^https:\/\/[^\s]+$/i.test(photo)) return photo;
  if (/^\/(?:card\/portraits|api\/media\/card-portraits)\/[a-z0-9-]+\.(?:jpg|jpeg|png)$/i.test(photo)) return photo;
  return '';
}

export function displayPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  const local = digits.startsWith('886') && digits.length === 12 ? `0${digits.slice(3)}` : digits;
  if (local.length === 10 && local.startsWith('09')) {
    return `${local.slice(0, 4)}-${local.slice(4, 7)}-${local.slice(7)}`;
  }
  return raw.trim();
}

export function phoneTel(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  const local = digits.startsWith('886') && digits.length === 12 ? `0${digits.slice(3)}` : digits;
  return local || digits;
}

export function parseCardPerson(body: Record<string, unknown>): { ok: true; value: CardPerson } | { ok: false; error: string } {
  const slug = clip(body.slug, 32).toLowerCase();
  const name = clip(body.name, 40);
  const role = clip(body.role, 40);
  const employeeNo = clip(body.employeeNo, 20).replace(/\s/g, '');
  const phone = phoneTel(clip(body.phone, 20));
  const email = clip(body.email, 80);
  let website = clip(body.website, 200);
  const lede = clip(body.lede, 160);
  const quote = clip(body.quote, 200);
  const quoteBy = clip(body.quoteBy, 80);

  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug) || RESERVED.has(slug)) {
    return { ok: false, error: '名片網址請用 2 到 32 個小寫英文或數字，例如 wang' };
  }
  if (!name) return { ok: false, error: '請填寫姓名' };
  if (phone.length < 8) return { ok: false, error: '請填寫電話' };
  if (!email.includes('@') || !email.split('@')[1]?.includes('.')) {
    return { ok: false, error: '請填寫信箱' };
  }
  if (website && !/^https:\/\/.+/i.test(website)) {
    return { ok: false, error: '個人網站請以 https:// 開頭，沒有就留白' };
  }
  if (website.endsWith('/')) website = website.slice(0, -1);

  return {
    ok: true,
    value: {
      slug,
      name,
      role,
      employeeNo,
      phone,
      phoneDisplay: displayPhone(phone),
      email,
      website,
      websiteLabel: website.replace(/^https:\/\//i, ''),
      lede: lede || '匠管股份有限公司。',
      quote,
      quoteBy,
      photo: cleanPhoto(body.photo),
    },
  };
}

function fromRow(row: Record<string, unknown>): CardPerson {
  return {
    slug: String(row.slug || ''),
    name: String(row.name || ''),
    role: String(row.role || ''),
    employeeNo: String(row.employee_no || ''),
    phone: String(row.phone || ''),
    phoneDisplay: String(row.phone_display || ''),
    email: String(row.email || ''),
    website: String(row.website || ''),
    websiteLabel: String(row.website_label || ''),
    lede: String(row.lede || ''),
    quote: String(row.quote || ''),
    quoteBy: String(row.quote_by || ''),
    photo: cleanPhoto(row.photo),
  };
}

export async function loadSeed(request: Request): Promise<CardPerson[]> {
  const url = new URL('/card/people.json', request.url);
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json() as unknown;
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const parsed = parseCardPerson(item as Record<string, unknown>);
    return parsed.ok ? [parsed.value] : [];
  });
}

export async function ensureCardPeople(env: Env): Promise<void> {
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS card_people (
      slug           TEXT PRIMARY KEY,
      name           TEXT NOT NULL,
      role           TEXT NOT NULL DEFAULT '',
      employee_no    TEXT NOT NULL DEFAULT '',
      phone          TEXT NOT NULL DEFAULT '',
      phone_display  TEXT NOT NULL DEFAULT '',
      email          TEXT NOT NULL DEFAULT '',
      website        TEXT NOT NULL DEFAULT '',
      website_label  TEXT NOT NULL DEFAULT '',
      lede           TEXT NOT NULL DEFAULT '',
      quote          TEXT NOT NULL DEFAULT '',
      quote_by       TEXT NOT NULL DEFAULT '',
      photo          TEXT NOT NULL DEFAULT '',
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`ALTER TABLE card_people ADD COLUMN IF NOT EXISTS photo TEXT NOT NULL DEFAULT ''`;
}

export async function listCardPeople(request: Request, env: Env): Promise<{ people: CardPerson[]; builtin: string[] }> {
  const seed = await loadSeed(request);
  const builtin = seed.map((person) => person.slug);
  let stored: CardPerson[] = [];
  try {
    await ensureCardPeople(env);
    const sql = getSql(env);
    const rows = await sql`
      SELECT slug, name, role, employee_no, phone, phone_display, email,
             website, website_label, lede, quote, quote_by, photo
      FROM card_people
      ORDER BY updated_at ASC
    `;
    stored = rows.map((row) => fromRow(row as Record<string, unknown>));
  } catch (error) {
    console.error('[card-people]', error);
  }
  const merged = new Map(seed.map((person) => [person.slug, person]));
  for (const person of stored) merged.set(person.slug, person);
  return { people: [...merged.values()], builtin };
}

export async function upsertCardPerson(env: Env, person: CardPerson): Promise<void> {
  await ensureCardPeople(env);
  const sql = getSql(env);
  await sql`
    INSERT INTO card_people (
      slug, name, role, employee_no, phone, phone_display, email,
      website, website_label, lede, quote, quote_by, photo, updated_at
    ) VALUES (
      ${person.slug}, ${person.name}, ${person.role}, ${person.employeeNo},
      ${person.phone}, ${person.phoneDisplay}, ${person.email},
      ${person.website}, ${person.websiteLabel}, ${person.lede},
      ${person.quote}, ${person.quoteBy}, ${person.photo}, now()
    )
    ON CONFLICT (slug) DO UPDATE SET
      name = EXCLUDED.name,
      role = EXCLUDED.role,
      employee_no = EXCLUDED.employee_no,
      phone = EXCLUDED.phone,
      phone_display = EXCLUDED.phone_display,
      email = EXCLUDED.email,
      website = EXCLUDED.website,
      website_label = EXCLUDED.website_label,
      lede = EXCLUDED.lede,
      quote = EXCLUDED.quote,
      quote_by = EXCLUDED.quote_by,
      photo = EXCLUDED.photo,
      updated_at = now()
  `;
}

export async function deleteCardPerson(env: Env, slug: string): Promise<void> {
  await ensureCardPeople(env);
  const sql = getSql(env);
  await sql`DELETE FROM card_people WHERE slug = ${slug}`;
}
