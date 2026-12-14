import React, { useEffect, useState } from 'react';
import {
  Ban,
  Bell,
  CheckCircle2,
  Coins,
  DollarSign,
  Eye,
  Headphones,
  KeyRound,
  Lock,
  Receipt,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { ApiError, apiRequest, formatLocalizedDate } from '../api.ts';
import { TRANSLATIONS, localizeProfileFields, type Lang } from '../i18n.ts';
import type {
  AdminAccountingData,
  AdminAlertsSummary,
  AdminAuditLog,
  AdminConversationItem,
  AdminReportItem,
  AdminSupportThread,
  AdminTelegramAlertsConfig,
  DepositWalletConfig,
  LivePricingConfig,
  PaymentReceiptItem,
  ProfileItem,
  SupportMessage,
} from '../types.ts';

interface AdminStatus {
  needsBootstrap: boolean;
  envPasscodeConfigured: boolean;
  allowlistedIdentifiersHint: string[];
}

interface AdminConsoleViewProps {
  lang: Lang;
  adminToken: string | null;
  adminInfo: { identifier: string; displayName: string } | null;
  adminAlerts?: AdminAlertsSummary | null;
  onAdminLogin: (token: string, admin: { identifier: string; displayName: string }) => void;
  onAdminLogout: () => void;
  onRefreshAlerts?: () => void;
  onPricingUpdated?: () => void;
}

export const AdminConsoleView: React.FC<AdminConsoleViewProps> = ({
  lang,
  adminToken,
  adminInfo,
  adminAlerts,
  onAdminLogin,
  onAdminLogout,
  onRefreshAlerts,
  onPricingUpdated,
}) => {
  const t = TRANSLATIONS[lang].admin;
  const discT = TRANSLATIONS[lang].discovery;

  const [status, setStatus] = useState<AdminStatus | null>(null);

  const [adminIdentifier, setAdminIdentifier] = useState('admin@hammasir.local');
  const [displayName, setDisplayName] = useState('Security Administrator');
  const [password, setPassword] = useState('');
  const [mfaChallengeToken, setMfaChallengeToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [bootstrapSecretInfo, setBootstrapSecretInfo] = useState<{
    totpSecret: string;
    otpauthUrl: string;
    currentSampleCodeForInitialBind: string;
  } | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<
    'accounting' | 'receipts' | 'support' | 'profiles' | 'chats' | 'reports' | 'audit'
  >('accounting');

  const [accounting, setAccounting] = useState<AdminAccountingData | null>(null);
  const [pricingDraft, setPricingDraft] = useState<LivePricingConfig | null>(null);
  const [savingPricing, setSavingPricing] = useState(false);
  const [walletDraft, setWalletDraft] = useState<DepositWalletConfig>({
    address: '',
    network: 'USDT (TRC20)',
    note: '',
  });
  const [savingWallet, setSavingWallet] = useState(false);

  const [telegramCfg, setTelegramCfg] = useState<AdminTelegramAlertsConfig | null>(null);
  const [telegramBotTokenDraft, setTelegramBotTokenDraft] = useState('');
  const [telegramChatIdDraft, setTelegramChatIdDraft] = useState('');
  const [telegramBotUsernameDraft, setTelegramBotUsernameDraft] = useState('');
  const [savingTelegram, setSavingTelegram] = useState(false);
  const [testingTelegram, setTestingTelegram] = useState(false);

  const [receipts, setReceipts] = useState<PaymentReceiptItem[]>([]);
  const [receiptNotes, setReceiptNotes] = useState<Record<number, string>>({});
  const [zoomedReceipt, setZoomedReceipt] = useState<PaymentReceiptItem | null>(null);

  const [supportThreads, setSupportThreads] = useState<AdminSupportThread[]>([]);
  const [selectedSupportUserId, setSelectedSupportUserId] = useState<number | null>(null);
  const [supportMessages, setSupportMessages] = useState<SupportMessage[]>([]);
  const [supportReplyDraft, setSupportReplyDraft] = useState('');
  const [sendingSupportReply, setSendingSupportReply] = useState(false);

  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [starDeltaDraft, setStarDeltaDraft] = useState<Record<number, string>>({});
  const [starReasonDraft, setStarReasonDraft] = useState<Record<number, string>>({});
  const [deleteUserIdConfirm, setDeleteUserIdConfirm] = useState<number | null>(null);
  const [deleteUserReason, setDeleteUserReason] = useState<string>(t.defaultDeleteReason);

  const [conversations, setConversations] = useState<AdminConversationItem[]>([]);
  const [reports, setReports] = useState<AdminReportItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLog[]>([]);

  const [selectedConv, setSelectedConv] = useState<AdminConversationItem | null>(null);
  const [inspectReason, setInspectReason] = useState<string>(t.defaultInspectReason);
  const [inspectedMessages, setInspectedMessages] = useState<
    { id: number; senderAccountNumber: number; senderName: string; body: string; createdAt: string }[]
  >([]);
  const [consoleMessage, setConsoleMessage] = useState<string | null>(null);
  const [consoleError, setConsoleError] = useState<string | null>(null);

  useEffect(() => {
    setInspectReason(TRANSLATIONS[lang].admin.defaultInspectReason);
    setDeleteUserReason(TRANSLATIONS[lang].admin.defaultDeleteReason);
  }, [lang]);

  const loadStatus = async () => {
    try {
      const s = await apiRequest<AdminStatus>('/api/admin/status');
      setStatus(s);
      if (s.allowlistedIdentifiersHint.length > 0) {
        setAdminIdentifier(s.allowlistedIdentifiersHint[0]);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  const loadConsoleData = async (token: string) => {
    setConsoleError(null);
    try {
      const [accRes, recRes, supRes, tgRes, pRes, cRes, rRes, aRes] = await Promise.all([
        apiRequest<AdminAccountingData>('/api/admin/accounting', { token }),
        apiRequest<{ receipts: PaymentReceiptItem[] }>('/api/admin/receipts', { token }),
        apiRequest<{ threads: AdminSupportThread[] }>('/api/admin/support/threads', { token }),
        apiRequest<AdminTelegramAlertsConfig>('/api/admin/telegram-alerts', { token }),
        apiRequest<{ profiles: ProfileItem[] }>('/api/admin/profiles', { token }),
        apiRequest<{ conversations: AdminConversationItem[] }>('/api/admin/conversations', { token }),
        apiRequest<{ reports: AdminReportItem[] }>('/api/admin/reports', { token }),
        apiRequest<{ logs: AdminAuditLog[] }>('/api/admin/audit-logs', { token }),
      ]);
      setAccounting(accRes);
      setPricingDraft(accRes.pricing);
      if (accRes.pricing.depositWallet) {
        setWalletDraft(accRes.pricing.depositWallet);
      }
      setReceipts(recRes.receipts);
      setSupportThreads(supRes.threads);
      setTelegramCfg(tgRes);
      setTelegramChatIdDraft(tgRes.adminChatId || '');
      setTelegramBotUsernameDraft(tgRes.botUsername || '');
      setProfiles(pRes.profiles);
      setConversations(cRes.conversations);
      setReports(rRes.reports);
      setAuditLogs(aRes.logs);
      onRefreshAlerts?.();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        onAdminLogout();
        return;
      }
      setConsoleError(err instanceof Error ? err.message : 'Failed to load admin data');
    }
  };

  useEffect(() => {
    if (adminToken) {
      loadConsoleData(adminToken);
    }
  }, [adminToken]);

  const loadSupportThreadMessages = async (userId: number) => {
    if (!adminToken) return;
    try {
      const res = await apiRequest<{ messages: SupportMessage[] }>(
        `/api/admin/support/${userId}/messages`,
        { token: adminToken }
      );
      setSupportMessages(res.messages);
      setSupportThreads((prev) =>
        prev.map((th) => (th.userId === userId ? { ...th, unreadCount: 0 } : th))
      );
      onRefreshAlerts?.();
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to load support messages');
    }
  };

  useEffect(() => {
    if (adminToken && activeTab === 'support' && selectedSupportUserId) {
      loadSupportThreadMessages(selectedSupportUserId);
      const id = window.setInterval(() => loadSupportThreadMessages(selectedSupportUserId), 10000);
      return () => window.clearInterval(id);
    }
  }, [adminToken, activeTab, selectedSupportUserId]);

  const handleBootstrap = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiRequest<{
        totpSecret: string;
        otpauthUrl: string;
        currentSampleCodeForInitialBind: string;
      }>('/api/admin/bootstrap', {
        method: 'POST',
        body: { adminIdentifier, displayName, password },
      });
      setBootstrapSecretInfo(res);
      setMfaCode(res.currentSampleCodeForInitialBind);
      await loadStatus();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Admin setup failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleStep1Login = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiRequest<{
        mfaRequired: boolean;
        mfaChallengeToken: string;
        mfaSetupInfo?: {
          totpSecret: string;
          otpauthUrl: string;
          currentSampleCodeForInitialBind: string;
        } | null;
      }>('/api/admin/login', {
        method: 'POST',
        body: { adminIdentifier, password },
      });
      setMfaChallengeToken(res.mfaChallengeToken);
      if (res.mfaSetupInfo) {
        setBootstrapSecretInfo(res.mfaSetupInfo);
        setMfaCode(res.mfaSetupInfo.currentSampleCodeForInitialBind);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Step 1 auth failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleStep2Mfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallengeToken) return;
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res = await apiRequest<{
        adminToken: string;
        admin: { identifier: string; displayName: string };
      }>('/api/admin/mfa/verify', {
        method: 'POST',
        body: { mfaChallengeToken, code: mfaCode },
      });
      onAdminLogin(res.adminToken, res.admin);
      setMfaChallengeToken(null);
      setBootstrapSecretInfo(null);
      setPassword('');
      setMfaCode('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid MFA code');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !pricingDraft) return;
    setSavingPricing(true);
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string; pricing: LivePricingConfig }>('/api/admin/pricing', {
        method: 'PUT',
        token: adminToken,
        body: pricingDraft,
      });
      setPricingDraft(res.pricing);
      setConsoleMessage(res.message);
      onPricingUpdated?.();
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to update pricing');
    } finally {
      setSavingPricing(false);
    }
  };

  const handleSaveDepositWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingWallet(true);
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string; pricing: LivePricingConfig }>('/api/admin/deposit-wallet', {
        method: 'PUT',
        token: adminToken,
        body: walletDraft,
      });
      setPricingDraft(res.pricing);
      if (res.pricing.depositWallet) {
        setWalletDraft(res.pricing.depositWallet);
      }
      setConsoleMessage(res.message);
      onPricingUpdated?.();
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to save deposit wallet');
    } finally {
      setSavingWallet(false);
    }
  };

  const handleSaveTelegramAlerts = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingTelegram(true);
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string; config: AdminTelegramAlertsConfig }>(
        '/api/admin/telegram-alerts',
        {
          method: 'PUT',
          token: adminToken,
          body: {
            adminChatId: telegramChatIdDraft.trim(),
            botToken: telegramBotTokenDraft.trim(),
            botUsername: telegramBotUsernameDraft.trim(),
          },
        }
      );
      setTelegramCfg(res.config);
      setTelegramChatIdDraft(res.config.adminChatId || '');
      setTelegramBotUsernameDraft(res.config.botUsername || '');
      setTelegramBotTokenDraft('');
      onPricingUpdated?.();
      setConsoleMessage(res.message);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to save Telegram alert settings');
    } finally {
      setSavingTelegram(false);
    }
  };

  const handleTestTelegramAlert = async () => {
    if (!adminToken) return;
    setTestingTelegram(true);
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/admin/telegram-alerts/test', {
        method: 'POST',
        token: adminToken,
      });
      setConsoleMessage(res.message);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Telegram test alert failed');
    } finally {
      setTestingTelegram(false);
    }
  };

  const handleAutoDetectTelegramId = () => {
    const tgUser = (
      window as unknown as {
        Telegram?: { WebApp?: { initDataUnsafe?: { user?: { id?: number | string } } } };
      }
    ).Telegram?.WebApp?.initDataUnsafe?.user;
    if (tgUser?.id) {
      setTelegramChatIdDraft(String(tgUser.id));
    } else {
      setConsoleError(
        lang === 'fa'
          ? 'آیدی تلگرام فقط هنگام باز کردن مینی‌اپ داخل تلگرام خودکار خوانده می‌شود. می‌توانید آیدی عددی خودتان را دستی وارد کنید.'
          : 'Telegram user ID auto-detection works when opened inside the Telegram Mini App.'
      );
    }
  };

  const handleSendSupportReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || !selectedSupportUserId || !supportReplyDraft.trim()) return;
    setSendingSupportReply(true);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: SupportMessage }>(
        `/api/admin/support/${selectedSupportUserId}/messages`,
        {
          method: 'POST',
          token: adminToken,
          body: { body: supportReplyDraft.trim() },
        }
      );
      setSupportMessages((prev) => [...prev, res.message]);
      setSupportReplyDraft('');
      setSupportThreads((prev) =>
        prev.map((th) =>
          th.userId === selectedSupportUserId
            ? {
                ...th,
                lastMessage: res.message.body,
                lastSenderRole: 'admin',
                lastMessageAt: res.message.createdAt,
                unreadCount: 0,
              }
            : th
        )
      );
      onRefreshAlerts?.();
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to send reply');
    } finally {
      setSendingSupportReply(false);
    }
  };

  const handleReviewReceipt = async (receiptId: number, reviewStatus: 'approved' | 'rejected') => {
    if (!adminToken) return;
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/receipts/${receiptId}/review`, {
        method: 'POST',
        token: adminToken,
        body: {
          status: reviewStatus,
          note: (receiptNotes[receiptId] || '').trim(),
        },
      });
      setConsoleMessage(res.message);
      setZoomedReceipt(null);
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Receipt review failed');
    }
  };

  const handleReviewProfile = async (profileId: number, reviewStatus: 'approved' | 'rejected') => {
    if (!adminToken) return;
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/profiles/${profileId}/review`, {
        method: 'POST',
        token: adminToken,
        body: {
          status: reviewStatus,
          note: reviewStatus === 'approved' ? 'Verified real portrait' : 'Rejected non-authentic photo',
        },
      });
      setConsoleMessage(res.message);
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Review failed');
    }
  };

  const handleAdjustUserStars = async (userId: number) => {
    if (!adminToken) return;
    const delta = Number(starDeltaDraft[userId]);
    const reason = (starReasonDraft[userId] || '').trim() || 'Admin balance adjustment';
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/users/${userId}/stars`, {
        method: 'POST',
        token: adminToken,
        body: { delta, reason },
      });
      setConsoleMessage(res.message);
      setStarDeltaDraft((prev) => ({ ...prev, [userId]: '' }));
      setStarReasonDraft((prev) => ({ ...prev, [userId]: '' }));
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to adjust Stars');
    }
  };

  const handleDeleteFraudUser = async (userId: number) => {
    if (!adminToken) return;
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/users/${userId}`, {
        method: 'DELETE',
        token: adminToken,
        body: { reason: deleteUserReason.trim() || t.defaultDeleteReason },
      });
      setConsoleMessage(res.message);
      setDeleteUserIdConfirm(null);
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to delete user');
    }
  };

  const handleInspectConversation = async (conv: AdminConversationItem) => {
    if (!adminToken) return;
    if (inspectReason.trim().length < 4) {
      setConsoleError(t.inspectReasonError);
      return;
    }
    setConsoleError(null);
    try {
      const res = await apiRequest<{
        messages: { id: number; senderAccountNumber: number; senderName: string; body: string; createdAt: string }[];
      }>(`/api/admin/conversations/${conv.id}/messages?reason=${encodeURIComponent(inspectReason.trim())}`, {
        token: adminToken,
      });
      setSelectedConv(conv);
      setInspectedMessages(res.messages);
      setConsoleMessage(t.inspectSuccess(conv.id));
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to inspect conversation');
    }
  };

  const handleDeleteConversation = async (conversationId: number) => {
    if (!adminToken) return;
    if (inspectReason.trim().length < 4) {
      setConsoleError(t.inspectReasonError);
      return;
    }
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/conversations/${conversationId}`, {
        method: 'DELETE',
        token: adminToken,
        body: { reason: inspectReason.trim() },
      });
      setConsoleMessage(res.message);
      if (selectedConv?.id === conversationId) {
        setSelectedConv(null);
        setInspectedMessages([]);
      }
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to delete conversation');
    }
  };

  const handleDeleteChatMessage = async (conversationId: number, messageId: number) => {
    if (!adminToken) return;
    if (inspectReason.trim().length < 4) {
      setConsoleError(t.inspectReasonError);
      return;
    }
    setConsoleMessage(null);
    setConsoleError(null);
    try {
      const res = await apiRequest<{ message: string }>(
        `/api/admin/conversations/${conversationId}/messages/${messageId}`,
        {
          method: 'DELETE',
          token: adminToken,
          body: { reason: inspectReason.trim() },
        }
      );
      setConsoleMessage(res.message);
      setInspectedMessages((prev) => prev.filter((m) => m.id !== messageId));
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Failed to delete message');
    }
  };

  const handleResolveReport = async (reportId: number, action: 'reviewed' | 'dismissed', suspendTarget: boolean) => {
    if (!adminToken) return;
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/reports/${reportId}/resolve`, {
        method: 'POST',
        token: adminToken,
        body: { status: action, suspendTarget },
      });
      setConsoleMessage(res.message);
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Resolve failed');
    }
  };

  const handleToggleSuspend = async (userId: number, suspended: boolean) => {
    if (!adminToken) return;
    try {
      const res = await apiRequest<{ message: string }>(`/api/admin/users/${userId}/suspend`, {
        method: 'POST',
        token: adminToken,
        body: { suspended, reason: suspended ? 'Admin security suspension' : 'Admin unsuspension' },
      });
      setConsoleMessage(res.message);
      loadConsoleData(adminToken);
    } catch (err) {
      setConsoleError(err instanceof Error ? err.message : 'Suspension update failed');
    }
  };

  if (!adminToken || !adminInfo) {
    return (
      <div className="max-w-xl mx-auto space-y-6">
        <section className="rounded-xl border border-zinc-200 bg-white p-6 space-y-5">
          <div className="space-y-1 border-b border-zinc-100 pb-4">
            <div className="flex items-center gap-2 text-base font-bold text-zinc-900">
              <ShieldCheck className="w-5 h-5 text-[#0F766E]" />
              <span>{t.title}</span>
            </div>
            <p className="text-xs text-zinc-500">{t.subtitle}</p>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          {bootstrapSecretInfo && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 space-y-2 text-xs text-emerald-950">
              <p className="font-bold">{t.setupSuccessTitle}</p>
              <p>
                {t.totpSecretLabel}{' '}
                <span className="font-mono-num font-bold select-all">{bootstrapSecretInfo.totpSecret}</span>
              </p>
              <p>
                {t.initialCodeLabel}{' '}
                <span className="font-mono-num font-bold">{bootstrapSecretInfo.currentSampleCodeForInitialBind}</span>
              </p>
              <p className="text-emerald-800">{t.setupNextHint}</p>
            </div>
          )}

          {status?.needsBootstrap ? (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div className="p-3 rounded-lg bg-[#FAF9F7] border border-zinc-200 text-xs text-zinc-700">
                {t.needsBootstrapBanner}
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.identifierLabel}</label>
                <input
                  type="text"
                  required
                  value={adminIdentifier}
                  onChange={(e) => setAdminIdentifier(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.displayNameLabel}</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.passwordMinLabel}</label>
                <input
                  type="password"
                  required
                  minLength={10}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
              >
                {authBusy ? t.creating : t.bootstrapSubmit}
              </button>
            </form>
          ) : mfaChallengeToken ? (
            <form onSubmit={handleStep2Mfa} className="space-y-4">
              <div className="p-3 rounded-lg bg-[#FAF9F7] border border-zinc-200 text-xs text-zinc-700 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#0F766E] shrink-0" />
                <span>{t.step2Notice}</span>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.mfaCodeLabel}</label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  className="w-full px-3 py-2.5 text-center text-lg tracking-widest border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMfaChallengeToken(null)}
                  className="px-4 py-2.5 text-sm border border-zinc-200 rounded-lg text-zinc-700"
                >
                  {t.back}
                </button>
                <button
                  type="submit"
                  disabled={authBusy}
                  className="flex-1 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
                >
                  {authBusy ? t.verifying : t.verifyMfaBtn}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleStep1Login} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.identifierLabel}</label>
                <input
                  type="text"
                  required
                  value={adminIdentifier}
                  onChange={(e) => setAdminIdentifier(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.passwordLabel}</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
              <button
                type="submit"
                disabled={authBusy}
                className="w-full py-2.5 text-sm font-medium bg-zinc-900 text-white rounded-lg hover:bg-zinc-800 flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                <span>{authBusy ? t.checking : t.step1Btn}</span>
              </button>
            </form>
          )}
        </section>
      </div>
    );
  }

  const pendingReceiptsCount = Math.max(
    receipts.filter((r) => r.status === 'pending').length,
    adminAlerts?.pendingReceipts ?? 0
  );
  const unreadSupportCount = Math.max(
    supportThreads.reduce((acc, th) => acc + th.unreadCount, 0),
    adminAlerts?.unreadSupportMessages ?? 0
  );
  const unreadSupportUsersCount = Math.max(
    supportThreads.filter((th) => th.unreadCount > 0).length,
    adminAlerts?.unreadSupportUsers ?? 0
  );
  const selectedSupportThread =
    supportThreads.find((th) => th.userId === selectedSupportUserId) || null;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-zinc-200 bg-white px-6 py-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-bold text-zinc-900">{t.consoleTitle}</h1>
            <span className="font-mono-num text-xs text-zinc-500">{adminInfo.identifier}</span>
          </div>
          <p className="text-xs text-zinc-500 mt-0.5">{t.consoleSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-100 rounded-lg">
            {[
              { id: 'accounting', label: t.tabs.accounting },
              { id: 'receipts', label: t.tabs.receipts(pendingReceiptsCount) },
              { id: 'support', label: t.tabs.support(unreadSupportCount) },
              { id: 'profiles', label: t.tabs.profiles(profiles.length) },
              { id: 'chats', label: t.tabs.chats(conversations.length) },
              { id: 'reports', label: t.tabs.reports(reports.filter((r) => r.status === 'open').length) },
              { id: 'audit', label: t.tabs.audit(auditLogs.length) },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id as typeof activeTab);
                  if (tab.id === 'receipts' || tab.id === 'support') {
                    if (adminToken) loadConsoleData(adminToken);
                  }
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                  activeTab === tab.id ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              onAdminLogout();
              setSelectedConv(null);
            }}
            className="px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg text-zinc-700 hover:bg-zinc-50 whitespace-nowrap shrink-0"
          >
            {t.logoutAdmin}
          </button>
        </div>
      </section>

      {(pendingReceiptsCount > 0 || unreadSupportCount > 0) && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 text-xs text-amber-950">
            <Bell className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
            <div className="space-y-0.5">
              {pendingReceiptsCount > 0 && (
                <div className="font-semibold">{t.liveAlerts.pendingReceipts(pendingReceiptsCount)}</div>
              )}
              {unreadSupportCount > 0 && (
                <div className="font-semibold">
                  {t.liveAlerts.unreadSupport(unreadSupportCount, Math.max(1, unreadSupportUsersCount))}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {pendingReceiptsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('receipts');
                  if (adminToken) loadConsoleData(adminToken);
                }}
                className="px-3 py-1.5 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap"
              >
                {t.liveAlerts.viewReceiptsBtn}
              </button>
            )}
            {unreadSupportCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab('support');
                  if (adminAlerts?.latestSupportMessage?.userId) {
                    setSelectedSupportUserId(adminAlerts.latestSupportMessage.userId);
                  }
                  if (adminToken) loadConsoleData(adminToken);
                }}
                className="px-3 py-1.5 text-xs font-medium bg-zinc-900 text-white rounded-lg hover:bg-zinc-800 whitespace-nowrap"
              >
                {t.liveAlerts.openSupportBtn}
              </button>
            )}
          </div>
        </section>
      )}

      {consoleMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {consoleMessage}
        </div>
      )}
      {consoleError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {consoleError}
        </div>
      )}

      {activeTab === 'accounting' && accounting && pricingDraft && (
        <div className="space-y-6">
          {/* User & Financial KPI Strip */}
          <section className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-4">
            <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>{t.accountingSection.kpiTotalUsers}</span>
                <Users className="w-3.5 h-3.5 text-zinc-400" />
              </div>
              <div className="font-mono-num text-2xl font-bold text-zinc-900">{accounting.counts.totalUsers}</div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                {t.accountingSection.kpiActivePaid}: {accounting.counts.activeUsers} ·{' '}
                {t.accountingSection.kpiFreeStarter}: {accounting.counts.freeUsers}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>{t.accountingSection.kpiApprovedRevenue}</span>
                <DollarSign className="w-3.5 h-3.5 text-emerald-600" />
              </div>
              <div className="font-mono-num text-2xl font-bold text-emerald-700">
                ${(accounting.financials.approvedReceiptsRevenueCents / 100).toFixed(2)}
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                {t.accountingSection.kpiLedgerTotal}: ${(accounting.financials.totalLedgerUsdCents / 100).toFixed(2)}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>{t.accountingSection.kpiPendingReceipts}</span>
                <Receipt className="w-3.5 h-3.5 text-amber-600" />
              </div>
              <div className="font-mono-num text-2xl font-bold text-amber-700">
                {accounting.counts.pendingReceipts}
              </div>
              <div className="text-[11px] text-zinc-500 font-mono-num">
                ${(accounting.financials.pendingReceiptsCents / 100).toFixed(2)}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>{t.accountingSection.kpiStarsCirculation}</span>
                <Coins className="w-3.5 h-3.5 text-amber-500" />
              </div>
              <div className="font-mono-num text-2xl font-bold text-zinc-900">
                {accounting.financials.totalStarsInCirculation} ★
              </div>
              <div className="text-[11px] text-zinc-500 font-mono-num">
                {t.accountingSection.kpiStarsSpent}: {accounting.financials.totalStarsSpent} ★
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-1">
              <div className="flex items-center justify-between text-xs text-zinc-500">
                <span>{t.accountingSection.kpiConversations}</span>
                <Ban className="w-3.5 h-3.5 text-zinc-400" />
              </div>
              <div className="font-mono-num text-2xl font-bold text-zinc-900">
                {accounting.counts.totalConversations}
              </div>
              <div className="text-[11px] text-zinc-500 tabular-nums">
                {t.accountingSection.kpiSuspended}: {accounting.counts.suspendedUsers}
              </div>
            </div>
          </section>

          {/* Deposit Wallet & Payment Destination Controls */}
          <form onSubmit={handleSaveDepositWallet} className="rounded-xl border border-zinc-200 bg-white p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-100 pb-4">
              <div>
                <div className="flex items-center gap-2 text-base font-bold text-zinc-900">
                  <Wallet className="w-4 h-4 text-[#0F766E]" />
                  <h2>{t.accountingSection.walletTitle}</h2>
                </div>
                <p className="text-xs text-zinc-500 mt-0.5">{t.accountingSection.walletSubtitle}</p>
              </div>
              <button
                type="submit"
                disabled={savingWallet}
                className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingWallet ? t.accountingSection.savingWallet : t.accountingSection.saveWalletBtn}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">
                  {t.accountingSection.walletNetworkLabel}
                </label>
                <input
                  type="text"
                  maxLength={80}
                  value={walletDraft.network}
                  onChange={(e) => setWalletDraft((prev) => ({ ...prev, network: e.target.value }))}
                  placeholder={t.accountingSection.walletNetworkPlaceholder}
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>

              <div className="space-y-1.5 md:col-span-2">
                <label className="block text-xs font-medium text-zinc-700">
                  {t.accountingSection.walletAddressLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  maxLength={240}
                  value={walletDraft.address}
                  onChange={(e) => setWalletDraft((prev) => ({ ...prev, address: e.target.value }))}
                  placeholder={t.accountingSection.walletAddressPlaceholder}
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700">
                {t.accountingSection.walletNoteLabel}
              </label>
              <input
                type="text"
                maxLength={400}
                value={walletDraft.note}
                onChange={(e) => setWalletDraft((prev) => ({ ...prev, note: e.target.value }))}
                placeholder={t.accountingSection.walletNotePlaceholder}
                className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7]"
              />
            </div>
          </form>

          {/* Telegram Bot Push Alerts Configuration */}
          <form onSubmit={handleSaveTelegramAlerts} className="rounded-xl border border-zinc-200 bg-white p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-100 pb-4">
              <div>
                <div className="flex items-center gap-2 text-base font-bold text-zinc-900">
                  <Bell className="w-4 h-4 text-[#0F766E]" />
                  <h2>{t.accountingSection.telegramTitle}</h2>
                </div>
                <p className="text-xs text-zinc-500 mt-0.5">{t.accountingSection.telegramSubtitle}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleTestTelegramAlert}
                  disabled={testingTelegram}
                  className="px-3.5 py-2 text-xs font-medium border border-zinc-200 bg-[#FAF9F7] text-zinc-800 rounded-lg hover:bg-zinc-100 whitespace-nowrap"
                >
                  {testingTelegram ? t.accountingSection.telegramTestingBtn : t.accountingSection.telegramTestBtn}
                </button>
                <button
                  type="submit"
                  disabled={savingTelegram}
                  className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingTelegram ? t.accountingSection.telegramSavingBtn : t.accountingSection.telegramSaveBtn}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">
                  {t.accountingSection.telegramTokenLabel}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  disabled={telegramCfg?.tokenSource === 'env'}
                  value={telegramBotTokenDraft}
                  onChange={(e) => setTelegramBotTokenDraft(e.target.value)}
                  placeholder={
                    telegramCfg?.tokenSource === 'env'
                      ? t.accountingSection.telegramEnvManaged
                      : telegramCfg?.botTokenConfigured
                      ? t.accountingSection.telegramTokenConfigured
                      : t.accountingSection.telegramTokenPlaceholder
                  }
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num disabled:opacity-70"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-zinc-700">
                    {t.accountingSection.telegramChatIdLabel}
                  </label>
                  <button
                    type="button"
                    onClick={handleAutoDetectTelegramId}
                    className="text-[11px] font-medium text-[#0F766E] hover:underline"
                  >
                    {t.accountingSection.telegramDetectIdBtn}
                  </button>
                </div>
                <input
                  type="text"
                  dir="ltr"
                  disabled={telegramCfg?.chatIdSource === 'env'}
                  value={telegramChatIdDraft}
                  onChange={(e) => setTelegramChatIdDraft(e.target.value)}
                  placeholder={
                    telegramCfg?.chatIdSource === 'env'
                      ? t.accountingSection.telegramEnvManaged
                      : t.accountingSection.telegramChatIdPlaceholder
                  }
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num disabled:opacity-70"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">
                  {t.accountingSection.telegramBotUsernameLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={telegramBotUsernameDraft}
                  onChange={(e) => setTelegramBotUsernameDraft(e.target.value)}
                  placeholder={t.accountingSection.telegramBotUsernamePlaceholder}
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>
            </div>
          </form>

          {/* Live USD & Star Pricing Controls */}
          <form onSubmit={handleSavePricing} className="rounded-xl border border-zinc-200 bg-white p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-zinc-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-zinc-900">{t.accountingSection.pricingTitle}</h2>
                <p className="text-xs text-zinc-500 mt-0.5">{t.accountingSection.pricingSubtitle}</p>
              </div>
              <button
                type="submit"
                disabled={savingPricing}
                className="flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{savingPricing ? t.accountingSection.savingPricing : t.accountingSection.savePricingBtn}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-zinc-800">{t.accountingSection.packagesHeading}</h3>
                <div className="overflow-x-auto border border-zinc-200 rounded-lg">
                  <table className={`w-full text-xs ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
                    <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                      <tr>
                        <th className="px-3 py-2 font-medium">ID</th>
                        <th className="px-3 py-2 font-medium">{t.accountingSection.pkgStars}</th>
                        <th className="px-3 py-2 font-medium">{t.accountingSection.pkgUsd}</th>
                        <th className="px-3 py-2 font-medium text-center">{t.accountingSection.pkgActive}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100">
                      {pricingDraft.packages.map((pkg, idx) => (
                        <tr key={pkg.id}>
                          <td className="px-3 py-2 font-mono-num text-zinc-700">{pkg.id}</td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              min={1}
                              max={100000}
                              value={pkg.stars}
                              onChange={(e) => {
                                const val = Math.max(1, Number(e.target.value) || 0);
                                setPricingDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        packages: prev.packages.map((item, i) =>
                                          i === idx ? { ...item, stars: val } : item
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="w-24 px-2 py-1 border border-zinc-200 rounded bg-[#FAF9F7] font-mono-num"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <input
                              type="number"
                              step="0.50"
                              min="0.50"
                              value={(pkg.usdCents / 100).toFixed(2)}
                              onChange={(e) => {
                                const cents = Math.max(50, Math.round((Number(e.target.value) || 0) * 100));
                                setPricingDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        packages: prev.packages.map((item, i) =>
                                          i === idx ? { ...item, usdCents: cents } : item
                                        ),
                                      }
                                    : prev
                                );
                              }}
                              className="w-24 px-2 py-1 border border-zinc-200 rounded bg-[#FAF9F7] font-mono-num"
                            />
                          </td>
                          <td className="px-3 py-2 text-center">
                            <input
                              type="checkbox"
                              checked={pkg.isActive}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setPricingDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        packages: prev.packages.map((item, i) =>
                                          i === idx ? { ...item, isActive: checked } : item
                                        ),
                                      }
                                    : prev
                                );
                              }}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="space-y-3">
                <h3 className="text-xs font-bold text-zinc-800">{t.accountingSection.actionCostsHeading}</h3>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {[
                    { key: 'welcomeBonus', label: t.accountingSection.costWelcome },
                    { key: 'referralBonus', label: t.accountingSection.costReferralBonus },
                    { key: 'searchCost', label: t.accountingSection.costSearch },
                    { key: 'profileViewCost', label: t.accountingSection.costView },
                    { key: 'likeCost', label: t.accountingSection.costLike },
                    { key: 'saveCost', label: t.accountingSection.costSave },
                    { key: 'requestCost', label: t.accountingSection.costRequest },
                    { key: 'startChatCost', label: t.accountingSection.costStartChat },
                  ].map((field) => (
                    <div key={field.key} className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600">{field.label}</label>
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        value={pricingDraft[field.key as keyof LivePricingConfig] as number}
                        onChange={(e) => {
                          const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setPricingDraft((prev) => (prev ? { ...prev, [field.key]: val } : prev));
                        }}
                        className="w-full px-2.5 py-1.5 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </form>

          {/* Breakdown & Recent Platform Ledger */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-4 rounded-xl border border-zinc-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-100 text-xs font-bold text-zinc-900">
                {t.accountingSection.breakdownHeading}
              </div>
              <table className={`w-full text-xs ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
                <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t.accountingSection.colActionType}</th>
                    <th className="px-3 py-2 font-medium text-center">{t.accountingSection.colTxCount}</th>
                    <th className="px-3 py-2 font-medium text-center">{t.accountingSection.colStarsTotal}</th>
                    <th className="px-3 py-2 font-medium text-center">{t.accountingSection.colUsdTotal}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {accounting.breakdown.map((row) => (
                    <tr key={row.txType}>
                      <td className="px-3 py-2 font-mono-num text-zinc-800">{row.txType}</td>
                      <td className="px-3 py-2 text-center font-mono-num">{row.txCount}</td>
                      <td className="px-3 py-2 text-center font-mono-num">{row.starsTotal} ★</td>
                      <td className="px-3 py-2 text-center font-mono-num">
                        ${(row.usdCents / 100).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="lg:col-span-8 rounded-xl border border-zinc-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-zinc-100 text-xs font-bold text-zinc-900">
                {t.accountingSection.ledgerHeading}
              </div>
              <div className="overflow-x-auto max-h-[380px]">
                <table className={`w-full text-xs ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
                  <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                    <tr>
                      <th className="px-3 py-2 font-medium">{t.accountingSection.colUser}</th>
                      <th className="px-3 py-2 font-medium">{t.accountingSection.colDescription}</th>
                      <th className="px-3 py-2 font-medium text-center">{t.accountingSection.colDelta}</th>
                      <th className="px-3 py-2 font-medium text-center">{t.accountingSection.colBalance}</th>
                      <th className="px-3 py-2 font-medium">{t.accountingSection.colTime}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {accounting.recentTransactions.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-3 py-2 font-mono-num text-zinc-800 whitespace-nowrap">
                          #{tx.accountNumber} · {tx.displayName}
                        </td>
                        <td className="px-3 py-2 text-zinc-700">{tx.description}</td>
                        <td
                          className={`px-3 py-2 text-center font-mono-num font-semibold ${
                            tx.delta >= 0 ? 'text-emerald-700' : 'text-zinc-700'
                          }`}
                        >
                          {tx.delta >= 0 ? `+${tx.delta}` : tx.delta} ★
                        </td>
                        <td className="px-3 py-2 text-center font-mono-num">{tx.balanceAfter} ★</td>
                        <td className="px-3 py-2 text-zinc-500 tabular-nums whitespace-nowrap">
                          {formatLocalizedDate(tx.createdAt, lang)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}

      {activeTab === 'receipts' && (
        <section className="space-y-4">
          <div className="rounded-xl border border-zinc-200 bg-white px-6 py-4">
            <h2 className="text-base font-bold text-zinc-900">{t.receiptsSection.title}</h2>
            <p className="text-xs text-zinc-500 mt-0.5">{t.receiptsSection.subtitle}</p>
          </div>

          {receipts.length === 0 ? (
            <div className="rounded-xl border border-zinc-200 bg-white p-10 text-center text-sm text-zinc-500">
              {t.receiptsSection.empty}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {receipts.map((r) => (
                <div key={r.id} className="rounded-xl border border-zinc-200 bg-white overflow-hidden flex flex-col">
                  <button
                    type="button"
                    onClick={() => setZoomedReceipt(r)}
                    className="aspect-[4/3] bg-zinc-100 overflow-hidden cursor-zoom-in"
                  >
                    <img
                      src={r.receiptPhoto}
                      alt={`Receipt #${r.id}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <div className="p-4 flex-1 flex flex-col justify-between space-y-3 text-xs">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-zinc-900">
                          {r.displayName} <span className="font-mono-num text-zinc-500">#{r.accountNumber}</span>
                        </span>
                        <span
                          className={`font-semibold ${
                            r.status === 'approved'
                              ? 'text-emerald-700'
                              : r.status === 'rejected'
                              ? 'text-red-600'
                              : 'text-amber-700'
                          }`}
                        >
                          {r.status === 'approved'
                            ? t.receiptsSection.statusApproved
                            : r.status === 'rejected'
                            ? t.receiptsSection.statusRejected
                            : t.receiptsSection.statusPending}
                        </span>
                      </div>

                      <div className="font-mono-num text-sm font-bold text-[#0F766E]">
                        {r.starsRequested} ★ · ${(r.usdCents / 100).toFixed(2)}
                      </div>

                      {r.referenceNote && (
                        <div className="text-zinc-600">
                          {t.receiptsSection.noteLabel} {r.referenceNote}
                        </div>
                      )}
                      <div className="text-[11px] text-zinc-400 tabular-nums">
                        {formatLocalizedDate(r.createdAt, lang)}
                      </div>
                      {r.adminNote && <div className="text-zinc-600">{r.adminNote}</div>}
                    </div>

                    {r.status === 'pending' ? (
                      <div className="space-y-2 pt-2 border-t border-zinc-100">
                        <input
                          type="text"
                          value={receiptNotes[r.id] || ''}
                          onChange={(e) => setReceiptNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                          placeholder={t.receiptsSection.adminNotePlaceholder}
                          className="w-full px-2.5 py-1.5 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleReviewReceipt(r.id, 'approved')}
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{t.receiptsSection.approveBtn}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReviewReceipt(r.id, 'rejected')}
                            className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>{t.receiptsSection.rejectBtn}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      r.reviewedBy && (
                        <div className="pt-2 border-t border-zinc-100 text-[11px] text-zinc-400">
                          {t.receiptsSection.reviewedBy}: {r.reviewedBy}
                        </div>
                      )
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeTab === 'support' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
            <div className="space-y-1 border-b border-zinc-100 pb-3">
              <div className="flex items-center gap-2 text-sm font-bold text-zinc-900">
                <Headphones className="w-4 h-4 text-[#0F766E]" />
                <h2>{t.supportSection.title}</h2>
              </div>
              <p className="text-xs text-zinc-500">{t.supportSection.subtitle}</p>
            </div>

            {supportThreads.length === 0 ? (
              <p className="text-xs text-zinc-500 py-6 text-center">{t.supportSection.emptyThreads}</p>
            ) : (
              <div className="space-y-2 max-h-[460px] overflow-y-auto">
                {supportThreads.map((th) => (
                  <button
                    key={th.userId}
                    type="button"
                    onClick={() => setSelectedSupportUserId(th.userId)}
                    className={`w-full p-3 rounded-lg border flex items-center gap-3 transition-colors ${
                      lang === 'fa' ? 'text-right' : 'text-left'
                    } ${
                      selectedSupportUserId === th.userId
                        ? 'border-[#0F766E] bg-[#0F766E]/5'
                        : 'border-zinc-200 hover:bg-zinc-50'
                    }`}
                  >
                    {th.photoData ? (
                      <img
                        src={th.photoData}
                        alt={th.displayName}
                        className="w-10 h-10 rounded-lg object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-zinc-100 text-zinc-600 flex items-center justify-center text-xs font-bold shrink-0">
                        #{th.accountNumber}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-zinc-900 truncate">
                          {th.displayName}{' '}
                          <span className="font-mono-num font-normal text-zinc-500">#{th.accountNumber}</span>
                        </span>
                        {th.unreadCount > 0 && (
                          <span className="text-[11px] font-bold text-white bg-red-600 px-1.5 py-0.5 rounded shrink-0">
                            {t.supportSection.unreadTag(th.unreadCount)}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-zinc-600 truncate mt-0.5">{th.lastMessage}</p>
                      <div className="text-[11px] text-zinc-400 tabular-nums mt-0.5">
                        {formatLocalizedDate(th.lastMessageAt, lang)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-7 rounded-xl border border-zinc-200 bg-white flex flex-col min-h-[480px]">
            {!selectedSupportThread ? (
              <div className="flex-1 flex flex-col items-center justify-center p-10 text-center text-xs text-zinc-500 space-y-2">
                <Headphones className="w-8 h-8 text-zinc-300" />
                <p>{t.supportSection.selectThreadHint}</p>
              </div>
            ) : (
              <>
                <div className="px-5 py-4 border-b border-zinc-100 flex items-center gap-3">
                  {selectedSupportThread.photoData ? (
                    <img
                      src={selectedSupportThread.photoData}
                      alt={selectedSupportThread.displayName}
                      className="w-9 h-9 rounded-lg object-cover shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-lg bg-zinc-100 flex items-center justify-center text-xs font-bold">
                      #{selectedSupportThread.accountNumber}
                    </div>
                  )}
                  <div>
                    <div className="text-sm font-bold text-zinc-900">
                      {selectedSupportThread.displayName}{' '}
                      <span className="font-mono-num text-xs font-normal text-zinc-500">
                        #{selectedSupportThread.accountNumber}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex-1 p-5 space-y-3 overflow-y-auto max-h-[340px]">
                  {supportMessages.map((m) => {
                    const isAdmin = m.senderRole === 'admin';
                    return (
                      <div key={m.id} className={`flex ${isAdmin ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[80%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                            isAdmin
                              ? 'bg-[#0F766E] text-white'
                              : 'bg-[#FAF9F7] border border-zinc-200 text-zinc-900'
                          }`}
                        >
                          {isAdmin && (
                            <div className="text-[11px] font-semibold text-white/80 mb-0.5">
                              {t.supportSection.adminYou}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap">{m.body}</p>
                          <div
                            className={`text-[11px] mt-1 tabular-nums ${
                              isAdmin ? 'text-white/75' : 'text-zinc-400'
                            }`}
                          >
                            {formatLocalizedDate(m.createdAt, lang)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <form onSubmit={handleSendSupportReply} className="p-4 border-t border-zinc-100 flex items-center gap-2">
                  <input
                    type="text"
                    value={supportReplyDraft}
                    disabled={sendingSupportReply}
                    onChange={(e) => setSupportReplyDraft(e.target.value)}
                    placeholder={t.supportSection.replyPlaceholder}
                    className="flex-1 px-3.5 py-2.5 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] focus:outline-none focus:border-[#0F766E]"
                  />
                  <button
                    type="submit"
                    disabled={sendingSupportReply || !supportReplyDraft.trim()}
                    className="px-4 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Send className="w-4 h-4" />
                    <span>{sendingSupportReply ? t.supportSection.sendingReply : t.supportSection.replyBtn}</span>
                  </button>
                </form>
              </>
            )}
          </section>
        </div>
      )}

      {activeTab === 'profiles' && (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {profiles.map((rawP) => {
            const p = localizeProfileFields(rawP, lang);
            return (
              <div key={p.id} className="rounded-xl border border-zinc-200 bg-white overflow-hidden flex flex-col">
                <div className="aspect-[4/3] bg-zinc-100 overflow-hidden">
                  <img src={p.photoData} alt={p.displayName} className="w-full h-full object-cover" />
                </div>
                <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-zinc-900 truncate">
                        {p.displayName}
                        {p.isSuspended && (
                          <span className="mx-1.5 text-xs text-red-600">{t.suspendedTag}</span>
                        )}
                      </span>
                      <span className="font-mono-num text-xs text-zinc-500 shrink-0">#{p.accountNumber}</span>
                    </div>
                    <p className="text-xs text-zinc-500">
                      {p.age} {discT.yearsOld} · {p.city} · {t.statusLabel}{' '}
                      {p.status === 'approved' ? t.approved : p.status === 'pending' ? t.pending : t.rejected}
                    </p>
                    <p className="text-xs text-zinc-700 font-mono-num">
                      {t.starBalanceLabel} {p.starBalance ?? 0} ★
                    </p>
                    {p.photoReviewNote && <p className="text-xs text-zinc-600">{p.photoReviewNote}</p>}
                  </div>

                  <div className="space-y-2.5 pt-2 border-t border-zinc-100">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleReviewProfile(p.id, 'approved')}
                        className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t.approvePhoto}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleReviewProfile(p.id, 'rejected')}
                        className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{t.rejectPhoto}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        value={starDeltaDraft[p.ownerId] || ''}
                        onChange={(e) =>
                          setStarDeltaDraft((prev) => ({ ...prev, [p.ownerId]: e.target.value }))
                        }
                        placeholder="+50"
                        className="w-20 px-2 py-1 text-xs border border-zinc-200 rounded bg-[#FAF9F7] font-mono-num"
                      />
                      <input
                        type="text"
                        value={starReasonDraft[p.ownerId] || ''}
                        onChange={(e) =>
                          setStarReasonDraft((prev) => ({ ...prev, [p.ownerId]: e.target.value }))
                        }
                        placeholder={t.starReasonPlaceholder}
                        className="flex-1 min-w-0 px-2 py-1 text-xs border border-zinc-200 rounded bg-[#FAF9F7]"
                      />
                      <button
                        type="button"
                        onClick={() => handleAdjustUserStars(p.ownerId)}
                        className="px-2.5 py-1 text-xs font-medium border border-zinc-200 rounded hover:bg-zinc-50 whitespace-nowrap shrink-0"
                      >
                        {t.adjustStarsBtn}
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleSuspend(p.ownerId, !p.isSuspended)}
                        className="flex-1 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg hover:bg-zinc-50"
                      >
                        {p.isSuspended ? t.unsuspend : t.suspend}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteUserIdConfirm((prev) => (prev === p.ownerId ? null : p.ownerId))
                        }
                        className="flex-1 flex items-center justify-center gap-1 py-1.5 text-xs font-medium bg-red-600 text-white rounded-lg hover:bg-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t.deleteFraudUserBtn}</span>
                      </button>
                    </div>

                    {deleteUserIdConfirm === p.ownerId && (
                      <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 space-y-2">
                        <p className="text-[11px] font-medium text-red-900">{t.deleteUserPrompt}</p>
                        <input
                          type="text"
                          value={deleteUserReason}
                          onChange={(e) => setDeleteUserReason(e.target.value)}
                          className="w-full px-2 py-1 text-xs border border-red-200 rounded bg-white"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDeleteUserIdConfirm(null)}
                            className="px-2.5 py-1 text-xs border border-zinc-200 bg-white rounded"
                          >
                            {t.back}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteFraudUser(p.ownerId)}
                            className="px-2.5 py-1 text-xs bg-red-700 text-white rounded"
                          >
                            {t.deleteFraudUserBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {activeTab === 'chats' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-5 rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
            <div className="space-y-2 border-b border-zinc-100 pb-3">
              <h2 className="text-sm font-bold text-zinc-900">{t.allChatsTitle}</h2>
              <div className="space-y-1">
                <label className="block text-xs text-zinc-600">{t.auditReasonLabel}</label>
                <input
                  type="text"
                  value={inspectReason}
                  onChange={(e) => setInspectReason(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
            </div>

            {conversations.length === 0 ? (
              <p className="text-xs text-zinc-500">{t.noConvs}</p>
            ) : (
              <div className="space-y-2">
                {conversations.map((c) => (
                  <div
                    key={c.id}
                    className={`p-3 rounded-lg border flex items-center justify-between gap-2 ${
                      selectedConv?.id === c.id ? 'border-[#0F766E] bg-[#0F766E]/5' : 'border-zinc-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-zinc-900 truncate">
                        {c.userOne.displayName} (<span className="font-mono-num">#{c.userOne.accountNumber}</span>) ↔{' '}
                        {c.userTwo.displayName} (<span className="font-mono-num">#{c.userTwo.accountNumber}</span>)
                      </div>
                      <div className="text-[11px] text-zinc-500 mt-0.5 tabular-nums">
                        #{c.id} · {c.messageCount} {t.msgsCount} · {c.openReports} {t.openReportsCount}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleInspectConversation(c)}
                        className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-zinc-900 text-white rounded-lg hover:bg-zinc-800 whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{t.inspectBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteConversation(c.id)}
                        className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-lg hover:bg-red-50 whitespace-nowrap"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t.deleteConvBtn}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-7 rounded-xl border border-zinc-200 bg-white p-5 space-y-4 min-h-[420px]">
            {!selectedConv ? (
              <div className="py-16 text-center text-xs text-zinc-500">{t.inspectEmpty}</div>
            ) : (
              <>
                <div className="border-b border-zinc-100 pb-3 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-zinc-900">
                      {t.inspectHeader(selectedConv.id, selectedConv.userOne.displayName, selectedConv.userTwo.displayName)}
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">{t.inspectAuditLogged(inspectReason)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteConversation(selectedConv.id)}
                    className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t.deleteConvBtn}</span>
                  </button>
                </div>
                <div className="space-y-3 max-h-[360px] overflow-y-auto">
                  {inspectedMessages.map((m) => (
                    <div key={m.id} className="p-3 rounded-lg bg-[#FAF9F7] border border-zinc-200 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-zinc-900">
                          {m.senderName} <span className="font-mono-num text-zinc-500">#{m.senderAccountNumber}</span>
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="text-zinc-400 tabular-nums">{formatLocalizedDate(m.createdAt, lang)}</span>
                          <button
                            type="button"
                            onClick={() => handleDeleteChatMessage(selectedConv.id, m.id)}
                            className="text-xs text-red-600 hover:underline whitespace-nowrap"
                          >
                            {t.deleteMessageBtn}
                          </button>
                        </div>
                      </div>
                      <p className="text-sm text-zinc-800">{m.body}</p>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {activeTab === 'reports' && (
        <section className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className={`w-full text-xs ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
              <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                <tr>
                  <th className="px-4 py-3 font-medium">{t.cols.id}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.reporter}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.target}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.reason}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.status}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.action}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {reports.map((r) => (
                  <tr key={r.id} className="hover:bg-zinc-50/70">
                    <td className="px-4 py-3 font-mono-num">{r.id}</td>
                    <td className="px-4 py-3">
                      {r.reporter.displayName}{' '}
                      <span className="font-mono-num text-zinc-500">#{r.reporter.accountNumber}</span>
                    </td>
                    <td className="px-4 py-3">
                      {r.target.displayName}{' '}
                      <span className="font-mono-num text-zinc-500">#{r.target.accountNumber}</span>
                      {r.target.isSuspended && (
                        <span className="mx-1.5 text-red-600 font-semibold">{t.suspendedTag}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 max-w-xs">
                      <div className="font-medium text-zinc-900">{r.reason}</div>
                      {r.details && <div className="text-zinc-500 mt-0.5">{r.details}</div>}
                    </td>
                    <td className="px-4 py-3">
                      {r.status === 'open'
                        ? t.reportOpen
                        : r.status === 'reviewed'
                        ? t.reportReviewed
                        : t.reportDismissed}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {r.status === 'open' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleResolveReport(r.id, 'reviewed', true)}
                              className="px-2.5 py-1 bg-red-600 text-white rounded hover:bg-red-700 whitespace-nowrap"
                            >
                              {t.resolveAndSuspend}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleResolveReport(r.id, 'dismissed', false)}
                              className="px-2.5 py-1 border border-zinc-200 rounded hover:bg-zinc-50 whitespace-nowrap"
                            >
                              {t.dismissReport}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleSuspend(r.target.userId, !r.target.isSuspended)}
                          className="px-2.5 py-1 border border-zinc-200 rounded hover:bg-zinc-50 whitespace-nowrap"
                        >
                          {r.target.isSuspended ? t.unsuspend : t.suspend}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {activeTab === 'audit' && (
        <section className="rounded-xl border border-zinc-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className={`w-full text-xs ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
              <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                <tr>
                  <th className="px-4 py-3 font-medium">{t.cols.id}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.adminId}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.operation}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.entity}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.auditReason}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.ip}</th>
                  <th className="px-4 py-3 font-medium">{t.cols.time}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-zinc-50/70">
                    <td className="px-4 py-3 font-mono-num">{log.id}</td>
                    <td className="px-4 py-3 font-mono-num">{log.adminIdentifier}</td>
                    <td className="px-4 py-3 font-mono-num font-semibold text-zinc-800">{log.action}</td>
                    <td className="px-4 py-3 font-mono-num">
                      {log.targetType}:{log.targetId}
                    </td>
                    <td className="px-4 py-3">{log.reason}</td>
                    <td className="px-4 py-3 font-mono-num text-zinc-500">{log.ipAddress}</td>
                    <td className="px-4 py-3 tabular-nums text-zinc-500">
                      {formatLocalizedDate(log.createdAt, lang)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {zoomedReceipt && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          onClick={() => setZoomedReceipt(null)}
        >
          <div
            className="max-w-xl w-full rounded-xl bg-white border border-zinc-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={zoomedReceipt.receiptPhoto}
              alt={`Receipt #${zoomedReceipt.id}`}
              className="w-full max-h-[70vh] object-contain bg-zinc-950"
            />
            <div className="p-4 flex items-center justify-between gap-3 text-xs">
              <div className="font-mono-num font-bold text-zinc-900">
                #{zoomedReceipt.accountNumber} · {zoomedReceipt.starsRequested} ★ · $
                {(zoomedReceipt.usdCents / 100).toFixed(2)}
              </div>
              <button
                type="button"
                onClick={() => setZoomedReceipt(null)}
                className="px-3 py-1.5 border border-zinc-200 rounded-lg text-zinc-700"
              >
                {t.back}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
