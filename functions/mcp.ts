import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from './_shared/env';
import {
  allowMcpCall,
  authenticateMcp,
  logMcpCall,
  readMcpToken,
  touchMcpKey,
} from './_shared/mcp-auth';
import { MCP_TOOLS, callMcpTool } from './_shared/mcp-tools';
import { AGENT_MCP_TOOLS, AGENT_TOOL_NAMES, PATROL_ORG_TOOL_NAMES, callAgentTool, callPatrolOrgTool } from './_shared/agent-hub';
import { PLAN_TOOL_NAMES } from './_shared/plan-tools';

const PROTOCOL_VERSIONS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

const INSTRUCTIONS = [
  '你是 Go Marketing 的行銷連接器。用繁體中文，只根據工具回傳的資料回答，不要編造數字、媒體名或優惠。',
  '討論接下來發什麼、成效、想法時，先讀行程與成效。',
  '每個品牌只有一份行程，用 get_schedule 讀。要建議接下來發什麼，用 suggest_schedule_item 加到行程，等使用者採用；建議和待審都不會自動發布。',
  '品牌清單、品牌資料和待審貼文都會寫目前所屬組織。審核金鑰只負責一個組織，只能讀取和審核該組織底下的品牌。',
  '通知和回覆使用者時，最上方都要寫「品牌名稱｜文章審核」「品牌名稱｜影片審核」或「品牌名稱｜留言審核」。留言用 list_pending_replies 看，使用者同意後用 approve_threads_reply。Go 會通知海巡專員用該品牌 Threads 帳號回覆，再回報連結或失敗原因。舊的未發送回覆不會自動補發，要使用者再按一次才會通知海巡專員。',
  '使用者採用並交給外部 AI 的工作，get_schedule 會標 canClaim=true：先 claim_schedule_item 領取，做好後用 submit_pending_post 帶 schedule_item_id 交回同一篇，做不了就 release_schedule_item。待審中要重做圖和文案，用 replace_pending_post 換同一篇，不要另開新稿。',
  '使用者要你把寫好的貼文送審時，呼叫 submit_pending_post：一次帶齊 client_key、brand、platforms 和有順序的 media。圖片先用 save_image_asset、影片先用 create_video_upload 取得 asset id，再放進 media。送審不等於發布，要等人核准。',
  '被退回的稿用 list_pending_posts 且 status=revise 看意見，改好後用同一個 client_key 再送一次，並帶上看到的 revision；行程上的工作被退回時，重新領取再交稿。審核時一定要帶看到的 revision。使用者說修改就用 update_pending_post，改完仍待審。使用者沒有明確說核准時，不可呼叫 approve_and_schedule_post。',
  '只有要把照片或影片補到一篇已經存在的貼文時，才呼叫 attach_post_media，帶 content_id 或貼文標題，以及 asset_id、image_base64 或 video_asset_id。新稿一律把素材依序放進 submit_pending_post 的 media。',
  '使用者沒有明確說要發或排程時，不可呼叫 schedule_post 的 mode=publish。',
  '三品牌總覽只用 get_portfolio，範圍是 TaskGo、Homigo、Washgo。寫入時必須指名品牌。',
  '品牌 Agent 金鑰（Muse、Grokbot）只看得到綁定的品牌：代發用 list_ready_posts → claim_post → report_publish_result；回覆客人先呼叫 answer_customer，action=hold 時不要自己回；任務用 list_tasks、claim_task、report_progress 回報進度。',
].join('');

function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Allow-Headers', 'content-type, authorization, x-api-key, mcp-protocol-version, mcp-session-id');
  headers.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS, DELETE');
  headers.set('Access-Control-Expose-Headers', 'mcp-session-id');
  return new Response(response.body, { status: response.status, headers });
}

function rpcError(id: unknown, code: number, message: string, status = 200): Response {
  return cors(new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  }));
}

function toolResponse(payload: unknown, isError: boolean) {
  const text = JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text: text.length > 12_000 ? `${text.slice(0, 12_000)}\n…` : text }],
    isError,
  };
}

