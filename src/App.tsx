import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { MealPlanProvider, useMealPlan } from './context/MealPlanContext';
import { AuthForm } from './components/AuthForm';
import { SharedMealView } from './components/SharedMealView';
import { MigrationPrompt } from './components/MigrationPrompt';
import { MealPlanTable } from './components/MealPlanTable';
import { MenuPlanTable } from './components/MenuPlanTable';
import { MealPlanOverview } from './components/MealPlanOverview';
import { RecipeManagement, CreateRecipeModal } from './components/RecipeManagement';
import { CookFromPantry } from './components/CookFromPantry';
import { PlanViewLayout } from './components/PlanViewLayout';
import { AdminPanel } from './components/AdminPanel';
import { UserSettings } from './components/UserSettings';
import { MonthlyNutritionReport } from './components/MonthlyNutritionReport';
import { useIsMobile } from './hooks/useIsMobile';
import { api } from './api/client';
import { takeBrowserImportPayload, decodeBrowserImport, hasBrowserImportInUrl } from './utils/browserImport';
import type { BrowserImport } from './utils/browserImport';
import type { PlanType } from './types/index.js';
import './App.css';
import { UpdateBanner } from './components/UpdateBanner';
import { TimerDock } from './components/TimerDock';

type AppView = 'overview' | 'planner' | 'recipes' | 'cook' | 'menuplan' | 'admin' | 'settings' | 'bericht';

interface NavItem {
  view: AppView;
  label: string;
  isActive: (v: AppView) => boolean;
  show: boolean;
}

