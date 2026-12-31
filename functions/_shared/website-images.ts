import type { Env } from './env';
import { resolvePurposeModel } from './ai';
import { ensureBrandAssetLibrary } from './brand-assets';
import { loadExistingProfile } from './brand-interview';
import { getSql } from './db';
import { loadBrandImagePromptPack } from './image-prompts';
import { runWithUsage } from './llm-usage';
import { buildBrandLibraryKey, putMedia } from './media';
import { generateImage } from './openai';

export interface WebsiteImage { id: string; name: string; url: string; ai: boolean }

/** 官網可以選的圖：素材庫現行圖片，加上官網自己產的 AI 圖。 */
export async function listWebsiteImages(env: Env, brandId: string): Promise<WebsiteImage[]> {
  await ensureBrandAssetLibrary(env).catch(() => undefined);
  const rows = await getSql(env)`
    SELECT id, name, file_url AS url, coalesce(metadata->>'source' = 'website_ai', false) AS ai FROM brand_assets
    WHERE brand_id = ${brandId}::uuid AND asset_type = 'image' AND file_url IS NOT NULL AND file_url NOT LIKE 'data:%'
      AND (asset_status = 'active' OR metadata->>'source' = 'website_ai')
    ORDER BY created_at DESC LIMIT 200
  `;
  return rows as unknown as WebsiteImage[];
}

/** 哪些位置能用 AI 圖。實績、商品、團隊、Logo 只收真實照片。 */
export function canGenerate(template: string, section: string): boolean {
  if (section === 'services') return template !== 'trade';
  return section === 'hero' || section === 'features';
}

export async function generateWebsiteImage(env: Env, brand: { id: string; slug: string }, input: {
  template: string; section: string; subject: string; hint: string; userId: string;
}): Promise<{ item: WebsiteImage }> {
  if (!canGenerate(input.template, input.section)) throw new Error('這個位置請用真實照片');
  const hero = input.section === 'hero';
  const [profile, pack, chosen] = await Promise.all([
    loadExistingProfile(env, brand.id),
    loadBrandImagePromptPack(env, brand.id, brand.slug),
    resolvePurposeModel(env, 'social_image'),
  ]);
  const subject = input.subject.trim().slice(0, 120);
  const prompt = [
    `Realistic editorial website photograph for a Taiwanese business. Business: ${(profile.industry || profile.name || '').slice(0, 200)}.`,
    subject ? `Topic of this picture: ${subject}.` : '',
    input.hint.trim() ? `The scene the owner asked for: ${input.hint.trim().slice(0, 300)}.` : 'Show one believable everyday moment of this work in Taiwan, with natural light.',
    hero
      ? 'Wide 3:2 full-bleed photograph. The main subject sits in the right half. The left half stays calm and uncluttered because page text will cover it.'
      : 'Wide 3:2 photograph with one clear subject in the center that still reads at small size.',
    `Brand look, use only for mood and colour: ${pack.photoStyle.slice(0, 900)}`,
    'These rules override the brand look: fill the whole frame with the photograph; no poster layout, no blank banner, no colour blocks, no collage, no split before-and-after view.',
    'No letters, numbers, signs, logos, watermarks, readable screens or certificates. Do not present it as a finished customer project.',
  ].filter(Boolean).join('\n');

  // 跟頭像一樣略過改寫並用 medium，避免 Pages 和瀏覽器先斷線
  const bytes = await runWithUsage({ brandId: brand.id, feature: 'website_image' }, () => generateImage(env, {
    prompt, size: '1536x1024', quality: 'medium', polish: false, timeoutMs: 75_000,
    model: env.OPENAI_IMAGE_MODEL?.trim() && chosen.model === 'gpt-image-2.5-sunburst' ? undefined : chosen.model,
  }));
  const url = await putMedia(env, buildBrandLibraryKey(brand.slug, 'jpg'), bytes, 'image/jpeg');
  await ensureBrandAssetLibrary(env).catch(() => undefined);
  const name = `官網 AI 圖｜${subject || (hero ? '主視覺' : '情境')}`.slice(0, 120);
  // 狀態設成停用：社群自動配圖只挑現行素材，這樣 AI 圖不會被當成真實照片發出去
  const rows = await getSql(env)`
    INSERT INTO brand_assets (brand_id, asset_type, name, file_url, asset_status, usage_context, metadata, uploaded_by)
    VALUES (${brand.id}::uuid, 'image', ${name}, ${url}, 'disabled', '只給官網用的 AI 圖', ${JSON.stringify({ source: 'website_ai' })}::jsonb, ${input.userId}::uuid)
    RETURNING id
  `;
  return { item: { id: (rows[0] as { id: string }).id, name, url, ai: true } };
}
