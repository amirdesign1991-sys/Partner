import React, { useEffect, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Gift,
  Lock,
  RefreshCw,
  Share2,
  ShieldAlert,
  Star,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { apiRequest, formatLocalizedDate, getStableDeviceFingerprint } from '../api.ts';
import { WORLD_COUNTRIES } from '../countries.ts';
import { AGE_BRACKET_LABELS, TRANSLATIONS, localizeProfileFields, type Lang } from '../i18n.ts';
import {
  AGE_BRACKETS,
  type LivePricingConfig,
  type ProfileItem,
  type ReferralSummary,
  type StarTransaction,
  type UserAccount,
} from '../types.ts';

interface OnboardingViewProps {
  lang: Lang;
  user: UserAccount | null;
  profile: ProfileItem | null;
  userToken: string | null;
  livePricing: LivePricingConfig;
  initialReferralCode?: string;
  onAuthSuccess: (token: string, user: UserAccount, profile: ProfileItem | null) => void;
  onOpenWallet: () => void;
  onLogout: () => void;
}

export const OnboardingView: React.FC<OnboardingViewProps> = ({
  lang,
  user,
  profile,
  userToken,
  livePricing,
  initialReferralCode = '',
  onAuthSuccess,
  onOpenWallet,
  onLogout,
}) => {
  const t = TRANSLATIONS[lang].onboarding;
  const starsT = TRANSLATIONS[lang].stars;
  const discT = TRANSLATIONS[lang].discovery;
  const bracketLabels = AGE_BRACKET_LABELS[lang];

  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [challenge, setChallenge] = useState<{ question: string; challengeToken: string } | null>(null);
  const [challengeAnswer, setChallengeAnswer] = useState('');

  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [gender, setGender] = useState<'female' | 'male'>('female');
  const [age, setAge] = useState<number>(26);
  const [selectedCountryCode, setSelectedCountryCode] = useState<string>('IR');
  const [customCountry, setCustomCountry] = useState('');
  const [city, setCity] = useState(lang === 'fa' ? 'تهران' : 'Tehran');
  const [approxLocation, setApproxLocation] = useState('');
  const [seekingGender, setSeekingGender] = useState<'female' | 'male'>('male');
  const [seekingAgeBrackets, setSeekingAgeBrackets] = useState<string[]>(['23-27', '28-32']);
  const [bio, setBio] = useState('');
  const [referralCode, setReferralCode] = useState(initialReferralCode);
  const [photoData, setPhotoData] = useState('');
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdBanner, setCreatedBanner] = useState<{ accountNumber: number; bonusGranted: boolean } | null>(null);

  const [ledger, setLedger] = useState<StarTransaction[]>([]);
  const [referralSummary, setReferralSummary] = useState<ReferralSummary | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null);

  const loadChallenge = async () => {
    try {
      const data = await apiRequest<{ question: string; challengeToken: string }>('/api/auth/challenge');
      setChallenge(data);
      setChallengeAnswer('');
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadChallenge();
  }, [mode]);

  useEffect(() => {
    if (!userToken) {
      setLedger([]);
      setReferralSummary(null);
      return;
    }
    apiRequest<{ starBalance: number; transactions: StarTransaction[] }>('/api/stars/wallet', {
      token: userToken,
    })
      .then((res) => setLedger(res.transactions))
      .catch(() => {
        // ignore
      });
    apiRequest<ReferralSummary>('/api/referrals/me', {
      token: userToken,
    })
      .then((res) => setReferralSummary(res))
      .catch(() => {
        // ignore
      });
  }, [userToken, user?.starBalance]);

  const toggleSeekingBracket = (id: string) => {
    setSeekingAgeBrackets((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    setPhotoError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowedMimes.includes(file.type.toLowerCase())) {
      setPhotoData('');
      setPhotoError(t.invalidFormatError);
      return;
    }

    if (file.size < 4096) {
      setPhotoData('');
      setPhotoError(t.tooSmallError);
      return;
    }

    if (file.size > 2_500_000) {
      setPhotoData('');
      setPhotoError(t.tooLargeError);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        if (img.width < 150 || img.height < 150) {
          setPhotoData('');
          setPhotoError(t.minDimsError);
          return;
        }
        setPhotoData(result);
      };
      img.onerror = () => {
        setPhotoData('');
        setPhotoError(t.invalidImgError);
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!photoData) {
      setError(t.photoRequiredError);
      return;
    }
    if (seekingAgeBrackets.length === 0) {
      setError(t.bracketRequiredError);
      return;
    }
    if (!challenge) return;

    setSubmitting(true);
    try {
      const matchedCountry = WORLD_COUNTRIES.find((c) => c.code === selectedCountryCode);
      const effectiveCountry =
        selectedCountryCode === '__other__'
          ? customCountry.trim()
          : matchedCountry
          ? lang === 'fa'
            ? matchedCountry.fa
            : matchedCountry.en
          : customCountry.trim();

      const res = await apiRequest<{
        token: string;
        welcomeBonusGranted: boolean;
        user: UserAccount;
        profile: ProfileItem;
      }>('/api/auth/register', {
        method: 'POST',
        body: {
          email,
          password,
          phone,
          displayName,
          gender,
          age: Number(age),
          country: effectiveCountry,
          city,
          approxLocation,
          seekingGender,
          seekingAgeBrackets,
          photoData,
          bio,
          referralCode: referralCode.trim() || undefined,
          deviceFingerprint: getStableDeviceFingerprint(),
          challengeToken: challenge.challengeToken,
          challengeAnswer,
        },
      });
      setCreatedBanner({
        accountNumber: res.user.accountNumber,
        bonusGranted: res.welcomeBonusGranted,
      });
      onAuthSuccess(res.token, res.user, res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration error');
      loadChallenge();
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!challenge) return;

    setSubmitting(true);
    try {
      const res = await apiRequest<{
        token: string;
        user: UserAccount;
        profile: ProfileItem | null;
      }>('/api/auth/login', {
        method: 'POST',
        body: {
          email: loginEmail,
          password: loginPassword,
          challengeToken: challenge.challengeToken,
          challengeAnswer,
        },
      });
      onAuthSuccess(res.token, res.user, res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login error');
      loadChallenge();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoSwitch = async (accountNumber: number) => {
    setError(null);
    try {
      const res = await apiRequest<{
        token: string;
        user: UserAccount;
        profile: ProfileItem;
      }>('/api/auth/demo-switch', {
        method: 'POST',
        body: { accountNumber },
      });
      onAuthSuccess(res.token, res.user, res.profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo switch failed');
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToken) return;
    setError(null);
    setDeleteMsg(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/users/me', {
        method: 'DELETE',
        token: userToken,
        body: { password: deletePassword },
      });
      setDeleteMsg(res.message);
      setDeleteOpen(false);
      setDeletePassword('');
      onLogout();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  if (user && userToken) {
    const localizedProfile = profile ? localizeProfileFields(profile, lang) : null;
    return (
      <div className="max-w-3xl mx-auto space-y-6">
        {createdBanner && (
          <div
            className={`rounded-xl border p-5 flex items-start gap-3 ${
              createdBanner.bonusGranted
                ? 'border-emerald-200 bg-emerald-50'
                : 'border-amber-200 bg-amber-50'
            }`}
          >
            <CheckCircle2
              className={`w-5 h-5 shrink-0 mt-0.5 ${
                createdBanner.bonusGranted ? 'text-emerald-700' : 'text-amber-700'
              }`}
            />
            <div className="space-y-1">
              <p className="text-sm font-bold text-zinc-900 font-mono-num">
                {t.createdTitle(createdBanner.accountNumber)}
              </p>
              <p className="text-xs font-medium text-zinc-800">
                {createdBanner.bonusGranted ? t.createdBonusGranted : t.createdBonusLocked}
              </p>
              <p className="text-xs text-zinc-600">{t.createdDesc}</p>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <section className="rounded-xl border border-zinc-200 bg-white p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-100 pb-5">
            <div className="flex items-center gap-4">
              {localizedProfile?.photoData && (
                <img
                  src={localizedProfile.photoData}
                  alt={localizedProfile.displayName}
                  className="w-16 h-16 rounded-xl object-cover border border-zinc-200"
                />
              )}
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-zinc-900">
                    {localizedProfile?.displayName || 'User'}
                  </h2>
                  <span className="font-mono-num text-xs text-zinc-500">#{user.accountNumber}</span>
                </div>
                <p className="text-xs text-zinc-500 mt-1">
                  {t.accountStatus}{' '}
                  <span className="font-mono-num font-semibold text-zinc-900">{user.starBalance} ★</span>
                  <span className="mx-2">·</span>
                  {t.profileStatus}{' '}
                  {localizedProfile?.status === 'approved'
                    ? t.statusApproved
                    : localizedProfile?.status === 'pending'
                    ? t.statusPending
                    : t.statusRejected}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onOpenWallet}
                className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D5F59] rounded-lg whitespace-nowrap"
              >
                {t.activateBtn}
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="px-4 py-2 text-sm font-medium border border-zinc-200 rounded-lg text-zinc-700 hover:bg-zinc-50 whitespace-nowrap"
              >
                {t.logoutBtn}
              </button>
            </div>
          </div>

          {localizedProfile && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div className="p-4 rounded-lg bg-[#FAF9F7] space-y-1">
                <div className="text-xs text-zinc-500">{t.idLabel}</div>
                <div className="font-mono-num font-semibold text-zinc-900">#{localizedProfile.accountNumber}</div>
              </div>
              <div className="p-4 rounded-lg bg-[#FAF9F7] space-y-1">
                <div className="text-xs text-zinc-500">{t.ageLabel}</div>
                <div className="font-medium text-zinc-900">
                  {localizedProfile.age} {discT.yearsOld} ({bracketLabels[localizedProfile.ageBracket] || localizedProfile.ageBracket})
                </div>
              </div>
              <div className="p-4 rounded-lg bg-[#FAF9F7] space-y-1">
                <div className="text-xs text-zinc-500">{t.locationLabel}</div>
                <div className="font-medium text-zinc-900">
                  {localizedProfile.city}, {localizedProfile.country} — {localizedProfile.approxLocation}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-[#FAF9F7] space-y-1">
                <div className="text-xs text-zinc-500">{t.seekingLabel}</div>
                <div className="font-medium text-zinc-900">
                  {localizedProfile.seekingGender === 'female' ? discT.female : discT.male} ·{' '}
                  {localizedProfile.seekingAgeBrackets.map((b) => bracketLabels[b] || b).join(' / ')}
                </div>
              </div>
            </div>
          )}

          {/* Viral Invite & Referral Reward Card */}
          {(() => {
            const refCode = referralSummary?.referralCode || `ref_${user.accountNumber}`;
            const botUser = (referralSummary?.botUsername || livePricing.botUsername || '').replace(/^@+/, '');
            const inviteUrl = botUser
              ? `https://t.me/${botUser}?startapp=${encodeURIComponent(refCode)}`
              : `${window.location.origin}/?ref=${encodeURIComponent(refCode)}`;
            const rewardAmount = referralSummary?.referralBonus ?? livePricing.referralBonus ?? 10;
            const shareText = t.shareInviteText(rewardAmount);
            const tgShareHref = `https://t.me/share/url?url=${encodeURIComponent(inviteUrl)}&text=${encodeURIComponent(shareText)}`;

            const handleCopyInvite = async () => {
              try {
                await navigator.clipboard.writeText(inviteUrl);
                setCopiedInvite(true);
                window.setTimeout(() => setCopiedInvite(false), 2000);
              } catch {
                // ignore clipboard failure
              }
            };

            const handleShareTelegram = (e: React.MouseEvent<HTMLAnchorElement>) => {
              const tgWebApp = (
                window as unknown as {
                  Telegram?: { WebApp?: { openTelegramLink?: (url: string) => void } };
                }
              ).Telegram?.WebApp;
              if (tgWebApp?.openTelegramLink) {
                e.preventDefault();
                tgWebApp.openTelegramLink(tgShareHref);
              }
            };

            return (
              <div className="pt-4 border-t border-zinc-100 space-y-4">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-sm font-bold text-zinc-900">
                        <Gift className="w-4 h-4 text-[#0F766E] shrink-0" />
                        <span>{t.inviteSectionTitle}</span>
                      </div>
                      <p className="text-xs text-zinc-600 leading-relaxed">{t.inviteSectionSub(rewardAmount)}</p>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 text-xs">
                      <div className="px-3 py-1.5 rounded-lg bg-white border border-zinc-200 text-center">
                        <div className="text-[11px] text-zinc-500">{t.statInvited}</div>
                        <div className="font-mono-num font-bold text-zinc-900">
                          {referralSummary?.awardedCount ?? 0}
                        </div>
                      </div>
                      <div className="px-3 py-1.5 rounded-lg bg-white border border-zinc-200 text-center">
                        <div className="text-[11px] text-zinc-500">{t.statEarned}</div>
                        <div className="font-mono-num font-bold text-emerald-700">
                          {referralSummary?.totalStarsEarned ?? 0} ★
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-zinc-700">{t.inviteLinkLabel}</span>
                      <span className="font-mono-num text-zinc-500">
                        {t.inviteCodeTag} <strong className="text-zinc-900">{refCode}</strong>
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        dir="ltr"
                        value={inviteUrl}
                        onClick={(e) => e.currentTarget.select()}
                        className="flex-1 px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-white font-mono-num text-zinc-800"
                      />
                      <button
                        type="button"
                        onClick={handleCopyInvite}
                        className="flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-zinc-200 bg-white text-zinc-800 rounded-lg hover:bg-zinc-50 whitespace-nowrap shrink-0"
                      >
                        {copiedInvite ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedInvite ? t.copiedInviteBtn : t.copyInviteBtn}</span>
                      </button>
                      <a
                        href={tgShareHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={handleShareTelegram}
                        className="flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap shrink-0"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>{t.shareTelegramBtn}</span>
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Stars Wallet Ledger */}
          <div className="pt-4 border-t border-zinc-100 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 text-sm font-bold text-zinc-900">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-400" />
                  <span>{starsT.walletTitle}</span>
                </div>
                <p className="text-xs text-zinc-500 mt-0.5">{starsT.walletSub}</p>
              </div>
              <span className="font-mono-num text-base font-bold text-zinc-900">{user.starBalance} ★</span>
            </div>

            {ledger.length === 0 ? (
              <p className="text-xs text-zinc-500">{starsT.ledgerEmpty}</p>
            ) : (
              <div className="overflow-x-auto border border-zinc-200 rounded-lg">
                <table className="w-full text-xs">
                  <thead className="bg-[#FAF9F7] border-b border-zinc-200 text-zinc-600">
                    <tr>
                      <th className={`px-3 py-2 font-medium ${lang === 'fa' ? 'text-right' : 'text-left'}`}>
                        {starsT.colType}
                      </th>
                      <th className="px-3 py-2 font-medium text-center">{starsT.colDelta}</th>
                      <th className="px-3 py-2 font-medium text-center">{starsT.colBalance}</th>
                      <th className={`px-3 py-2 font-medium ${lang === 'fa' ? 'text-left' : 'text-right'}`}>
                        {starsT.colTime}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {ledger.map((tx) => (
                      <tr key={tx.id}>
                        <td className="px-3 py-2 text-zinc-800">{tx.description}</td>
                        <td
                          className={`px-3 py-2 text-center font-mono-num font-semibold ${
                            tx.delta >= 0 ? 'text-emerald-700' : 'text-zinc-700'
                          }`}
                        >
                          {tx.delta >= 0 ? `+${tx.delta}` : tx.delta} ★
                        </td>
                        <td className="px-3 py-2 text-center font-mono-num text-zinc-900">
                          {tx.balanceAfter} ★
                        </td>
                        <td
                          className={`px-3 py-2 text-zinc-500 font-mono-num ${
                            lang === 'fa' ? 'text-left' : 'text-right'
                          }`}
                        >
                          {formatLocalizedDate(tx.createdAt, lang)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-2">
              <p className="text-xs font-medium text-zinc-600">{t.demoSwitcherLabel}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => handleDemoSwitch(10001)}
                  className="px-3 py-1.5 text-xs border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
                >
                  {t.demoBtn1}
                </button>
                <button
                  type="button"
                  onClick={() => handleDemoSwitch(10002)}
                  className="px-3 py-1.5 text-xs border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
                >
                  {t.demoBtn2}
                </button>
                <button
                  type="button"
                  onClick={() => handleDemoSwitch(10007)}
                  className="px-3 py-1.5 text-xs border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
                >
                  {t.demoBtn3}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setDeleteOpen((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-600 border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap shrink-0 self-start sm:self-end"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t.deleteAccountBtn}</span>
            </button>
          </div>

          {deleteOpen && (
            <form
              onSubmit={handleDeleteAccount}
              className="p-4 rounded-lg border border-red-200 bg-red-50/50 space-y-3"
            >
              <p className="text-xs text-red-900 font-medium">{t.deleteConfirmPrompt}</p>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  required
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  className="flex-1 px-3 py-1.5 text-sm border border-zinc-200 rounded-lg bg-white"
                />
                <button
                  type="submit"
                  className="px-4 py-1.5 text-xs font-medium bg-red-600 text-white rounded-lg hover:bg-red-700 whitespace-nowrap"
                >
                  {t.deleteConfirmBtn}
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {deleteMsg && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {deleteMsg}
        </div>
      )}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <UserCheck className="w-4 h-4 text-[#0F766E]" />
            <span>{t.demoBarTitle}</span>
          </div>
          <p className="text-xs text-zinc-500">{t.demoBarDesc}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleDemoSwitch(10001)}
            className="px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
          >
            {t.demoBtn1}
          </button>
          <button
            type="button"
            onClick={() => handleDemoSwitch(10002)}
            className="px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
          >
            {t.demoBtn2}
          </button>
          <button
            type="button"
            onClick={() => handleDemoSwitch(10007)}
            className="px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
          >
            {t.demoBtn3}
          </button>
        </div>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-6 space-y-6">
        <div className="flex items-center justify-between border-b border-zinc-100 pb-4">
          <div>
            <h1 className="text-xl font-bold text-zinc-900">
              {mode === 'register' ? t.regTitle : t.loginTitle}
            </h1>
            <p className="text-xs text-zinc-500 mt-1">{t.subtitle}</p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
            <button
              type="button"
              onClick={() => setMode('register')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                mode === 'register' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
              }`}
            >
              {t.tabRegister}
            </button>
            <button
              type="button"
              onClick={() => setMode('login')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                mode === 'login' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
              }`}
            >
              {t.tabLogin}
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {mode === 'login' ? (
          <form onSubmit={handleLogin} className="space-y-4 max-w-md">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700">{t.emailLabel}</label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700">{t.passwordLabel}</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
              />
            </div>

            {challenge && (
              <div className="p-3 rounded-lg bg-[#FAF9F7] border border-zinc-200 flex items-center justify-between gap-3">
                <div className="text-xs text-zinc-700">{t.botQuestion(challenge.question)}</div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    required
                    value={challengeAnswer}
                    onChange={(e) => setChallengeAnswer(e.target.value)}
                    className="w-20 px-2.5 py-1.5 text-sm border border-zinc-200 rounded-md bg-white font-mono-num text-center"
                  />
                  <button
                    type="button"
                    onClick={loadChallenge}
                    title={t.refreshChallenge}
                    className="p-1.5 text-zinc-500 hover:text-zinc-900"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
            >
              {submitting ? t.loggingIn : t.loginSubmit}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRegister} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.emailLabel}</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.passwordLabel}</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.phoneLabel}</label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+98912..."
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-100">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q1Name}</label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={t.q1Placeholder}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q2Gender}</label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value as 'female' | 'male')}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                >
                  <option value="female">{discT.female}</option>
                  <option value="male">{discT.male}</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q3Age}</label>
                <input
                  type="number"
                  required
                  min={18}
                  max={110}
                  value={age}
                  onChange={(e) => setAge(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q4Country}</label>
                <select
                  value={selectedCountryCode}
                  onChange={(e) => setSelectedCountryCode(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                >
                  {WORLD_COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {lang === 'fa' ? `${c.fa} (${c.en})` : `${c.en} (${c.fa})`}
                    </option>
                  ))}
                  <option value="__other__">{t.q4SelectOther}</option>
                </select>
                {selectedCountryCode === '__other__' && (
                  <input
                    type="text"
                    required
                    value={customCountry}
                    onChange={(e) => setCustomCountry(e.target.value)}
                    placeholder={t.q4CustomPlaceholder}
                    className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] mt-1.5"
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q5City}</label>
                <input
                  type="text"
                  required
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder={t.q5PlaceholderIntl}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-700">{t.q6Approx}</label>
                <input
                  type="text"
                  required
                  value={approxLocation}
                  onChange={(e) => setApproxLocation(e.target.value)}
                  placeholder={t.q6Placeholder}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
            </div>

            <div className="space-y-4 pt-4 border-t border-zinc-100">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700">{t.q7Seeking}</label>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setSeekingGender('female')}
                    className={`px-4 py-2 text-sm rounded-lg border transition-colors whitespace-nowrap ${
                      seekingGender === 'female'
                        ? 'bg-[#0F766E] text-white border-[#0F766E]'
                        : 'bg-[#FAF9F7] text-zinc-700 border-zinc-200'
                    }`}
                  >
                    {t.seekingFemale}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSeekingGender('male')}
                    className={`px-4 py-2 text-sm rounded-lg border transition-colors whitespace-nowrap ${
                      seekingGender === 'male'
                        ? 'bg-[#0F766E] text-white border-[#0F766E]'
                        : 'bg-[#FAF9F7] text-zinc-700 border-zinc-200'
                    }`}
                  >
                    {t.seekingMale}
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700">{t.q8Brackets}</label>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {AGE_BRACKETS.map((bracket) => {
                    const checked = seekingAgeBrackets.includes(bracket.id);
                    return (
                      <button
                        key={bracket.id}
                        type="button"
                        onClick={() => toggleSeekingBracket(bracket.id)}
                        className={`px-3 py-2 text-xs font-medium rounded-lg border text-center transition-colors whitespace-nowrap ${
                          checked
                            ? 'bg-[#0F766E] text-white border-[#0F766E]'
                            : 'bg-[#FAF9F7] text-zinc-700 border-zinc-200 hover:border-zinc-300'
                        }`}
                      >
                        {bracketLabels[bracket.id]}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-zinc-100">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-700">{t.q9Photo}</label>
                <label className="flex flex-col items-center justify-center gap-2 border border-dashed border-zinc-300 rounded-xl p-5 bg-[#FAF9F7] cursor-pointer hover:border-[#0F766E] transition-colors">
                  <Camera className="w-6 h-6 text-zinc-500" />
                  <span className="text-xs font-medium text-zinc-700">{t.uploadHint}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </label>
                {photoError && <p className="text-xs text-red-600">{photoError}</p>}
                {photoData && (
                  <div className="flex items-center gap-3 pt-1">
                    <img
                      src={photoData}
                      alt="Preview"
                      className="w-16 h-16 rounded-lg object-cover border border-zinc-200"
                    />
                    <span className="text-xs text-emerald-700 font-medium">{t.photoUploaded}</span>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">{t.bioLabel}</label>
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder={t.bioPlaceholder}
                    className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">{t.referralCodeLabel}</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={referralCode}
                    onChange={(e) => setReferralCode(e.target.value)}
                    placeholder={t.referralCodePlaceholder}
                    className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] font-mono-num"
                  />
                  {referralCode.trim() && (
                    <p className="text-[11px] text-emerald-700 font-medium">
                      {t.referralDetected(referralCode.trim())}
                    </p>
                  )}
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-zinc-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              {challenge && (
                <div className="flex items-center gap-3 bg-[#FAF9F7] border border-zinc-200 rounded-lg px-3 py-2">
                  <Lock className="w-4 h-4 text-zinc-500 shrink-0" />
                  <span className="text-xs text-zinc-700">
                    {t.antiBotShort} <span className="font-mono-num font-bold">{challenge.question}</span>
                  </span>
                  <input
                    type="number"
                    required
                    value={challengeAnswer}
                    onChange={(e) => setChallengeAnswer(e.target.value)}
                    className="w-16 px-2 py-1 text-sm border border-zinc-200 rounded bg-white font-mono-num text-center"
                  />
                  <button type="button" onClick={loadChallenge} className="text-zinc-500 hover:text-zinc-900">
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="px-6 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] whitespace-nowrap shrink-0"
              >
                {submitting ? t.registering : t.registerSubmit}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
};