function AppHeader({ currentView, onNavigate }: { currentView: AppView; onNavigate: (view: AppView) => void }) {
  const { user, logout } = useAuth();
  const isMobile = useIsMobile();
  const [menuOpen, setMenuOpen] = useState(false);

  const navItems: NavItem[] = [
    { view: 'overview', label: 'Pläne', isActive: v => v === 'overview' || v === 'planner' || v === 'menuplan', show: true },
    { view: 'recipes', label: 'Rezepte', isActive: v => v === 'recipes', show: true },
    { view: 'cook', label: 'Was kann ich kochen?', isActive: v => v === 'cook', show: true },
    { view: 'bericht', label: 'Bericht', isActive: v => v === 'bericht', show: true },
    { view: 'admin', label: 'Admin', isActive: v => v === 'admin', show: !!user?.isAdmin },
  ];

  if (isMobile) {
    const selectView = (view: AppView) => {
      onNavigate(view);
      setMenuOpen(false);
    };

    return (
      <header className="app-header">
        <h1
          className="app-header-title"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('overview')}
        >
          Essensplaner
        </h1>
        <button
          className="app-header-hamburger"
          onClick={() => setMenuOpen(true)}
          aria-label="Menü öffnen"
        >
          ☰
        </button>

        {menuOpen && (
          <>
            <div className="app-drawer-overlay" onClick={() => setMenuOpen(false)} />
            <nav className="app-drawer">
              <button
                className="app-drawer-close"
                onClick={() => setMenuOpen(false)}
                aria-label="Menü schließen"
              >
                ✕
              </button>
              {navItems.filter(item => item.show).map(item => (
                <button
                  key={item.view}
                  className={item.isActive(currentView) ? 'app-drawer-item active' : 'app-drawer-item'}
                  onClick={() => selectView(item.view)}
                >
                  {item.label}
                </button>
              ))}
              <button
                className={currentView === 'settings' ? 'app-drawer-item active' : 'app-drawer-item'}
                onClick={() => selectView('settings')}
              >
                Einstellungen
              </button>
              <div className="app-drawer-divider" />
              <div className="app-drawer-email">{user?.email}</div>
              <button className="app-drawer-item" onClick={() => { setMenuOpen(false); logout(); }}>
                Abmelden
              </button>
            </nav>
          </>
        )}
      </header>
    );
  }

  return (
    <header className="app-header">
      <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
        <h1
          className="app-header-title"
          style={{ cursor: 'pointer' }}
          onClick={() => onNavigate('overview')}
        >
          Essensplaner
        </h1>
        {navItems.filter(item => item.show).map(item => (
          <button
            key={item.view}
            className={`btn btn-ghost btn-sm ${item.isActive(currentView) ? 'btn-nav-active' : ''}`}
            onClick={() => onNavigate(item.view)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="app-header-user">
        <span>{user?.email}</span>
        <button
          className={`btn btn-ghost btn-sm ${currentView === 'settings' ? 'btn-nav-active' : ''}`}
          onClick={() => onNavigate('settings')}
          title="Einstellungen"
        >
          👤
        </button>
      </div>
    </header>
  );
}

type ShareStatus = 'idle' | 'joining' | 'confirm' | 'error';
interface ShareInvite { planName: string; ownerEmail: string | null }

function getInitialShareStatus(): ShareStatus {
  const params = new URLSearchParams(window.location.search);
  return (params.get('share') || params.get('joined')) ? 'joining' : 'idle';
}

function useShareJoin(onJoined: (planId: number) => void) {
  const { joinSharedPlan, selectPlan, isLoading } = useMealPlan();
  const [status, setStatus] = useState<ShareStatus>(getInitialShareStatus);
  const [errorMsg, setErrorMsg] = useState('');
  const [invite, setInvite] = useState<ShareInvite | null>(null);
  const handled = useRef(false);

  // Read query params once on first render and clear them from the URL
  const [params] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const shareToken = p.get('share');
    const joinedPlanId = p.get('joined');

    if (shareToken || joinedPlanId) {
      const url = new URL(window.location.href);
      url.searchParams.delete('share');
      url.searchParams.delete('joined');
      url.searchParams.delete('shareError');
      window.history.replaceState({}, '', url.pathname + url.hash);
    }

    return { shareToken, joinedPlanId: joinedPlanId ? Number(joinedPlanId) : null };
  });

  // Handle ?share= token: show who invites to which plan and join only once the user agrees —
  // a link (or a redirect from any other site) alone must not add anyone to a plan.
  useEffect(() => {
    if (handled.current || !params.shareToken || isLoading) return;
    handled.current = true;
    api.get<{ planId: number | null; planName: string; ownerEmail: string | null; alreadyMember: boolean }>(
      `/api/share/${encodeURIComponent(params.shareToken)}`
    )
      .then(info => {
        if (info.alreadyMember && info.planId !== null) {
          selectPlan(info.planId);
          setStatus('idle');
          onJoined(info.planId);
          return;
        }
        setInvite({ planName: info.planName, ownerEmail: info.ownerEmail });
        setStatus('confirm');
      })
      .catch(err => { setStatus('error'); setErrorMsg(err instanceof Error ? err.message : 'Link ungültig oder abgelaufen'); });
  }, [isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  const acceptInvite = useCallback(() => {
    if (!params.shareToken) return;
    setStatus('joining');
    joinSharedPlan(params.shareToken)
      .then(planId => { setInvite(null); setStatus('idle'); onJoined(planId); })
      .catch(err => { setStatus('error'); setErrorMsg(err instanceof Error ? err.message : 'Beitritt fehlgeschlagen'); });
  }, [params.shareToken, joinSharedPlan, onJoined]);

  const declineInvite = useCallback(() => {
    setInvite(null);
    setStatus('idle');
  }, []);

  // Handle ?joined= (server already joined, wait for initial load then select plan)
  useEffect(() => {
    if (handled.current || params.joinedPlanId === null) return;
    if (isLoading) return;
    handled.current = true;
    selectPlan(params.joinedPlanId);
    setStatus('idle');
    onJoined(params.joinedPlanId);
  }, [isLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  return { status, errorMsg, invite, acceptInvite, declineInvite };
}

function useImportMeal() {
  const { importSharedMeal } = useMealPlan();
  const [importResult, setImportResult] = useState<'idle' | 'confirm' | 'loading' | 'done' | 'error'>('idle');
  const [pendingMealName, setPendingMealName] = useState('');
  const handled = useRef(false);

  const [params] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const token = p.get('import-meal');
    if (token) {
      const url = new URL(window.location.href);
      url.searchParams.delete('import-meal');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
    }
    return { token };
  });

  // ?import-meal= (set by „Übernehmen“ before login): ask once more instead of importing
  // automatically, so a crafted link cannot slip a recipe into someone's collection.
  useEffect(() => {
    if (handled.current || !params.token) return;
    handled.current = true;
    api.get<{ name: string }>(`/api/meals/public/${encodeURIComponent(params.token)}`)
      .then(meal => { setPendingMealName(meal.name); setImportResult('confirm'); })
      .catch(() => setImportResult('error'));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const confirmImport = useCallback(() => {
    if (!params.token) return;
    setImportResult('loading');
    importSharedMeal(params.token)
      .then(() => setImportResult('done'))
      .catch(() => setImportResult('error'));
  }, [params.token, importSharedMeal]);

  const cancelImport = useCallback(() => setImportResult('idle'), []);

  return { importResult, pendingMealName, confirmImport, cancelImport };
}

// 🔖 Browser import (#rezept-import=…, utils/browserImport): taken from the URL before the router
// reads the hash (it becomes #rezepte), decoded, then offered as „Neues Rezept“ with the 📝 Text
// import filled in. Nothing is parsed or saved until the user does so in the form.
function useBrowserImport() {
  const [payload] = useState(takeBrowserImportPayload);
  const [data, setData] = useState<BrowserImport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!payload) return;
    let cancelled = false;
    decodeBrowserImport(payload)
      .then(d => { if (!cancelled) setData(d); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : 'Unbekannter Fehler'); });
    return () => { cancelled = true; };
  }, [payload]);
  const close = useCallback(() => setData(null), []);
  const dismissError = useCallback(() => setError(''), []);
  return { browserImport: data, browserImportError: error, closeBrowserImport: close, dismissBrowserImportError: dismissError };
}

function parseHash(hash: string): { view: AppView; planId?: number; reportMonth?: string } {
  if (hash === '#rezepte') return { view: 'recipes' };
  if (hash === '#kochen') return { view: 'cook' };
  if (hash === '#admin') return { view: 'admin' };
  if (hash === '#einstellungen') return { view: 'settings' };
  if (hash.startsWith('#bericht')) {
    const m = hash.split('/')[1];
    return { view: 'bericht', reportMonth: /^\d{4}-\d{2}$/.test(m || '') ? m : undefined };
  }
  if (hash.startsWith('#menuplan')) {
    const id = parseInt(hash.split('/')[1]);
    return { view: 'menuplan', planId: id || undefined };
  }
  if (hash.startsWith('#planer')) {
    const id = parseInt(hash.split('/')[1]);
    return { view: 'planner', planId: id || undefined };
  }
  return { view: 'overview' };
}

function AuthenticatedAppInner() {
  const { selectPlan, state } = useMealPlan();
  // Before the view state: it clears its #rezept-import= hash, which then reads #rezepte.
  const { browserImport, browserImportError, closeBrowserImport, dismissBrowserImportError } = useBrowserImport();
  const [view, setViewState] = useState<AppView>(() => parseHash(window.location.hash).view);
  const [reportMonth, setReportMonth] = useState<string | undefined>(() => parseHash(window.location.hash).reportMonth);

  const setView = useCallback((v: AppView, planId?: number) => {
    setViewState(v);
    if (v === 'recipes') window.location.hash = '#rezepte';
    else if (v === 'cook') window.location.hash = '#kochen';
    else if (v === 'bericht') window.location.hash = '#bericht';
    else if (v === 'settings') window.location.hash = '#einstellungen';
    else if (v === 'admin') window.location.hash = '#admin';
    else if (v === 'menuplan' && planId) window.location.hash = `#menuplan/${planId}`;
    else if (v === 'menuplan') window.location.hash = '#menuplan';
    else if (v === 'planner' && planId) window.location.hash = `#planer/${planId}`;
    else if (v === 'planner') window.location.hash = '#planer';
    else window.location.hash = '#plaene';
  }, []);

  const openPlan = useCallback((planId: number, planType?: PlanType) => {
    selectPlan(planId);
    setView(planType === 'menu' ? 'menuplan' : 'planner', planId);
  }, [selectPlan, setView]);

  // Listen for browser back/forward
  useEffect(() => {
    const onHashChange = () => {
      const { view, planId, reportMonth } = parseHash(window.location.hash);
      setViewState(view);
      setReportMonth(reportMonth);
      if (planId) selectPlan(planId);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [selectPlan]);

  const plansRef = useRef(state.plans);
  plansRef.current = state.plans;

  const { status, errorMsg, invite, acceptInvite, declineInvite } = useShareJoin((planId: number) => {
    const joined = plansRef.current.find(p => p.id === planId);
    setView(joined?.planType === 'menu' ? 'menuplan' : 'planner', planId);
  });

  const { importResult, pendingMealName, confirmImport, cancelImport } = useImportMeal();

  if (status === 'joining') {
    return (
      <>
        <AppHeader currentView={view} onNavigate={setView} />
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '200px' }}>
          <div>Plan wird beigetreten...</div>
        </div>
      </>
    );
  }

  if (status === 'confirm' && invite) {
    return (
      <>
        <AppHeader currentView={view} onNavigate={setView} />
        <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 16px' }}>
          <div style={{ maxWidth: '440px', width: '100%', background: 'var(--surface, #fff)', border: '1px solid var(--border, #e5e7eb)', borderRadius: '12px', padding: '24px', textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 12px', fontSize: '18px' }}>Einladung zu einem geteilten Plan</h2>
            <p style={{ margin: '0 0 8px', lineHeight: 1.5 }}>
              {invite.ownerEmail
                ? <><strong>{invite.ownerEmail}</strong> lädt dich zum Plan <strong>„{invite.planName}“</strong> ein.</>
                : <>Du wurdest zum Plan <strong>„{invite.planName}“</strong> eingeladen.</>}
            </p>
            <p style={{ margin: '0 0 20px', fontSize: '13px', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Alle Mitglieder sehen deine E-Mail-Adresse und die Rezepte, die du in diesen Plan legst.
            </p>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
              <button type="button" className="btn btn-primary" onClick={acceptInvite}>Beitreten</button>
              <button type="button" className="btn btn-muted" onClick={declineInvite}>Ablehnen</button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <AppHeader currentView={view} onNavigate={setView} />
      {status === 'error' && (
        <div style={{ padding: '24px 32px', textAlign: 'center' }}>
          <div className="auth-error" style={{ display: 'inline-block' }}>{errorMsg}</div>
        </div>
      )}
      {importResult === 'confirm' && (
        <div style={{ padding: '12px 32px', textAlign: 'center', fontSize: '14px', display: 'flex', gap: '12px', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid var(--border, #e5e7eb)' }}>
          <span>Geteiltes Rezept <strong>„{pendingMealName}“</strong> in deine Rezepte übernehmen?</span>
          <button type="button" className="btn btn-primary" onClick={confirmImport}>Übernehmen</button>
          <button type="button" className="btn btn-muted" onClick={cancelImport}>Verwerfen</button>
        </div>
      )}
      {importResult === 'done' && (
        <div style={{ padding: '12px 32px', background: 'var(--fill-accent)', color: '#fff', textAlign: 'center', fontSize: '14px' }}>
          Rezept wurde importiert und ist jetzt in deinen Rezepten verfügbar.
        </div>
      )}
      {importResult === 'error' && (
        <div style={{ padding: '12px 32px', textAlign: 'center' }}>
          <div className="auth-error" style={{ display: 'inline-block' }}>Rezept konnte nicht importiert werden.</div>
        </div>
      )}
      {browserImportError && (
        <div style={{ padding: '12px 32px', textAlign: 'center' }}>
          <div className="auth-error" style={{ display: 'inline-flex', gap: '8px', alignItems: 'center' }}>
            <span>🔖 Browser-Import fehlgeschlagen: {browserImportError}</span>
            <button type="button" className="btn-ghost" onClick={dismissBrowserImportError} aria-label="Schließen">×</button>
          </div>
        </div>
      )}
      {browserImport && <CreateRecipeModal initialImport={browserImport} onClose={closeBrowserImport} />}
      {view === 'overview' ? (
        <MealPlanOverview onOpenPlan={openPlan} />
      ) : view === 'settings' ? (
        <UserSettings />
      ) : view === 'admin' ? (
        <AdminPanel />
      ) : view === 'recipes' ? (
        <RecipeManagement />
      ) : view === 'cook' ? (
        <CookFromPantry />
      ) : view === 'bericht' ? (
        <MonthlyNutritionReport month={reportMonth} />
      ) : view === 'menuplan' ? (
        <PlanViewLayout onBack={() => setView('overview')} planType="menu"><MenuPlanTable /></PlanViewLayout>
      ) : (
        <PlanViewLayout onBack={() => setView('overview')}><MealPlanTable /></PlanViewLayout>
      )}
    </>
  );
}

function AuthenticatedApp() {
  const { hasPendingMigration } = useAuth();

  if (hasPendingMigration) {
    return <MigrationPrompt />;
  }

  return (
    <MealPlanProvider>
      <AuthenticatedAppInner />
    </MealPlanProvider>
  );
}

function AppGate() {
  const { isLoading, isAuthenticated } = useAuth();
  const sharedMealToken = useMemo(
    () => new URLSearchParams(window.location.search).get('shared-meal'),
    []
  );
  const hasPendingImport = useMemo(
    () => !!new URLSearchParams(window.location.search).get('import-meal'),
    []
  );
  const hasPendingBrowserImport = useMemo(() => hasBrowserImportInUrl(), []);

  if (isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
        <div>Laden...</div>
      </div>
    );
  }

  if (sharedMealToken) {
    return (
      <MealPlanProvider>
      <SharedMealView
        token={sharedMealToken}
        isAuthenticated={isAuthenticated}
        onImport={() => {
          const url = new URL(window.location.href);
          url.searchParams.delete('shared-meal');
          window.history.replaceState({}, '', url.pathname + url.search + url.hash);
          window.location.reload();
        }}
      />
      </MealPlanProvider>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        {hasPendingImport && (
          <div style={{ background: 'var(--fill-accent)', color: '#fff', textAlign: 'center', padding: '12px', fontSize: '14px' }}>
            Melde dich an oder registriere dich, um das geteilte Rezept in deinen Essensplaner zu importieren.
          </div>
        )}
        {hasPendingBrowserImport && (
          <div style={{ background: 'var(--fill-accent)', color: '#fff', textAlign: 'center', padding: '12px', fontSize: '14px' }}>
            Melde dich an, um das Rezept aus dem Browser zu übernehmen.
          </div>
        )}
        <AuthForm />
      </>
    );
  }

  return <AuthenticatedApp />;
}

function App() {
  return (
    <AuthProvider>
      <AppGate />
      <TimerDock />
      <UpdateBanner />
    </AuthProvider>
  );
}

export default App;
