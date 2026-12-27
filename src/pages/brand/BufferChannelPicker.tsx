import type { BufferChannel } from '@/lib/api';

const PLATFORMS = [
  { id: 'facebook', label: 'Facebook' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'threads', label: 'Threads' },
] as const;

/** 平台 → 選到的頻道；空字串代表使用者選了「不使用」。 */
export type ChannelPicks = Partial<Record<BufferChannel['platform'], string>>;

export function picksOf(chosen: BufferChannel[], available: BufferChannel[]): ChannelPicks {
  return Object.fromEntries(chosen
    .filter((c) => available.some((a) => a.channelId === c.channelId))
    .map((c) => [c.platform, c.channelId]));
}

export function pickedIds(picks: ChannelPicks): string[] {
  return Object.values(picks).filter(Boolean);
}

/** 列出這把 Key 看得到的所有帳號，每個平台選一個。 */
export function BufferChannelPicker({ available, picks, onChange, disabled }: {
  available: BufferChannel[];
  picks: ChannelPicks;
  onChange: (next: ChannelPicks) => void;
  disabled?: boolean;
}) {
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {PLATFORMS.map(({ id, label }) => {
        const options = available.filter((c) => c.platform === id);
        return (
          <fieldset key={id} className="choice-list" disabled={disabled}>
            <legend>{label}</legend>
            {options.map((c) => (
              <label key={c.channelId}>
                <input type="radio" name={`buffer-${id}`} checked={picks[id] === c.channelId} onChange={() => onChange({ ...picks, [id]: c.channelId })} />
                <span>{c.name}</span>
              </label>
            ))}
            {options.length ? (
              <label>
                <input type="radio" name={`buffer-${id}`} checked={!picks[id]} onChange={() => onChange({ ...picks, [id]: '' })} />
                <span style={{ color: 'var(--color-text-muted)' }}>不發到 {label}</span>
              </label>
            ) : (
              <p style={{ fontSize: 13 }}>這把 Key 裡沒有 {label} 帳號，要先到 Buffer 後台連接。</p>
            )}
          </fieldset>
        );
      })}
    </div>
  );
}
