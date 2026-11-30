import type { PagesFunction } from '@cloudflare/workers-types';
import type { Env } from '../../_shared/env';
import { requireAuth } from '../../_shared/auth';
import { listCardPeople, requireCardGate, upsertCardPerson } from '../../_shared/card-people';
import { putMedia, toPublicMediaUrl } from '../../_shared/media';
import { error, json } from '../../_shared/response';

const MAX_BYTES = 2 * 1024 * 1024;

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const auth = await requireAuth(context.request, context.env);
  if (auth instanceof Response) return auth;
  const gate = await requireCardGate(context.request, context.env);
  if (gate) return gate;

  let form: FormData;
  try {
    form = await context.request.formData() as unknown as FormData;
  } catch {
    return error('請用照片檔重新上傳', 400);
  }

  const slug = String(form.get('slug') || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug)) return error('找不到這張名片', 404);

  const file = form.get('file');
  if (!file || typeof file === 'string') return error('請選擇一張照片', 400);
  const image = file as File;
  const mime = image.type === 'image/png' ? 'image/png' : image.type === 'image/jpeg' ? 'image/jpeg' : '';
  if (!mime) return error('照片請用 JPG 或 PNG', 400);
  if (image.size > MAX_BYTES) return error('照片請小於 2MB', 400);
  if (image.size < 1000) return error('這張照片讀不到', 400);

  try {
    const { people } = await listCardPeople(context.request, context.env);
    const person = people.find((item) => item.slug === slug);
    if (!person) return error('找不到這張名片', 404);

    const ext = mime === 'image/png' ? 'png' : 'jpg';
    const key = `card-portraits/${slug}.${ext}`;
    if (context.env.MEDIA) {
      await context.env.MEDIA.delete([`card-portraits/${slug}.jpg`, `card-portraits/${slug}.png`]);
    }
    const bytes = new Uint8Array(await image.arrayBuffer());
    const stored = await putMedia(context.env, key, bytes, mime);
    person.photo = toPublicMediaUrl(context.env, stored) || stored;
    await upsertCardPerson(context.env, person);
    return json({ ok: true, person });
  } catch (err) {
    console.error('[card-photo]', err);
    return error('照片沒有存進去，請再試一次', 500);
  }
};
