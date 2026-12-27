// 送審工具的說明。這個檔案不 import 別的檔案，兩邊的工具清單才不會互相卡住。

export const VIDEO_KINDS = ['short_drama', 'pain_point_video', 'repair_weekly', 'tutorial'];

const PROPERTIES = {
  schedule_item_id: { type: 'string', description: '交回行程上的工作時填 get_schedule 給的 id。平台和時間會照行程，client_key 不用填。臨時送審就不要填這欄。' },
  client_key: { type: 'string', description: '臨時送審必填。這篇稿的固定編號，自己取。同一編號重送不會重複；被退回修改後，用同一編號送改好的版本。' },
  title: { type: 'string' },
  body: { type: 'string', description: '貼文內文。各平台要不同文案時，再填 facebook_body、instagram_body、threads_body。' },
  platforms: {
    type: 'array',
    items: { type: 'string', enum: ['facebook', 'instagram', 'threads'] },
    description: '要發到哪些平台，可以一次選多個。沒填就是三個都發。',
  },
  platform: { type: 'string', enum: ['threads', 'facebook', 'instagram', 'all'], description: '舊寫法，只選一個平台時可用。' },
  media: {
    type: 'array',
    maxItems: 20,
    description: '新稿的圖片和影片直接依序放這裡，照陣列順序發，不用再呼叫 attach_post_media。Facebook 最多 10 張圖或 1 支影片；圖和影片一起送時，Facebook 只放圖片。Instagram、Threads 可混放，最多 20 個。Instagram 一定要有圖片或影片。',
    items: {
      type: 'object',
      properties: {
        asset_id: { type: 'string', description: '素材庫 id。圖片用 save_image_asset、影片用 create_video_upload 取得。' },
        url: { type: 'string', description: '公開的 http(s) 檔案網址，要長期有效。跟 asset_id 擇一。' },
        kind: { type: 'string', enum: ['image', 'video'], description: '用 url 時要填。' },
      },
      additionalProperties: false,
    },
  },
  image_url: { type: 'string', description: '舊寫法，只有一張圖時可用。' },
  video_url: { type: 'string', description: '舊寫法，只有一支影片時可用。' },
  video_kind: { type: 'string', enum: VIDEO_KINDS, description: '影片類型。AI 生成的影片填 short_drama。Homigo 有影片時必填。' },
  hashtags: { type: 'array', items: { type: 'string' } },
  scheduled_at: { type: 'string', description: '希望發布的 ISO 時間，例如 2027-01-05T20:00:00+08:00。審核的人可以改。' },
  revision: { type: 'number', description: '重送退回稿時必填。帶 list_pending_posts 或 get_schedule 看到的 revision，版本不符就不覆蓋。' },
  source_urls: { type: 'array', items: { type: 'string' } },
  threads_body: { type: 'string', description: '最多 500 字' },
  facebook_body: { type: 'string' },
  instagram_body: { type: 'string', description: '最多 2200 字' },
};

/** 品牌金鑰已經綁好品牌，不用再指定。 */
export const SUBMIT_POST_TOOL = {
  name: 'submit_pending_post',
  description: '把寫好的貼文送到 GO 待審，可一次放多張圖片和影片，並同時送 Facebook、Instagram、Threads。人核准之前不會發布。也用來交回行程上領到的工作（填 schedule_item_id）。退回稿重送時請帶看到的 revision。',
  inputSchema: { type: 'object', properties: PROPERTIES, required: ['body'], additionalProperties: false },
};

/** 個人金鑰看得到多個品牌，一定要指定。 */
export const SUBMIT_POST_TOOL_WITH_BRAND = {
  ...SUBMIT_POST_TOOL,
  inputSchema: {
    ...SUBMIT_POST_TOOL.inputSchema,
    properties: { brand: { type: 'string', description: '品牌 slug，例如 fixercowork' }, ...PROPERTIES },
    required: ['brand', 'body'],
  },
};
