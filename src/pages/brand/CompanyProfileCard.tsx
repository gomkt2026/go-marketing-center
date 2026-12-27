import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';

type Profile = Awaited<ReturnType<typeof api.companyProfile>>['profile'];

const FIELDS: Array<{ key: keyof Profile; label: string }> = [
  { key: 'companyName', label: '公司名稱' },
  { key: 'showroom', label: '展示中心' },
  { key: 'phone', label: '電話' },
  { key: 'mobile', label: '手機' },
  { key: 'line', label: 'LINE' },
  { key: 'website', label: '官網' },
];

/** 和居家居的公司資料。 */
export function CompanyProfileCard({ slug }: { slug: string }) {
  const query = useAsyncData(() => api.companyProfile(slug), [slug]);
  const [draft, setDraft] = useState<Profile | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const form = draft ?? query.data?.profile ?? null;

  async function save() {
    if (!form) return;
    setSaving(true);
    setResult(null);
    try {
      setDraft((await api.saveCompanyProfile(slug, form)).profile);
      setResult({ ok: true, text: '已儲存' });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : '公司資料沒有存進去' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <h2 style={{ fontSize: 17, marginBottom: 12 }}>公司資料</h2>
      {query.loading && !form && <LoadingState />}
      {query.error && <ErrorState message={query.error} onRetry={query.reload} />}
      {form && (
        <div className="stack">
          <div className="brief-grid">
            {FIELDS.map((f) => (
              <label key={f.key} className="field">{f.label}
                <input value={form[f.key]} onChange={(e) => setDraft({ ...form, [f.key]: e.target.value })} />
              </label>
            ))}
          </div>
          <label className="field">補充說明
            <textarea rows={4} value={form.note} placeholder="營業時間、賞屋方式、這次簡報要強調的事。不寫價格、回本或合法保證。" onChange={(e) => setDraft({ ...form, note: e.target.value })} />
          </label>
          <div className="chip-row" style={{ alignItems: 'center' }}>
            <Button onClick={() => void save()} disabled={saving}>{saving ? '儲存中…' : '儲存公司資料'}</Button>
            {result && <span role="status" style={{ fontSize: 14, color: result.ok ? undefined : 'var(--color-danger-text)' }}>{result.text}</span>}
          </div>
        </div>
      )}
    </Card>
  );
}
