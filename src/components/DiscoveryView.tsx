import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Eye,
  Flag,
  Globe,
  Heart,
  Lock,
  MessageSquarePlus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  UserX,
  X,
} from 'lucide-react';
import { ApiError, apiRequest } from '../api.ts';
import { WORLD_COUNTRIES } from '../countries.ts';
import { AGE_BRACKET_LABELS, TRANSLATIONS, localizeProfileFields, type Lang } from '../i18n.ts';
import {
  AGE_BRACKETS,
  type LivePricingConfig,
  type ProfileItem,
  type UserAccount,
} from '../types.ts';

interface DiscoveryViewProps {
  lang: Lang;
  user: UserAccount | null;
  userToken: string | null;
  livePricing: LivePricingConfig;
  onOpenWallet: () => void;
  onBalanceChange: (newBalance: number) => void;
  onNavigateAuth: () => void;
  onRequestSent: () => void;
}

export const DiscoveryView: React.FC<DiscoveryViewProps> = ({
  lang,
  user,
  userToken,
  livePricing,
  onOpenWallet,
  onBalanceChange,
  onNavigateAuth,
  onRequestSent,
}) => {
  const t = TRANSLATIONS[lang].discovery;
  const bracketLabels = AGE_BRACKET_LABELS[lang];

  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [viewTab, setViewTab] = useState<'directory' | 'saved'>('directory');
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedGender, setSelectedGender] = useState<'all' | 'female' | 'male'>('all');
  const [selectedBrackets, setSelectedBrackets] = useState<string[]>([]);
  const [selectedCountry, setSelectedCountry] = useState('');
  const [cityQuery, setCityQuery] = useState('');
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [busyAction, setBusyAction] = useState<{ id: number; type: 'view' | 'like' | 'save' | 'request' } | null>(null);
  const [detailProfile, setDetailProfile] = useState<ProfileItem | null>(null);

  const [reportTarget, setReportTarget] = useState<ProfileItem | null>(null);
  const [reportReason, setReportReason] = useState<string>(TRANSLATIONS[lang].discovery.reportReasons[0]);
  const [reportDetails, setReportDetails] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  useEffect(() => {
    setReportReason(TRANSLATIONS[lang].discovery.reportReasons[0]);
  }, [lang]);

  const fetchPreviewProfiles = async () => {
    setLoading(true);
    setError(null);
    setViewTab('directory');
    try {
      const data = await apiRequest<{ profiles: ProfileItem[] }>('/api/profiles', { token: userToken });
      setProfiles(data.profiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading profiles');
    } finally {
      setLoading(false);
    }
  };

  const fetchSavedProfiles = async () => {
    if (!userToken) {
      setActionMessage({ type: 'err', text: t.authRequiredAction });
      onNavigateAuth();
      return;
    }
    setLoading(true);
    setError(null);
    setViewTab('saved');
    try {
      const data = await apiRequest<{ profiles: ProfileItem[] }>('/api/profiles/saved', { token: userToken });
      setProfiles(data.profiles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error loading saved profiles');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPreviewProfiles();
  }, [userToken]);

  const toggleBracket = (id: string) => {
    setSelectedBrackets((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handlePaidSearch = async () => {
    setActionMessage(null);
    if (!userToken || !user) {
      setActionMessage({ type: 'err', text: t.searchAuthError });
      onNavigateAuth();
      return;
    }
    if (user.starBalance < livePricing.searchCost) {
      onOpenWallet();
      return;
    }

    setSearching(true);
    setViewTab('directory');
    try {
      const res = await apiRequest<{
        profiles: ProfileItem[];
        starBalance: number;
      }>('/api/profiles/search', {
        method: 'POST',
        token: userToken,
        body: {
          gender: selectedGender === 'all' ? undefined : selectedGender,
          ageBrackets: selectedBrackets,
          country: selectedCountry || undefined,
          city: cityQuery.trim(),
        },
      });
      setProfiles(res.profiles);
      onBalanceChange(res.starBalance);
      setActionMessage({ type: 'ok', text: t.searchSuccess(res.starBalance, livePricing.searchCost) });
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Search failed',
      });
    } finally {
      setSearching(false);
    }
  };

  const handleResetPreview = () => {
    setSelectedGender('all');
    setSelectedBrackets([]);
    setSelectedCountry('');
    setCityQuery('');
    setActionMessage(null);
    fetchPreviewProfiles();
  };

  const handleVisitProfile = async (profile: ProfileItem) => {
    setActionMessage(null);
    if (!userToken || !user) {
      setActionMessage({ type: 'err', text: t.authRequiredAction });
      onNavigateAuth();
      return;
    }
    if (user.starBalance < livePricing.profileViewCost) {
      onOpenWallet();
      return;
    }

    setBusyAction({ id: profile.id, type: 'view' });
    try {
      const res = await apiRequest<{
        profile: ProfileItem;
        starBalance: number;
      }>(`/api/profiles/${profile.id}/view`, {
        method: 'POST',
        token: userToken,
      });
      onBalanceChange(res.starBalance);
      setDetailProfile(res.profile);
      setProfiles((prev) => prev.map((p) => (p.id === res.profile.id ? res.profile : p)));
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to view profile',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLikeProfile = async (profile: ProfileItem) => {
    setActionMessage(null);
    if (!userToken || !user) {
      setActionMessage({ type: 'err', text: t.authRequiredAction });
      onNavigateAuth();
      return;
    }
    if (profile.likedByMe) return;
    if (user.starBalance < livePricing.likeCost) {
      onOpenWallet();
      return;
    }

    setBusyAction({ id: profile.id, type: 'like' });
    try {
      const res = await apiRequest<{
        message: string;
        liked: boolean;
        likeCount: number;
        starBalance: number;
      }>(`/api/profiles/${profile.id}/like`, {
        method: 'POST',
        token: userToken,
      });
      onBalanceChange(res.starBalance);
      setProfiles((prev) =>
        prev.map((p) =>
          p.id === profile.id ? { ...p, likedByMe: true, likeCount: res.likeCount } : p
        )
      );
      setDetailProfile((prev) =>
        prev && prev.id === profile.id ? { ...prev, likedByMe: true, likeCount: res.likeCount } : prev
      );
      setActionMessage({ type: 'ok', text: res.message });
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Like failed',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveProfile = async (profile: ProfileItem) => {
    setActionMessage(null);
    if (!userToken || !user) {
      setActionMessage({ type: 'err', text: t.authRequiredAction });
      onNavigateAuth();
      return;
    }
    if (profile.savedByMe) return;
    if (user.starBalance < livePricing.saveCost) {
      onOpenWallet();
      return;
    }

    setBusyAction({ id: profile.id, type: 'save' });
    try {
      const res = await apiRequest<{
        message: string;
        saved: boolean;
        starBalance: number;
      }>(`/api/profiles/${profile.id}/save`, {
        method: 'POST',
        token: userToken,
      });
      onBalanceChange(res.starBalance);
      setProfiles((prev) =>
        prev.map((p) => (p.id === profile.id ? { ...p, savedByMe: true } : p))
      );
      setDetailProfile((prev) =>
        prev && prev.id === profile.id ? { ...prev, savedByMe: true } : prev
      );
      setActionMessage({ type: 'ok', text: res.message });
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Save failed',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendRequest = async (profile: ProfileItem) => {
    setActionMessage(null);
    if (!userToken || !user) {
      setActionMessage({ type: 'err', text: t.authRequiredAction });
      onNavigateAuth();
      return;
    }
    if (user.starBalance < livePricing.requestCost) {
      onOpenWallet();
      return;
    }

    setBusyAction({ id: profile.id, type: 'request' });
    try {
      const res = await apiRequest<{ message: string; starBalance: number }>(
        `/api/profiles/${profile.id}/conversation-request`,
        { method: 'POST', token: userToken }
      );
      onBalanceChange(res.starBalance);
      setDetailProfile(null);
      setActionMessage({ type: 'ok', text: res.message });
      onRequestSent();
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleBlockUser = async (profile: ProfileItem) => {
    if (!userToken) {
      onNavigateAuth();
      return;
    }
    try {
      const res = await apiRequest<{ message: string }>(`/api/users/${profile.ownerId}/block`, {
        method: 'POST',
        token: userToken,
      });
      setDetailProfile(null);
      setActionMessage({ type: 'ok', text: res.message });
      fetchPreviewProfiles();
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Block failed',
      });
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget || !userToken) return;
    setSubmittingReport(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/reports', {
        method: 'POST',
        token: userToken,
        body: {
          targetUserId: reportTarget.ownerId,
          reason: reportReason,
          details: reportDetails,
        },
      });
      setActionMessage({ type: 'ok', text: res.message });
      setReportTarget(null);
      setReportDetails('');
    } catch (err) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Report failed',
      });
    } finally {
      setSubmittingReport(false);
    }
  };

  const localizedDetail = detailProfile ? localizeProfileFields(detailProfile, lang) : null;

  return (
    <div className="space-y-8">
      <section className="flex flex-col md:flex-row md:items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-6 py-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <Star className="w-4 h-4 text-amber-500 fill-amber-400 shrink-0" />
            <span>{t.freeBannerTitle}</span>
          </div>
          <p className="text-xs sm:text-sm text-zinc-600 leading-relaxed">{t.freeBannerDesc(livePricing)}</p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {user ? (
            <button
              type="button"
              onClick={onOpenWallet}
              className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D5F59] rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num"
            >
              {user.starBalance} ★ · {t.activateBtn}
            </button>
          ) : (
            <button
              type="button"
              onClick={onNavigateAuth}
              className="px-4 py-2 text-sm font-medium text-white bg-[#0F766E] hover:bg-[#0D5F59] rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {t.registerBtn(livePricing.welcomeBonus)}
            </button>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-zinc-100 pb-4">
          <div>
            <h1 className="text-xl font-bold text-zinc-900">{t.heading}</h1>
            <p className="text-sm text-zinc-500 mt-1">{t.subheading}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Globe
                className={`w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 pointer-events-none ${
                  lang === 'fa' ? 'right-3' : 'left-3'
                }`}
              />
              <select
                value={selectedCountry}
                onChange={(e) => setSelectedCountry(e.target.value)}
                aria-label={t.countryFilterLabel}
                className={`${
                  lang === 'fa' ? 'pr-9 pl-3' : 'pl-9 pr-3'
                } py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] focus:outline-none focus:border-[#0F766E] w-44`}
              >
                <option value="">{t.allCountries}</option>
                {WORLD_COUNTRIES.map((c) => (
                  <option key={c.code} value={c.en}>
                    {lang === 'fa' ? c.fa : c.en}
                  </option>
                ))}
              </select>
            </div>
            <div className="relative">
              <Search
                className={`w-4 h-4 text-zinc-400 absolute top-1/2 -translate-y-1/2 pointer-events-none ${
                  lang === 'fa' ? 'right-3' : 'left-3'
                }`}
              />
              <input
                type="text"
                value={cityQuery}
                onChange={(e) => setCityQuery(e.target.value)}
                placeholder={t.searchPlaceholder}
                className={`${
                  lang === 'fa' ? 'pr-9 pl-3' : 'pl-9 pr-3'
                } py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] focus:outline-none focus:border-[#0F766E] w-48`}
              />
            </div>
            <div className="flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
              {[
                { key: 'all', label: t.allGenders },
                { key: 'female', label: t.women },
                { key: 'male', label: t.men },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setSelectedGender(tab.key as 'all' | 'female' | 'male')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedGender === tab.key
                      ? 'bg-white text-zinc-900 shadow-sm'
                      : 'text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-medium text-zinc-700">
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500" />
              <span>{t.ageFilterLabel}</span>
            </div>
            {selectedBrackets.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedBrackets([])}
                className="text-xs text-[#0F766E] hover:underline whitespace-nowrap shrink-0"
              >
                {t.clearAgeFilter(selectedBrackets.length)}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {AGE_BRACKETS.map((bracket) => {
              const active = selectedBrackets.includes(bracket.id);
              return (
                <button
                  key={bracket.id}
                  type="button"
                  onClick={() => toggleBracket(bracket.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#0F766E] text-white border-[#0F766E]'
                      : 'bg-[#FAF9F7] text-zinc-700 border-zinc-200 hover:border-zinc-300'
                  }`}
                >
                  {bracketLabels[bracket.id]}
                </button>
              );
            })}
          </div>

          <div className="pt-3 border-t border-zinc-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleResetPreview}
                className={`px-3.5 py-2 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'directory'
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                {t.resetPreviewBtn}
              </button>
              <button
                type="button"
                onClick={fetchSavedProfiles}
                className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                  viewTab === 'saved'
                    ? 'border-zinc-900 bg-zinc-900 text-white'
                    : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                <Bookmark className="w-3.5 h-3.5" />
                <span>{t.savedTabBtn}</span>
              </button>
            </div>

            <button
              type="button"
              disabled={searching}
              onClick={handlePaidSearch}
              className="px-5 py-2 text-xs sm:text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] transition-colors whitespace-nowrap shrink-0 font-mono-num"
            >
              {searching ? t.searchingBtn(livePricing.searchCost) : t.applySearchBtn(livePricing.searchCost)}
            </button>
          </div>
        </div>
      </section>

      {actionMessage && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            actionMessage.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {actionMessage.text}
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {[1, 2, 3].map((n) => (
            <div key={n} className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4 animate-pulse">
              <div className="aspect-[4/3] bg-zinc-100 rounded-lg" />
              <div className="h-4 bg-zinc-100 rounded w-1/2" />
              <div className="h-3 bg-zinc-100 rounded w-3/4" />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-200 bg-white p-8 text-center space-y-3">
          <p className="text-sm text-red-700">{error}</p>
          <button
            type="button"
            onClick={fetchPreviewProfiles}
            className="px-4 py-2 text-sm font-medium bg-zinc-900 text-white rounded-lg whitespace-nowrap"
          >
            {t.retry}
          </button>
        </div>
      ) : profiles.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-12 text-center space-y-3">
          <p className="text-base font-medium text-zinc-800">
            {viewTab === 'saved' ? t.savedEmptyTitle : t.emptyTitle}
          </p>
          <p className="text-sm text-zinc-500">
            {viewTab === 'saved' ? t.savedEmptyHint(livePricing.saveCost) : t.emptyHint}
          </p>
          <button
            type="button"
            onClick={handleResetPreview}
            className="px-4 py-2 text-sm font-medium border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap"
          >
            {t.showAll}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {profiles.map((rawProfile) => {
            const profile = localizeProfileFields(rawProfile, lang);
            const isLockedCard = Boolean(profile.isPreviewCard);
            const isViewing = busyAction?.id === profile.id && busyAction.type === 'view';
            const isLiking = busyAction?.id === profile.id && busyAction.type === 'like';
            const isSaving = busyAction?.id === profile.id && busyAction.type === 'save';
            const isRequesting = busyAction?.id === profile.id && busyAction.type === 'request';

            return (
              <article
                key={profile.id}
                className="rounded-xl border border-zinc-200 bg-white overflow-hidden flex flex-col"
              >
                <div className="aspect-square bg-zinc-100 relative overflow-hidden">
                  <img
                    src={profile.photoData}
                    alt={profile.displayName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = 'none';
                    }}
                  />
                </div>

                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div className="space-y-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <h2 className="text-lg font-bold text-zinc-900 truncate">{profile.displayName}</h2>
                      <span className="font-mono-num text-xs text-zinc-500 shrink-0">
                        #{profile.accountNumber}
                      </span>
                    </div>

                    <div className="text-xs text-zinc-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>{profile.gender === 'female' ? t.female : t.male}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {profile.age} {t.yearsOld} ({bracketLabels[profile.ageBracket] || profile.ageBracket})
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {profile.city}, {profile.country}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1 tabular-nums text-zinc-700">
                        <Heart className="w-3 h-3 text-rose-500 fill-rose-500" />
                        {profile.likeCount || 0}
                      </span>
                    </div>

                    {isLockedCard ? (
                      <div className="mt-2 p-3 rounded-lg bg-[#FAF9F7] border border-zinc-100 flex items-center gap-2 text-xs text-zinc-600">
                        <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        <span>{t.lockedPreviewHint(livePricing.profileViewCost)}</span>
                      </div>
                    ) : (
                      <>
                        <p className="text-xs text-zinc-500">
                          {t.approxArea} {profile.approxLocation}
                        </p>
                        {profile.bio && (
                          <p className="text-sm text-zinc-700 leading-relaxed line-clamp-2 pt-1">
                            {profile.bio}
                          </p>
                        )}
                        {profile.seekingAgeBrackets.length > 0 && (
                          <div className="pt-2 border-t border-zinc-100 text-xs text-zinc-500 space-y-1">
                            <div>
                              {t.seekingFor}{' '}
                              <span className="text-zinc-800 font-medium">
                                {profile.seekingGender === 'female' ? t.female : t.male}
                              </span>
                            </div>
                            <div className="leading-relaxed">
                              {t.seekingAges}{' '}
                              <span className="text-zinc-700">
                                {profile.seekingAgeBrackets.map((b) => bracketLabels[b] || b).join(' · ')}
                              </span>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  <div className="pt-3 border-t border-zinc-100 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={isViewing}
                        onClick={() => handleVisitProfile(profile)}
                        className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border border-zinc-200 bg-[#FAF9F7] text-zinc-900 hover:bg-zinc-100 rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>
                          {isViewing
                            ? t.visitingBtn(livePricing.profileViewCost)
                            : t.visitBtn(livePricing.profileViewCost)}
                        </span>
                      </button>

                      <button
                        type="button"
                        disabled={isRequesting}
                        onClick={() => handleSendRequest(profile)}
                        className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#0F766E] text-white hover:bg-[#0D5F59] rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num"
                      >
                        <MessageSquarePlus className="w-3.5 h-3.5" />
                        <span>
                          {isRequesting
                            ? t.requestSending(livePricing.requestCost)
                            : t.requestSend(livePricing.requestCost)}
                        </span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={isLiking || Boolean(profile.likedByMe)}
                        onClick={() => handleLikeProfile(profile)}
                        className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num ${
                          profile.likedByMe
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                        }`}
                      >
                        <Heart className={`w-3.5 h-3.5 ${profile.likedByMe ? 'fill-rose-500 text-rose-500' : ''}`} />
                        <span>{profile.likedByMe ? t.likedBtn : t.likeBtn(livePricing.likeCost)}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isSaving || Boolean(profile.savedByMe)}
                        onClick={() => handleSaveProfile(profile)}
                        className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg transition-colors whitespace-nowrap shrink-0 font-mono-num ${
                          profile.savedByMe
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                        }`}
                      >
                        <Bookmark className={`w-3.5 h-3.5 ${profile.savedByMe ? 'fill-emerald-600 text-emerald-700' : ''}`} />
                        <span>{profile.savedByMe ? t.savedBtn : t.saveBtn(livePricing.saveCost)}</span>
                      </button>

                      {user && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            title={t.reportTooltip}
                            onClick={() => setReportTarget(profile)}
                            className="p-1.5 text-zinc-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          >
                            <Flag className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            title={t.blockTooltip}
                            onClick={() => handleBlockUser(profile)}
                            className="p-1.5 text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 rounded-lg transition-colors"
                          >
                            <UserX className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <section className="rounded-xl border border-zinc-200 bg-white px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-zinc-600">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#0F766E] shrink-0" />
          <span>{t.privacyStrip}</span>
        </div>
        <span className="font-mono-num text-zinc-500 shrink-0">{t.countLabel(profiles.length)}</span>
      </section>

      {localizedDetail && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-zinc-200 bg-white overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-zinc-100">
              <h3 className="text-base font-bold text-zinc-900 font-mono-num">
                {t.detailModalTitle(localizedDetail.accountNumber, localizedDetail.displayName)}
              </h3>
              <button
                type="button"
                onClick={() => setDetailProfile(null)}
                className="text-zinc-500 hover:text-zinc-900"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="flex items-start gap-4">
                <img
                  src={localizedDetail.photoData}
                  alt={localizedDetail.displayName}
                  className="w-28 h-28 rounded-xl object-cover border border-zinc-200 shrink-0"
                />
                <div className="space-y-1.5 text-sm">
                  <div className="font-bold text-zinc-900 text-base">{localizedDetail.displayName}</div>
                  <div className="text-xs text-zinc-600">
                    {localizedDetail.gender === 'female' ? t.female : t.male} ·{' '}
                    <span className="tabular-nums">
                      {localizedDetail.age} {t.yearsOld} ({bracketLabels[localizedDetail.ageBracket] || localizedDetail.ageBracket})
                    </span>
                  </div>
                  <div className="text-xs text-zinc-600">
                    {localizedDetail.city}, {localizedDetail.country}
                  </div>
                  <div className="text-xs text-zinc-700 font-medium">
                    {t.approxArea} {localizedDetail.approxLocation}
                  </div>
                </div>
              </div>

              {localizedDetail.bio && (
                <p className="text-sm text-zinc-700 leading-relaxed bg-[#FAF9F7] p-4 rounded-lg border border-zinc-100">
                  {localizedDetail.bio}
                </p>
              )}

              <div className="text-xs text-zinc-600 space-y-1 border-t border-zinc-100 pt-3">
                <div>
                  {t.seekingFor}{' '}
                  <span className="font-semibold text-zinc-900">
                    {localizedDetail.seekingGender === 'female' ? t.female : t.male}
                  </span>
                </div>
                <div>
                  {t.seekingAges}{' '}
                  <span className="text-zinc-800">
                    {localizedDetail.seekingAgeBrackets.map((b) => bracketLabels[b] || b).join(' · ')}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-zinc-100">
                <button
                  type="button"
                  disabled={Boolean(localizedDetail.likedByMe)}
                  onClick={() => handleLikeProfile(localizedDetail)}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border rounded-lg font-mono-num ${
                    localizedDetail.likedByMe
                      ? 'border-rose-200 bg-rose-50 text-rose-700'
                      : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 ${localizedDetail.likedByMe ? 'fill-rose-500 text-rose-500' : ''}`} />
                  <span>{localizedDetail.likedByMe ? t.likedBtn : t.likeBtn(livePricing.likeCost)}</span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(localizedDetail.savedByMe)}
                  onClick={() => handleSaveProfile(localizedDetail)}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border rounded-lg font-mono-num ${
                    localizedDetail.savedByMe
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                  }`}
                >
                  <Bookmark className={`w-3.5 h-3.5 ${localizedDetail.savedByMe ? 'fill-emerald-600 text-emerald-700' : ''}`} />
                  <span>{localizedDetail.savedByMe ? t.savedBtn : t.saveBtn(livePricing.saveCost)}</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSendRequest(localizedDetail)}
                  className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#0F766E] text-white hover:bg-[#0D5F59] rounded-lg font-mono-num"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  <span>{t.requestSend(livePricing.requestCost)}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {reportTarget && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitReport}
            className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-zinc-900">
                {t.reportModalTitle(reportTarget.accountNumber, reportTarget.displayName)}
              </h3>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="text-xs text-zinc-500 hover:text-zinc-900"
              >
                {t.close}
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700">{t.reportReason}</label>
              <select
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
              >
                {t.reportReasons.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-700">{t.reportDetails}</label>
              <textarea
                rows={3}
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                placeholder={t.reportPlaceholder}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="px-4 py-2 text-sm border border-zinc-200 rounded-lg text-zinc-700"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={submittingReport}
                className="px-4 py-2 text-sm font-medium bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                {submittingReport ? t.submitting : t.submitReport}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
