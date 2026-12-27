import type { Brand } from '@/types';

const UNASSIGNED = '未分組織';

/** 只影響顯示。品牌屬於哪個組織由後台資料決定，不寫死在這裡。 */
export function groupBrandsByOrg<T extends Pick<Brand, 'organizationName'>>(brands: T[]): Array<{ name: string; brands: T[] }> {
  const groups = new Map<string, T[]>();
  for (const brand of brands) {
    const name = brand.organizationName || UNASSIGNED;
    groups.set(name, [...(groups.get(name) ?? []), brand]);
  }
  return [...groups]
    .map(([name, list]) => ({ name, brands: list }))
    .sort((a, b) => Number(a.name === UNASSIGNED) - Number(b.name === UNASSIGNED) || b.brands.length - a.brands.length);
}
