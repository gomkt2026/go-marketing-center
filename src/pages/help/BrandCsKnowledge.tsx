import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { useAuth } from '@/context/AuthContext';
import { api, ApiError, brandSettingsApi, type AgentConnector, type ReplyPolicy } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { CsKnowledgeDocument, HelpChatResult, HelpRoleOption, HelpTicket, HelpTicketStatus } from '@/types';

type Tab = 'mcp' | 'docs' | 'try' | 'tickets' | 'embed';

function officialSyncLabel(slug: string): string {
  if (slug === 'homigo') return '同步官方操作文件（21 份）';
  if (slug === 'washgo') return '同步官方操作文件（19 份）';
  return '同步官方操作文件（32 份）';
}

function officialSyncHint(slug: string): string {
  if (slug === 'homigo') return '依檔名或標題覆蓋房東／房客／代管說明，並直接發布。來源：docs/help/homigo。';
  if (slug === 'washgo') return '依檔名或標題覆蓋送洗客戶／門市員工／司機說明，並直接發布。來源：docs/help/washgo。';
  return '依檔名或標題覆蓋後勤／工班／業主說明，並直接發布。來源：docs/help/taskgo。';
}

function tabsFor(slug: string): { id: Tab; label: string }[] {
  if (slug === 'homigo') {
    return [
      { id: 'mcp', label: '產品說明' },
      { id: 'try', label: '試問' },
      { id: 'docs', label: '價格／政策／FAQ' },
      { id: 'tickets', label: '待追蹤' },
      { id: 'embed', label: '嵌入設定' },
    ];
  }
  return [
    { id: 'docs', label: '客服文件' },
    { id: 'try', label: '試問' },
    { id: 'tickets', label: '待追蹤' },
    { id: 'embed', label: '嵌入設定' },
  ];
}

const TICKET_STATUS: { id: HelpTicketStatus | ''; label: string }[] = [
  { id: 'new', label: '待聯繫' },
  { id: 'contacted', label: '已聯繫' },
  { id: 'resolved', label: '已結案' },
  { id: 'cancelled', label: '已取消' },
  { id: '', label: '全部' },
];

export function BrandCsKnowledge() {
  const { brand: slug } = useParams();
  const { brandBySlug, brandsLoading } = useBrand();
  const brand = slug ? brandBySlug(slug) : undefined;
  const [tab, setTab] = useState<Tab>(slug === 'homigo' ? 'mcp' : 'docs');

  const docsQuery = useAsyncData(() => slug ? api.helpDocuments(slug) : Promise.reject(new Error('no slug')), [slug]);
  const settingsQuery = useAsyncData(() => slug ? api.helpSettings(slug) : Promise.reject(new Error('no slug')), [slug]);
  const ticketsQuery = useAsyncData(() => slug ? api.helpTickets(slug) : Promise.reject(new Error('no slug')), [slug]);

  if (!brand) return brandsLoading ? <LoadingState /> : <Navigate to="/" replace />;
  if (docsQuery.loading || settingsQuery.loading || ticketsQuery.loading) return <LoadingState />;
  if (docsQuery.error || settingsQuery.error || ticketsQuery.error || !settingsQuery.data || !docsQuery.data || !ticketsQuery.data) {
    return (
      <ErrorState
        message={docsQuery.error ?? settingsQuery.error ?? ticketsQuery.error ?? '載入失敗'}
        onRetry={() => { docsQuery.reload(); settingsQuery.reload(); ticketsQuery.reload(); }}
      />
    );
  }

  const roles = settingsQuery.data.roles;
  const newCount = ticketsQuery.data.newCount;

  return (
    <div>
      <PageHeader
        title={`${brand.name} 品牌客服資料庫`}
        subtitle={brand.slug === 'homigo'
          ? '操作說明讀 Homigo 產品說明 MCP；價格、政策、FAQ 讀這裡的文件。不連接真實案件。'
          : '上傳操作說明後，Web／LIFF 小幫手只依文件回答。不連接真實案件。'}
        actions={newCount > 0 ? <Badge tone="danger">待聯繫 {newCount}</Badge> : undefined}
      />

      <MuseCustomerReplyCard slug={brand.slug} />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {tabsFor(brand.slug).map((t) => (
          <Button key={t.id} variant={tab === t.id ? 'primary' : 'ghost'} onClick={() => setTab(t.id)}>
            {t.label}{t.id === 'tickets' && newCount > 0 ? ` (${newCount})` : ''}
          </Button>
        ))}
      </div>

      {tab === 'mcp' && brand.slug === 'homigo' && <ProductMcpTab slug={brand.slug} />}
      {tab === 'docs' && (
        <DocsTab
          slug={brand.slug}
          roles={roles}
          documents={docsQuery.data.documents}
          onChanged={() => docsQuery.reload()}
        />
      )}
      {tab === 'try' && (
        <TryTab slug={brand.slug} roles={roles} />
      )}
      {tab === 'tickets' && (
        <TicketsTab
          slug={brand.slug}
          roles={roles}
          tickets={ticketsQuery.data.tickets}
          onChanged={() => ticketsQuery.reload()}
        />
      )}
      {tab === 'embed' && (
        <EmbedTab
          slug={brand.slug}
          brandName={brand.name}
          roles={roles}
          settings={settingsQuery.data.settings}
          sessions={settingsQuery.data.sessions}
          onChanged={() => settingsQuery.reload()}
        />
      )}
    </div>
  );
}

