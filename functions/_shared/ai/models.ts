export const AI_PURPOSES = ['support', 'seo_article', 'seo_topic', 'market_filter', 'chief'] as const;
export type AiPurpose = typeof AI_PURPOSES[number];

export const AI_MODEL_CATALOG = [
  { id: 'claude-sonnet-5-6', provider: 'anthropic', label: 'Claude Sonnet 5.6' },
  { id: 'claude-opus-5-6', provider: 'anthropic', label: 'Claude Opus 5.6' },
  { id: 'claude-fable-5-2', provider: 'anthropic', label: 'Claude Fable 5.2' },
  { id: 'claude-sonnet-5-5', provider: 'anthropic', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', provider: 'anthropic', label: 'Claude Haiku 5.5' },
  { id: 'gpt-6.3-astra', provider: 'openai', label: 'GPT-6.3 Astra' },
  { id: 'gpt-6.2-sol', provider: 'openai', label: 'GPT-6.2 Sol' },
  { id: 'gpt-4o-mini', provider: 'openai', label: 'GPT-4o mini' },
] as const;

export const DEFAULT_PURPOSE_MODEL: Record<AiPurpose, { provider: string; model: string }> = {
  support: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  seo_article: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  seo_topic: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  market_filter: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  chief: { provider: 'anthropic', model: 'claude-opus-5-6' },
};

export function catalogEntry(model: string) {
  return AI_MODEL_CATALOG.find((item) => item.id === model) ?? null;
}
