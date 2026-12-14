export interface AgeBracket {
  id: string;
  label: string;
  min: number;
  max: number | null;
}

export const AGE_BRACKETS: AgeBracket[] = [
  { id: '18-22', label: '۱۸ تا ۲۲ سال', min: 18, max: 22 },
  { id: '23-27', label: '۲۳ تا ۲۷ سال', min: 23, max: 27 },
  { id: '28-32', label: '۲۸ تا ۳۲ سال', min: 28, max: 32 },
  { id: '33-37', label: '۳۳ تا ۳۷ سال', min: 33, max: 37 },
  { id: '38-42', label: '۳۸ تا ۴۲ سال', min: 38, max: 42 },
  { id: '43-47', label: '۴۳ تا ۴۷ سال', min: 43, max: 47 },
  { id: '48-52', label: '۴۸ تا ۵۲ سال', min: 48, max: 52 },
  { id: '53-57', label: '۵۳ تا ۵۷ سال', min: 53, max: 57 },
  { id: '58-62', label: '۵۸ تا ۶۲ سال', min: 58, max: 62 },
  { id: '63+', label: '۶۳ سال به بالا', min: 63, max: null },
];

export const STAR_PACKAGES = [
  { id: 'starter-100', stars: 100, usdCents: 300 },
  { id: 'plus-250', stars: 250, usdCents: 750 },
  { id: 'standard-500', stars: 500, usdCents: 1500 },
  { id: 'pro-1000', stars: 1000, usdCents: 3000 },
] as const;

export const SEARCH_COST_STARS = 10;
export const PROFILE_VIEW_COST_STARS = 10;
export const LIKE_PROFILE_COST_STARS = 5;
export const SAVE_PROFILE_COST_STARS = 30;
export const REQUEST_COST_STARS = 10;
export const START_CHAT_COST_STARS = 10;
export const WELCOME_BONUS_STARS = 20;
export const REFERRAL_BONUS_STARS = 10;

export interface StarPackageConfig {
  id: string;
  stars: number;
  usdCents: number;
  isActive: boolean;
}

export interface DepositWalletConfig {
  address: string;
  network: string;
  note: string;
}

export interface LivePricingConfig {
  welcomeBonus: number;
  referralBonus: number;
  searchCost: number;
  profileViewCost: number;
  likeCost: number;
  saveCost: number;
  requestCost: number;
  startChatCost: number;
  packages: StarPackageConfig[];
  depositWallet?: DepositWalletConfig;
  botUsername?: string;
}

export const DEFAULT_LIVE_PRICING: LivePricingConfig = {
  welcomeBonus: WELCOME_BONUS_STARS,
  referralBonus: REFERRAL_BONUS_STARS,
  searchCost: SEARCH_COST_STARS,
  profileViewCost: PROFILE_VIEW_COST_STARS,
  likeCost: LIKE_PROFILE_COST_STARS,
  saveCost: SAVE_PROFILE_COST_STARS,
  requestCost: REQUEST_COST_STARS,
  startChatCost: START_CHAT_COST_STARS,
  packages: STAR_PACKAGES.map((p) => ({ ...p, isActive: true })),
  depositWallet: {
    address: '',
    network: 'USDT (TRC20)',
    note: '',
  },
  botUsername: '',
};

export interface PaymentReceiptItem {
  id: number;
  userId: number;
  accountNumber?: number;
  displayName?: string;
  userStarBalance?: number;
  packageId: string;
  starsRequested: number;
  usdCents: number;
  receiptPhoto: string;
  referenceNote: string;
  status: 'pending' | 'approved' | 'rejected';
  adminNote: string;
  reviewedBy?: string;
  createdAt: string;
  reviewedAt: string;
}

export interface AdminAccountingData {
  counts: {
    totalUsers: number;
    activeUsers: number;
    freeUsers: number;
    suspendedUsers: number;
    pendingProfiles: number;
    approvedProfiles: number;
    rejectedProfiles: number;
    totalConversations: number;
    openReports: number;
    pendingReceipts: number;
    approvedReceipts: number;
  };
  financials: {
    approvedReceiptsRevenueCents: number;
    totalLedgerUsdCents: number;
    pendingReceiptsCents: number;
    totalStarsInCirculation: number;
    totalStarsIssued: number;
    totalStarsSpent: number;
  };
  breakdown: {
    txType: string;
    txCount: number;
    starsTotal: number;
    usdCents: number;
  }[];
  recentTransactions: {
    id: number;
    userId: number;
    accountNumber: number;
    displayName: string;
    delta: number;
    balanceAfter: number;
    txType: string;
    usdAmountCents: number;
    description: string;
    createdAt: string;
  }[];
  pricing: LivePricingConfig;
}