function ProductMcpTab({ slug }: { slug: string }) {
  const { user } = useAuth();
  const query = useAsyncData(() => api.helpProductMcp(slug), [slug]);
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (query.data?.url) setUrl(query.data.url);
  }, [query.data?.url]);

  if (query.error && !query.data) return <ErrorState message={query.error} onRetry={query.reload} />;
  if (!query.data) return <LoadingState label="載入產品說明連線…" />;
  const data = query.data;
  const canSave = user?.role === 'super_admin';

  async function run(body: { url?: string; key?: string; sync?: boolean; test?: boolean }) {
    setBusy(true); setMsg('');
    try {
      await api.saveHelpProductMcp(slug, body);
      setKey('');
      setMsg(body.sync || body.test ? '已測試並同步產品說明。' : '已儲存。');
      query.reload();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '操作失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card>
        <strong>Homigo 產品說明 MCP</strong>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
          怎麼操作以這裡同步的說明為準。金鑰在 Homigo cc-admin 產生。也可繼續用 Cloudflare 環境變數。
        </p>
        <div style={{ fontSize: 13, display: 'grid', gap: 4 }}>
          <div>狀態：{!data.configured ? '尚未串接' : data.connected ? '已連線' : data.usingCache ? 'MCP 中斷，使用最後一版說明' : '尚未同步'}</div>
          <div>版本：{data.version || '—'}</div>
          <div>上次同步：{data.lastOkAt ? new Date(data.lastOkAt).toLocaleString('zh-TW') : '—'}</div>
          <div>金鑰：{data.keySet ? '已設定' : '未設定'}{data.source === 'env' ? '（環境變數）' : data.source === 'database' ? '（後台儲存）' : ''}</div>
          {data.lastError && !data.connected && <div>原因：{data.lastError}</div>}
        </div>
      </Card>
      <Card>
        <strong>串接設定</strong>
        <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://housego-api.homigo.workers.dev/mcp/product-help" style={inputStyle} disabled={!canSave} />
          <input value={key} onChange={(e) => setKey(e.target.value)} placeholder={data.keySet ? '金鑰已設定，若要更換再貼上新金鑰' : '貼上 MCP 金鑰'} style={inputStyle} disabled={!canSave} />
          {!canSave && <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>只有集團管理者可以儲存 URL 與金鑰。</p>}
          {msg && <p style={{ fontSize: 13 }}>{msg}</p>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="primary" disabled={!canSave || busy || !url.trim()} onClick={() => void run({ url: url.trim(), key: key.trim() || undefined, test: true })}>
              {busy ? '處理中…' : '儲存並測試'}
            </Button>
            <Button variant="secondary" disabled={busy || !data.configured} onClick={() => void run({ sync: true })}>
              立即同步
            </Button>
          </div>
        </div>
      </Card>
      <Card>
        <strong>已同步功能</strong>
        {data.docs.length === 0 && <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>還沒有同步到說明。先儲存並測試。</p>}
        {data.docs.map((doc) => (
          <div key={`${doc.role}-${doc.surface}-${doc.featureId}`} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', fontSize: 13 }}>
            <div style={{ fontWeight: 600 }}>{doc.title}</div>
            <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
              {doc.role} · {doc.surface} · {doc.pagePath || '無路徑'} · {doc.version}
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}

function DocsTab({ slug, roles, documents, onChanged }: {
  slug: string;
  roles: HelpRoleOption[];
  documents: CsKnowledgeDocument[];
  onChanged: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [pagePaths, setPagePaths] = useState('');
  const [pickedRoles, setPickedRoles] = useState<string[]>(roles[0] ? [roles[0].id] : []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState<Record<string, { title: string; text: string; roles: string[]; paths: string }>>({});

  function toggleRole(id: string, list: string[], set: (v: string[]) => void) {
    set(list.includes(id) ? list.filter((r) => r !== id) : [...list, id]);
  }

  async function syncOfficial() {
    setBusy(true); setMessage('');
    try {
      const res = await api.seedHelpDocuments(slug);
      setMessage(`已同步 ${res.upserted.length} 份官方操作文件（新增 ${res.created}、更新 ${res.updated}），並直接發布。`);
      onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '同步失敗');
    } finally {
      setBusy(false);
    }
  }

  async function upload() {
    if (!file || !pickedRoles.length) return;
    setBusy(true); setMessage('');
    try {
      const res = await api.uploadHelpDocument(slug, { file, title: title.trim() || undefined, roles: pickedRoles, pagePaths });
      setMessage(res.extractError ? `已存檔，但抽取失敗：${res.extractError}` : '已上傳並抽出正文，請核對後發布。');
      setFile(null); setTitle('');
      onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '上傳失敗');
    } finally {
      setBusy(false);
    }
  }

  function draftOf(doc: CsKnowledgeDocument) {
    return editing[doc.id] ?? {
      title: doc.title,
      text: doc.extractedText ?? '',
      roles: doc.roles,
      paths: doc.pagePaths.join(', '),
    };
  }

  async function save(doc: CsKnowledgeDocument, publish?: 'published' | 'draft' | 'archived') {
    const d = draftOf(doc);
    setBusy(true); setMessage('');
    try {
      await api.updateHelpDocument(slug, doc.id, {
        title: d.title,
        extractedText: d.text,
        roles: d.roles,
        pagePaths: d.paths.split(/[\n,]/).map((s) => s.trim()).filter(Boolean),
        publishStatus: publish,
      });
      setEditing((prev) => { const next = { ...prev }; delete next[doc.id]; return next; });
      setMessage(publish === 'published' ? '已發布，前台小幫手可以使用。' : publish === 'draft' ? '已下架為草稿。' : '已儲存。');
      onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  }

  async function remove(doc: CsKnowledgeDocument) {
    if (!confirm(`確定刪除「${doc.title}」？原檔紀錄會從資料庫移除。`)) return;
    setBusy(true);
    try {
      await api.deleteHelpDocument(slug, doc.id);
      onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '刪除失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card>
        <strong style={{ display: 'block', marginBottom: 8 }}>上傳客服文件</strong>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', margin: '0 0 12px' }}>
          接受 MD／TXT／PDF／Word（.docx）。抽出的是操作正文，不會進品牌行銷知識庫。發布後該角色的小幫手才能引用。
        </p>
        {(slug === 'taskgo' || slug === 'washgo') && (
          <div style={{ marginBottom: 12 }}>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void syncOfficial()}
            >
              {busy ? '同步中…' : officialSyncLabel(slug)}
            </Button>
            <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '6px 0 0' }}>
              {officialSyncHint(slug)}
            </p>
          </div>
        )}
        {slug === 'homigo' && (
          <p style={{ fontSize: 12, color: 'var(--color-text-muted)', margin: '0 0 12px' }}>
            Homigo 操作步驟以「產品說明」MCP 為準。這裡只放價格、政策、FAQ。舊的 21 份操作文件若還在，可能已過期。
          </p>
        )}
        {message && <p style={{ fontSize: 13, color: 'var(--color-primary-dark)' }}>{message}</p>}
        <div style={{ display: 'grid', gap: 8 }}>
          <input placeholder="標題（選填，空白則用檔名）" value={title} onChange={(e) => setTitle(e.target.value)} style={inputStyle} />
          <input type="file" accept=".md,.txt,.pdf,.docx,text/markdown,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <input placeholder="相關畫面路徑（選填，逗號分隔，例如 /liff/repair）" value={pagePaths} onChange={(e) => setPagePaths(e.target.value)} style={inputStyle} />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            {roles.map((r) => (
              <label key={r.id} style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={pickedRoles.includes(r.id)} onChange={() => toggleRole(r.id, pickedRoles, setPickedRoles)} />
                {r.label}
              </label>
            ))}
          </div>
          <Button variant="primary" disabled={!file || !pickedRoles.length || busy} onClick={() => void upload()} style={{ justifySelf: 'start' }}>
            {busy ? '處理中…' : '+ 上傳並抽出正文'}
          </Button>
        </div>
      </Card>

      {documents.map((doc) => {
        const d = draftOf(doc);
        return (
          <Card key={doc.id}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
              <Badge tone={doc.publishStatus === 'published' ? 'success' : 'default'}>
                {doc.publishStatus === 'published' ? '已發布' : doc.publishStatus === 'archived' ? '已封存' : '草稿'}
              </Badge>
              <Badge tone={doc.extractStatus === 'ready' ? 'primary' : doc.extractStatus === 'failed' ? 'danger' : 'accent'}>
                {doc.extractStatus === 'ready' ? '已抽正文' : doc.extractStatus === 'failed' ? '抽取失敗' : '處理中'}
              </Badge>
              {doc.roles.map((r) => <Badge key={r} tone="secondary">{roles.find((x) => x.id === r)?.label ?? r}</Badge>)}
            </div>
            <input value={d.title} onChange={(e) => setEditing((p) => ({ ...p, [doc.id]: { ...d, title: e.target.value } }))} style={{ ...inputStyle, fontWeight: 700, marginBottom: 8 }} />
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              {roles.map((r) => (
                <label key={r.id} style={{ fontSize: 12, display: 'flex', gap: 4, alignItems: 'center' }}>
                  <input type="checkbox" checked={d.roles.includes(r.id)} onChange={() => {
                    const next = d.roles.includes(r.id) ? d.roles.filter((x) => x !== r.id) : [...d.roles, r.id];
                    setEditing((p) => ({ ...p, [doc.id]: { ...d, roles: next } }));
                  }} />
                  {r.label}
                </label>
              ))}
            </div>
            <input
              placeholder="相關畫面路徑"
              value={d.paths}
              onChange={(e) => setEditing((p) => ({ ...p, [doc.id]: { ...d, paths: e.target.value } }))}
              style={{ ...inputStyle, marginBottom: 8 }}
            />
            <textarea
              value={d.text}
              onChange={(e) => setEditing((p) => ({ ...p, [doc.id]: { ...d, text: e.target.value } }))}
              style={{ ...inputStyle, minHeight: 160, whiteSpace: 'pre-wrap' }}
            />
            {doc.fileUrl && (
              <a href={doc.fileUrl} target="_blank" rel="noreferrer" style={{ fontSize: 12, display: 'inline-block', marginTop: 8 }}>
                下載原檔 {doc.fileName}
              </a>
            )}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
              <Button variant="secondary" disabled={busy} onClick={() => void save(doc)}>儲存草稿</Button>
              {doc.publishStatus !== 'published' && (
                <Button variant="primary" disabled={busy || doc.extractStatus !== 'ready'} onClick={() => void save(doc, 'published')}>發布</Button>
              )}
              {doc.publishStatus === 'published' && (
                <Button variant="ghost" disabled={busy} onClick={() => void save(doc, 'draft')}>下架</Button>
              )}
              <Button variant="danger" disabled={busy} onClick={() => void remove(doc)}>刪除</Button>
            </div>
          </Card>
        );
      })}
      {documents.length === 0 && <Card><p style={{ color: 'var(--color-text-muted)' }}>尚未上傳客服文件。先上傳一份，該角色的小幫手就能開始回答。</p></Card>}
    </div>
  );
}

const TRY_PRESETS: Record<string, string[]> = {
  landlord: ['我要怎麼新增物件？', '我這間房客這個月繳了沒？', '今天股價多少？'],
  tenant: ['我要怎麼繳租？', '我這個月租金繳了沒？'],
  manager: ['報修案件怎麼派？', '幫我改合約金額'],
};

function replyStatus(answered?: boolean, kind?: HelpChatResult['questionKind']): string {
  if (kind === 'unrelated') return '無關題';
  if (answered) return '已回答';
  if (kind === 'personal' || kind === 'cannot_do') return '需留資';
  return '找不到';
}

function TryTab({ slug, roles }: { slug: string; roles: HelpRoleOption[] }) {
  const [role, setRole] = useState(roles[0]?.id ?? '');
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msgs, setMsgs] = useState<Array<{
    role: 'user' | 'assistant';
    content: string;
    citations?: { title: string }[];
    answered?: boolean;
    questionKind?: HelpChatResult['questionKind'];
    sources?: HelpChatResult['sources'];
  }>>([]);

  async function send(text?: string) {
    const message = (text ?? input).trim();
    if (!message || !role) return;
    setBusy(true); setErr(''); setInput('');
    setMsgs((m) => [...m, { role: 'user', content: message }]);
    try {
      const res: HelpChatResult = await api.helpChat(slug, { role, message, sessionId });
      setSessionId(res.sessionId);
      setMsgs((m) => [...m, {
        role: 'assistant',
        content: res.answer,
        citations: res.citations,
        answered: res.answered,
        questionKind: res.questionKind,
        sources: res.sources,
      }]);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : '試問失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>試問並確認回覆</strong>
        <select value={role} onChange={(e) => { setRole(e.target.value); setSessionId(undefined); setMsgs([]); }} style={inputStyle}>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
      </div>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginTop: 0 }}>
        {slug === 'homigo' ? '會讀這個角色的 MCP 說明，以及 GO 的價格／政策／FAQ。' : '只會讀這個角色已發布的客服文件。'}
        送出後會顯示完整回覆、是否已回答、引用來源。
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {(TRY_PRESETS[role] ?? []).map((q) => (
          <Button key={q} variant="ghost" disabled={busy} onClick={() => void send(q)}>{q}</Button>
        ))}
      </div>
      <div style={{ display: 'grid', gap: 8, minHeight: 240, marginBottom: 12 }}>
        {msgs.length === 0 && <p style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>選角色後輸入問題，或按上方驗收題。</p>}
        {msgs.map((m, i) => (
          <div key={i} style={{ ...cardBoxStyle, background: m.role === 'user' ? 'var(--color-primary-soft)' : 'var(--color-bg)' }}>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 4 }}>
              {m.role === 'user' ? `你 · ${roles.find((r) => r.id === role)?.label ?? role}` : `小幫手 · ${replyStatus(m.answered, m.questionKind)}`}
            </div>
            <div style={{ whiteSpace: 'pre-wrap', fontSize: 14 }}>{m.content}</div>
            {!!m.sources?.length && (
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 6 }}>
                來源：{m.sources.map((s) => `${s.kind === 'mcp' ? 'MCP' : 'GO 文件'}《${s.title}》`).join('、')}
              </div>
            )}
            {!m.sources?.length && !!m.citations?.length && (
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 6 }}>依 {m.citations.map((c) => `《${c.title}》`).join('、')}</div>
            )}
          </div>
        ))}
      </div>
      {err && <p style={{ color: '#B85454', fontSize: 13 }}>{err}</p>}
      <div style={{ display: 'flex', gap: 8 }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void send(); }} placeholder="例如：報修送出後要去哪裡看進度？" style={inputStyle} />
        <Button variant="primary" disabled={busy || !input.trim()} onClick={() => void send()}>{busy ? '…' : '送出'}</Button>
      </div>
      <div style={{ ...cardBoxStyle, marginTop: 16 }}>
        <strong style={{ fontSize: 13 }}>留資表單預覽</strong>
        <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>前台必填：姓名、電話、諮詢問題。LINE、Email 選填。</p>
        <div style={{ display: 'grid', gap: 6 }}>
          <input disabled placeholder="姓名（必填）" style={inputStyle} />
          <input disabled placeholder="電話（必填）" style={inputStyle} />
          <textarea disabled placeholder="諮詢問題（必填）" style={{ ...inputStyle, minHeight: 64 }} />
        </div>
      </div>
    </Card>
  );
}

