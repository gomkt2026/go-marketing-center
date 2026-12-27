import { Suspense, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { MetaProvider } from '@/context/MetaContext';
import { BrandProvider, useBrand } from '@/context/BrandContext';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { AppShell } from '@/components/layout/AppShell';
import { RouteBrandSync } from '@/components/layout/RouteBrandSync';
import { LoadingState } from '@/hooks/useAsyncData';
import { lazyPage } from '@/lib/lazy-page';
import { Login } from '@/pages/Login';
import { HomeRedirect } from '@/pages/HomeRedirect';
import { LocaleProvider, useCopy } from '@/pages/public/locale';

const Dashboard = lazyPage(() => import('@/pages/Dashboard'), 'Dashboard');
const BrandWorkspace = lazyPage(() => import('@/pages/brand/BrandWorkspace'), 'BrandWorkspace');
const BrandChief = lazyPage(() => import('@/pages/brand/BrandChief'), 'BrandChief');
const OrgChief = lazyPage(() => import('@/pages/chief/OrgChief'), 'OrgChief');
const PlatformChief = lazyPage(() => import('@/pages/chief/PlatformChief'), 'PlatformChief');
const BbboxCenter = lazyPage(() => import('@/pages/brand/BbboxCenter'), 'BbboxCenter');
const BrandIntelligence = lazyPage(() => import('@/pages/brand/BrandIntelligence'), 'BrandIntelligence');
const MarketIntelligence = lazyPage(() => import('@/pages/brand/MarketIntelligence'), 'MarketIntelligence');
const Trending = lazyPage(() => import('@/pages/trending/Trending'), 'Trending');
const MeetingList = lazyPage(() => import('@/pages/meeting/MeetingList'), 'MeetingList');
const DecisionCenter = lazyPage(() => import('@/pages/decision/DecisionCenter'), 'DecisionCenter');
const CollaborationList = lazyPage(() => import('@/pages/collaboration/CollaborationList'), 'CollaborationList');
const EcosystemSchedule = lazyPage(() => import('@/pages/collaboration/EcosystemSchedule'), 'EcosystemSchedule');
const Campaigns = lazyPage(() => import('@/pages/campaign/Campaigns'), 'Campaigns');
const ReviewCenter = lazyPage(() => import('@/pages/content/ReviewCenter'), 'ReviewCenter');
const Podcast = lazyPage(() => import('@/pages/podcast/Podcast'), 'PodcastHub');
const BrandPodcast = lazyPage(() => import('@/pages/podcast/Podcast'), 'BrandPodcast');
const Shorts = lazyPage(() => import('@/pages/shorts/Shorts'), 'Shorts');
const HomigoTutorials = lazyPage(() => import('@/pages/shorts/HomigoTutorials'), 'HomigoTutorials');
const Publishing = lazyPage(() => import('@/pages/publishing/Publishing'), 'Publishing');
const Schedule = lazyPage(() => import('@/pages/publishing/Schedule'), 'Schedule');
const ThreadsReplies = lazyPage(() => import('@/pages/publishing/ThreadsReplies'), 'ThreadsReplies');
const Analytics = lazyPage(() => import('@/pages/analytics/Analytics'), 'Analytics');
const Learning = lazyPage(() => import('@/pages/learning/Learning'), 'Learning');
const Timeline = lazyPage(() => import('@/pages/timeline/Timeline'), 'Timeline');
const Settings = lazyPage(() => import('@/pages/settings/Settings'), 'Settings');
const McpConnect = lazyPage(() => import('@/pages/settings/McpConnect'), 'McpConnect');
const MetaThreadsPlaybook = lazyPage(() => import('@/pages/settings/MetaThreadsPlaybook'), 'MetaThreadsPlaybook');
const SocialAccounts = lazyPage(() => import('@/pages/settings/SocialAccounts'), 'SocialAccounts');
const AiPersona = lazyPage(() => import('@/pages/brand/AiPersona'), 'AiPersona');
const EventList = lazyPage(() => import('@/pages/event/EventList'), 'EventList');
const EventDetail = lazyPage(() => import('@/pages/event/EventDetail'), 'EventDetail');
const EventRegister = lazyPage(() => import('@/pages/public/EventRegister'), 'EventRegister');
const EventTicket = lazyPage(() => import('@/pages/public/EventTicket'), 'EventTicket');
const EventDesk = lazyPage(() => import('@/pages/public/EventDesk'), 'EventDesk');
const CheckinEntry = lazyPage(() => import('@/pages/public/CheckinEntry'), 'CheckinEntry');
const CheckinScan = lazyPage(() => import('@/pages/public/CheckinScan'), 'CheckinScan');
const PrivacyPolicy = lazyPage(() => import('@/pages/public/PrivacyPolicy'), 'PrivacyPolicy');
const BrandCsKnowledge = lazyPage(() => import('@/pages/help/BrandCsKnowledge'), 'BrandCsKnowledge');
const BrandNetwork = lazyPage(() => import('@/pages/network/BrandNetwork'), 'BrandNetwork');
const BrandGeo = lazyPage(() => import('@/pages/geo/BrandGeo'), 'BrandGeo');
const BrandSeo = lazyPage(() => import('@/pages/seo/BrandSeo'), 'BrandSeo');
const PostingTimes = lazyPage(() => import('@/pages/brand/PostingTimes'), 'PostingTimes');
const BrandBriefings = lazyPage(() => import('@/pages/brand/BrandBriefings'), 'BrandBriefings');
const Landing = lazyPage(() => import('@/pages/public/Landing'), 'Landing');
const GoPosting = lazyPage(() => import('@/pages/public/site/GoPosting'), 'GoPosting');
const Proof = lazyPage(() => import('@/pages/public/site/Proof'), 'Proof');
const Show = lazyPage(() => import('@/pages/public/site/Show'), 'Show');
const Jiangcheng = lazyPage(() => import('@/pages/public/site/Jiangcheng'), 'Jiangcheng');
const Center = lazyPage(() => import('@/pages/public/site/Center'), 'Center');
const GameSeasons = lazyPage(() => import('@/pages/settings/GameSeasons'), 'GameSeasons');
const TokenSpend = lazyPage(() => import('@/pages/settings/TokenSpend'), 'TokenSpend');
const AiModels = lazyPage(() => import('@/pages/settings/AiModels'), 'AiModels');
const Inquiries = lazyPage(() => import('@/pages/inquiries/Inquiries'), 'Inquiries');
const BriefingHub = lazyPage(() => import('@/pages/briefings/BriefingHub'), 'BriefingHub');
const BriefingPlay = lazyPage(() => import('@/pages/briefings/BriefingPlay'), 'BriefingPlay');
const BriefingFilm = lazyPage(() => import('@/pages/briefings/BriefingFilm'), 'BriefingFilm');
const CrewDirectory = lazyPage(() => import('@/pages/public/crews/Crews'), 'CrewDirectory');
const CrewProfile = lazyPage(() => import('@/pages/public/crews/Crews'), 'CrewProfile');
const CrewVideos = lazyPage(() => import('@/pages/crews/CrewVideos'), 'CrewVideos');
const CrewLeads = lazyPage(() => import('@/pages/crews/CrewLeads'), 'CrewLeads');
const CrewVideoRequests = lazyPage(() => import('@/pages/crews/CrewVideoRequests'), 'CrewVideoRequests');
const Office = lazyPage(() => import('@/pages/office/Office'), 'Office');
const OfficeLive = lazyPage(() => import('@/pages/office/Office'), 'OfficeLive');
const AdminTools = lazyPage(() => import('@/pages/admin/AdminTools'), 'AdminTools');
const AiConnect = lazyPage(() => import('@/pages/settings/AiConnect'), 'AiConnect');
const NotificationSettings = lazyPage(() => import('@/pages/settings/Settings'), 'NotificationSettings');
const PatrolSettings = lazyPage(() => import('@/pages/publishing/PatrolSettings'), 'PatrolSettings');
const AgentConsole = lazyPage(() => import('@/pages/agents/AgentConsole'), 'AgentConsole');
const BrandSettingsCenter = lazyPage(() => import('@/pages/brand/BrandSettingsCenter'), 'BrandSettingsCenter');
const WebsiteWorkbench = lazyPage(() => import('@/pages/website/WebsiteWorkbench'), 'WebsiteWorkbench');
const MediaStudio = lazyPage(() => import('@/pages/media/MediaStudio'), 'MediaStudio');
const InspirationHub = lazyPage(() => import('@/pages/publishing/InspirationHub'), 'InspirationHub');

/** 未登入看公開首頁；已登入沿用原本的品牌工作台導向。 */
function RootGate() {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState />;
  if (user) return <Navigate to="/home" replace />;
  return (
    <Suspense fallback={<PublicFallback />}>
      <Landing />
    </Suspense>
  );
}

function PublicFallback() {
  const copy = useCopy();
  return <LoadingState label={copy.common.loading} />;
}

function AdminOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingState />;
  if (user?.role !== 'super_admin') return <Navigate to="/home" replace />;
  return children;
}

