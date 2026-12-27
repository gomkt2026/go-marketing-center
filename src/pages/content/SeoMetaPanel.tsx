import type { ContentVersion } from '@/types';

function zhLen(text?: string | null) {
  return (text || '').replace(/\s+/g, '').length;
}

export function ZhCount({ n, min, max }: { n: number; min: number; max: number }) {
  const ok = n >= min && n <= max;
  return (
    <span style={{ color: ok ? 'var(--color-text-muted)' : 'var(--color-danger)', marginLeft: 6, fontSize: 11 }}>
      {n} 字（須 {min}–{max}）
    </span>
  );
}

/** 官網文章的標題、摘要、FAQ 和發布前核對項目。 */
export function SeoMetaPanel({ meta }: { meta: NonNullable<ContentVersion['seoMeta']> }) {
  return (
    <div>
      <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>
        <div>
          <strong>title:</strong> {meta.seo_title || meta.title}
          <ZhCount n={zhLen(meta.seo_title || meta.title)} min={12} max={60} />
        </div>
        <div>
          <strong>description:</strong> {meta.description || meta.seo_description}
          <ZhCount n={zhLen(meta.description || meta.seo_description)} min={40} max={160} />
        </div>
        <div>
          <strong>seo_description:</strong> {meta.seo_description || meta.description}
          <ZhCount n={zhLen(meta.seo_description || meta.description)} min={70} max={160} />
        </div>
        <div><strong>slug:</strong> {meta.slug}</div>
        {meta.primary_keyword ? (
          <div><strong>主關鍵字:</strong> {meta.primary_keyword}</div>
        ) : null}
        {(meta.related_terms ?? meta.keywords)?.length ? (
          <div><strong>相關詞:</strong> {(meta.related_terms ?? meta.keywords)?.join('、')}</div>
        ) : null}
        {meta.category ? (
          <div><strong>分類:</strong> {meta.category}{meta.audience ? ` · ${meta.audience}` : ''}</div>
        ) : null}
        {meta.public_url ? (
          <div>
            <strong>已發佈連結:</strong>{' '}
            <a href={meta.public_url} target="_blank" rel="noreferrer">
              {meta.public_url}
            </a>
          </div>
        ) : null}
      </div>
      {meta.answer_box && (
        <div style={{ marginTop: 10, background: 'var(--color-bg-soft)', borderRadius: 8, padding: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>
            文首答案區
            <ZhCount n={zhLen(meta.answer_box)} min={80} max={150} />
          </div>
          <p style={{ fontSize: 13, lineHeight: 1.6, margin: 0 }}>{meta.answer_box}</p>
        </div>
      )}
      {!!meta.faq?.length && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>FAQ</div>
          {meta.faq?.map((f, i) => (
            <div key={i} style={{ fontSize: 12.5, marginBottom: 6 }}>
              <strong>{f.question || f.q}</strong>
              <div style={{ color: 'var(--color-text-muted)' }}>{f.answer || f.a}</div>
            </div>
          ))}
        </div>
      )}
      {!!meta.schema_recommendation?.length && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>建議 JSON-LD</div>
          <p style={{ fontSize: 12.5 }}>{meta.schema_recommendation?.join('、')}</p>
        </div>
      )}
      {!!meta.internal_links?.length && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>建議內部連結</div>
          {meta.internal_links?.map((link) => (
            <div key={`${link.anchor}-${link.href}`} style={{ fontSize: 12.5 }}>
              {link.anchor} → {link.href}
            </div>
          ))}
        </div>
      )}
      {!!meta.editorial_qa?.length && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--color-text-muted)', marginBottom: 4 }}>發布前核對</div>
          {meta.editorial_qa?.map((item) => (
            <div key={item} style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>▪ {item}</div>
          ))}
        </div>
      )}
    </div>
  );
}
