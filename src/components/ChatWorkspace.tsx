import React, { useEffect, useState } from 'react';
import { Check, Flag, Headphones, MessageCircle, Send, Shield, UserX, X } from 'lucide-react';
import { ApiError, apiRequest, formatLocalizedDate } from '../api.ts';
import { TRANSLATIONS, localizeProfileFields, type Lang } from '../i18n.ts';
import {
  type ChatMessage,
  type ConversationSummary,
  type IncomingRequest,
  type LivePricingConfig,
  type OutgoingRequest,
  type SupportMessage,
  type UserAccount,
} from '../types.ts';

interface ChatWorkspaceProps {
  lang: Lang;
  user: UserAccount | null;
  userToken: string | null;
  livePricing: LivePricingConfig;
  onNavigateAuth: () => void;
  onOpenWallet: () => void;
  onBalanceChange: (newBalance: number) => void;
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  lang,
  user,
  userToken,
  livePricing,
  onNavigateAuth,
  onOpenWallet,
  onBalanceChange,
}) => {
  const t = TRANSLATIONS[lang].chat;
  const discT = TRANSLATIONS[lang].discovery;

  const [incoming, setIncoming] = useState<IncomingRequest[]>([]);
  const [outgoing, setOutgoing] = useState<OutgoingRequest[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [unreadSupportReplies, setUnreadSupportReplies] = useState(0);
  const [supportSelected, setSupportSelected] = useState(false);
  const [supportMessages, setSupportMessages] = useState<SupportMessage[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<string>(TRANSLATIONS[lang].chat.reportReasons[0]);
  const [reportDetails, setReportDetails] = useState('');

  useEffect(() => {
    setReportReason(TRANSLATIONS[lang].chat.reportReasons[0]);
  }, [lang]);

  const loadInbox = async () => {
    if (!userToken) return;
    setLoading(true);
    setError(null);
    try {
      const [incRes, outRes, convRes] = await Promise.all([
        apiRequest<{ requests: IncomingRequest[] }>('/api/conversation-requests/incoming', {
          token: userToken,
        }),
        apiRequest<{ requests: OutgoingRequest[] }>('/api/conversation-requests/outgoing', {
          token: userToken,
        }),
        apiRequest<{ conversations: ConversationSummary[]; unreadSupportReplies?: number }>('/api/conversations', {
          token: userToken,
        }),
      ]);
      setIncoming(incRes.requests);
      setOutgoing(outRes.requests);
      setConversations(convRes.conversations);
      setUnreadSupportReplies(Number(convRes.unreadSupportReplies ?? 0));
      if (convRes.conversations.length > 0 && !activeConvId && !supportSelected) {
        setActiveConvId(convRes.conversations[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inbox');
    } finally {
      setLoading(false);
    }
  };

  const loadSupportMessages = async () => {
    if (!userToken) return;
    try {
      const data = await apiRequest<{ messages: SupportMessage[] }>('/api/support/messages', {
        token: userToken,
      });
      setSupportMessages(data.messages);
      setUnreadSupportReplies(0);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load support chat');
    }
  };

  const loadMessages = async (convId: number, beforeId?: number) => {
    if (!userToken) return;
    try {
      const qs = beforeId ? `?beforeId=${beforeId}&limit=30` : '?limit=30';
      const data = await apiRequest<{ messages: ChatMessage[]; hasMore: boolean }>(
        `/api/conversations/${convId}/messages${qs}`,
        { token: userToken }
      );
      if (beforeId) {
        setMessages((prev) => [...data.messages, ...prev]);
      } else {
        setMessages(data.messages);
      }
      setHasMore(data.hasMore);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load messages');
    }
  };

  useEffect(() => {
    if (userToken) {
      loadInbox();
    }
  }, [userToken]);

  useEffect(() => {
    if (userToken && supportSelected) {
      loadSupportMessages();
      const id = window.setInterval(loadSupportMessages, 10000);
      return () => window.clearInterval(id);
    }
  }, [supportSelected, userToken]);

  useEffect(() => {
    if (userToken && activeConvId && !supportSelected) {
      loadMessages(activeConvId);
    } else if (!supportSelected) {
      setMessages([]);
    }
  }, [activeConvId, supportSelected, userToken]);

  const handleRespondRequest = async (requestId: number, action: 'accept' | 'reject') => {
    if (!userToken || !user) return;
    if (action === 'accept' && user.starBalance < livePricing.startChatCost) {
      onOpenWallet();
      return;
    }
    setFeedback(null);
    setError(null);
    try {
      const res = await apiRequest<{
        message: string;
        conversationId?: number;
        starBalance?: number;
      }>(`/api/conversation-requests/${requestId}/${action}`, {
        method: 'POST',
        token: userToken,
      });
      if (typeof res.starBalance === 'number') {
        onBalanceChange(res.starBalance);
      }
      setFeedback(res.message);
      await loadInbox();
      if (res.conversationId) {
        setActiveConvId(res.conversationId);
      }
    } catch (err) {
      if (err instanceof ApiError && err.requiresStars) {
        onOpenWallet();
      }
      setError(err instanceof Error ? err.message : 'Failed to process request');
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToken || !draft.trim()) return;
    if (supportSelected) {
      setSending(true);
      setError(null);
      try {
        const res = await apiRequest<{ message: SupportMessage }>('/api/support/messages', {
          method: 'POST',
          token: userToken,
          body: { body: draft.trim() },
        });
        setSupportMessages((prev) => [...prev, res.message]);
        setDraft('');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to send support message');
      } finally {
        setSending(false);
      }
      return;
    }

    if (!activeConvId) return;
    setSending(true);
    setError(null);
    try {
      const res = await apiRequest<{ message: ChatMessage }>(
        `/api/conversations/${activeConvId}/messages`,
        {
          method: 'POST',
          token: userToken,
          body: { body: draft.trim() },
        }
      );
      setMessages((prev) => [...prev, res.message]);
      setDraft('');
      loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const activeConv = conversations.find((c) => c.id === activeConvId) || null;
  const activePeer = activeConv ? localizeProfileFields(activeConv.peer, lang) : null;

  const handleBlockPeer = async () => {
    if (!userToken || !activeConv) return;
    try {
      const res = await apiRequest<{ message: string }>(`/api/users/${activeConv.peer.userId}/block`, {
        method: 'POST',
        token: userToken,
      });
      setFeedback(res.message);
      setActiveConvId(null);
      loadInbox();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Block failed');
    }
  };

  const handleReportPeer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userToken || !activeConv) return;
    try {
      const res = await apiRequest<{ message: string }>('/api/reports', {
        method: 'POST',
        token: userToken,
        body: {
          targetUserId: activeConv.peer.userId,
          conversationId: activeConv.id,
          reason: reportReason,
          details: reportDetails,
        },
      });
      setFeedback(res.message);
      setReportOpen(false);
      setReportDetails('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Report failed');
    }
  };

  if (!user || !userToken) {
    return (
      <div className="max-w-xl mx-auto rounded-xl border border-zinc-200 bg-white p-10 text-center space-y-4">
        <MessageCircle className="w-8 h-8 text-zinc-400 mx-auto" />
        <h2 className="text-lg font-bold text-zinc-900">{t.signInTitle}</h2>
        <p className="text-sm text-zinc-600">{t.signInDesc}</p>
        <button
          type="button"
          onClick={onNavigateAuth}
          className="px-5 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
        >
          {t.signInBtn}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {feedback}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-4 space-y-6">
          <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
              <h2 className="text-sm font-bold text-zinc-900">{t.incomingTitle}</h2>
              <span className="font-mono-num text-xs text-zinc-500">{incoming.length}</span>
            </div>

            {loading ? (
              <p className="text-xs text-zinc-500">{t.loading}</p>
            ) : incoming.length === 0 ? (
              <p className="text-xs text-zinc-500">{t.noIncoming}</p>
            ) : (
              <div className="space-y-3">
                {incoming.map((req) => {
                  const requester = localizeProfileFields(req.requester, lang);
                  return (
                    <div key={req.id} className="pb-3 border-b border-zinc-100 last:border-b-0 last:pb-0 space-y-2.5">
                      <div className="flex items-center gap-3">
                        <img
                          src={requester.photoData}
                          alt={requester.displayName}
                          className="w-11 h-11 rounded-lg object-cover border border-zinc-200 shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-zinc-900 truncate">
                            {requester.displayName}{' '}
                            <span className="font-mono-num text-xs font-normal text-zinc-500">
                              #{requester.accountNumber}
                            </span>
                          </div>
                          <div className="text-xs text-zinc-500">
                            {requester.age} {discT.yearsOld} · {requester.city}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleRespondRequest(req.id, 'accept')}
                          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59]"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{t.acceptStartChat(livePricing.startChatCost)}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRespondRequest(req.id, 'reject')}
                          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-zinc-200 text-zinc-700 rounded-lg hover:bg-zinc-50"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{t.reject}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-4">
            <button
              type="button"
              onClick={() => {
                setSupportSelected(true);
                setActiveConvId(null);
              }}
              className={`w-full p-3 rounded-lg flex items-center gap-3 transition-colors ${
                lang === 'fa' ? 'text-right' : 'text-left'
              } ${
                supportSelected
                  ? 'bg-[#0F766E]/10 text-zinc-900 ring-1 ring-[#0F766E]'
                  : 'hover:bg-zinc-50 text-zinc-800'
              }`}
            >
              <div className="w-10 h-10 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                <Headphones className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold truncate">{t.supportCardTitle}</span>
                  {unreadSupportReplies > 0 && (
                    <span className="font-mono-num text-[11px] font-bold text-white bg-red-600 px-1.5 py-0.5 rounded">
                      {unreadSupportReplies}
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 truncate mt-0.5">{t.supportCardSub}</p>
              </div>
            </button>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
              <h2 className="text-sm font-bold text-zinc-900">{t.activeConvsTitle}</h2>
              <span className="font-mono-num text-xs text-zinc-500">{conversations.length}</span>
            </div>

            {conversations.length === 0 ? (
              <p className="text-xs text-zinc-500">{t.noConvs}</p>
            ) : (
              <div className="space-y-1.5">
                {conversations.map((conv) => {
                  const peer = localizeProfileFields(conv.peer, lang);
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => {
                        setSupportSelected(false);
                        setActiveConvId(conv.id);
                      }}
                      className={`w-full p-3 rounded-lg flex items-center gap-3 transition-colors ${
                        lang === 'fa' ? 'text-right' : 'text-left'
                      } ${
                        !supportSelected && activeConvId === conv.id
                          ? 'bg-[#0F766E]/10 text-zinc-900'
                          : 'hover:bg-zinc-50 text-zinc-700'
                      }`}
                    >
                      <img
                        src={peer.photoData}
                        alt={peer.displayName}
                        className="w-10 h-10 rounded-lg object-cover shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold truncate">{peer.displayName}</span>
                          <span className="font-mono-num text-[11px] text-zinc-500">
                            #{peer.accountNumber}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-500 truncate mt-0.5">
                          {conv.lastMessage || t.startChatHint}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {outgoing.length > 0 && (
            <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-3">
              <h2 className="text-sm font-bold text-zinc-900 border-b border-zinc-100 pb-2">
                {t.outgoingTitle}
              </h2>
              <div className="space-y-2">
                {outgoing.map((req) => {
                  const target = localizeProfileFields(req.target, lang);
                  return (
                    <div key={req.id} className="flex items-center justify-between text-xs py-1">
                      <span className="text-zinc-800 font-medium">
                        {target.displayName}{' '}
                        <span className="font-mono-num text-zinc-500">#{target.accountNumber}</span>
                      </span>
                      <span className="text-zinc-500">
                        {req.status === 'pending'
                          ? t.statusPending
                          : req.status === 'accepted'
                          ? t.statusAccepted
                          : t.statusRejected}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </aside>

        <section className="lg:col-span-8 rounded-xl border border-zinc-200 bg-white flex flex-col min-h-[540px]">
          {supportSelected ? (
            <>
              <div className="px-6 py-4 border-b border-zinc-100 flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#0F766E] text-white flex items-center justify-center shrink-0">
                  <Headphones className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-zinc-900">{t.supportCardTitle}</h3>
                  <p className="text-xs text-zinc-500">{t.supportBadge}</p>
                </div>
              </div>

              <div className="px-6 py-2.5 bg-[#FAF9F7] border-b border-zinc-100 flex items-center gap-2 text-xs text-zinc-600">
                <Shield className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
                <span>{t.supportBanner}</span>
              </div>

              <div className="flex-1 p-6 space-y-3 overflow-y-auto max-h-[380px]">
                {supportMessages.length === 0 ? (
                  <p className="text-xs text-zinc-500 text-center py-8">{t.supportEmpty}</p>
                ) : (
                  supportMessages.map((msg) => {
                    const isMine = msg.senderRole === 'user';
                    return (
                      <div key={msg.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[78%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                            isMine
                              ? 'bg-[#0F766E] text-white'
                              : 'bg-[#FAF9F7] border border-zinc-200 text-zinc-900'
                          }`}
                        >
                          {!isMine && (
                            <div className="text-[11px] font-bold text-[#0F766E] mb-0.5">
                              {t.supportAdminLabel}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap">{msg.body}</p>
                          <div
                            className={`text-[11px] mt-1 tabular-nums ${
                              isMine ? 'text-white/75' : 'text-zinc-400'
                            }`}
                          >
                            {formatLocalizedDate(msg.createdAt, lang)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={handleSendMessage} className="p-4 border-t border-zinc-100 flex items-center gap-3">
                <input
                  type="text"
                  value={draft}
                  disabled={sending}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={t.supportInputPlaceholder}
                  className="flex-1 px-4 py-2.5 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] focus:outline-none focus:border-[#0F766E] disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="px-4 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] disabled:opacity-50 flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span>{t.send}</span>
                </button>
              </form>
            </>
          ) : !activeConv || !activePeer ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2">
              <MessageCircle className="w-8 h-8 text-zinc-300" />
              <p className="text-sm font-medium text-zinc-700">{t.emptyPaneTitle}</p>
              <p className="text-xs text-zinc-500">{t.emptyPaneDesc}</p>
            </div>
          ) : (
            <>
              <div className="px-6 py-4 border-b border-zinc-100 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <img
                    src={activePeer.photoData}
                    alt={activePeer.displayName}
                    className="w-10 h-10 rounded-lg object-cover"
                  />
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-zinc-900">{activePeer.displayName}</h3>
                      <span className="font-mono-num text-xs text-zinc-500">
                        #{activePeer.accountNumber}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500">
                      {activePeer.age} {discT.yearsOld} · {activePeer.city}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReportOpen(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg text-zinc-700 hover:text-red-600 hover:border-red-200"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>{t.reportBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleBlockPeer}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-zinc-200 rounded-lg text-zinc-700 hover:bg-zinc-50"
                  >
                    <UserX className="w-3.5 h-3.5" />
                    <span>{t.blockBtn}</span>
                  </button>
                </div>
              </div>

              <div className="px-6 py-2.5 bg-[#FAF9F7] border-b border-zinc-100 flex items-center gap-2 text-xs text-zinc-600">
                <Shield className="w-3.5 h-3.5 text-[#0F766E] shrink-0" />
                <span>{t.privacyBar}</span>
              </div>

              <div className="flex-1 p-6 space-y-3 overflow-y-auto max-h-[380px]">
                {hasMore && messages.length > 0 && (
                  <div className="text-center pb-2">
                    <button
                      type="button"
                      onClick={() => loadMessages(activeConv.id, messages[0].id)}
                      className="text-xs text-[#0F766E] hover:underline"
                    >
                      {t.loadOlder}
                    </button>
                  </div>
                )}

                {messages.length === 0 ? (
                  <p className="text-xs text-zinc-500 text-center py-8">{t.noMessages}</p>
                ) : (
                  messages.map((msg) => {
                    const isMine = msg.senderId === user.id;
                    return (
                      <div key={msg.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[78%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                            isMine
                              ? 'bg-[#0F766E] text-white'
                              : 'bg-[#FAF9F7] border border-zinc-200 text-zinc-900'
                          }`}
                        >
                          <p>{msg.body}</p>
                          <div
                            className={`text-[11px] mt-1 tabular-nums ${
                              isMine ? 'text-white/75' : 'text-zinc-400'
                            }`}
                          >
                            {formatLocalizedDate(msg.createdAt, lang)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={handleSendMessage} className="p-4 border-t border-zinc-100 flex items-center gap-3">
                <input
                  type="text"
                  value={draft}
                  disabled={sending}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={t.inputPlaceholder}
                  className="flex-1 px-4 py-2.5 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7] focus:outline-none focus:border-[#0F766E] disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="px-4 py-2.5 text-sm font-medium bg-[#0F766E] text-white rounded-lg hover:bg-[#0D5F59] disabled:opacity-50 flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span>{t.send}</span>
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {reportOpen && activePeer && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleReportPeer}
            className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-6 space-y-4"
          >
            <h3 className="text-base font-bold text-zinc-900">
              {t.reportTitle(activePeer.accountNumber)}
            </h3>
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
            <textarea
              rows={3}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder={t.reportPlaceholder}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg bg-[#FAF9F7]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="px-4 py-2 text-sm border border-zinc-200 rounded-lg"
              >
                {t.cancel}
              </button>
              <button type="submit" className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg">
                {t.submitReport}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
