import React, { useEffect, useState } from 'react';
import { Check, Copy, Receipt, Star, Upload, Wallet, X } from 'lucide-react';
import { apiRequest, formatLocalizedDate } from '../api.ts';
import { TRANSLATIONS, type Lang } from '../i18n.ts';
import type { LivePricingConfig, PaymentReceiptItem, UserAccount } from '../types.ts';

interface StarsWalletModalProps {
  lang: Lang;
  user: UserAccount | null;
  userToken: string | null;
  livePricing: LivePricingConfig;
  onClose: () => void;
  onNavigateAuth: () => void;
}

export const StarsWalletModal: React.FC<StarsWalletModalProps> = ({
  lang,
  user,
  userToken,
  livePricing,
  onClose,
  onNavigateAuth,
}) => {
  const t = TRANSLATIONS[lang].stars;
  const onbT = TRANSLATIONS[lang].onboarding;

  const activePackages = livePricing.packages.filter((p) => p.isActive);
  const [selectedPkgId, setSelectedPkgId] = useState<string>(activePackages[0]?.id || '');
  const [receiptPhoto, setReceiptPhoto] = useState('');
  const [referenceNote, setReferenceNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [myReceipts, setMyReceipts] = useState<PaymentReceiptItem[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const depositWallet = livePricing.depositWallet;

  const handleCopyAddress = async () => {
    const addr = depositWallet?.address?.trim();
    if (!addr) return;
    try {
      await navigator.clipboard.writeText(addr);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors on restricted frames
    }
  };

  useEffect(() => {
    if (!activePackages.some((p) => p.id === selectedPkgId) && activePackages[0]) {
      setSelectedPkgId(activePackages[0].id);
    }
  }, [livePricing, selectedPkgId, activePackages]);

  const loadMyReceipts = async () => {
    if (!userToken) return;
    try {
      const res = await apiRequest<{ receipts: PaymentReceiptItem[] }>('/api/stars/receipts/mine', {
        token: userToken,
      });
      setMyReceipts(res.receipts);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (userToken) {
      loadMyReceipts();
    }
  }, [userToken]);

  const handleReceiptFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErr(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.type.toLowerCase())) {
      setReceiptPhoto('');
      setErr(onbT.invalidFormatError);
      return;
    }
    if (file.size < 4096) {
      setReceiptPhoto('');
      setErr(onbT.tooSmallError);
      return;
    }
    if (file.size > 2_500_000) {
      setReceiptPhoto('');
      setErr(onbT.tooLargeError);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        if (img.width < 120 || img.height < 120) {
          setReceiptPhoto('');
          setErr(onbT.minDimsError);
          return;
        }
        setReceiptPhoto(result);
      };
      img.onerror = () => {
        setReceiptPhoto('');
        setErr(onbT.invalidImgError);
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToken || !user) {
      onClose();
      onNavigateAuth();
      return;
    }
    if (!selectedPkgId || !receiptPhoto) {
      setErr(t.selectPackageFirst);
      return;
    }

    setSubmitting(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await apiRequest<{ message: string; receipt: PaymentReceiptItem }>('/api/stars/receipts', {
        method: 'POST',
        token: userToken,
        body: {
          packageId: selectedPkgId,
          receiptPhoto,
          referenceNote: referenceNote.trim(),
        },
      });
      setMsg(res.message);
      setReceiptPhoto('');
      setReferenceNote('');
      await loadMyReceipts();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to submit receipt');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-xl border border-zinc-200 bg-white overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-start justify-between gap-4 border-b border-zinc-100 px-6 py-4 shrink-0">
          <div>
            <div className="flex items-center gap-2 text-base font-bold text-zinc-900">
              <Star className="w-5 h-5 text-amber-500 fill-amber-400" />
              <span>{t.modalTitle}</span>
            </div>
            <p className="text-xs text-zinc-500 mt-1">{t.rateNotice}</p>
          </div>
          <button type="button" onClick={onClose} className="text-zinc-500 hover:text-zinc-900">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {user && (
            <div className="p-4 rounded-lg bg-[#FAF9F7] border border-zinc-200 flex items-center justify-between">
              <span className="text-xs text-zinc-600">{t.currentBalance}</span>
              <span className="font-mono-num text-lg font-bold text-zinc-900">{user.starBalance} ★</span>
            </div>
          )}

          <div className="text-xs text-zinc-600 bg-zinc-50 border border-zinc-200 rounded-lg p-3.5 space-y-1">
            <div className="font-semibold text-zinc-800">{t.pricingTitle}</div>
            <div>{t.pricingSearch(livePricing.searchCost)}</div>
            <div>{t.pricingView(livePricing.profileViewCost)}</div>
            <div>{t.pricingLike(livePricing.likeCost)}</div>
            <div>{t.pricingSave(livePricing.saveCost)}</div>
            <div>{t.pricingRequest(livePricing.requestCost)}</div>
            <div>{t.pricingStartChat(livePricing.startChatCost)}</div>
            <div>{t.pricingChat}</div>
            <div className="text-emerald-700 font-medium pt-0.5">
              {t.pricingWelcome(livePricing.welcomeBonus)}
            </div>
          </div>

          {msg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
              {msg}
            </div>
          )}
          {err && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
              {err}
            </div>
          )}

          <form onSubmit={handleSubmitReceipt} className="space-y-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-zinc-800">{t.selectPkgLabel}</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {activePackages.map((pkg) => {
                  const usd = (pkg.usdCents / 100).toFixed(2);
                  const active = selectedPkgId === pkg.id;
                  return (
                    <button
                      key={pkg.id}
                      type="button"
                      onClick={() => setSelectedPkgId(pkg.id)}
                      className={`p-3.5 rounded-xl border text-center space-y-1 transition-colors ${
                        active
                          ? 'border-[#0F766E] bg-[#0F766E]/5 ring-1 ring-[#0F766E]'
                          : 'border-zinc-200 hover:border-zinc-300 bg-white'
                      }`}
                    >
                      <div className="font-mono-num text-base font-bold text-zinc-900">{pkg.stars} ★</div>
                      <div className="font-mono-num text-sm font-semibold text-[#0F766E]">${usd}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-[#FAF9F7] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900">
                  <Wallet className="w-4 h-4 text-[#0F766E] shrink-0" />
                  <span>{t.depositWalletTitle}</span>
                </div>
                {depositWallet?.network && (
                  <span className="text-[11px] font-medium text-[#0F766E] font-mono-num">
                    {depositWallet.network}
                  </span>
                )}
              </div>

              {depositWallet?.address ? (
                <div className="space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div
                      dir="ltr"
                      className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 bg-white font-mono-num text-xs text-zinc-900 break-all select-all"
                    >
                      {depositWallet.address}
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyAddress}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium border border-zinc-200 bg-white text-zinc-800 rounded-lg hover:bg-zinc-50 whitespace-nowrap shrink-0"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                          <span className="text-emerald-700">{t.copiedAddress}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-zinc-500" />
                          <span>{t.copyAddressBtn}</span>
                        </>
                      )}
                    </button>
                  </div>
                  {depositWallet.note && (
                    <p className="text-[11px] text-zinc-600 leading-relaxed">{depositWallet.note}</p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-zinc-500">{t.depositWalletUnset}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-zinc-800">{t.uploadReceiptLabel}</label>
                <label className="flex flex-col items-center justify-center gap-1.5 border border-dashed border-zinc-300 rounded-xl p-4 bg-[#FAF9F7] cursor-pointer hover:border-[#0F766E] transition-colors text-center">
                  <Upload className="w-5 h-5 text-zinc-500" />
                  <span className="text-xs text-zinc-600">{t.uploadReceiptHint}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleReceiptFile}
                    className="hidden"
                  />
                </label>
                {receiptPhoto && (
                  <div className="flex items-center gap-2.5 pt-1">
                    <img
                      src={receiptPhoto}
                      alt="Receipt preview"
                      className="w-12 h-12 rounded-lg object-cover border border-zinc-200"
                    />
                    <span className="text-xs text-emerald-700 font-medium">{t.receiptSelected}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-zinc-800">{t.referenceNoteLabel}</label>
                <textarea
                  rows={3}
                  value={referenceNote}
                  onChange={(e) => setReferenceNote(e.target.value)}
                  placeholder={t.referencePlaceholder}
                  className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg bg-[#FAF9F7]"
                />
              </div>
            </div>

            {user ? (
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] disabled:opacity-50"
              >
                {submitting ? t.submittingReceipt : t.submitReceiptBtn}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onNavigateAuth();
                }}
                className="w-full py-2.5 text-sm font-medium bg-zinc-900 text-white rounded-lg hover:bg-zinc-800"
              >
                {t.signInToUpload}
              </button>
            )}
          </form>

          {user && (
            <div className="pt-4 border-t border-zinc-100 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-zinc-900">
                <Receipt className="w-4 h-4 text-zinc-500" />
                <span>{t.myReceiptsTitle}</span>
              </div>
              {myReceipts.length === 0 ? (
                <p className="text-xs text-zinc-500">{t.noReceipts}</p>
              ) : (
                <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-lg">
                  {myReceipts.map((r) => (
                    <div key={r.id} className="p-3 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={r.receiptPhoto}
                          alt={`Receipt #${r.id}`}
                          className="w-10 h-10 rounded object-cover border border-zinc-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="font-mono-num font-semibold text-zinc-900">
                            {r.starsRequested} ★ · ${(r.usdCents / 100).toFixed(2)}
                          </div>
                          {r.adminNote && <div className="text-zinc-500 truncate">{r.adminNote}</div>}
                          <div className="text-[11px] text-zinc-400 tabular-nums">
                            {formatLocalizedDate(r.createdAt, lang)}
                          </div>
                        </div>
                      </div>
                      <span
                        className={`font-medium shrink-0 ${
                          r.status === 'approved'
                            ? 'text-emerald-700'
                            : r.status === 'rejected'
                            ? 'text-red-600'
                            : 'text-amber-700'
                        }`}
                      >
                        {r.status === 'approved'
                          ? t.receiptStatusApproved
                          : r.status === 'rejected'
                          ? t.receiptStatusRejected
                          : t.receiptStatusPending}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex justify-end px-6 py-3 border-t border-zinc-100 bg-[#FAF9F7] shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm border border-zinc-200 bg-white rounded-lg text-zinc-700 hover:bg-zinc-50"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
