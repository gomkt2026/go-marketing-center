import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireSuperAdmin } from '../../_shared/auth';
import { json, error } from '../../_shared/response';
import { getSql } from '../../_shared/db';
import { ensurePendingSchema } from '../../_shared/pending-flow';
import { loadAiSettings } from '../../_shared/ai';

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireSuperAdmin(context.request, context.env);
  if (auth instanceof Response) return auth;
  try {
    await ensurePendingSchema(context.env);
    await loadAiSettings(context.env);
    const sql = getSql(context.env);
    await sql`
      UPDATE brands
      SET automation_mode = 'off', approved_flow = true, executor_agent = 'grokbot',
          publish_channel = 'go', seo_article_enabled = true, updated_at = now()
      WHERE slug = 'homigo'
    `;
    return json({ ok: true });
  } catch (e) {
    return error(e instanceof Error ? e.message : 'migration failed', 500);
  }
};