export interface UserAccount {
  id: number;
  accountNumber: number;
  accountTier: 'free' | 'active';
  starBalance: number;
}

export interface StarTransaction {
  id: number;
  delta: number;
  balanceAfter: number;
  txType:
    | 'welcome_bonus'
    | 'purchase'
    | 'search'
    | 'profile_view'
    | 'profile_like'
    | 'profile_save'
    | 'conversation_request'
    | 'start_chat'
    | 'admin_grant';
  usdAmountCents: number;
  description: string;
  createdAt: string;
}

export interface ProfileItem {
  id: number;
  ownerId: number;
  accountNumber: number;
  displayName: string;
  gender: 'female' | 'male';
  age: number;
  ageBracket: string;
  country: string;
  city: string;
  approxLocation: string;
  seekingGender: 'female' | 'male';
  seekingAgeBrackets: string[];
  photoData: string;
  status: 'pending' | 'approved' | 'rejected';
  bio: string;
  likeCount?: number;
  likedByMe?: boolean;
  savedByMe?: boolean;
  isPreviewCard?: boolean;
  accountTier?: string;
  isSuspended?: boolean;
  starBalance?: number;
  createdAt?: string;
  photoReviewNote?: string;
}

export interface IncomingRequest {
  id: number;
  requesterId: number;
  profileId: number;
  status: string;
  createdAt: string;
  requester: {
    accountNumber: number;
    displayName: string;
    age: number;
    ageBracket: string;
    city: string;
    approxLocation: string;
    photoData: string;
  };
}

export interface OutgoingRequest {
  id: number;
  receiverId: number;
  profileId: number;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
  target: {
    accountNumber: number;
    displayName: string;
    city: string;
    age: number;
    photoData: string;
  };
}

export interface ConversationSummary {
  id: number;
  createdAt: string;
  lastMessage: string;
  lastMessageAt: string;
  peer: {
    userId: number;
    accountNumber: number;
    displayName: string;
    age: number;
    city: string;
    photoData: string;
  };
}

export interface ChatMessage {
  id: number;
  senderId: number;
  body: string;
  createdAt: string;
}

export interface AdminConversationItem {
  id: number;
  createdAt: string;
  userOne: { accountNumber: number; displayName: string };
  userTwo: { accountNumber: number; displayName: string };
  messageCount: number;
  openReports: number;
}

export interface AdminReportItem {
  id: number;
  conversationId: number | null;
  reason: string;
  details: string;
  status: 'open' | 'reviewed' | 'dismissed';
  createdAt: string;
  reporter: { accountNumber: number; displayName: string };
  target: {
    userId: number;
    accountNumber: number;
    displayName: string;
    isSuspended: boolean;
  };
}

export interface AdminAuditLog {
  id: number;
  adminIdentifier: string;
  action: string;
  targetType: string;
  targetId: string;
  reason: string;
  ipAddress: string;
  createdAt: string;
}

export interface SupportMessage {
  id: number;
  userId: number;
  senderRole: 'user' | 'admin';
  adminIdentifier?: string;
  body: string;
  createdAt: string;
}

export interface AdminSupportThread {
  userId: number;
  accountNumber: number;
  displayName: string;
  photoData: string;
  unreadCount: number;
  lastMessage: string;
  lastSenderRole: 'user' | 'admin';
  lastMessageAt: string;
}

export interface AdminAlertsSummary {
  pendingReceipts: number;
  unreadSupportMessages: number;
  unreadSupportUsers: number;
  latestReceipt: {
    id: number;
    displayName: string;
    accountNumber: number;
    starsRequested: number;
    usdCents: number;
    createdAt: string;
  } | null;
  latestSupportMessage: {
    userId: number;
    displayName: string;
    accountNumber: number;
    body: string;
    createdAt: string;
  } | null;
}

export interface AdminTelegramAlertsConfig {
  botTokenConfigured: boolean;
  tokenSource: 'env' | 'db' | 'none';
  adminChatId: string;
  chatIdSource: 'env' | 'db' | 'none';
  botUsername?: string;
}

export interface ReferralRecordItem {
  id: number;
  accountNumber: number;
  displayName: string;
  starsAwarded: number;
  rewardStatus: 'awarded' | 'skipped_abuse' | 'disabled';
  createdAt: string;
}

export interface ReferralSummary {
  referralCode: string;
  totalInvited: number;
  awardedCount: number;
  totalStarsEarned: number;
  referralBonus: number;
  botUsername: string;
  recentReferrals: ReferralRecordItem[];
}