function TicketsTab({ slug, roles, tickets, onChanged }: {
  slug: string;
  roles: HelpRoleOption[];
  tickets: HelpTicket[];
  onChanged: () => void;
}) {
  const [filter, setFilter] = useState<HelpTicketStatus | ''>('new');
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => filter ? tickets.filter((t) => t.status === filter) : tickets, [tickets, filter]);

  async function setStatus(id: string, status: HelpTicketStatus) {
    setBusy(true);
    try {
      await api.updateHelpTicket(slug, id, { status, followupNote: note || undefined });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {TICKET_STATUS.map((s) => (
          <Button key={s.id || 'all'} variant={filter === s.id ? 'primary' : 'ghost'} onClick={() => setFilter(s.id)}>
            {s.label}
          </Button>
        ))}
      </div>
      {shown.map((t) => (
        <Card key={t.id} hoverable onClick={() => { setOpenId(openId === t.id ? null : t.id); setNote(t.followupNote ?? ''); setReply(t.staffReply ?? ''); }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div>
              <strong>{t.name}</strong>
              <span style={{ marginLeft: 8, fontSize: 13, color: 'var(--color-text-muted)' }}>{t.phone}</span>
              <div style={{ fontSize: 13, marginTop: 4 }}>諮詢問題：{t.requestNote}</div>
            </div>
            <Badge tone={t.status === 'new' ? 'danger' : t.status === 'contacted' ? 'accent' : 'default'}>
              {TICKET_STATUS.find((s) => s.id === t.status)?.label ?? t.status}
            </Badge>
          </div>
          <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 4 }}>
            {roles.find((r) => r.id === t.role)?.label ?? t.role} · {t.source} · {new Date(t.createdAt).toLocaleString('zh-TW')}
          </div>
          {openId === t.id && (
            <div style={{ marginTop: 12, display: 'grid', gap: 8 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ fontSize: 13 }}>Email：{t.email || '—'}　LINE：{t.lineId || '—'}</div>
              {t.pagePath && <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>頁面 {t.pagePath}</div>}
              {t.transcriptSnapshot.length > 0 && (
                <div style={{ ...cardBoxStyle, fontSize: 12, maxHeight: 180, overflow: 'auto' }}>
                  {t.transcriptSnapshot.map((m, i) => (
                    <div key={i} style={{ marginBottom: 6 }}><b>{m.role === 'user' ? '用戶' : '小幫手'}</b> {m.content}</div>
                  ))}
                </div>
              )}
              <textarea placeholder="客服回覆（使用者回到小幫手看得到）" value={reply} onChange={(e) => setReply(e.target.value)} style={{ ...inputStyle, minHeight: 88 }} />
              <textarea placeholder="內部備註（客戶看不到）" value={note} onChange={(e) => setNote(e.target.value)} style={{ ...inputStyle, minHeight: 72 }} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Button
                  variant="primary"
                  disabled={busy || !reply.trim()}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api.updateHelpTicket(slug, t.id, { staffReply: reply.trim(), followupNote: note || undefined, status: 'contacted' });
                      onChanged();
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  送出回覆
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy || !t.staffReply || Boolean(t.learnedDocumentId)}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await api.learnHelpTicket(slug, t.id);
                      onChanged();
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {t.learnedDocumentId ? '已納入學習草稿' : '納入客服學習'}
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => void setStatus(t.id, 'contacted')}>已聯繫</Button>
                <Button variant="primary" disabled={busy} onClick={() => void setStatus(t.id, 'resolved')}>已結案</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void setStatus(t.id, 'cancelled')}>取消</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void setStatus(t.id, 'new')}>回到待聯繫</Button>
              </div>
            </div>
          )}
        </Card>
      ))}
      {shown.length === 0 && <Card><p style={{ color: 'var(--color-text-muted)' }}>這個篩選目前沒有工單。</p></Card>}
    </div>
  );
}

