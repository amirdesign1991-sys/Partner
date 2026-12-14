CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  phone_hash TEXT,
  password_hash TEXT NOT NULL,
  account_tier TEXT NOT NULL DEFAULT 'free' CHECK (account_tier IN ('free', 'active')),
  star_balance INTEGER NOT NULL DEFAULT 20 CHECK (star_balance >= 0),
  is_demo INTEGER NOT NULL DEFAULT 0,
  is_suspended INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS star_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN (
    'welcome_bonus',
    'purchase',
    'search',
    'profile_view',
    'profile_like',
    'profile_save',
    'conversation_request',
    'start_chat',
    'admin_grant'
  )),
  usd_amount_cents INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_star_tx_user ON star_transactions(user_id, id DESC);

CREATE TABLE IF NOT EXISTS welcome_bonus_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id TEXT UNIQUE NOT NULL,
  phone_hash TEXT,
  device_hash TEXT,
  ip_hash TEXT,
  email_hash TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wb_phone ON welcome_bonus_claims(phone_hash);
CREATE INDEX IF NOT EXISTS idx_wb_device ON welcome_bonus_claims(device_hash);
CREATE INDEX IF NOT EXISTS idx_wb_ip ON welcome_bonus_claims(ip_hash);
CREATE INDEX IF NOT EXISTS idx_wb_email ON welcome_bonus_claims(email_hash);

CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_number INTEGER UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('female', 'male')),
  age INTEGER NOT NULL CHECK (age >= 18 AND age <= 120),
  age_bracket TEXT NOT NULL,
  country TEXT NOT NULL,
  city TEXT NOT NULL,
  approx_location TEXT NOT NULL,
  seeking_gender TEXT NOT NULL CHECK (seeking_gender IN ('female', 'male')),
  seeking_age_brackets TEXT NOT NULL,
  photo_data TEXT NOT NULL,
  photo_review_note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  bio TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_likes (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, profile_id)
);

CREATE TABLE IF NOT EXISTS profile_saves (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, profile_id)
);

CREATE TABLE IF NOT EXISTS profile_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_pending_request
  ON conversation_requests(requester_id, profile_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_requests_receiver
  ON conversation_requests(receiver_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER UNIQUE NOT NULL REFERENCES conversation_requests(id) ON DELETE CASCADE,
  user_one_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_two_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  CHECK (user_one_id < user_two_id),
  UNIQUE (user_one_id, user_two_id)
);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_id
  ON conversation_messages(conversation_id, id DESC);

CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS abuse_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  details TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_identifier TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  totp_secret TEXT NOT NULL,
  mfa_enabled INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_identifier TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS star_packages_config (
  id TEXT PRIMARY KEY,
  stars INTEGER NOT NULL CHECK (stars >= 1),
  usd_cents INTEGER NOT NULL CHECK (usd_cents >= 1),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_pricing_settings (
  key TEXT PRIMARY KEY,
  value_int INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_runtime_config (
  key TEXT PRIMARY KEY,
  value_text TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  package_id TEXT NOT NULL,
  stars_requested INTEGER NOT NULL,
  usd_cents INTEGER NOT NULL,
  receipt_photo TEXT NOT NULL,
  reference_note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  admin_note TEXT DEFAULT '',
  reviewed_by TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  reviewed_at TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_receipts_status ON payment_receipts(status, id DESC);
CREATE INDEX IF NOT EXISTS idx_receipts_user ON payment_receipts(user_id, id DESC);

CREATE TABLE IF NOT EXISTS support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'admin')),
  admin_identifier TEXT DEFAULT '',
  body TEXT NOT NULL,
  is_read_by_admin INTEGER NOT NULL DEFAULT 0,
  is_read_by_user INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_support_msg_user ON support_messages(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_support_msg_admin_unread ON support_messages(is_read_by_admin, sender_role, id DESC);

CREATE TABLE IF NOT EXISTS referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  referrer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars_awarded INTEGER NOT NULL DEFAULT 0,
  reward_status TEXT NOT NULL DEFAULT 'awarded' CHECK (reward_status IN ('awarded', 'skipped_abuse', 'disabled')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_user_id, id DESC);
