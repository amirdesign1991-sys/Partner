import {
  CONVERSATION_REQUEST_COST_STARS,
  LIKE_PROFILE_COST_STARS,
  PROFILE_VIEW_COST_STARS,
  REFERRAL_BONUS_STARS,
  SAVE_PROFILE_COST_STARS,
  SEARCH_COST_STARS,
  STAR_PACKAGES,
  START_CHAT_COST_STARS,
  WELCOME_BONUS_STARS,
  getAgeBracketForAge,
} from './constants.ts';
import type { AsyncDb } from './db-adapter.ts';
import { hashPassword, hashSensitivePhone, randomHex } from './crypto-web.ts';

export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    phone_hash TEXT,
    password_hash TEXT NOT NULL,
    account_tier TEXT NOT NULL DEFAULT 'free' CHECK (account_tier IN ('free', 'active')),
    star_balance INTEGER NOT NULL DEFAULT 20 CHECK (star_balance >= 0),
    is_demo INTEGER NOT NULL DEFAULT 0,
    is_suspended INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS star_transactions (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_star_tx_user ON star_transactions(user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS welcome_bonus_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    claim_id TEXT UNIQUE NOT NULL,
    phone_hash TEXT,
    device_hash TEXT,
    ip_hash TEXT,
    email_hash TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wb_phone ON welcome_bonus_claims(phone_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_wb_device ON welcome_bonus_claims(device_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_wb_ip ON welcome_bonus_claims(ip_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_wb_email ON welcome_bonus_claims(email_hash)`,
  `CREATE TABLE IF NOT EXISTS profiles (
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
  )`,
  `CREATE TABLE IF NOT EXISTS profile_likes (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, profile_id)
  )`,
  `CREATE TABLE IF NOT EXISTS profile_saves (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, profile_id)
  )`,
  `CREATE TABLE IF NOT EXISTS profile_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversation_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_pending_request ON conversation_requests(requester_id, profile_id) WHERE status = 'pending'`,
  `CREATE INDEX IF NOT EXISTS idx_requests_receiver ON conversation_requests(receiver_id, status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER UNIQUE NOT NULL REFERENCES conversation_requests(id) ON DELETE CASCADE,
    user_one_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_two_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    CHECK (user_one_id < user_two_id),
    UNIQUE (user_one_id, user_two_id)
  )`,
  `CREATE TABLE IF NOT EXISTS conversation_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON conversation_messages(conversation_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS user_blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  )`,
  `CREATE TABLE IF NOT EXISTS abuse_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
    reason TEXT NOT NULL,
    details TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_identifier TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    totp_secret TEXT NOT NULL,
    mfa_enabled INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_identifier TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    ip_address TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS star_packages_config (
    id TEXT PRIMARY KEY,
    stars INTEGER NOT NULL CHECK (stars >= 1),
    usd_cents INTEGER NOT NULL CHECK (usd_cents >= 1),
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS platform_pricing_settings (
    key TEXT PRIMARY KEY,
    value_int INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS platform_runtime_config (
    key TEXT PRIMARY KEY,
    value_text TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS payment_receipts (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_receipts_status ON payment_receipts(status, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_receipts_user ON payment_receipts(user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS support_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'admin')),
    admin_identifier TEXT DEFAULT '',
    body TEXT NOT NULL,
    is_read_by_admin INTEGER NOT NULL DEFAULT 0,
    is_read_by_user INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_support_msg_user ON support_messages(user_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_support_msg_admin_unread ON support_messages(is_read_by_admin, sender_role, id DESC)`,
  `CREATE TABLE IF NOT EXISTS referrals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    referrer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    referred_user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars_awarded INTEGER NOT NULL DEFAULT 0,
    reward_status TEXT NOT NULL DEFAULT 'awarded' CHECK (reward_status IN ('awarded', 'skipped_abuse', 'disabled')),
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON referrals(referrer_user_id, id DESC)`,
];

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
  packages: { id: string; stars: number; usdCents: number; isActive: boolean }[];
  depositWallet: DepositWalletConfig;
  botUsername: string;
}

export async function getLivePricingConfig(db: AsyncDb, includeInactive = false): Promise<LivePricingConfig> {
  const rows = await db.all<{ key: string; value_int: number }>(`SELECT key, value_int FROM platform_pricing_settings`);
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.key, Number(r.value_int));

  const pkgRows = await db.all<{ id: string; stars: number; usd_cents: number; is_active: number }>(
    `SELECT id, stars, usd_cents, is_active FROM star_packages_config ${
      includeInactive ? '' : 'WHERE is_active = 1'
    } ORDER BY sort_order ASC, stars ASC`
  );

  const walletRows = await db.all<{ key: string; value_text: string }>(
    `SELECT key, value_text FROM platform_runtime_config WHERE key IN ('deposit_wallet_address', 'deposit_network', 'deposit_note', 'telegram_bot_username')`
  );
  const walletMap = new Map<string, string>();
  for (const w of walletRows) walletMap.set(w.key, String(w.value_text || ''));

  return {
    welcomeBonus: map.get('welcome_bonus') ?? WELCOME_BONUS_STARS,
    referralBonus: map.get('referral_bonus') ?? REFERRAL_BONUS_STARS,
    searchCost: map.get('search_cost') ?? SEARCH_COST_STARS,
    profileViewCost: map.get('profile_view_cost') ?? PROFILE_VIEW_COST_STARS,
    likeCost: map.get('like_cost') ?? LIKE_PROFILE_COST_STARS,
    saveCost: map.get('save_cost') ?? SAVE_PROFILE_COST_STARS,
    requestCost: map.get('request_cost') ?? CONVERSATION_REQUEST_COST_STARS,
    startChatCost: map.get('start_chat_cost') ?? START_CHAT_COST_STARS,
    packages: pkgRows.map((p) => ({
      id: p.id,
      stars: Number(p.stars),
      usdCents: Number(p.usd_cents),
      isActive: Boolean(p.is_active),
    })),
    depositWallet: {
      address: walletMap.get('deposit_wallet_address') ?? '',
      network: walletMap.get('deposit_network') ?? 'USDT (TRC20)',
      note: walletMap.get('deposit_note') ?? '',
    },
    botUsername: (walletMap.get('telegram_bot_username') ?? '').replace(/^@+/, ''),
  };
}

export async function resolvePersistentSessionSecret(db: AsyncDb, envSecret?: string): Promise<string> {
  const cleanEnv = String(envSecret || '').trim();
  if (cleanEnv.length >= 16) return cleanEnv;

  const existing = await db.get<{ value_text: string }>(
    `SELECT value_text FROM platform_runtime_config WHERE key = 'session_secret'`
  );
  if (existing?.value_text && existing.value_text.length >= 32) {
    return existing.value_text;
  }

  const generated = randomHex(32);
  await db.run(
    `INSERT OR IGNORE INTO platform_runtime_config (key, value_text, updated_at) VALUES ('session_secret', ?, ?)`,
    generated,
    new Date().toISOString()
  );
  const stored = await db.get<{ value_text: string }>(
    `SELECT value_text FROM platform_runtime_config WHERE key = 'session_secret'`
  );
  return stored?.value_text || generated;
}

export async function ensureDatabaseSchemaAndSeed(db: AsyncDb, sessionSecretHint?: string): Promise<string> {
  for (const stmt of SCHEMA_STATEMENTS) {
    await db.run(stmt);
  }

  if (db.dialect === 'node-sqlite') {
    await db.exec('PRAGMA foreign_keys = ON;');
  }

  // Safe migration if local SQLite existed before star_balance column
  const userColumns = await db.all<{ name: string }>(`PRAGMA table_info(users)`);
  if (userColumns.length > 0 && !userColumns.some((c) => c.name === 'star_balance')) {
    await db.run(`ALTER TABLE users ADD COLUMN star_balance INTEGER NOT NULL DEFAULT ${WELCOME_BONUS_STARS}`);
    const existingUsers = await db.all<{ id: number; account_tier: string }>(`SELECT id, account_tier FROM users`);
    const now = new Date().toISOString();
    for (const u of existingUsers) {
      const initialStars = u.account_tier === 'active' ? 120 : WELCOME_BONUS_STARS;
      await db.run(`UPDATE users SET star_balance = ? WHERE id = ?`, initialStars, u.id);
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'welcome_bonus', 0, ?, ?)`,
        u.id,
        initialStars,
        initialStars,
        'Welcome Stars bonus (2 free searches)',
        now
      );
    }
  }

  const secret = await resolvePersistentSessionSecret(db, sessionSecretHint);

  // Seed default packages & pricing settings if missing
  const pkgCountRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM star_packages_config`);
  if (!pkgCountRow || Number(pkgCountRow.cnt) === 0) {
    const now = new Date().toISOString();
    for (let idx = 0; idx < STAR_PACKAGES.length; idx++) {
      const p = STAR_PACKAGES[idx];
      await db.run(
        `INSERT OR IGNORE INTO star_packages_config (id, stars, usd_cents, sort_order, is_active, updated_at)
         VALUES (?, ?, ?, ?, 1, ?)`,
        p.id,
        p.stars,
        p.usdCents,
        idx,
        now
      );
    }
  }

  const defaultSettings: Record<string, number> = {
    welcome_bonus: WELCOME_BONUS_STARS,
    referral_bonus: REFERRAL_BONUS_STARS,
    search_cost: SEARCH_COST_STARS,
    profile_view_cost: PROFILE_VIEW_COST_STARS,
    like_cost: LIKE_PROFILE_COST_STARS,
    save_cost: SAVE_PROFILE_COST_STARS,
    request_cost: CONVERSATION_REQUEST_COST_STARS,
    start_chat_cost: START_CHAT_COST_STARS,
  };
  {
    const now = new Date().toISOString();
    for (const [k, v] of Object.entries(defaultSettings)) {
      await db.run(
        `INSERT OR IGNORE INTO platform_pricing_settings (key, value_int, updated_at) VALUES (?, ?, ?)`,
        k,
        v,
        now
      );
    }
  }

  const userCountRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM users`);
  if (userCountRow && Number(userCountRow.cnt) > 0) {
    return secret;
  }

  const now = new Date().toISOString();
  const demoPasswordHash = await hashPassword('PreviewOnly#2026');

  const seedMembers = [
    {
      email: 'sara.preview@hammasir.local',
      phone: '+989120001001',
      tier: 'active',
      stars: 120,
      name: 'سارا راد',
      gender: 'female',
      age: 26,
      country: 'ایران',
      city: 'تهران',
      approxLocation: 'سعادت‌آباد / شهرک غرب',
      seekingGender: 'male',
      seekingBrackets: ['23-27', '28-32', '33-37'],
      photo: '/src/assets/images/portrait_sara_26_1796824834562.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'معمار داخلی، علاقه‌مند به مطالعه، کافه‌گردی آرام و گفت‌وگوهای صمیمی و هدفمند.',
    },
    {
      email: 'amir.preview@hammasir.local',
      phone: '+989120001002',
      tier: 'active',
      stars: 120,
      name: 'امیرحسین کیانی',
      gender: 'male',
      age: 31,
      country: 'ایران',
      city: 'تهران',
      approxLocation: 'یوسف‌آباد / ونک',
      seekingGender: 'female',
      seekingBrackets: ['23-27', '28-32'],
      photo: '/src/assets/images/portrait_amir_31_1796824834732.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'طراح محصول دیجیتال، اهل کوهنوردی سبک، سینما و برنامه‌ریزی بلندمدت برای زندگی مشترک.',
    },
    {
      email: 'niloofar.preview@hammasir.local',
      phone: '+989120001003',
      tier: 'active',
      stars: 100,
      name: 'نیلوفر فرهادی',
      gender: 'female',
      age: 29,
      country: 'ایران',
      city: 'شیراز',
      approxLocation: 'معالی‌آباد / قصرالدشت',
      seekingGender: 'male',
      seekingBrackets: ['28-32', '33-37', '38-42'],
      photo: '/src/assets/images/portrait_niloofar_29_1796824834068.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'پژوهشگر هنر معاصر، علاقه‌مند به گالری‌ها، سفرهای فرهنگی و آرامش در روابط.',
    },
    {
      email: 'kian.preview@hammasir.local',
      phone: '+989120001004',
      tier: 'active',
      stars: 100,
      name: 'کیان مهرپور',
      gender: 'male',
      age: 35,
      country: 'ایران',
      city: 'اصفهان',
      approxLocation: 'چهارباغ بالا / جلفا',
      seekingGender: 'female',
      seekingBrackets: ['28-32', '33-37'],
      photo: '/src/assets/images/portrait_kian_35_1796824834893.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'مهندس انرژی‌های تجدیدپذیر، دنبال آشنایی جدی با احترام متقابل و شفافیت.',
    },
    {
      email: 'maryam.preview@hammasir.local',
      phone: '+989120001005',
      tier: 'active',
      stars: 100,
      name: 'مریم شریفی',
      gender: 'female',
      age: 41,
      country: 'ایران',
      city: 'تهران',
      approxLocation: 'نیاوران / فرمانیه',
      seekingGender: 'male',
      seekingBrackets: ['38-42', '43-47', '48-52'],
      photo: '/src/assets/images/portrait_maryam_41_1796824834680.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'پزشک و علاقه‌مند به طبیعت‌گردی، باغبانی و گفت‌وگوهای بالغانه و محترمانه.',
    },
    {
      email: 'reza.preview@hammasir.local',
      phone: '+989120001006',
      tier: 'active',
      stars: 100,
      name: 'رضا تهرانی',
      gender: 'male',
      age: 49,
      country: 'ایران',
      city: 'مشهد',
      approxLocation: 'سجاد / وکیل‌آباد',
      seekingGender: 'female',
      seekingBrackets: ['38-42', '43-47', '48-52', '53-57'],
      photo: '/src/assets/images/portrait_reza_49_1796824835069.jpg',
      status: 'approved',
      note: 'تصویر واقعی تایید شده',
      bio: 'استاد دانشگاه و نویسنده، علاقه‌مند به ادبیات کلاسیک، سفر و همراهی پایدار.',
    },
    {
      email: 'free.preview@hammasir.local',
      phone: '+989120001007',
      tier: 'free',
      stars: WELCOME_BONUS_STARS,
      name: 'امید کاظمی',
      gender: 'male',
      age: 25,
      country: 'ایران',
      city: 'کرج',
      approxLocation: 'جهانشهر / گوهردشت',
      seekingGender: 'female',
      seekingBrackets: ['18-22', '23-27'],
      photo: '/src/assets/images/portrait_amir_31_1796824834732.jpg',
      status: 'pending',
      note: 'در انتظار تایید عکس واقعی توسط مدیر',
      bio: 'حساب نمونه نسخه رایگان با ۲۰ ستاره هدیه (معادل ۲ سرچ رایگان).',
    },
  ];

  const createdIds: number[] = [];
  for (let i = 0; i < seedMembers.length; i++) {
    const m = seedMembers[i];
    const phoneHash = await hashSensitivePhone(secret, m.phone);
    let userId: number;
    if (i === 0) {
      // First seeded member starts at account #10001 across both Node SQLite & D1
      await db.run(
        `INSERT INTO users (id, email, phone_hash, password_hash, account_tier, star_balance, is_demo, created_at)
         VALUES (10001, ?, ?, ?, ?, ?, 1, ?)`,
        m.email,
        phoneHash,
        demoPasswordHash,
        m.tier,
        m.stars,
        now
      );
      userId = 10001;
    } else {
      const res = await db.run(
        `INSERT INTO users (email, phone_hash, password_hash, account_tier, star_balance, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
        m.email,
        phoneHash,
        demoPasswordHash,
        m.tier,
        m.stars,
        now
      );
      userId = res.lastInsertRowid;
    }
    createdIds.push(userId);

    await db.run(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      userId,
      WELCOME_BONUS_STARS,
      WELCOME_BONUS_STARS,
      'welcome_bonus',
      0,
      'Welcome bonus: 20 Stars (2 searches)',
      now
    );

    if (m.stars > WELCOME_BONUS_STARS) {
      const extra = m.stars - WELCOME_BONUS_STARS;
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        userId,
        extra,
        m.stars,
        'purchase',
        extra * 3,
        `Starter Stars pack (${extra} ★)`,
        now
      );
    }

    await db.run(
      `INSERT INTO profiles (
        owner_id, account_number, display_name, gender, age, age_bracket,
        country, city, approx_location, seeking_gender, seeking_age_brackets,
        photo_data, photo_review_note, status, bio, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      userId,
      userId,
      m.name,
      m.gender,
      m.age,
      getAgeBracketForAge(m.age),
      m.country,
      m.city,
      m.approxLocation,
      m.seekingGender,
      JSON.stringify(m.seekingBrackets),
      m.photo,
      m.note,
      m.status,
      m.bio,
      now,
      now
    );
  }

  // Seed 1 accepted conversation between Sara (10001) and Amir (10002)
  const req1 = await db.run(
    `INSERT INTO conversation_requests (requester_id, profile_id, receiver_id, status, created_at, updated_at)
     VALUES (?, ?, ?, 'accepted', ?, ?)`,
    createdIds[1],
    createdIds[0],
    createdIds[0],
    now,
    now
  );
  const req1Id = req1.lastInsertRowid;

  const u1 = Math.min(createdIds[0], createdIds[1]);
  const u2 = Math.max(createdIds[0], createdIds[1]);
  const conv1 = await db.run(
    `INSERT INTO conversations (request_id, user_one_id, user_two_id, created_at)
     VALUES (?, ?, ?, ?)`,
    req1Id,
    u1,
    u2,
    now
  );
  const conv1Id = conv1.lastInsertRowid;

  await db.run(
    `INSERT INTO conversation_messages (conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)`,
    conv1Id,
    createdIds[1],
    'سلام سارا خانم، پروفایل شما رو دیدم و از هم‌سویی معیارهامون خوشحال شدم.',
    now
  );
  await db.run(
    `INSERT INTO conversation_messages (conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)`,
    conv1Id,
    createdIds[0],
    'سلام امیرآقا، ممنون از پیام محترمانه‌تون. خوشحالم که آشنا می‌شیم.',
    now
  );

  // Seed 1 pending incoming request from Kian (10004) to Sara (10001)
  await db.run(
    `INSERT INTO conversation_requests (requester_id, profile_id, receiver_id, status, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
    createdIds[3],
    createdIds[0],
    createdIds[0],
    now,
    now
  );

  // Seed 1 sample report so admin panel immediately displays moderation queue
  await db.run(
    `INSERT INTO abuse_reports (reporter_id, target_user_id, conversation_id, reason, details, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
    createdIds[2],
    createdIds[6],
    null,
    'بررسی اصالت تصویر پروفایل',
    'گزارش نمونه جهت بررسی فرآیند ممیزی و حریم خصوصی در پنل مدیر.',
    now
  );

  return secret;
}
