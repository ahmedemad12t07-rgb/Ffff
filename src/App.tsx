import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Bot,
  Brain,
  Briefcase,
  CandlestickChart,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Compass,
  Cpu,
  Crown,
  FileText,
  FlaskConical,
  GitCompare,
  Globe,
  Layers,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import {
  logoutAuthSession,
  persistWorkspaceState,
  refreshAccessToken,
  restoreAuthSession,
  setOnSessionExpired,
  setOnSessionUpdated,
  shouldProactivelyRefreshToken,
} from './lib/api';
import { syncInstitutionWorkspaceToFirestore } from './firebase';
import type { AuthSessionResponse, AuthUser, NavPageId } from './types';
import { AuthScreen } from './components/AuthScreen';
import { BrandLogo } from './components/BrandLogo';
import { FullAutoHeaderControl } from './components/FullAutoHeaderControl';
import { SplashScreen } from './components/SplashScreen';
import { DashboardPage } from './pages/DashboardPage';
import { CouncilOfTwentyPage } from './pages/CouncilOfTwentyPage';
import { TradingSessionsPage } from './pages/TradingSessionsPage';
import { CeoPage } from './pages/CeoPage';
import { Mgr1Page } from './pages/Mgr1Page';
import { Emp001Page } from './pages/Emp001Page';
import { Emp002Page } from './pages/Emp002Page';
import { Emp003Page } from './pages/Emp003Page';
import { Mgr2Page } from './pages/Mgr2Page';
import { Mgr3Page } from './pages/Mgr3Page';
import { Mgr4Page } from './pages/Mgr4Page';
import { AgentsPage } from './pages/AgentsPage';
import { MarketPage } from './pages/MarketPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { RiskPage } from './pages/RiskPage';
import { QuantPage } from './pages/QuantPage';
import { TasksPage } from './pages/TasksPage';
import { MemoryPage } from './pages/MemoryPage';
import { AuditPage } from './pages/AuditPage';
import { ReportsPage } from './pages/ReportsPage';
import { Emp004Page } from './pages/Emp004Page';
import { Emp005Page } from './pages/Emp005Page';
import { Emp006Page } from './pages/Emp006Page';
import { Emp007Page } from './pages/Emp007Page';
import { Emp008Page } from './pages/Emp008Page';
import { Emp009Page } from './pages/Emp009Page';
import { Emp010Page } from './pages/Emp010Page';
import { Emp011Page } from './pages/Emp011Page';
import { Emp012Page } from './pages/Emp012Page';
import { Emp013Page } from './pages/Emp013Page';
import { Emp014Page } from './pages/Emp014Page';
import { Emp015Page } from './pages/Emp015Page';
import { LearningIntelligencePage } from './pages/LearningIntelligencePage';
import { InstitutionalAuditIntelligencePage } from '../audit-intelligence/ui/InstitutionalAuditIntelligencePage';
import ResearchAuditCenterPage from '../research-audit-center/ui/ResearchAuditCenterPage';
import { AlertsPage, ConnectivityPage, SettingsPage } from './pages/SettingsConnectivityAlertsPage';

