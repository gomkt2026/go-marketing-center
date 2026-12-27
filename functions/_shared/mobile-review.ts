import type { Env } from './env';
import { getSql } from './db';
import { DEFAULT_PUBLIC_BASE } from './media';

export function resolvePublicBase(env: Env): string {
  return (env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE).replace(/\/$/, '');
}

export type MobileReviewEntity = 'pending' | 'video_output' | 'podcast';

let schemaReady = false;

export async function ensureMobileReviewSchema(env: Env): Promise<void> {
  if (schemaReady) return;
  const sql = getSql(env);
  await sql`
    CREATE TABLE IF NOT EXISTS mobile_review_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      entity_id UUID NOT NULL,
      revision INT NOT NULL DEFAULT 1,
      token TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  schemaReady = true;
}

function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 產生會過期、可撤銷的手機審核網址（同 revision 沿用未過期權杖）。 */
export async function mobileReviewUrl(
  env: Env,
  params: {
    brandId: string;
    entityType: MobileReviewEntity;
    entityId: string;
    revision: number;
    baseUrl: string;
    ttlHours?: number;
  },
): Promise<string> {
  await ensureMobileReviewSchema(env);
  const sql = getSql(env);
  const existing = await sql`
    SELECT token FROM mobile_review_tokens
    WHERE brand_id = ${params.brandId}::uuid
      AND entity_type = ${params.entityType}
      AND entity_id = ${params.entityId}::uuid
      AND revision = ${params.revision}
      AND revoked_at IS NULL AND expires_at > now()
    ORDER BY created_at DESC LIMIT 1
  `;
  let token = (existing[0] as { token?: string } | undefined)?.token;
  if (!token) {
    token = randomToken();
    const expires = new Date(Date.now() + (params.ttlHours ?? 72) * 3600_000).toISOString();
    await sql`
      INSERT INTO mobile_review_tokens (brand_id, entity_type, entity_id, revision, token, expires_at)
      VALUES (${params.brandId}::uuid, ${params.entityType}, ${params.entityId}::uuid,
              ${params.revision}, ${token}, ${expires}::timestamptz)
    `;
  }
  const base = params.baseUrl.replace(/\/$/, '');
  return `${base}/api/public/mobile-review/${token}`;
}

export async function revokeMobileReviewToken(env: Env, entityType: MobileReviewEntity, entityId: string): Promise<void> {
  await ensureMobileReviewSchema(env);
  await getSql(env)`
    UPDATE mobile_review_tokens SET revoked_at = now()
    WHERE entity_type = ${entityType} AND entity_id = ${entityId}::uuid AND revoked_at IS NULL
  `;
}

export async function loadMobileReviewByToken(env: Env, token: string) {
  await ensureMobileReviewSchema(env);
  const rows = await getSql(env)`
    SELECT * FROM mobile_review_tokens
    WHERE token = ${token} AND revoked_at IS NULL AND expires_at > now()
    LIMIT 1
  `;
  return rows[0] as {
    id: string; brand_id: string; entity_type: MobileReviewEntity; entity_id: string; revision: number;
  } | undefined;
}