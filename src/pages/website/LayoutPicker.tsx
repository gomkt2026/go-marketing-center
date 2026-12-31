import { Badge } from '@/components/ui/Badge';
import type { LayoutId, WebsiteLayout } from '@/lib/api';

const NAME: Record<string, string> = {
  hero: '主視覺', features: '服務對象', services: '服務', gallery: '施工紀錄', steps: '流程', faq: '常見問題', about: '關於', latest_posts: '文章', contact: '聯絡',
};

function Row({ type }: { type: string }) {
  if (type === 'services' || type === 'features') return <div className="lt-cards"><i /><i /><i /></div>;
  if (type === 'gallery') return <div className="lt-cards lt-photos"><i /><i /><i /></div>;
  if (type === 'steps') return <div className="lt-steps"><i /><i /><i /><i /></div>;
  if (type === 'contact') return <div className="lt-form"><i /><i /><b /></div>;
  return <div className="lt-lines"><i /><i /></div>;
}

/** 四張版面卡。縮圖照實際的區塊順序畫，顏色用品牌色。 */
export function LayoutCards({ layouts, value, recommended, primary, accent, disabled, onPick }: {
  layouts: WebsiteLayout[];
  value: string | null;
  recommended?: LayoutId | null;
  primary?: string;
  accent?: string;
  disabled?: boolean;
  onPick: (id: LayoutId) => void;
}) {
  return (
    <div className="layout-cards" style={{ '--lp': primary ?? '#3A5A7C', '--la': accent ?? '#F5A623' } as React.CSSProperties}>
      {layouts.map((layout) => {
        const main = layout.sections.filter((s) => NAME[s]);
        return (
          <button key={layout.id} type="button" aria-pressed={value === layout.id} disabled={disabled} onClick={() => onPick(layout.id)}>
            <span className="layout-thumb" aria-hidden="true">
              <span className={`lt-hero ${layout.hero}`}><span><i /><i /><b /></span>{layout.hero === 'split' && <em />}</span>
              {main.filter((s) => s !== 'hero' && s !== 'latest_posts').map((s) => <Row key={s} type={s} />)}
            </span>
            <span className="layout-name">
              <strong>{layout.label}</strong>
              {recommended === layout.id && <Badge tone="success">建議</Badge>}
            </span>
            <span>適合：{layout.fit}</span>
            <small>{main.map((s) => (layout.id === 'trade' && s === 'services' ? '商品' : NAME[s])).join(' → ')}</small>
          </button>
        );
      })}
    </div>
  );
}