function EmbedTab({ slug, brandName, roles, settings, sessions, onChanged }: {
  slug: string;
  brandName: string;
  roles: HelpRoleOption[];
  settings: { widgetKey: string; welcomeByRole: Record<string, string>; origins: string[] };
  sessions: { id: string; role: string; pagePath: string | null; source: string; createdAt: string; preview: string }[];
  onChanged: () => void;
}) {
  const [origins, setOrigins] = useState(settings.origins.join('\n'));
  const [welcome, setWelcome] = useState<Record<string, string>>(settings.welcomeByRole);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const host = typeof window !== 'undefined' ? window.location.origin : '';
  const snippet = `<script src="${host}/api/public/help/widget" data-brand="${slug}" data-role="${roles[0]?.id ?? 'user'}" data-key="${settings.widgetKey}" data-page-path="/"></script>`;

  async function save(rotate = false) {
    setBusy(true); setMsg('');
    try {
      await api.updateHelpSettings(slug, {
        origins: origins.split(/\n/).map((s) => s.trim()).filter(Boolean),
        welcomeByRole: welcome,
        rotateKey: rotate,
      });
      setMsg(rotate ? '已更換 widget key，請更新產品系統的 script。' : '已儲存嵌入設定。');
      onChanged();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <Card>
        <strong style={{ display: 'block', marginBottom: 8 }}>嵌入產品系統</strong>
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
          把這段放到 {brandName} Web 或 LIFF。LIFF 請加 <code>data-source="liff"</code>，並依頁面改 <code>data-role</code> 與 <code>data-page-path</code>。
        </p>
        <textarea readOnly value={snippet} style={{ ...inputStyle, minHeight: 90, fontFamily: 'ui-monospace, monospace', fontSize: 12 }} />
        <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>白名單留空 = 不限制來源。建議至少加上產品網域與 https://liff.line.me</p>
        <textarea value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder={'https://app.taskgo.com.tw\nhttps://liff.line.me'} style={{ ...inputStyle, minHeight: 90 }} />
        {roles.map((r) => (
          <div key={r.id} style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, marginBottom: 4 }}>{r.label} 歡迎句</div>
            <input value={welcome[r.id] ?? ''} onChange={(e) => setWelcome((w) => ({ ...w, [r.id]: e.target.value }))} placeholder={`${r.label} 專用招呼`} style={inputStyle} />
          </div>
        ))}
        {msg && <p style={{ fontSize: 13 }}>{msg}</p>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
          <Button variant="primary" disabled={busy} onClick={() => void save(false)}>儲存</Button>
          <Button variant="ghost" disabled={busy} onClick={() => void save(true)}>更換 widget key</Button>
          <Button variant="secondary" onClick={() => {
            document.getElementById('go-help-widget')?.remove();
            document.querySelectorAll('script[data-go-help]').forEach((n) => n.remove());
            const s = document.createElement('script');
            s.src = `${host}/api/public/help/widget`;
            s.setAttribute('data-go-help', '1');
            s.setAttribute('data-brand', slug);
            s.setAttribute('data-role', roles[0]?.id ?? 'user');
            s.setAttribute('data-key', settings.widgetKey);
            s.setAttribute('data-page-path', `/${slug}/help`);
            document.body.appendChild(s);
          }}>在本頁預覽小幫手</Button>
        </div>
      </Card>
      <Card>
        <strong style={{ display: 'block', marginBottom: 8 }}>最近對話</strong>
        {sessions.length === 0 && <p style={{ color: 'var(--color-text-muted)', fontSize: 13 }}>還沒有前台對話。</p>}
        {sessions.map((s) => (
          <div key={s.id} style={{ padding: '8px 0', borderTop: '1px solid var(--color-border)', fontSize: 13 }}>
            <div style={{ color: 'var(--color-text-muted)', fontSize: 12 }}>
              {roles.find((r) => r.id === s.role)?.label ?? s.role} · {s.source} · {new Date(s.createdAt).toLocaleString('zh-TW')}
            </div>
            {s.preview || '（尚無提問）'}
          </div>
        ))}
      </Card>
    </div>
  );
}