function RetiredEditor() {
  const { brand } = useParams();
  return <Navigate to={brand ? `/${brand}/contents` : '/home'} replace />;
}

/** AI 連接器併進「連接我的 AI」；沒有品牌的帳號仍可在原網址管理金鑰。 */
function McpRedirect() {
  const { currentBrand, brandsLoading } = useBrand();
  if (brandsLoading) return <LoadingState />;
  return currentBrand ? <Navigate to={`/${currentBrand.slug}/ai-connect`} replace /> : <McpConnect />;
}

function PersonaRedirect() {
  const { currentBrand, brandsLoading } = useBrand();
  if (brandsLoading) return <LoadingState />;
  return <Navigate to={currentBrand ? `/${currentBrand.slug}/personas` : '/home'} replace />;
}

function BrandQueueRedirect({ queue }: { queue: 'posts' | 'threads' | 'patrol' }) {
  const { brand } = useParams();
  return <Navigate to={brand ? `/${brand}/contents?queue=${queue}` : '/home'} replace />;
}

function AppRoutes() {
  return (
    <Suspense fallback={<LoadingState />}>
      <Routes>
        <Route path="/home" element={<HomeRedirect />} />
        <Route path="/office" element={<AdminOnly><Office /></AdminOnly>} />
        <Route path="/overview" element={<AdminOnly><Dashboard /></AdminOnly>} />
        <Route path="/org-chief" element={<OrgChief />} />
        <Route path="/chief" element={<AdminOnly><PlatformChief /></AdminOnly>} />
        <Route path="/agents" element={<AgentConsole />} />
        <Route path="/trending" element={<Trending />} />
        <Route path="/:brand/trending" element={<Trending />} />

        <Route path="/:brand/workspace" element={<BrandWorkspace />} />
        <Route path="/:brand/center" element={<BbboxCenter />} />
        <Route path="/:brand/editor" element={<RetiredEditor />} />
        <Route path="/:brand/intelligence" element={<BrandIntelligence />} />
        <Route path="/:brand/help" element={<BrandCsKnowledge />} />
        <Route path="/:brand/network" element={<BrandNetwork />} />
        <Route path="/:brand/geo" element={<BrandGeo />} />
        <Route path="/:brand/seo" element={<BrandSeo />} />
        <Route path="/:brand/website" element={<WebsiteWorkbench />} />
        <Route path="/:brand/media" element={<MediaStudio />} />
        <Route path="/:brand/brand-settings" element={<BrandSettingsCenter />} />
        <Route path="/:brand/ai-connect" element={<AiConnect />} />
        <Route path="/:brand/patrol" element={<PatrolSettings />} />
        <Route path="/:brand/inspire" element={<InspirationHub />} />
        <Route path="/:brand/market" element={<MarketIntelligence />} />
        <Route path="/:brand/campaigns" element={<Campaigns />} />
        <Route path="/:brand/events" element={<EventList />} />
        <Route path="/:brand/events/:id" element={<EventDetail />} />
        <Route path="/:brand/contents" element={<ReviewCenter />} />
        <Route path="/:brand/shorts" element={<Shorts />} />
        <Route path="/:brand/tutorials" element={<HomigoTutorials />} />
        <Route path="/:brand/publishing" element={<Publishing />} />
        <Route path="/:brand/schedule" element={<Schedule />} />
        <Route path="/:brand/threads" element={<BrandQueueRedirect queue="posts" />} />
        <Route path="/:brand/thread-replies" element={<ThreadsReplies />} />
        <Route path="/:brand/social" element={<SocialAccounts />} />
        <Route path="/:brand/posting-times" element={<PostingTimes />} />
        <Route path="/:brand/briefings" element={<BrandBriefings />} />
        <Route path="/personas" element={<PersonaRedirect />} />
        <Route path="/:brand/personas" element={<AiPersona />} />
        <Route path="/:brand/chief" element={<BrandChief />} />
        <Route path="/:brand/analytics" element={<Analytics />} />
        <Route path="/:brand/learning" element={<Learning />} />

        <Route path="/podcast" element={<AdminOnly><Podcast /></AdminOnly>} />
        <Route path="/:brand/podcast" element={<BrandPodcast />} />
        <Route path="/meetings" element={<AdminOnly><MeetingList /></AdminOnly>} />
        <Route path="/meetings/:meetingId" element={<AdminOnly><MeetingList /></AdminOnly>} />
        <Route path="/decisions" element={<AdminOnly><DecisionCenter /></AdminOnly>} />
        <Route path="/collaborations" element={<AdminOnly><CollaborationList /></AdminOnly>} />
        <Route path="/collaborations/:id/schedule" element={<AdminOnly><EcosystemSchedule /></AdminOnly>} />

        <Route path="/timeline" element={<AdminOnly><Timeline /></AdminOnly>} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/mcp" element={<McpRedirect />} />
        <Route path="/settings/notifications" element={<NotificationSettings />} />
        <Route path="/admin" element={<AdminOnly><AdminTools /></AdminOnly>} />
        <Route path="/settings/meta-threads" element={<MetaThreadsPlaybook />} />
        <Route path="/settings/game" element={<AdminOnly><GameSeasons /></AdminOnly>} />
        <Route path="/settings/usage" element={<AdminOnly><TokenSpend /></AdminOnly>} />
        <Route path="/settings/ai-models" element={<AdminOnly><AiModels /></AdminOnly>} />
        <Route path="/inquiries" element={<AdminOnly><Inquiries /></AdminOnly>} />
        <Route path="/:brand/crew-videos" element={<CrewVideos />} />
        <Route path="/crew-leads" element={<AdminOnly><CrewLeads /></AdminOnly>} />
        <Route path="/crew-video-requests" element={<AdminOnly><CrewVideoRequests /></AdminOnly>} />

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <LocaleProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<RootGate />} />
          {([
            ['/welcome', Landing],
            ['/go-posting', GoPosting],
            ['/proof', Proof],
            ['/show', Show],
            ['/jiangcheng', Jiangcheng],
            ['/center', Center],
          ] as const).flatMap(([path, Page]) => (
            (['', '/en', '/ja'] as const).map((prefix) => (
              <Route
                key={`${prefix}${path}`}
                path={`${prefix}${path}`}
                element={(
                  <Suspense fallback={<PublicFallback />}>
                    <Page />
                  </Suspense>
                )}
              />
            ))
          ))}
          <Route path="/en" element={(
            <Suspense fallback={<PublicFallback />}>
              <Landing />
            </Suspense>
          )} />
          <Route path="/ja" element={(
            <Suspense fallback={<PublicFallback />}>
              <Landing />
            </Suspense>
          )} />
          {(['', '/en', '/ja'] as const).flatMap((prefix) => ([
            <Route key={`${prefix}/briefings`} path={`${prefix}/briefings`} element={<Suspense fallback={<PublicFallback />}><BriefingHub /></Suspense>} />,
            <Route key={`${prefix}/briefings/watch`} path={`${prefix}/briefings/watch/:slug`} element={<Suspense fallback={<PublicFallback />}><BriefingFilm /></Suspense>} />,
            <Route key={`${prefix}/briefings/play`} path={`${prefix}/briefings/:slug/play`} element={<Suspense fallback={<PublicFallback />}><BriefingPlay /></Suspense>} />,
            <Route key={`${prefix}/crews`} path={`${prefix}/crews`} element={<Suspense fallback={<PublicFallback />}><CrewDirectory /></Suspense>} />,
            <Route key={`${prefix}/crews/profile`} path={`${prefix}/crews/:slug`} element={<Suspense fallback={<PublicFallback />}><CrewProfile /></Suspense>} />,
          ]))}

          <Route
            path="/e/:slug"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <EventRegister />
              </Suspense>
            )}
          />
          <Route
            path="/e/:slug/desk"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <EventDesk />
              </Suspense>
            )}
          />
          <Route
            path="/e/:slug/ticket"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <EventTicket />
              </Suspense>
            )}
          />
          <Route
            path="/checkin"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <CheckinEntry />
              </Suspense>
            )}
          />
          <Route
            path="/checkin/:eventId"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <CheckinScan />
              </Suspense>
            )}
          />

          <Route
            path="/watch/office"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <OfficeLive />
              </Suspense>
            )}
          />
          <Route
            path="/privacy"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <PrivacyPolicy />
              </Suspense>
            )}
          />
          <Route
            path="/privacy/:brand"
            element={(
              <Suspense fallback={<PublicFallback />}>
                <PrivacyPolicy />
              </Suspense>
            )}
          />

          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <MetaProvider>
                  <BrandProvider>
                    <AppShell>
                      <Routes>
                        <Route path="/:brand/*" element={<RouteBrandSync />} />
                      </Routes>
                      <AppRoutes />
                    </AppShell>
                  </BrandProvider>
                </MetaProvider>
              </ProtectedRoute>
            }
          />
        </Routes>
        </LocaleProvider>
      </BrowserRouter>
    </AuthProvider>
  );
}