function negotiate(version: unknown): string {
  return typeof version === 'string' && PROTOCOL_VERSIONS.has(version) ? version : '2025-03-26';
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  if (request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
  if (request.method === 'GET') return rpcError(null, -32000, '這支 MCP 用 POST', 405);
  if (request.method !== 'POST') return rpcError(null, -32000, '只接受 POST', 405);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, 'JSON 無法解析', 400);
  }

  let principal;
  try {
    principal = await authenticateMcp(env, readMcpToken(request));
  } catch (e) {
    console.error('[mcp] 金鑰驗證失敗', e);
    return rpcError(null, -32603, 'MCP 暫時無法驗證金鑰', 500);
  }
  if (!principal) return rpcError(null, -32001, '需要有效的 x-api-key', 401);

  const origin = new URL(request.url).origin;
  const batch = Array.isArray(body);
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  const responses: unknown[] = [];

  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      responses.push({ jsonrpc: '2.0', id: null, error: { code: -32600, message: '無效的請求' } });
      continue;
    }
    const record = message as { id?: unknown; method?: unknown; params?: unknown };
    const id = record.id ?? null;
    const method = typeof record.method === 'string' ? record.method : '';
    const isNotification = !Object.prototype.hasOwnProperty.call(record, 'id');
    if (!method) {
      if (!isNotification) responses.push({ jsonrpc: '2.0', id, error: { code: -32600, message: '缺少 method' } });
      continue;
    }

    try {
      if (method === 'initialize') {
        const params = (record.params ?? {}) as { protocolVersion?: unknown };
        await touchMcpKey(env, principal.keyId);
        const result = {
          protocolVersion: negotiate(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'go-marketing', version: '1.0.0' },
          instructions: INSTRUCTIONS,
        };
        if (!isNotification) responses.push({ jsonrpc: '2.0', id, result });
        continue;
      }
      if (method === 'notifications/initialized' || method === 'notifications/cancelled') continue;
      if (method === 'ping') {
        if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: {} });
        continue;
      }
      if (method === 'tools/list') {
        // 兩邊同名的工具，品牌金鑰用自己那一份
        let tools = principal.connectorId
          ? [...MCP_TOOLS.filter((tool) => !AGENT_TOOL_NAMES.has(tool.name)), ...AGENT_MCP_TOOLS]
          : MCP_TOOLS;
        if (principal.keyRole === 'patrol') {
          tools = AGENT_MCP_TOOLS.filter((tool) => PATROL_ORG_TOOL_NAMES.has(tool.name));
        } else if (principal.keyRole === 'review') {
          tools = MCP_TOOLS;
        }
        if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: { tools } });
        continue;
      }
      if (method === 'resources/list' || method === 'prompts/list') {
        const key = method === 'resources/list' ? 'resources' : 'prompts';
        if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: { [key]: [] } });
        continue;
      }
      if (method === 'tools/call') {
        const params = (record.params ?? {}) as { name?: unknown; arguments?: unknown; args?: unknown };
        const toolName = typeof params.name === 'string' ? params.name : '';
        const rawArgs = params.arguments ?? params.args ?? {};
        const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
          ? rawArgs as Record<string, unknown>
          : {};
        if (!toolName) {
          if (!isNotification) responses.push({ jsonrpc: '2.0', id, error: { code: -32602, message: '缺少工具名稱' } });
          continue;
        }
        if (!(await allowMcpCall(env, principal.keyId))) {
          await logMcpCall(env, principal.keyId, toolName, null, false);
          if (!isNotification) {
            responses.push({
              jsonrpc: '2.0',
              id,
              result: toolResponse({ error: '這把金鑰這一分鐘的呼叫太多，請稍後再試。' }, true),
            });
          }
          continue;
        }
        await touchMcpKey(env, principal.keyId);
        if ((toolName === 'draft_post' || toolName === 'schedule_post') && principal.brandId) {
          const { brandUsesApprovedFlow } = await import('./_shared/pending-flow');
          if (await brandUsesApprovedFlow(env, principal.brandId)) {
            const blocked = { ok: false, brandSlug: principal.brandSlug, payload: { error: '這個品牌已改走待確認流程，請改用 submit_pending_post' } };
            await logMcpCall(env, principal.keyId, toolName, blocked.brandSlug, false);
            if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: toolResponse(blocked.payload, true) });
            continue;
          }
        }
        // 個人金鑰和品牌金鑰都有的工具；個人金鑰走 callMcpTool，用 brand 指定品牌
        const reviewTools = new Set<string>(['submit_pending_post', 'list_pending_posts', 'approve_and_schedule_post', 'reject_or_revise_post', 'replace_pending_post', 'update_pending_post', 'list_pending_replies', 'approve_threads_reply', 'send_threads_reply', 'skip_threads_reply', 'list_pending_videos', 'approve_video_output', 'return_video_output', ...PLAN_TOOL_NAMES]);
        const outcome = principal.keyRole === 'patrol' && PATROL_ORG_TOOL_NAMES.has(toolName)
          ? await callPatrolOrgTool(env, principal, toolName, toolArgs)
          : AGENT_TOOL_NAMES.has(toolName) && (principal.connectorId || !reviewTools.has(toolName))
            ? await callAgentTool(env, principal, toolName, toolArgs)
            : await callMcpTool(env, principal.user, principal.keyId, toolName, toolArgs, origin);
        await logMcpCall(env, principal.keyId, toolName, outcome.brandSlug, outcome.ok);
        if (!isNotification) responses.push({ jsonrpc: '2.0', id, result: toolResponse(outcome.payload, !outcome.ok) });
        continue;
      }
      if (!isNotification) responses.push({ jsonrpc: '2.0', id, error: { code: -32601, message: `不支援 ${method}` } });
    } catch (e) {
      console.error('[mcp]', method, e);
      if (!isNotification) responses.push({ jsonrpc: '2.0', id, error: { code: -32603, message: 'MCP 暫時無法完成' } });
    }
  }

  if (!responses.length) return cors(new Response(null, { status: 202 }));
  return cors(new Response(JSON.stringify(batch ? responses : responses[0]), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  }));
};
