import type { Env } from './env';

export interface SearchConsoleRow {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export async function loadHomigoSearchConsole(env: Env): Promise<{
  connected: boolean;
  siteUrl: string | null;
  rows: SearchConsoleRow[];
  gap: string | null;
}> {
  const siteUrl = env.HOMIGO_GSC_SITE_URL?.trim() || null;
  const token = env.GOOGLE_GSC_ACCESS_TOKEN?.trim() || null;
  if (!siteUrl || !token) {
    return {
      connected: false,
      siteUrl,
      rows: [],
      gap: '尚未接上 Homigo 官網 Search Console，選題還不能用真實搜尋字詞。',
    };
  }
  try {
    const end = new Date();
    const start = new Date(Date.now() - 28 * 24 * 60 * 60 * 1000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const res = await fetch(
      `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          startDate: fmt(start),
          endDate: fmt(end),
          dimensions: ['query'],
          rowLimit: 20,
        }),
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) {
      return { connected: false, siteUrl, rows: [], gap: `Search Console 讀取失敗（${res.status}）` };
    }
    const data = await res.json() as { rows?: Array<{ keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }> };
    return {
      connected: true,
      siteUrl,
      rows: (data.rows ?? []).map((row) => ({
        query: row.keys?.[0] ?? '',
        clicks: Number(row.clicks ?? 0),
        impressions: Number(row.impressions ?? 0),
        ctr: Number(row.ctr ?? 0),
        position: Number(row.position ?? 0),
      })).filter((row) => row.query),
      gap: null,
    };
  } catch (e) {
    return {
      connected: false,
      siteUrl,
      rows: [],
      gap: e instanceof Error ? e.message : 'Search Console 暫時無法讀取',
    };
  }
}
