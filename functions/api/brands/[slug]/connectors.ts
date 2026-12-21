import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../../_shared/env';
import { requireAuth } from '../../../_shared/auth';
import { getBrandBySlug } from '../../../_shared/queries';
import { json, error } from '../../../_shared/response';
import {
  buildConfigPack,
  buildConnectorSetupGuide,
  deleteConnector,
  getConnector,
  issueConnectorKey,
  listConnectors,
  saveConnector,
  setConnectorPaused,
  type ConnectorInput,
} from '../../../_shared/agent-hub';

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  try {
    return json({ connectors: await listConnectors(context.env, [brand.id]) });
  } catch (e) {
    console.error('[connectors] list', e);
    return error('Agent 設定載入失敗', 500);
  }
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  if (auth.role !== 'super_admin' && auth.role !== 'brand_manager') return error('只有品牌負責人可以接 Agent', 403);
  const brand = await getBrandBySlug(context.env, context.params.slug as string);
  if (!brand) return error('Brand not found', 404);
  const body = await context.request.json().catch(() => ({})) as {
    action?: 'save' | 'issue_key' | 'pause' | 'resume' | 'delete';
    connectorId?: string;
    connector?: ConnectorInput;
  };
  const origin = new URL(context.request.url).origin;
  try {
    if (body.action === 'save') {
      const input = body.connector;
      if (!input || (input.agent !== 'muse' && input.agent !== 'grokbot')) return error('請選 Muse 或 Grokbot', 400);
      const connector = await saveConnector(context.env, brand.id, input);
      return json({ connector });
    }
    const connector = body.connectorId ? await getConnector(context.env, body.connectorId) : null;
    if (!connector || connector.brandId !== brand.id) return error('找不到這個 Agent 設定', 404);
    if (body.action === 'issue_key') {
      const token = await issueConnectorKey(context.env, auth.id, brand, connector);
      const fresh = (await getConnector(context.env, connector.id))!;
      const setup = buildConnectorSetupGuide(origin, brand, fresh);
      return json({
        connector: fresh,
        token,
        setup,
        configPack: buildConfigPack(origin, brand, fresh, token),
      });
    }
    if (body.action === 'pause' || body.action === 'resume') {
      await setConnectorPaused(context.env, connector.id, body.action === 'pause');
      return json({ connector: await getConnector(context.env, connector.id) });
    }
    if (body.action === 'delete') {
      await deleteConnector(context.env, brand.id, connector.id);
      return json({ ok: true });
    }
    return error('未知的動作', 400);
  } catch (e) {
    console.error('[connectors]', body.action, e);
    return error('Agent 設定失敗', 500);
  }
};
