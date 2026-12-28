export const AI_PURPOSES = ['support', 'seo_article', 'seo_topic', 'market_filter', 'chief', 'social_copy', 'social_image'] as const;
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

/** 產圖用的模型。跟文字模型分開列，避免選錯。 */
export const IMAGE_MODEL_CATALOG = [
  { id: 'gpt-image-2.5-sunburst', provider: 'openai', label: 'GPT Image 2.5 Sunburst' },
] as const;

export const isImagePurpose = (purpose: AiPurpose) => purpose === 'social_image';

export const DEFAULT_PURPOSE_MODEL: Record<AiPurpose, { provider: string; model: string }> = {
  support: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  seo_article: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  seo_topic: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  market_filter: { provider: 'anthropic', model: 'claude-sonnet-5-6' },
  chief: { provider: 'anthropic', model: 'claude-opus-5-6' },
  social_copy: { provider: 'anthropic', model: 'claude-haiku-5-5' },
  social_image: { provider: 'openai', model: 'gpt-image-2.5-sunburst' },
};

export function catalogEntry(model: string) {
  return AI_MODEL_CATALOG.find((item) => item.id === model) ?? null;
}

export function imageCatalogEntry(model: string) {
  return IMAGE_MODEL_CATALOG.find((item) => item.id === model) ?? null;
}
