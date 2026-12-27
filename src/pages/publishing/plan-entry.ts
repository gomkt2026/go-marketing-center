import type { BadgeTone } from '@/components/ui/Badge';
import type { PlanEntry, PlanFormat, PlanMode } from '@/types';

export const FORMAT_NAME: Record<PlanFormat, string> = { text: '文字', image: '圖卡', carousel: '多圖', video: '短影音' };
export const MODE_NAME: Record<PlanMode, string> = { go: 'Go 產生', external: '外部 AI 產生', existing: '使用現有素材' };
export const SOCIAL = ['facebook', 'instagram', 'threads'];

export function stageOf(entry: PlanEntry): { label: string; tone: BadgeTone } {
  switch (entry.stage) {
    case 'suggested': return { label: '建議', tone: 'accent' };
    case 'assigned': return {
      label: entry.feedback ? '等修改' : entry.mode === 'go' ? '等 Go 產生' : entry.mode === 'external' ? '等外部 AI 領取' : '等你放素材',
      tone: 'default',
    };
    case 'working': return { label: entry.by === 'go' ? 'Go 製作中' : entry.by === 'external' ? '外部 AI 製作中' : '處理中', tone: 'default' };
    case 'failed': return { label: '產生失敗', tone: 'danger' };
    case 'review': return { label: '待審', tone: 'primary' };
    case 'revise': return { label: '等修改', tone: 'default' };
    default: return { label: '過期沒審', tone: 'danger' };
  }
}
