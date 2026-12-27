import { BrandSwitcher } from './BrandSwitcher';

/** 只在手機出現。電腦版的品牌切換在側欄，不另外佔一條。 */
export function TopBar() {
  return (
    <header className="app-topbar">
      <BrandSwitcher compact />
    </header>
  );
}
