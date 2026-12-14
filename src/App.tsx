import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from './api.ts';
import { AdminConsoleView } from './components/AdminConsoleView.tsx';
import { ChatWorkspace } from './components/ChatWorkspace.tsx';
import { DiscoveryView } from './components/DiscoveryView.tsx';
import { OnboardingView } from './components/OnboardingView.tsx';
import { StarsWalletModal } from './components/StarsWalletModal.tsx';
import { TRANSLATIONS, type Lang } from './i18n.ts';
import {
  DEFAULT_LIVE_PRICING,
  type AdminAlertsSummary,
  type LivePricingConfig,
  type ProfileItem,
  type UserAccount,
} from './types.ts';

type AppTab = 'discover' | 'chat' | 'account' | 'admin';

interface AdminSession {
  token: string;
  admin: { identifier: string; displayName: string };
}

const ADMIN_SESSION_STORAGE_KEY = 'partner_admin_session';
const REFERRAL_SESSION_KEY = 'partner_referral_code';

function extractInitialReferralCode(): string {
  try {
    const tgParam = (
      window as unknown as {
        Telegram?: { WebApp?: { initDataUnsafe?: { start_param?: string } } };
      }
    ).Telegram?.WebApp?.initDataUnsafe?.start_param;
    const params = new URLSearchParams(window.location.search);
    const urlRef = params.get('ref') || params.get('startapp') || '';
    const candidate = (tgParam || urlRef || '').trim();
    if (/^(ref_)?\d{1,12}$/i.test(candidate)) {
      const normalized = candidate.toLowerCase().startsWith('ref_') ? candidate.toLowerCase() : `ref_${candidate}`;
      sessionStorage.setItem(REFERRAL_SESSION_KEY, normalized);
      return normalized;
    }
    return sessionStorage.getItem(REFERRAL_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function playAdminAlertChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.24);
    });
  } catch {
    // ignore autoplay restriction
  }
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem('partner_lang');
      return saved === 'fa' ? 'fa' : 'en';
    } catch {
      return 'en';
    }
  });

  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    try {
      const tabParam = new URLSearchParams(window.location.search).get('tab');
      if (tabParam === 'chat' || tabParam === 'account' || tabParam === 'admin') {
        return tabParam;
      }
    } catch {
      // ignore
    }
    return 'discover';
  });
  const [userToken, setUserToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserAccount | null>(null);
  const [profile, setProfile] = useState<ProfileItem | null>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [livePricing, setLivePricing] = useState<LivePricingConfig>(DEFAULT_LIVE_PRICING);
  const [initialReferralCode] = useState<string>(() => extractInitialReferralCode());
  const [adminSession, setAdminSession] = useState<AdminSession | null>(() => {
    try {
      const raw = sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<AdminSession>;
      if (parsed && typeof parsed.token === 'string' && parsed.admin?.identifier) {
        return {
          token: parsed.token,
          admin: {
            identifier: parsed.admin.identifier,
            displayName: parsed.admin.displayName || parsed.admin.identifier,
          },
        };
      }
    } catch {
      // ignore storage errors
    }
    return null;
  });
  const [adminAlerts, setAdminAlerts] = useState<AdminAlertsSummary | null>(null);
  const prevAlertTotalRef = useRef<number | null>(null);

  const refreshLivePricing = useCallback(async () => {
    try {
      const data = await apiRequest<LivePricingConfig>('/api/stars/packages');
      if (data && Array.isArray(data.packages)) {
        setLivePricing(data);
      }
    } catch {
      // keep fallback
    }
  }, []);

  useEffect(() => {
    refreshLivePricing();
  }, [refreshLivePricing]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.title =
      lang === 'fa'
        ? 'partner — آشنایی هدفمند و گفت‌وگوی امن'
        : 'partner — Verified Introductions & Secure Chat';
    try {
      localStorage.setItem('partner_lang', lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const t = TRANSLATIONS[lang];

  const handleAuthSuccess = (token: string, nextUser: UserAccount, nextProfile: ProfileItem | null) => {
    setUserToken(token);
    setUser(nextUser);
    setProfile(nextProfile);
    setWalletOpen(false);
  };

  const handleBalanceUpdated = (starBalance: number, accountTier?: 'free' | 'active') => {
    setUser((prev) =>
      prev
        ? {
            ...prev,
            starBalance,
            accountTier: accountTier ?? prev.accountTier,
          }
        : prev
    );
  };

  const handleLogout = () => {
    setUserToken(null);
    setUser(null);
    setProfile(null);
    setWalletOpen(false);
    setActiveTab('discover');
  };

  const handleAdminLogin = (token: string, admin: { identifier: string; displayName: string }) => {
    const next: AdminSession = { token, admin };
    setAdminSession(next);
    try {
      sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleAdminLogout = useCallback(() => {
    setAdminSession(null);
    setAdminAlerts(null);
    prevAlertTotalRef.current = null;
    try {
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const refreshAdminAlerts = useCallback(async () => {
    const token = adminSession?.token;
    if (!token) return;
    try {
      const data = await apiRequest<AdminAlertsSummary>('/api/admin/alerts', { token });
      const total = data.pendingReceipts + data.unreadSupportMessages;
      if (prevAlertTotalRef.current !== null && total > prevAlertTotalRef.current) {
        playAdminAlertChime();
      }
      prevAlertTotalRef.current = total;
      setAdminAlerts(data);
    } catch {
      // ignore transient polling error
    }
  }, [adminSession?.token]);

  useEffect(() => {
    if (!adminSession?.token) {
      setAdminAlerts(null);
      prevAlertTotalRef.current = null;
      return;
    }
    refreshAdminAlerts();
    const id = window.setInterval(refreshAdminAlerts, 12000);
    return () => window.clearInterval(id);
  }, [adminSession?.token, refreshAdminAlerts]);

  const adminAlertCount = adminAlerts
    ? adminAlerts.pendingReceipts + adminAlerts.unreadSupportMessages
    : 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F7] text-[#18181B]">
      {/* 3-Zone Top Bar Contract + Full-Width Mobile Tab Strip */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-zinc-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3 md:gap-8">
          {/* Zone 1: Single text element Brand wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className="text-lg font-bold tracking-tight text-zinc-900 whitespace-nowrap shrink-0"
          >
            partner
          </button>

          {/* Zone 2 (Desktop): 4 concise single-line navigation links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {[
              { id: 'discover', label: t.nav.discover },
              { id: 'chat', label: t.nav.chat },
              { id: 'account', label: t.nav.account },
              {
                id: 'admin',
                label: adminAlertCount > 0 ? `${t.nav.admin} (${adminAlertCount})` : t.nav.admin,
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id as AppTab)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === item.id
                    ? 'border-[#0F766E] text-zinc-900 font-semibold'
                    : 'border-transparent text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Language Switcher & Primary Account / Stars Wallet Action */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'en' ? 'fa' : 'en'))}
              className="px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-zinc-700 border border-zinc-200 bg-[#FAF9F7] hover:bg-zinc-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'en' ? 'فارسی' : 'English'}
            </button>

            {user ? (
              <button
                type="button"
                onClick={() => setWalletOpen(true)}
                className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs font-medium text-white bg-zinc-900 hover:bg-zinc-800 rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num"
              >
                {t.nav.accountBadge(user.accountNumber, user.starBalance)}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('account')}
                className="px-3 sm:px-4 py-1.5 sm:py-2 text-xs font-medium text-white bg-[#0F766E] hover:bg-[#0D5F59] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                {t.nav.signUpLogin}
              </button>
            )}
          </div>
        </div>

        {/* Mobile / Telegram Mini App 4-Tab Bar (always 100% visible without clipping) */}
        <nav className="md:hidden grid grid-cols-4 border-t border-zinc-100 bg-[#FAF9F7]/80 px-2 text-xs font-medium">
          {[
            { id: 'discover', label: t.nav.discover },
            { id: 'chat', label: t.nav.chatShort },
            { id: 'account', label: t.nav.accountShort },
            {
              id: 'admin',
              label: adminAlertCount > 0 ? `${t.nav.adminShort} (${adminAlertCount})` : t.nav.adminShort,
            },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id as AppTab)}
              className={`py-2.5 px-1 text-center transition-colors whitespace-nowrap border-b-2 ${
                activeTab === item.id
                  ? 'border-[#0F766E] text-zinc-900 font-semibold bg-white/70'
                  : 'border-transparent text-zinc-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8">
        {activeTab === 'discover' && (
          <DiscoveryView
            lang={lang}
            user={user}
            userToken={userToken}
            livePricing={livePricing}
            onOpenWallet={() => setWalletOpen(true)}
            onBalanceChange={(stars) => handleBalanceUpdated(stars)}
            onNavigateAuth={() => setActiveTab('account')}
            onRequestSent={() => setActiveTab('chat')}
          />
        )}

        {activeTab === 'chat' && (
          <ChatWorkspace
            lang={lang}
            user={user}
            userToken={userToken}
            livePricing={livePricing}
            onNavigateAuth={() => setActiveTab('account')}
            onOpenWallet={() => setWalletOpen(true)}
            onBalanceChange={(stars) => handleBalanceUpdated(stars)}
          />
        )}

        {activeTab === 'account' && (
          <OnboardingView
            lang={lang}
            user={user}
            profile={profile}
            userToken={userToken}
            livePricing={livePricing}
            initialReferralCode={initialReferralCode}
            onAuthSuccess={handleAuthSuccess}
            onOpenWallet={() => setWalletOpen(true)}
            onLogout={handleLogout}
          />
        )}

        {activeTab === 'admin' && (
          <AdminConsoleView
            lang={lang}
            adminToken={adminSession?.token ?? null}
            adminInfo={adminSession?.admin ?? null}
            adminAlerts={adminAlerts}
            onAdminLogin={handleAdminLogin}
            onAdminLogout={handleAdminLogout}
            onRefreshAlerts={refreshAdminAlerts}
            onPricingUpdated={refreshLivePricing}
          />
        )}
      </main>

      {walletOpen && (
        <StarsWalletModal
          lang={lang}
          user={user}
          userToken={userToken}
          livePricing={livePricing}
          onClose={() => setWalletOpen(false)}
          onNavigateAuth={() => setActiveTab('account')}
        />
      )}

      <footer className="border-t border-zinc-200 bg-white mt-12">
        <div className="max-w-7xl mx-auto px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-zinc-500">
          <span>{t.footer.left}</span>
          <span>{t.footer.right}</span>
        </div>
      </footer>
    </div>
  );
}
