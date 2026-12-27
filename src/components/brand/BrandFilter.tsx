import { groupBrandsByOrg } from '@/lib/brand-groups';
import type { Brand } from '@/types';

/** 跨品牌頁面用的篩選。空字串代表全部品牌。 */
export function BrandFilter({ brands, value, onChange }: { brands: Brand[]; value: string; onChange: (brandId: string) => void }) {
  return (
    <select
      aria-label="篩選品牌"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      style={{ padding: '8px 10px', border: '1px solid var(--color-border)', borderRadius: 8, fontSize: 14, background: 'var(--color-surface)', maxWidth: '100%' }}
    >
      <option value="">全部品牌</option>
      {groupBrandsByOrg(brands).map((group) => (
        <optgroup key={group.name} label={group.name}>
          {group.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </optgroup>
      ))}
    </select>
  );
}
