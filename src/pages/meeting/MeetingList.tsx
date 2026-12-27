import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/ui/PageHeader';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useBrand } from '@/context/BrandContext';
import { api } from '@/lib/api';
import { formatTaipei } from '@/lib/time';
import { useAsyncData, LoadingState, ErrorState } from '@/hooks/useAsyncData';
import type { Meeting, MeetingStatus } from '@/types';
import { MeetingDetail } from './MeetingDetail';
import { NewMeeting } from './NewMeeting';

const STATUS: Record<MeetingStatus, { label: string; tone: BadgeTone }> = {
  scheduled: { label: '還沒開始', tone: 'default' },
  in_progress: { label: '進行中', tone: 'accent' },
  concluded: { label: '已結束', tone: 'primary' },
  archived: { label: '已封存', tone: 'default' },
};

export function MeetingList() {
  const { meetingId } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { brandById, brandBySlug } = useBrand();
  const { data, loading, error, reload } = useAsyncData(() => api.meetings(), []);

  if (loading && !data) return <LoadingState />;
  if (error || !data) return <ErrorState message={error ?? '載入失敗'} onRetry={reload} />;

  const brandsOf = (m: Meeting) => {
    const slugs = m.metadata?.brandSlugs;
    if (Array.isArray(slugs)) return slugs.map((s) => brandBySlug(String(s))?.name ?? String(s)).join('、');
    return m.brandId ? brandById(m.brandId)?.name ?? '' : '';
  };

  return (
    <div>
      <PageHeader
        title="AI 會議室"
        subtitle="挑幾位品牌的 AI 人物聊一個話題。聊完可以改稿、播放聲音，或做成 Podcast。"
        actions={meetingId ? <Button onClick={() => navigate('/meetings')}>開始新的討論</Button> : undefined}
      />
      <div className="meet-layout" data-open={meetingId ? true : undefined}>
        <div className="meet-main">
          {meetingId
            ? <MeetingDetail key={meetingId} meetingId={meetingId} />
            : <NewMeeting initialTopic={params.get('topic') ?? ''} onCreated={(id) => { reload(); navigate(`/meetings/${id}`); }} />}
        </div>
        <nav className="meet-past" aria-label="過去的討論">
          <strong>過去的討論</strong>
          {!data.meetings.length && <p>還沒有討論。</p>}
          {data.meetings.map((m) => (
            <Link key={m.id} to={`/meetings/${m.id}`} aria-current={meetingId === m.id ? 'page' : undefined}>
              <span className="chip-row">
                <Badge tone={STATUS[m.status].tone}>{STATUS[m.status].label}</Badge>
                {m.metadata?.crossOrg === true && <Badge tone="accent">跨組織</Badge>}
              </span>
              <strong>{m.title}</strong>
              <small>{formatTaipei(m.createdAt)}　{brandsOf(m)}</small>
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}