const cardBoxStyle: CSSProperties = {
  border: '1px solid var(--color-border)', borderRadius: 10, padding: 14, background: 'var(--color-bg)',
};

const inputStyle: CSSProperties = {
  width: '100%', padding: '7px 12px', borderRadius: 8, border: '1px solid var(--color-border)',
  fontSize: 13, fontFamily: 'inherit', boxSizing: 'border-box',
};

const REPLY_POLICY_LABEL: Record<ReplyPolicy, string> = {
  review_all: '每則都要人確認',
  review_risky: '一般問題自動回，有風險才給人看',
  auto: '除了高風險都自動回',
};

function MuseCustomerReplyCard({ slug }: { slug: string }) {
  const [connectors, setConnectors] = useState<AgentConnector[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const data = await brandSettingsApi.connectors(slug);
    setConnectors(data.connectors);
  };

  useEffect(() => { void load().catch(() => setMessage('客服回覆設定載入失敗')); }, [slug]);

  const save = async (connector: AgentConnector, patch: { canReply?: boolean; replyPolicy?: ReplyPolicy }) => {
    setBusy(true);
    setMessage('');
    try {
      await brandSettingsApi.saveConnector(slug, {
        agent: connector.agent,
        canReply: patch.canReply ?? connector.canReply,
        replyPolicy: patch.replyPolicy ?? connector.replyPolicy,
      });
      await load();
      setMessage('已儲存回覆客人設定。答案仍由 GO 客服資料庫產生，使用 GO 自己的模型。');
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : '儲存失敗');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ marginBottom: 16 }}>
      <strong style={{ fontSize: 14 }}>讓 Muse／Grokbot 回覆客人</strong>
      <p style={{ fontSize: 13, marginTop: 6, color: 'var(--color-text-muted)' }}>
        這是客服：別人來留言或私訊時，Agent 呼叫 GO 查客服資料庫。答案使用 GO 自己的模型 token。Threads 海巡請到品牌設定。
      </p>
      {connectors.length === 0 && <p style={{ fontSize: 13 }}>這個品牌還沒接 Muse 或 Grokbot。</p>}
      {connectors.map((connector) => (
        <div key={connector.id} style={{ display: 'grid', gap: 8, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--color-border)' }}>
          <label style={{ fontSize: 14 }}>
            <input
              type="checkbox"
              checked={connector.canReply}
              disabled={busy}
              onChange={(e) => void save(connector, { canReply: e.target.checked })}
            /> 讓 {connector.agent === 'muse' ? 'Muse' : 'Grokbot'} 回覆客人
          </label>
          {connector.canReply && (
            <label style={{ fontSize: 13, display: 'grid', gap: 4 }}>
              回覆規則
              <select
                value={connector.replyPolicy}
                disabled={busy}
                onChange={(e) => void save(connector, { replyPolicy: e.target.value as ReplyPolicy })}
                style={inputStyle}
              >
                {(Object.keys(REPLY_POLICY_LABEL) as ReplyPolicy[]).map((p) => (
                  <option key={p} value={p}>{REPLY_POLICY_LABEL[p]}</option>
                ))}
              </select>
            </label>
          )}
        </div>
      ))}
      {message && <p style={{ fontSize: 13, marginTop: 10 }}>{message}</p>}
    </Card>
  );
}
