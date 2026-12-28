import type { BadgeTone } from '@/components/ui/Badge';
import type { ProductionInfo } from '@/lib/api';
import type { PlanEntry, PlanFormat, PlanMode } from '@/types';

export const FORMAT_NAME: Record<PlanFormat, string> = { text: '文字', image: '圖卡', carousel: '多圖', video: '短影音' };
export const MODE_NAME: Record<PlanMode, string> = { go: 'Go 製作', external: '外部 AI 製作', existing: '自己放素材' };

export interface MakerInfo { label: string | null; hint: string | null; problem: string | null }

/** 這種形式現在會交給誰。還沒轉換的組織回 null，頁面改用原本的三種選擇。 */
export function makerOf(production: ProductionInfo | undefined, format: PlanFormat | null): MakerInfo | null {
  if (!production?.status || production.status === 'legacy') return null;
  if (production.status === 'switching') return { label: '採用這篇', hint: '組織正在切換 AI，切換完成後自動開始製作。', problem: null };
  const who = format === 'video' ? production.video : production.post;
  if (!who.name) return { label: null, hint: null, problem: who.problem };
  return {
    label: `交給${who.name === 'Go' ? ' Go ' : `「${who.name}」`}製作`,
    hint: who.name === 'Go' ? '10 分鐘內開始寫文案和做圖，完成後送待審。' : 'Go 會通知它來領取，做好後送待審。',
    problem: production.stopped,
  };
}
export const SOCIAL = ['facebook', 'instagram', 'threads'];

export function stageOf(entry: PlanEntry): { label: string; tone: BadgeTone } {
  switch (entry.stage) {
    case 'suggested': return { label: '建議', tone: 'accent' };
    case 'assigned': return {
      label: entry.feedback ? '待修改' : entry.mode === 'go' ? '等 Go 製作' : entry.mode === 'external' ? `等${entry.assigneeName ?? '外部 AI'}領取` : entry.mode === 'existing' ? '等你放素材' : '等切換完成',
      tone: 'default',
    };
    case 'working': return { label: entry.by === 'go' ? 'Go 製作中' : entry.by === 'external' ? `${entry.assigneeName ?? '外部 AI'}製作中` : '製作中', tone: 'default' };
    case 'failed': return { label: '失敗', tone: 'danger' };
    case 'review': return { label: '待審', tone: 'primary' };
    case 'revise': return { label: '待修改', tone: 'default' };
    default: return { label: '過期沒審', tone: 'danger' };
  }
}
