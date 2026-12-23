function resolveHomigoSurface(role, source) {
  const raw = (source ?? '').trim().toLowerCase();
  if (raw === 'liff') return 'liff';
  if (raw === 'cc' || raw === 'web' || raw === 'admin') return 'cc';
  return role === 'manager' ? 'cc' : 'liff';
}

function classifyHelpQuestion(question) {
  const q = question.trim();
  if (/(股價|天氣|匯率|樂透|運勢|新聞頭條|今天吃什麼|明星八卦)/.test(q)) return 'unrelated';
  if (/(幫我改|幫我刪|幫我取消|幫我核准|幫我通過|代我)/.test(q)) return 'cannot_do';
  if (/(繳了沒|繳了嗎|有沒有繳|這個月.*繳|我的租金|我的合約|案件進度|我這間|我的房子.*繳)/.test(q)) return 'personal';
  return 'operation';
}

function parseToolPayload(rpc) {
  if (rpc.error?.message) throw new Error(rpc.error.message);
  if (rpc.result?.isError) throw new Error(rpc.result.content?.[0]?.text || 'Homigo MCP 工具失敗');
  const text = rpc.result?.content?.[0]?.text;
  if (typeof text === 'string' && text.trim()) {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && parsed.error) throw new Error(String(parsed.error));
    return parsed;
  }
  return rpc.result ?? {};
}

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`);
}

check('surface liff', resolveHomigoSurface('landlord', 'liff') === 'liff');
check('surface web->cc', resolveHomigoSurface('manager', 'web') === 'cc');
check('manager default cc', resolveHomigoSurface('manager') === 'cc');
check('landlord default liff', resolveHomigoSurface('landlord') === 'liff');

check('房東操作題', classifyHelpQuestion('我要怎麼新增物件？') === 'operation');
check('房東個人題', classifyHelpQuestion('我這間房客這個月繳了沒？') === 'personal');
check('無關題', classifyHelpQuestion('今天股價多少？') === 'unrelated');
check('房客繳租', classifyHelpQuestion('我要怎麼繳租？') === 'operation');
check('房客個人題', classifyHelpQuestion('我這個月租金繳了沒？') === 'personal');
check('代管報修', classifyHelpQuestion('報修案件怎麼派？') === 'operation');
check('不能代做', classifyHelpQuestion('幫我改合約金額') === 'cannot_do');

const parsed = parseToolPayload({
  result: {
    content: [{ type: 'text', text: '{"role":"tenant","features":[{"id":"tenant-pay-rent","title":"我要怎麼繳租、上傳憑證？"}]}' }],
  },
});
check('標準 MCP 解析', Array.isArray(parsed.features) && parsed.features[0].id === 'tenant-pay-rent');

const oldParsed = parseToolPayload({ result: { features: [{ id: 'legacy' }] } });
check('舊格式仍可讀', oldParsed.features?.[0]?.id === 'legacy');

const live = await fetch('https://housego-api.homigo.workers.dev/mcp/product-help', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
});
check('Homigo MCP 已上線且需金鑰', live.status === 401, `HTTP ${live.status}`);

const failed = checks.filter((item) => !item.ok);
if (failed.length) {
  console.error(`\n${failed.length} 項未通過`);
  process.exit(1);
}
console.log(`\n${checks.length} 項通過`);