const NAV_ITEMS: Array<{ id: NavPageId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'لوحة القيادة', icon: LayoutDashboard },
  { id: 'council', label: 'مجلس العقول العشرين', icon: Crown },
  { id: 'trading-sessions', label: 'جلسات التداول الدائمة', icon: Briefcase },
  { id: 'ceo', label: 'الرئيس التنفيذي', icon: Crown },
  { id: 'mgr1', label: 'مدير السوق MGR-001', icon: Compass },
  { id: 'emp001', label: 'هيكل الذهب EMP-001 TITAN', icon: CandlestickChart },
  { id: 'emp002', label: 'الشموع وسلوك السعر EMP-002', icon: Activity },
  { id: 'emp003', label: 'السيولة والدعوم EMP-003', icon: Layers },
  { id: 'emp004', label: 'المؤشرات والتذبذب EMP-004', icon: Cpu },
  { id: 'emp005', label: 'الاستراتيجيات الكمية EMP-005', icon: BarChart3 },
  { id: 'emp006', label: 'السيولة وسلوك السوق EMP-006', icon: Activity },
  { id: 'emp007', label: 'تنفيذ الصفقات والدخول EMP-007', icon: Cpu },
  { id: 'emp008', label: 'استخبارات الأخبار EMP-008', icon: FileText },
  { id: 'emp009', label: 'الاقتصاد الكلي للذهب EMP-009', icon: Globe },
  { id: 'emp010', label: 'جلسات التداول والسيولة EMP-010', icon: Clock },
  { id: 'emp011', label: 'إدارة رأس المال EMP-011', icon: ShieldCheck },
  { id: 'emp012', label: 'المخاطر والاحتمالات EMP-012', icon: BarChart3 },
  { id: 'emp013', label: 'نزاهة التنفيذ EMP-013', icon: ShieldCheck },
  { id: 'emp014', label: 'المدقق المستقل للقرارات EMP-014', icon: ShieldCheck },
  { id: 'emp015', label: 'الاختبارات والإحصاءات EMP-015', icon: BarChart3 },
  { id: 'mgr2', label: 'مدير الاستراتيجيات MGR-002', icon: GitCompare },
  { id: 'mgr3', label: 'مدير المخاطر MGR-003', icon: ShieldAlert },
  { id: 'mgr4', label: 'مدير التدقيق والجودة MGR-004', icon: ShieldCheck },
  { id: 'agents', label: 'العقول والوحدات', icon: Bot },
  { id: 'learning-intelligence', label: 'تعلّم العقول الستة', icon: Brain },
  { id: 'market', label: 'استخبارات السوق', icon: CandlestickChart },
  { id: 'strategies', label: 'الاستراتيجيات والفرص', icon: Layers },
  { id: 'risk', label: 'إدارة المخاطر', icon: ShieldAlert },
  { id: 'quant', label: 'الاختبارات والأداء', icon: BarChart3 },
  { id: 'tasks', label: 'المهام والتواصل', icon: ListTodo },
  { id: 'memory', label: 'الذاكرة المؤسسية', icon: Brain },
  { id: 'audit', label: 'التدقيق والجودة', icon: ClipboardCheck },
  { id: 'audit-intelligence', label: 'مركز الفحص المؤسسي', icon: ShieldCheck },
  { id: 'research-audit-center', label: 'مركز تدقيق الأبحاث', icon: FlaskConical },
  { id: 'reports', label: 'التقارير', icon: FileText },
  { id: 'settings', label: 'الإعدادات', icon: Settings },
  { id: 'connectivity', label: 'حالة الاتصال', icon: Wifi },
  { id: 'alerts', label: 'مركز التنبيهات', icon: Bell },
];

const VALID_PAGE_IDS = new Set<string>(NAV_ITEMS.map((i) => i.id));
const MOBILE_PRIMARY: NavPageId[] = ['dashboard', 'council', 'market', 'risk', 'agents'];

