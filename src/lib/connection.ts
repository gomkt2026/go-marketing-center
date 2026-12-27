import type { BadgeTone } from '@/components/ui/Badge';
import type { ConnectionState } from '@/lib/api';

/** 狀態由後端統一計算，這裡只管怎麼顯示。 */
export const CONNECTION_LABEL: Record<ConnectionState, { label: string; tone: BadgeTone }> = {
  connected: { label: '已連上', tone: 'success' },
  not_set: { label: '還沒連', tone: 'default' },
  unchecked: { label: '尚未測試', tone: 'accent' },
  key_invalid: { label: 'Key 無效', tone: 'danger' },
  no_channel: { label: '還沒綁帳號', tone: 'accent' },
  needs_reconnect: { label: '需要重新連線', tone: 'danger' },
};

export const CHANNEL_LABEL = { go: 'Go 直接發文', buffer: 'Buffer 發文' } as const;

export function channelName(value: string | null): string {
  return value === 'go' || value === 'buffer' ? CHANNEL_LABEL[value] : '未知';
}
