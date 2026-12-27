import type { Env } from './env';
import { getSql } from './db';

export async function logActivity(
  env: Env,
  params: {
    brandId?: string | null;
    collaborationId?: string | null;
    actorType: 'user' | 'ai_agent';
    actorUserId?: string | null;
    actorAgentId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    beforeState?: unknown;
    afterState?: unknown;
  },
): Promise<void> {
  const sql = getSql(env);
  await sql`
    INSERT INTO activity_logs (
      brand_id, collaboration_id, actor_type, actor_user_id, actor_agent_id,
      action, entity_type, entity_id, before_state, after_state
    ) VALUES (
      ${params.brandId ?? null},
      ${params.collaborationId ?? null},
      ${params.actorType},
      ${params.actorUserId ?? null},
      ${params.actorAgentId ?? null},
      ${params.action},
      ${params.entityType},
      ${params.entityId ?? null},
      ${params.beforeState ? JSON.stringify(params.beforeState) : null},
      ${params.afterState ? JSON.stringify(params.afterState) : null}
    )
  `;
}

export const ACTION_LABELS: Record<string, string> = {
  'market_signal.discovered': '發現市場情報',
  'market_signal.updated': '更新市場情報狀態',
  'proposal.created': '建立提案',
  'decision.approved': '批准決策',
  'decision.rejected': '否決提案',
  'decision.returned': '退回討論',
  'content.reviewed': '審閱內容(要求修改)',
  'content.approved': '核准內容',
  'content.generated': '生成內容草稿',
  'content.rejected': '退回內容',
  'publishing.published': '發布內容',
  'publishing.scheduled': '排程發布',
  'brand.publish_channel_changed': '切換發文方式',
  'editor.session': '開啟小編對話',
  'brand_version.published': '發布品牌版本',
  'brand_knowledge.updated': '更新品牌智慧',
  'brand_rule.created': '新增品牌規則',
  'brand_rule.updated': '更新品牌規則',
  'brand_rule.deleted': '刪除品牌規則',
  'meeting.message.created': '新增會議訊息',
  'campaign.created': '建立行銷活動',
  'event.created': '建立活動',
  'event.updated': '更新活動設定',
  'event.duplicated': '複製活動',
  'event.deleted': '刪除活動',
  'event.registration.created': '活動報名',
  'event.registration.updated': '更新報名',
  'event.registration.cancelled': '取消報名',
  'event.checked_in': '活動報到',
  'event.checkin_undo': '取消報到',
  'event.referrer.created': '新增推薦人',
  'event.referrer.updated': '更新推薦人',
  'event.referrer.deleted': '刪除推薦人',
  'social_account.updated': '更新社群帳號設定',
  'social_account.connected': '連線 Threads 帳號',
  'social_account.reconnected': '重新連線 Threads 帳號',
  'social_account.revoked': '撤銷社群帳號連線',
  'social_account.removed': '移除 Threads 帳號',
  'social_account.primary_changed': '變更 Threads 主帳號',
  'social_safety.updated': '更新社群安全政策',
  'social_safety.org_paused': '開啟組織停止開關',
  'social_safety.org_resumed': '關閉組織停止開關',
  'content.approved_for_publish': '核准並排入發布(生態系行程表)',
  'threads_reply.generated': '生成 Threads 熱門貼文回覆',
  'threads_reply.published': '發布 Threads 回覆',
  'threads_reply.skipped': '略過 Threads 回覆',
  'threads_reply.scan': '掃描 Threads 熱門貼文',
  'meeting.created': '建立會議',
  'meeting.concluded': '產生會議結論',
  'brand_rule.adopted': '採納會議結論為品牌規則',
  'agent.persona_updated': '更新小編人設',
  'meeting.plan_executed': '執行會議發文計畫',
  'video_job.created': '建立短影音工作',
  'video_job.strategy_approved': '核准短影音策略',
  'video_job.preview_approved': '核准短影音預覽',
  'video_job.preview_uploaded': '上傳短影音預覽',
  'video_job.final_uploaded': '上傳短影音定稿',
  'video_job.promoted': '短影音寫入內容中心',
  'press_coverage.created': '新增媒體報導',
  'press_coverage.converted': '轉換媒體報導入庫',
  'press_coverage.updated': '更新媒體報導',
  'press_coverage.approved': '核准媒體報導',
  'press_coverage.dismissed': '忽略媒體報導',
  'press_release.created': '新增新聞稿',
  'press_release.updated': '更新新聞稿',
  'press_release.submit': '送審新聞稿',
  'press_release.approve': '核准新聞稿',
  'press_release.return': '退回新聞稿',
  'press_release.finalize': '定稿新聞稿',
  'analytics.report_manual': '手動補登成效',
  'analytics.synced': '同步社群成效',
  'analytics.learn_requested': '產生成效學習建議',
  'learning.approved': '核准學習洞察',
  'learning.dismissed': '駁回學習洞察',
  'help.document.uploaded': '上傳客服文件',
  'help.document.updated': '更新客服文件',
  'help.document.status': '發布或下架客服文件',
  'help.document.deleted': '刪除客服文件',
  'help.chat.answered': '小幫手回答問題',
  'help.ticket.created': '客戶留資請客服聯繫',
  'help.ticket.status_changed': '更新客服工單狀態',
  'network.contact.created': '新增人脈',
  'network.contact.updated': '更新人脈',
  'network.contact.imported': '匯入人脈',
  'network.card.ocr': '名片 OCR',
  'seo.audit': '執行官網 SEO 健檢',
  'seo.auto_started': '開始自動官網長文',
  'seo.auto_published': '自動發布官網長文',
  'plan.weekly_started': '開始產生每週行程建議',
  'plan.weekly_done': '產生每週行程建議',
  'plan.weekly_failed': '每週行程建議沒有產生成功',
  'plan.item_created': '新增行程',
  'plan.item_updated': '修改行程',
  'plan.item_removed': '刪除行程',
  'plan.adopted': '採用行程建議',
  'plan.submitted': '用現有素材送審',
  'seo.auto_failed': '自動官網長文未發布',
};