export default function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [activePage, setActivePage] = useState<NavPageId>('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sessionRestorePending, setSessionRestorePending] = useState(true);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string | null>(null);
  const isReauthModeRef = useRef(false);

  useEffect(() => {
    setOnSessionUpdated((payload: AuthSessionResponse) => {
      setUser(payload.user);
      setPermissions(payload.permissions);
      setSessionExpiredNotice(null);
      isReauthModeRef.current = false;
    });

    setOnSessionExpired((reason: string) => {
      isReauthModeRef.current = true;
      setSessionExpiredNotice(reason);
    });

    restoreAuthSession()
      .then((res) => {
        if (res.authenticated) {
          setUser(res.user);
          setPermissions(res.permissions);
          const restoredPage = res.workspaceState?.last_page;
          if (restoredPage && VALID_PAGE_IDS.has(restoredPage)) {
            setActivePage(restoredPage as NavPageId);
          }
        }
      })
      .finally(() => {
        setSessionRestorePending(false);
      });

    return () => {
      setOnSessionUpdated(null);
      setOnSessionExpired(null);
    };
  }, []);

  // Keep user session silently refreshed during active use
  useEffect(() => {
    if (!user || sessionExpiredNotice) return;

    const triggerCheck = () => {
      if (shouldProactivelyRefreshToken()) {
        void refreshAccessToken();
      }
    };

    const intervalId = window.setInterval(triggerCheck, 1000 * 60 * 3);
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        triggerCheck();
      }
    };

    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [user, sessionExpiredNotice]);

  const handleAuthenticated = (payload: AuthSessionResponse) => {
    const wasReauth = isReauthModeRef.current;
    isReauthModeRef.current = false;
    setSessionExpiredNotice(null);
    setUser(payload.user);
    setPermissions(payload.permissions);

    // If re-authenticating after expiry, keep the user's current activePage & in-progress UI intact!
    if (!wasReauth) {
      const savedPage = payload.workspaceState?.last_page;
      if (savedPage && VALID_PAGE_IDS.has(savedPage)) {
        setActivePage(savedPage as NavPageId);
      } else {
        setActivePage('dashboard');
      }
    }
  };

  const handleLogout = async () => {
    await logoutAuthSession();
    isReauthModeRef.current = false;
    setSessionExpiredNotice(null);
    setUser(null);
    setPermissions([]);
  };

  if (showSplash) {
    return <SplashScreen onComplete={() => setShowSplash(false)} />;
  }

  if (sessionRestorePending && !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#08090D] text-sm text-[#9298A5]">
        جارٍ استعادة الجلسة الدائمة ومساحة العمل المحفوظة...
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const navigate = (page: NavPageId) => {
    setActivePage(page);
    setMobileMenuOpen(false);
    void persistWorkspaceState({ lastPage: page });
    void syncInstitutionWorkspaceToFirestore({ lastPage: page }).catch((err) => {
      console.warn('[FirestoreSync] Workspace navigation sync failed:', err instanceof Error ? err.message : String(err));
    });
  };

  const canAccessCeo = permissions.includes('ceo_command');

  return (
    <div className="flex min-h-screen bg-[#08090D] text-[#F5F5F5]">
      {/* Non-destructive Re-Auth Overlay when an auth session genuinely expires */}
      {sessionExpiredNotice && (
        <AuthScreen
          isReauthOverlay
          defaultEmail={user.email}
          sessionExpiredNotice={sessionExpiredNotice}
          onAuthenticated={handleAuthenticated}
        />
      )}

      {/* Desktop Fixed Collapsible Sidebar */}
      <aside
        className={`no-print hidden border-l border-[#292E38] bg-[#11141B] transition-all duration-200 lg:flex lg:flex-col ${
          sidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-[#292E38] px-4">
          {!sidebarCollapsed ? <BrandLogo size="sm" /> : <BrandLogo size="sm" showText={false} />}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label="طي أو توسيع القائمة الجانبية"
            className="rounded-lg border border-[#292E38] p-1.5 text-[#9298A5] hover:text-[#F4D675]"
          >
            <ChevronRight className={`h-4 w-4 transition-transform ${sidebarCollapsed ? 'rotate-180' : ''}`} />
          </button>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto p-3">
          {NAV_ITEMS.filter((item) => item.id !== 'ceo' || canAccessCeo).map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-xs font-semibold transition-colors ${
                  isActive
                    ? 'bg-[#D4AF37] text-[#08090D]'
                    : 'text-[#9298A5] hover:bg-[#151922] hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[#292E38] p-3">
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-xs font-semibold text-[#E34D59] hover:bg-[#E34D59]/10"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>تسجيل الخروج</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Wrapper */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 lg:pb-0">
        {/* Top Header */}
        <header className="no-print sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[#292E38] bg-[#11141B]/95 px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="فتح القائمة"
              className="rounded-lg border border-[#292E38] p-2 text-[#9298A5] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <span className="font-en text-xs font-bold tracking-wider text-[#F4D675] whitespace-nowrap">
              SUPREME GOLD AI
            </span>
            <span className="hidden text-xs text-[#9298A5] sm:inline">·</span>
            <span className="hidden text-xs font-semibold text-[#F5F5F5] sm:inline">
              {NAV_ITEMS.find((i) => i.id === activePage)?.label}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <FullAutoHeaderControl
              userRole={user.role_id}
              onOpenTradingSessions={() => navigate('trading-sessions')}
            />
            <button
              type="button"
              onClick={() => navigate('trading-sessions')}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                activePage === 'trading-sessions'
                  ? 'border-[#D4AF37] bg-[#D4AF37]/15 text-[#F4D675]'
                  : 'border-[#292E38] bg-[#151922] text-[#9298A5] hover:text-[#F4D675]'
              }`}
            >
              <Briefcase className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span className="hidden md:inline">جلسات التداول</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('connectivity')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#292E38] bg-[#151922] px-2.5 py-1.5 text-xs text-[#9298A5] hover:text-[#F4D675]"
            >
              <Activity className="h-3.5 w-3.5 text-[#D4AF37]" />
              <span className="hidden sm:inline">الاتصالات</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('alerts')}
              aria-label="مركز التنبيهات"
              className="rounded-lg border border-[#292E38] bg-[#151922] p-2 text-[#9298A5] hover:text-[#F4D675]"
            >
              <Bell className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 border-r border-[#292E38] pr-3 text-xs">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#D4AF37]/40 bg-[#08090D] font-en font-bold text-[#F4D675]">
                {user.full_name.slice(0, 1).toUpperCase()}
              </div>
              <div className="hidden sm:block">
                <div className="font-semibold text-[#F5F5F5]">{user.full_name}</div>
                <div className="font-en text-[10px] text-[#D4AF37]">{user.role_id}</div>
              </div>
            </div>
          </div>
        </header>

        {/* Active Page Body */}
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6">
          {activePage === 'dashboard' && <DashboardPage onNavigate={navigate} />}
          {activePage === 'council' && <CouncilOfTwentyPage currentUser={user} onNavigate={navigate} />}
          {activePage === 'trading-sessions' && <TradingSessionsPage currentUser={user} />}
          {activePage === 'ceo' && <CeoPage />}
          {activePage === 'mgr1' && <Mgr1Page />}
          {activePage === 'emp001' && <Emp001Page />}
          {activePage === 'emp002' && <Emp002Page />}
          {activePage === 'emp003' && <Emp003Page />}
          {activePage === 'emp004' && <Emp004Page />}
          {activePage === 'emp005' && <Emp005Page />}
          {activePage === 'emp006' && <Emp006Page />}
          {activePage === 'emp007' && <Emp007Page />}
          {activePage === 'emp008' && <Emp008Page />}
          {activePage === 'emp009' && <Emp009Page />}
          {activePage === 'emp010' && <Emp010Page />}
          {activePage === 'emp011' && <Emp011Page />}
          {activePage === 'emp012' && <Emp012Page />}
          {activePage === 'emp013' && <Emp013Page />}
          {activePage === 'emp014' && <Emp014Page />}
          {activePage === 'emp015' && <Emp015Page />}
          {activePage === 'mgr2' && <Mgr2Page />}
          {activePage === 'mgr3' && <Mgr3Page />}
          {activePage === 'mgr4' && <Mgr4Page />}
          {activePage === 'agents' && <AgentsPage onNavigate={navigate} />}
          {activePage === 'learning-intelligence' && <LearningIntelligencePage userRole={user.role_id} />}
          {activePage === 'market' && <MarketPage />}
          {activePage === 'strategies' && <StrategiesPage />}
          {activePage === 'risk' && <RiskPage />}
          {activePage === 'quant' && <QuantPage />}
          {activePage === 'tasks' && <TasksPage />}
          {activePage === 'memory' && <MemoryPage />}
          {activePage === 'audit' && <AuditPage />}
          {activePage === 'audit-intelligence' && <InstitutionalAuditIntelligencePage userRole={user.role_id} />}
          {activePage === 'research-audit-center' && <ResearchAuditCenterPage />}
          {activePage === 'reports' && <ReportsPage />}
          {activePage === 'settings' && <SettingsPage userRole={user.role_id} />}
          {activePage === 'connectivity' && <ConnectivityPage />}
          {activePage === 'alerts' && <AlertsPage />}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="no-print fixed right-0 bottom-0 left-0 z-30 flex items-center justify-around border-t border-[#292E38] bg-[#11141B] py-2 lg:hidden">
        {NAV_ITEMS.filter((i) => MOBILE_PRIMARY.includes(i.id) && (i.id !== 'ceo' || canAccessCeo)).map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => navigate(item.id)}
              className={`flex flex-col items-center gap-1 px-2 py-1 text-[10px] font-semibold ${
                active ? 'text-[#F4D675]' : 'text-[#9298A5]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Full Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex bg-black/75 lg:hidden">
          <div className="flex w-72 flex-col bg-[#11141B] p-4">
            <div className="mb-4 flex items-center justify-between border-b border-[#292E38] pb-3">
              <BrandLogo size="sm" />
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-1 text-[#9298A5]">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto">
              {NAV_ITEMS.filter((item) => item.id !== 'ceo' || canAccessCeo).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigate(item.id)}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-xs font-semibold ${
                      activePage === item.id ? 'bg-[#D4AF37] text-[#08090D]' : 'text-[#9298A5]'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="mt-4 flex items-center gap-2 rounded-lg border border-[#E34D59]/40 px-3 py-2.5 text-xs font-semibold text-[#E34D59]"
            >
              <LogOut className="h-4 w-4" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}
    </div>
  );
}
