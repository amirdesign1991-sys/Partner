import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  AGE_BRACKETS,
  VALID_AGE_BRACKET_IDS,
  getAgeBracketForAge,
} from './server/constants.ts';
import { db, getLivePricingConfig, seedInitialData } from './server/db.ts';
import {
  createBotChallenge,
  createRateLimiter,
  generateTotpCode,
  generateTotpSecret,
  getAdminAllowlist,
  hashPassword,
  hashSensitivePhone,
  hashSensitiveValue,
  signSessionToken,
  signWelcomeLockCookie,
  validateRealPhotoUpload,
  verifyBotChallenge,
  verifyPassword,
  verifySessionToken,
  verifyTotpCode,
  verifyWelcomeLockCookie,
  type SessionPayload,
} from './server/security.ts';

seedInitialData();

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '4mb' }));

// Security headers (preserve iframe compatibility for preview)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

const authLimiter = createRateLimiter({ windowMs: 5 * 60_000, maxRequests: 25, label: 'auth' });
const writeLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30, label: 'write' });
const readLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 80, label: 'read' });

interface AuthedRequest extends Request {
  session?: SessionPayload;
  currentUser?: {
    id: number;
    email: string;
    account_tier: 'free' | 'active';
    star_balance: number;
    is_suspended: number;
  };
}

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function logAdminAudit(
  adminIdentifier: string,
  action: string,
  targetType: string,
  targetId: string | number,
  reason: string,
  req: Request
) {
  db.prepare(
    `INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, reason, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(adminIdentifier, action, targetType, String(targetId), reason, getClientIp(req), new Date().toISOString());
}

function parseBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function optionalUserAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const token = parseBearerToken(req);
  if (!token) {
    next();
    return;
  }
  const payload = verifySessionToken(token);
  if (payload && payload.role === 'user') {
    const user = db
      .prepare('SELECT id, email, account_tier, star_balance, is_suspended FROM users WHERE id = ?')
      .get(Number(payload.sub)) as AuthedRequest['currentUser'] | undefined;
    if (user && !user.is_suspended) {
      req.session = payload;
      req.currentUser = user;
    }
  }
  next();
}

function requireUserAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = parseBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Please sign in first.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'user') {
    res.status(401).json({ error: 'Invalid or expired session.' });
    return;
  }
  const user = db
    .prepare('SELECT id, email, account_tier, star_balance, is_suspended FROM users WHERE id = ?')
    .get(Number(payload.sub)) as AuthedRequest['currentUser'] | undefined;
  if (!user) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  if (user.is_suspended) {
    res.status(403).json({ error: 'This account has been suspended.' });
    return;
  }
  req.session = payload;
  req.currentUser = user;
  next();
}

function requireAdminAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = parseBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'دسترسی نیازمند ورود مدیریتی و احراز هویت چندمرحله‌ای است.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || payload.role !== 'admin' || !payload.mfaVerified || !payload.adminIdentifier) {
    res.status(403).json({ error: 'احراز هویت چندمرحله‌ای مدیر تکمیل نشده است.' });
    return;
  }
  const allowlist = getAdminAllowlist();
  if (!allowlist.has(payload.adminIdentifier.toLowerCase())) {
    res.status(403).json({ error: 'شناسه مدیریتی در فهرست شناسه‌های مجاز سرور قرار ندارد.' });
    return;
  }
  req.session = payload;
  next();
}

function getCookieValue(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function serializePublicProfile(row: Record<string, unknown>, viewerId?: number) {
  let seekingBrackets: string[] = [];
  try {
    seekingBrackets = JSON.parse(String(row.seeking_age_brackets || '[]')) as string[];
  } catch {
    seekingBrackets = [];
  }
  const profileId = Number(row.id);
  const likeCountRow = db
    .prepare('SELECT COUNT(*) as cnt FROM profile_likes WHERE profile_id = ?')
    .get(profileId) as { cnt: number };
  const likedByMe = viewerId
    ? Boolean(db.prepare('SELECT 1 FROM profile_likes WHERE user_id = ? AND profile_id = ?').get(viewerId, profileId))
    : false;
  const savedByMe = viewerId
    ? Boolean(db.prepare('SELECT 1 FROM profile_saves WHERE user_id = ? AND profile_id = ?').get(viewerId, profileId))
    : false;

  return {
    id: profileId,
    ownerId: Number(row.owner_id),
    accountNumber: Number(row.account_number),
    displayName: String(row.display_name),
    gender: String(row.gender),
    age: Number(row.age),
    ageBracket: String(row.age_bracket),
    country: String(row.country),
    city: String(row.city),
    approxLocation: String(row.approx_location),
    seekingGender: String(row.seeking_gender),
    seekingAgeBrackets: seekingBrackets,
    photoData: String(row.photo_data),
    status: String(row.status),
    bio: String(row.bio || ''),
    likeCount: Number(likeCountRow.cnt),
    likedByMe,
    savedByMe,
  };
}

function serializeDirectoryCard(row: Record<string, unknown>, viewerId?: number) {
  const full = serializePublicProfile(row, viewerId);
  return {
    ...full,
    approxLocation: '',
    seekingAgeBrackets: [] as string[],
    bio: '',
    isPreviewCard: true,
  };
}

function areBlocked(userA: number, userB: number): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM user_blocks
       WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
       LIMIT 1`
    )
    .get(userA, userB, userB, userA);
  return Boolean(row);
}

// -------------------------
// METADATA & ANTI-BOT CHALLENGE
// -------------------------

app.get('/api/meta', (_req, res) => {
  res.json({
    ageBrackets: AGE_BRACKETS,
  });
});

app.get('/api/auth/challenge', readLimiter, (_req, res) => {
  res.json(createBotChallenge());
});

// -------------------------
// USER AUTH & ONBOARDING
// -------------------------

app.post('/api/auth/register', authLimiter, (req, res) => {
  const {
    email,
    password,
    phone,
    displayName,
    gender,
    age,
    country,
    city,
    approxLocation,
    seekingGender,
    seekingAgeBrackets,
    photoData,
    bio,
    deviceFingerprint,
    challengeToken,
    challengeAnswer,
  } = req.body ?? {};

  if (!verifyBotChallenge(String(challengeToken || ''), challengeAnswer)) {
    res.status(400).json({ error: 'تایید ضدربات نادرست یا منقضی شده است.' });
    return;
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    res.status(400).json({ error: 'ایمیل معتبر وارد کنید.' });
    return;
  }

  const cleanPassword = String(password || '');
  if (cleanPassword.length < 8) {
    res.status(400).json({ error: 'رمز عبور باید حداقل ۸ کاراکتر باشد.' });
    return;
  }

  const cleanPhone = String(phone || '').trim();
  const phoneDigits = cleanPhone.replace(/\D/g, '');
  if (phoneDigits.length < 8 || phoneDigits.length > 18) {
    res.status(400).json({
      error: 'A valid phone number (8–18 digits) is required to prevent duplicate bonus abuse; it is never displayed.',
    });
    return;
  }

  const cleanName = String(displayName || '').trim();
  if (cleanName.length < 2 || cleanName.length > 60) {
    res.status(400).json({ error: 'نام نمایشی باید بین ۲ تا ۶۰ کاراکتر باشد.' });
    return;
  }

  if (gender !== 'female' && gender !== 'male') {
    res.status(400).json({ error: 'جنسیت باید مشخص شود.' });
    return;
  }

  const numericAge = Number(age);
  if (!Number.isInteger(numericAge) || numericAge < 18 || numericAge > 110) {
    res.status(400).json({ error: 'سن باید عدد صحیح بین ۱۸ تا ۱۱۰ سال باشد.' });
    return;
  }

  const cleanCountry = String(country || '').trim();
  const cleanCity = String(city || '').trim();
  const cleanApprox = String(approxLocation || '').trim();
  if (cleanCountry.length < 2 || cleanCity.length < 2 || cleanApprox.length < 2) {
    res.status(400).json({ error: 'کشور، شهر و لوکیشن حدودی الزامی است.' });
    return;
  }

  if (seekingGender !== 'female' && seekingGender !== 'male') {
    res.status(400).json({ error: 'لطفاً مشخص کنید به دنبال آشنایی با چه جنسیتی هستید.' });
    return;
  }

  if (!Array.isArray(seekingAgeBrackets) || seekingAgeBrackets.length === 0) {
    res.status(400).json({ error: 'حداقل یک محدوده سنی مورد نظر خود را انتخاب کنید.' });
    return;
  }

  const sanitizedBrackets = Array.from(
    new Set(seekingAgeBrackets.map((b) => String(b)).filter((b) => VALID_AGE_BRACKET_IDS.has(b)))
  );
  if (sanitizedBrackets.length === 0) {
    res.status(400).json({ error: 'محدوده‌های سنی انتخاب‌شده معتبر نیستند.' });
    return;
  }

  const photoCheck = validateRealPhotoUpload(String(photoData || ''));
  if (!photoCheck.ok) {
    res.status(400).json({ error: photoCheck.error });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    res.status(409).json({ error: 'این ایمیل قبلاً ثبت شده است.' });
    return;
  }

  const phoneHash = hashSensitivePhone(cleanPhone);
  const existingPhoneUser = db.prepare('SELECT id FROM users WHERE phone_hash = ?').get(phoneHash);
  if (existingPhoneUser) {
    res.status(409).json({ error: 'This phone number is already registered on another active account.' });
    return;
  }

  const emailHash = hashSensitiveValue('email', cleanEmail);
  const ipHash = hashSensitiveValue('ip', getClientIp(req));
  const rawDeviceSignal =
    String(deviceFingerprint || '').trim() ||
    `${req.headers['user-agent'] || ''}|${req.headers['accept-language'] || ''}`;
  const deviceHash = rawDeviceSignal ? hashSensitiveValue('device', rawDeviceSignal.slice(0, 400)) : null;
  const cookieClaimId = verifyWelcomeLockCookie(getCookieValue(req, 'partner_wb_lock') || '');

  const priorClaim = db
    .prepare(
      `SELECT id FROM welcome_bonus_claims
       WHERE phone_hash = ?
          OR email_hash = ?
          OR (device_hash IS NOT NULL AND device_hash = ?)
          OR (claim_id IS NOT NULL AND claim_id = ?)
       LIMIT 1`
    )
    .get(phoneHash, emailHash, deviceHash, cookieClaimId);

  const ipClaimCountRow = db
    .prepare(`SELECT COUNT(*) as cnt FROM welcome_bonus_claims WHERE ip_hash = ?`)
    .get(ipHash) as { cnt: number };

  const pricing = getLivePricingConfig(false);
  const welcomeBonusGranted = !priorClaim && ipClaimCountRow.cnt < 2;
  const startingStars = welcomeBonusGranted ? pricing.welcomeBonus : 0;

  const now = new Date().toISOString();
  const ageBracket = getAgeBracketForAge(numericAge);

  db.exec('BEGIN');
  try {
    const userRes = db
      .prepare(
        `INSERT INTO users (email, phone_hash, password_hash, account_tier, star_balance, is_demo, created_at)
         VALUES (?, ?, ?, 'free', ?, 0, ?)`
      )
      .run(cleanEmail, phoneHash, hashPassword(cleanPassword), startingStars, now);
    const userId = Number(userRes.lastInsertRowid);

    if (welcomeBonusGranted) {
      const claimId = crypto.randomBytes(16).toString('hex');
      db.prepare(
        `INSERT INTO welcome_bonus_claims (claim_id, phone_hash, device_hash, ip_hash, email_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(claimId, phoneHash, deviceHash, ipHash, emailHash, now);

      db.prepare(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'welcome_bonus', 0, ?, ?)`
      ).run(
        userId,
        pricing.welcomeBonus,
        pricing.welcomeBonus,
        `Welcome bonus: ${pricing.welcomeBonus} Stars`,
        now
      );

      res.setHeader(
        'Set-Cookie',
        `partner_wb_lock=${encodeURIComponent(signWelcomeLockCookie(claimId))}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`
      );
    }

    db.prepare(
      `INSERT INTO profiles (
        owner_id, account_number, display_name, gender, age, age_bracket,
        country, city, approx_location, seeking_gender, seeking_age_brackets,
        photo_data, photo_review_note, status, bio, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    ).run(
      userId,
      userId,
      cleanName,
      gender,
      numericAge,
      ageBracket,
      cleanCountry,
      cleanCity,
      cleanApprox,
      seekingGender,
      JSON.stringify(sanitizedBrackets),
      String(photoData),
      'Real photo received and queued for admin review.',
      String(bio || '').trim().slice(0, 400),
      now,
      now
    );

    db.exec('COMMIT');

    const token = signSessionToken({ sub: userId, role: 'user' });
    const profileRow = db.prepare('SELECT * FROM profiles WHERE owner_id = ?').get(userId) as Record<string, unknown>;
    res.status(201).json({
      token,
      welcomeBonusGranted,
      user: {
        id: userId,
        accountNumber: userId,
        accountTier: 'free',
        starBalance: startingStars,
      },
      profile: serializePublicProfile(profileRow, userId),
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const { email, password, challengeToken, challengeAnswer } = req.body ?? {};
  if (!verifyBotChallenge(String(challengeToken || ''), challengeAnswer)) {
    res.status(400).json({ error: 'تایید ضدربات نادرست یا منقضی شده است.' });
    return;
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = db
    .prepare('SELECT id, email, password_hash, account_tier, star_balance, is_suspended FROM users WHERE email = ?')
    .get(cleanEmail) as
    | { id: number; email: string; password_hash: string; account_tier: string; star_balance: number; is_suspended: number }
    | undefined;

  if (!user || !verifyPassword(String(password || ''), user.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  if (user.is_suspended) {
    res.status(403).json({ error: 'This account is suspended.' });
    return;
  }

  const token = signSessionToken({ sub: user.id, role: 'user' });
  const profileRow = db.prepare('SELECT * FROM profiles WHERE owner_id = ?').get(user.id) as
    | Record<string, unknown>
    | undefined;

  res.json({
    token,
    user: {
      id: user.id,
      accountNumber: user.id,
      accountTier: user.account_tier,
      starBalance: user.star_balance,
    },
    profile: profileRow ? serializePublicProfile(profileRow) : null,
  });
});

app.post('/api/auth/demo-switch', authLimiter, (req, res) => {
  const accountNumber = Number(req.body?.accountNumber);
  const user = db
    .prepare('SELECT id, account_tier, star_balance, is_demo, is_suspended FROM users WHERE id = ?')
    .get(accountNumber) as
    | { id: number; account_tier: string; star_balance: number; is_demo: number; is_suspended: number }
    | undefined;

  if (!user || !user.is_demo) {
    res.status(403).json({ error: 'Quick switching is only allowed for preview demo accounts.' });
    return;
  }
  if (user.is_suspended) {
    res.status(403).json({ error: 'This preview account is suspended.' });
    return;
  }

  const token = signSessionToken({ sub: user.id, role: 'user' });
  const profileRow = db.prepare('SELECT * FROM profiles WHERE owner_id = ?').get(user.id) as Record<string, unknown>;

  res.json({
    token,
    user: {
      id: user.id,
      accountNumber: user.id,
      accountTier: user.account_tier,
      starBalance: user.star_balance,
    },
    profile: serializePublicProfile(profileRow),
  });
});

app.get('/api/auth/me', requireUserAuth, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const profileRow = db.prepare('SELECT * FROM profiles WHERE owner_id = ?').get(user.id) as
    | Record<string, unknown>
    | undefined;

  res.json({
    user: {
      id: user.id,
      accountNumber: user.id,
      accountTier: user.account_tier,
      starBalance: user.star_balance,
    },
    profile: profileRow ? serializePublicProfile(profileRow, user.id) : null,
  });
});

// Account deletion preserves welcome_bonus_claims so deleted accounts cannot re-claim free Stars
app.delete('/api/users/me', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const row = db
    .prepare('SELECT id, password_hash, is_demo FROM users WHERE id = ?')
    .get(user.id) as { id: number; password_hash: string; is_demo: number } | undefined;

  if (!row) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (row.is_demo) {
    res.status(403).json({ error: 'Preview demo accounts cannot be deleted.' });
    return;
  }

  const password = String(req.body?.password || '');
  if (!verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Incorrect password.' });
    return;
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  res.json({
    message: 'Account deleted. Note: free welcome bonus eligibility remains permanently used for this phone/device.',
  });
});

// -------------------------
// STARS WALLET, PACKAGES & PAYMENT RECEIPTS
// -------------------------

app.get('/api/stars/packages', readLimiter, (_req, res) => {
  res.json(getLivePricingConfig(false));
});

app.get('/api/stars/wallet', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const txs = db
    .prepare(
      `SELECT id, delta, balance_after, tx_type, usd_amount_cents, description, created_at
       FROM star_transactions
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 30`
    )
    .all(user.id) as Record<string, unknown>[];

  res.json({
    starBalance: user.star_balance,
    transactions: txs.map((t) => ({
      id: Number(t.id),
      delta: Number(t.delta),
      balanceAfter: Number(t.balance_after),
      txType: String(t.tx_type),
      usdAmountCents: Number(t.usd_amount_cents),
      description: String(t.description),
      createdAt: String(t.created_at),
    })),
  });
});

app.get('/api/stars/receipts/mine', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT id, user_id, package_id, stars_requested, usd_cents, receipt_photo, reference_note,
              status, admin_note, created_at, reviewed_at
       FROM payment_receipts
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 30`
    )
    .all(user.id) as Record<string, unknown>[];

  res.json({
    receipts: rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      packageId: String(r.package_id),
      starsRequested: Number(r.stars_requested),
      usdCents: Number(r.usd_cents),
      receiptPhoto: String(r.receipt_photo),
      referenceNote: String(r.reference_note || ''),
      status: String(r.status),
      adminNote: String(r.admin_note || ''),
      createdAt: String(r.created_at),
      reviewedAt: String(r.reviewed_at || ''),
    })),
  });
});

app.post('/api/stars/receipts', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const packageId = String(req.body?.packageId || '').trim();
  const receiptPhoto = String(req.body?.receiptPhoto || '');
  const referenceNote = String(req.body?.referenceNote || '').trim().slice(0, 240);

  const pkg = db
    .prepare(`SELECT id, stars, usd_cents FROM star_packages_config WHERE id = ? AND is_active = 1`)
    .get(packageId) as { id: string; stars: number; usd_cents: number } | undefined;

  if (!pkg) {
    res.status(400).json({ error: 'Selected Stars package is invalid or inactive.' });
    return;
  }

  const photoCheck = validateRealPhotoUpload(receiptPhoto);
  if (!photoCheck.ok) {
    res.status(400).json({ error: photoCheck.error });
    return;
  }

  const now = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO payment_receipts (user_id, package_id, stars_requested, usd_cents, receipt_photo, reference_note, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(user.id, pkg.id, pkg.stars, pkg.usd_cents, receiptPhoto, referenceNote, now);

  const usdStr = (Number(pkg.usd_cents) / 100).toFixed(2);
  res.status(201).json({
    message: `Payment receipt submitted for ${pkg.stars} ★ ($${usdStr}). Stars will be credited once verified by admin.`,
    receipt: {
      id: Number(result.lastInsertRowid),
      userId: user.id,
      packageId: pkg.id,
      starsRequested: Number(pkg.stars),
      usdCents: Number(pkg.usd_cents),
      receiptPhoto,
      referenceNote,
      status: 'pending',
      adminNote: '',
      createdAt: now,
      reviewedAt: '',
    },
  });
});

app.post('/api/stars/purchase', requireUserAuth, writeLimiter, (_req, res) => {
  res.status(403).json({
    error: 'Direct self-credit is disabled. Please upload your payment receipt for admin verification.',
  });
});

// -------------------------
// PROFILES DISCOVERY (PUBLIC PREVIEW + FILTERING)
// -------------------------

// Free read-only directory preview (no filters applied)
app.get('/api/profiles', readLimiter, optionalUserAuth, (req: AuthedRequest, res) => {
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 24));
  const conditions = [`p.status = 'approved'`, `u.is_suspended = 0`];
  const params: (string | number)[] = [];

  if (req.currentUser) {
    conditions.push(`p.owner_id != ?`);
    params.push(req.currentUser.id);
    conditions.push(`
      NOT EXISTS (
        SELECT 1 FROM user_blocks b
        WHERE (b.blocker_id = ? AND b.blocked_id = p.owner_id)
           OR (b.blocker_id = p.owner_id AND b.blocked_id = ?)
      )
    `);
    params.push(req.currentUser.id, req.currentUser.id);
  }

  params.push(limit);

  const rows = db
    .prepare(
      `SELECT p.*
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.id ASC
       LIMIT ?`
    )
    .all(...params) as Record<string, unknown>[];

  res.json({
    profiles: rows.map((r) => serializeDirectoryCard(r, req.currentUser?.id)),
  });
});

// Paid filtered search (deducts 10 Stars atomically on the server)
app.post('/api/profiles/search', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const limit = Math.min(30, Math.max(1, Number(req.body?.limit) || 24));
  const gender = req.body?.gender === 'female' || req.body?.gender === 'male' ? req.body.gender : null;
  const city = String(req.body?.city || '').trim();
  const rawBrackets = Array.isArray(req.body?.ageBrackets)
    ? req.body.ageBrackets.map((s: unknown) => String(s).trim()).filter((s: string) => VALID_AGE_BRACKET_IDS.has(s))
    : [];

  const conditions = [`p.status = 'approved'`, `u.is_suspended = 0`, `p.owner_id != ?`];
  const params: (string | number)[] = [user.id];

  conditions.push(`
    NOT EXISTS (
      SELECT 1 FROM user_blocks b
      WHERE (b.blocker_id = ? AND b.blocked_id = p.owner_id)
         OR (b.blocker_id = p.owner_id AND b.blocked_id = ?)
    )
  `);
  params.push(user.id, user.id);

  if (gender) {
    conditions.push(`p.gender = ?`);
    params.push(gender);
  }
  if (city) {
    conditions.push(`(p.city LIKE ? OR p.approx_location LIKE ?)`);
    params.push(`%${city}%`, `%${city}%`);
  }
  if (rawBrackets.length > 0) {
    const placeholders = rawBrackets.map(() => '?').join(', ');
    conditions.push(`p.age_bracket IN (${placeholders})`);
    params.push(...rawBrackets);
  }
  params.push(limit);

  const searchCost = getLivePricingConfig(false).searchCost;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(searchCost, user.id, searchCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Search requires ${searchCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: searchCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'search', 0, ?, ?)`
    ).run(user.id, -searchCost, balRow.star_balance, `Filtered profile search (-${searchCost} ★)`, now);

    const rows = db
      .prepare(
        `SELECT p.*
         FROM profiles p
         JOIN users u ON u.id = p.owner_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.id ASC
         LIMIT ?`
      )
      .all(...params) as Record<string, unknown>[];

    db.exec('COMMIT');
    res.json({
      profiles: rows.map((r) => serializeDirectoryCard(r, user.id)),
      starBalance: balRow.star_balance,
      deducted: searchCost,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Search error:', err);
    res.status(500).json({ error: 'Search failed.' });
  }
});

// List saved profiles for the authenticated user
app.get('/api/profiles/saved', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT p.*
       FROM profile_saves ps
       JOIN profiles p ON p.id = ps.profile_id
       JOIN users u ON u.id = p.owner_id
       WHERE ps.user_id = ? AND p.status = 'approved' AND u.is_suspended = 0
       ORDER BY ps.created_at DESC
       LIMIT 30`
    )
    .all(user.id) as Record<string, unknown>[];

  res.json({
    profiles: rows.map((r) => serializePublicProfile(r, user.id)),
  });
});

// Paid full profile visit (deducts 10 Stars per visit)
app.post('/api/profiles/:profileId/view', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const profileId = Number(req.params.profileId);

  const profileRow = db
    .prepare(
      `SELECT p.*, u.is_suspended
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE p.id = ?`
    )
    .get(profileId) as (Record<string, unknown> & { owner_id: number; status: string; is_suspended: number }) | undefined;

  if (!profileRow || profileRow.status !== 'approved' || profileRow.is_suspended) {
    res.status(404).json({ error: 'Profile not found or unavailable.' });
    return;
  }
  if (profileRow.owner_id === user.id) {
    res.json({
      profile: serializePublicProfile(profileRow, user.id),
      starBalance: user.star_balance,
      deducted: 0,
    });
    return;
  }
  if (areBlocked(user.id, profileRow.owner_id)) {
    res.status(403).json({ error: 'Cannot view this profile.' });
    return;
  }

  const viewCost = getLivePricingConfig(false).profileViewCost;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(viewCost, user.id, viewCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Visiting a full profile requires ${viewCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: viewCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
    db.prepare(`INSERT INTO profile_views (viewer_id, profile_id, created_at) VALUES (?, ?, ?)`).run(
      user.id,
      profileId,
      now
    );
    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'profile_view', 0, ?, ?)`
    ).run(
      user.id,
      -viewCost,
      balRow.star_balance,
      `Profile visit #${profileRow.account_number} (-${viewCost} ★)`,
      now
    );

    db.exec('COMMIT');
    res.json({
      profile: serializePublicProfile(profileRow, user.id),
      starBalance: balRow.star_balance,
      deducted: viewCost,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Profile view error:', err);
    res.status(500).json({ error: 'Failed to open profile.' });
  }
});

// Paid profile like (deducts 5 Stars)
app.post('/api/profiles/:profileId/like', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const profileId = Number(req.params.profileId);

  const profileRow = db
    .prepare(
      `SELECT p.id, p.owner_id, p.account_number, p.status, u.is_suspended
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE p.id = ?`
    )
    .get(profileId) as
    | { id: number; owner_id: number; account_number: number; status: string; is_suspended: number }
    | undefined;

  if (!profileRow || profileRow.status !== 'approved' || profileRow.is_suspended) {
    res.status(404).json({ error: 'Profile not found or unavailable.' });
    return;
  }
  if (profileRow.owner_id === user.id) {
    res.status(400).json({ error: 'You cannot like your own profile.' });
    return;
  }
  if (areBlocked(user.id, profileRow.owner_id)) {
    res.status(403).json({ error: 'Cannot interact with this user.' });
    return;
  }

  const alreadyLiked = db
    .prepare('SELECT 1 FROM profile_likes WHERE user_id = ? AND profile_id = ?')
    .get(user.id, profileId);
  if (alreadyLiked) {
    res.status(409).json({ error: 'You have already liked this profile.' });
    return;
  }

  const likeCost = getLivePricingConfig(false).likeCost;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(likeCost, user.id, likeCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Liking a profile requires ${likeCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: likeCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    db.prepare(`INSERT INTO profile_likes (user_id, profile_id, created_at) VALUES (?, ?, ?)`).run(
      user.id,
      profileId,
      now
    );

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
    const likeCountRow = db
      .prepare('SELECT COUNT(*) as cnt FROM profile_likes WHERE profile_id = ?')
      .get(profileId) as { cnt: number };

    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'profile_like', 0, ?, ?)`
    ).run(
      user.id,
      -likeCost,
      balRow.star_balance,
      `Liked profile #${profileRow.account_number} (-${likeCost} ★)`,
      now
    );

    db.exec('COMMIT');
    res.json({
      message: `Profile liked (-${likeCost} ★).`,
      liked: true,
      likeCount: Number(likeCountRow.cnt),
      starBalance: balRow.star_balance,
      deducted: likeCost,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Like error:', err);
    res.status(500).json({ error: 'Failed to like profile.' });
  }
});

// Paid profile save (deducts 30 Stars)
app.post('/api/profiles/:profileId/save', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const profileId = Number(req.params.profileId);

  const profileRow = db
    .prepare(
      `SELECT p.id, p.owner_id, p.account_number, p.status, u.is_suspended
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE p.id = ?`
    )
    .get(profileId) as
    | { id: number; owner_id: number; account_number: number; status: string; is_suspended: number }
    | undefined;

  if (!profileRow || profileRow.status !== 'approved' || profileRow.is_suspended) {
    res.status(404).json({ error: 'Profile not found or unavailable.' });
    return;
  }
  if (profileRow.owner_id === user.id) {
    res.status(400).json({ error: 'You cannot save your own profile.' });
    return;
  }
  if (areBlocked(user.id, profileRow.owner_id)) {
    res.status(403).json({ error: 'Cannot save this profile.' });
    return;
  }

  const alreadySaved = db
    .prepare('SELECT 1 FROM profile_saves WHERE user_id = ? AND profile_id = ?')
    .get(user.id, profileId);
  if (alreadySaved) {
    res.status(409).json({ error: 'This profile is already saved.' });
    return;
  }

  const saveCost = getLivePricingConfig(false).saveCost;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(saveCost, user.id, saveCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Saving a profile requires ${saveCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: saveCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    db.prepare(`INSERT INTO profile_saves (user_id, profile_id, created_at) VALUES (?, ?, ?)`).run(
      user.id,
      profileId,
      now
    );

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'profile_save', 0, ?, ?)`
    ).run(
      user.id,
      -saveCost,
      balRow.star_balance,
      `Saved profile #${profileRow.account_number} (-${saveCost} ★)`,
      now
    );

    db.exec('COMMIT');
    res.json({
      message: `Profile saved (-${saveCost} ★).`,
      saved: true,
      starBalance: balRow.star_balance,
      deducted: saveCost,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Save profile error:', err);
    res.status(500).json({ error: 'Failed to save profile.' });
  }
});

// -------------------------
// CONVERSATION REQUESTS & MESSAGING
// -------------------------

app.post('/api/profiles/:profileId/conversation-request', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const profileId = Number(req.params.profileId);
  const profile = db
    .prepare(
      `SELECT p.id, p.owner_id, p.status, u.is_suspended
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE p.id = ?`
    )
    .get(profileId) as { id: number; owner_id: number; status: string; is_suspended: number } | undefined;

  if (!profile || profile.status !== 'approved' || profile.is_suspended) {
    res.status(404).json({ error: 'Profile not found or not yet approved.' });
    return;
  }

  if (profile.owner_id === user.id) {
    res.status(400).json({ error: 'You cannot send a conversation request to yourself.' });
    return;
  }

  const receiverId = profile.owner_id;
  if (areBlocked(user.id, receiverId)) {
    res.status(403).json({ error: 'Cannot interact with this user.' });
    return;
  }

  const existingPending = db
    .prepare(
      `SELECT id FROM conversation_requests
       WHERE status = 'pending'
         AND ((requester_id = ? AND receiver_id = ?) OR (requester_id = ? AND receiver_id = ?))
       LIMIT 1`
    )
    .get(user.id, receiverId, receiverId, user.id);

  if (existingPending) {
    res.status(409).json({ error: 'A pending request already exists with this user.' });
    return;
  }

  const u1 = Math.min(user.id, receiverId);
  const u2 = Math.max(user.id, receiverId);
  const activeConv = db
    .prepare('SELECT id FROM conversations WHERE user_one_id = ? AND user_two_id = ?')
    .get(u1, u2);
  if (activeConv) {
    res.status(409).json({ error: 'An active conversation already exists with this user.' });
    return;
  }

  const requestCost = getLivePricingConfig(false).requestCost;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(requestCost, user.id, requestCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Sending a conversation request requires ${requestCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: requestCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
    const result = db
      .prepare(
        `INSERT INTO conversation_requests (requester_id, profile_id, receiver_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`
      )
      .run(user.id, profileId, receiverId, now, now);

    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'conversation_request', 0, ?, ?)`
    ).run(
      user.id,
      -requestCost,
      balRow.star_balance,
      `Conversation request to profile #${profileId} (-${requestCost} ★)`,
      now
    );

    db.exec('COMMIT');
    res.status(201).json({
      message: `Conversation request sent (-${requestCost} ★).`,
      requestId: Number(result.lastInsertRowid),
      status: 'pending',
      starBalance: balRow.star_balance,
      deducted: requestCost,
    });
  } catch {
    db.exec('ROLLBACK');
    res.status(409).json({ error: 'Duplicate request.' });
  }
});

app.get('/api/conversation-requests/incoming', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT cr.id, cr.requester_id, cr.profile_id, cr.status, cr.created_at,
              p.account_number, p.display_name, p.age, p.age_bracket, p.city, p.approx_location, p.photo_data
       FROM conversation_requests cr
       JOIN profiles p ON p.owner_id = cr.requester_id
       WHERE cr.receiver_id = ? AND cr.status = 'pending'
       ORDER BY cr.created_at DESC
       LIMIT 30`
    )
    .all(user.id) as Record<string, unknown>[];

  res.json({
    requests: rows.map((r) => ({
      id: Number(r.id),
      requesterId: Number(r.requester_id),
      profileId: Number(r.profile_id),
      status: String(r.status),
      createdAt: String(r.created_at),
      requester: {
        accountNumber: Number(r.account_number),
        displayName: String(r.display_name),
        age: Number(r.age),
        ageBracket: String(r.age_bracket),
        city: String(r.city),
        approxLocation: String(r.approx_location),
        photoData: String(r.photo_data),
      },
    })),
  });
});

app.get('/api/conversation-requests/outgoing', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT cr.id, cr.receiver_id, cr.profile_id, cr.status, cr.created_at,
              p.account_number, p.display_name, p.city, p.age, p.photo_data
       FROM conversation_requests cr
       JOIN profiles p ON p.id = cr.profile_id
       WHERE cr.requester_id = ?
       ORDER BY cr.created_at DESC
       LIMIT 30`
    )
    .all(user.id) as Record<string, unknown>[];

  res.json({
    requests: rows.map((r) => ({
      id: Number(r.id),
      receiverId: Number(r.receiver_id),
      profileId: Number(r.profile_id),
      status: String(r.status),
      createdAt: String(r.created_at),
      target: {
        accountNumber: Number(r.account_number),
        displayName: String(r.display_name),
        city: String(r.city),
        age: Number(r.age),
        photoData: String(r.photo_data),
      },
    })),
  });
});

app.post('/api/conversation-requests/:requestId/accept', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;

  const requestId = Number(req.params.requestId);
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  try {
    const reqRow = db
      .prepare(
        `SELECT id, requester_id, profile_id, receiver_id, status
         FROM conversation_requests
         WHERE id = ? AND receiver_id = ? AND status = 'pending'`
      )
      .get(requestId, user.id) as
      | { id: number; requester_id: number; profile_id: number; receiver_id: number; status: string }
      | undefined;

    if (!reqRow) {
      db.exec('ROLLBACK');
      res.status(404).json({ error: 'درخواست در انتظار تایید یافت نشد.' });
      return;
    }

    const ownProfile = db
      .prepare(`SELECT id FROM profiles WHERE id = ? AND owner_id = ? AND status = 'approved'`)
      .get(reqRow.profile_id, user.id);

    if (!ownProfile) {
      db.exec('ROLLBACK');
      res.status(403).json({ error: 'پروفایل شما تایید نشده یا مجوز لازم وجود ندارد.' });
      return;
    }

    if (areBlocked(reqRow.requester_id, reqRow.receiver_id)) {
      db.exec('ROLLBACK');
      res.status(403).json({ error: 'امکان پذیرش درخواست بین کاربران مسدودشده وجود ندارد.' });
      return;
    }

    const u1 = Math.min(reqRow.requester_id, reqRow.receiver_id);
    const u2 = Math.max(reqRow.requester_id, reqRow.receiver_id);

    const existingConv = db
      .prepare('SELECT id FROM conversations WHERE user_one_id = ? AND user_two_id = ?')
      .get(u1, u2) as { id: number } | undefined;

    const startChatCost = getLivePricingConfig(false).startChatCost;

    // Starting a chat deducts Stars atomically
    const deduct = db
      .prepare(`UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`)
      .run(startChatCost, user.id, startChatCost);

    if (deduct.changes === 0) {
      const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };
      db.exec('ROLLBACK');
      res.status(402).json({
        error: `Starting a chat requires ${startChatCost} ★. Your balance is ${balRow.star_balance} ★.`,
        requiresStars: true,
        needed: startChatCost,
        starBalance: balRow.star_balance,
      });
      return;
    }

    const balRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(user.id) as { star_balance: number };

    db.prepare(`UPDATE conversation_requests SET status = 'accepted', updated_at = ? WHERE id = ?`).run(now, reqRow.id);

    let conversationId: number;
    if (existingConv) {
      conversationId = existingConv.id;
    } else {
      const convRes = db
        .prepare(`INSERT INTO conversations (request_id, user_one_id, user_two_id, created_at) VALUES (?, ?, ?, ?)`)
        .run(reqRow.id, u1, u2, now);
      conversationId = Number(convRes.lastInsertRowid);
    }

    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'start_chat', 0, ?, ?)`
    ).run(
      user.id,
      -startChatCost,
      balRow.star_balance,
      `Started conversation #${conversationId} (-${startChatCost} ★)`,
      now
    );

    db.exec('COMMIT');
    res.json({
      message: `Chat started (-${startChatCost} ★).`,
      conversationId,
      status: 'active',
      starBalance: balRow.star_balance,
      deducted: startChatCost,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Accept request error:', err);
    res.status(409).json({ error: 'خطا در تایید درخواست یا مکالمه تکراری.' });
  }
});

app.post('/api/conversation-requests/:requestId/reject', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const requestId = Number(req.params.requestId);
  const now = new Date().toISOString();

  const result = db
    .prepare(
      `UPDATE conversation_requests
       SET status = 'rejected', updated_at = ?
       WHERE id = ? AND receiver_id = ? AND status = 'pending'`
    )
    .run(now, requestId, user.id);

  if (result.changes === 0) {
    res.status(404).json({ error: 'درخواست در انتظار تایید یافت نشد.' });
    return;
  }

  res.json({ message: 'درخواست رد شد.' });
});

app.get('/api/conversations', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const rows = db
    .prepare(
      `SELECT c.id, c.user_one_id, c.user_two_id, c.created_at,
              p.owner_id as peer_id, p.account_number, p.display_name, p.age, p.city, p.photo_data,
              (SELECT body FROM conversation_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message,
              (SELECT created_at FROM conversation_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) as last_message_at
       FROM conversations c
       JOIN profiles p ON p.owner_id = CASE WHEN c.user_one_id = ? THEN c.user_two_id ELSE c.user_one_id END
       WHERE (c.user_one_id = ? OR c.user_two_id = ?)
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = ? AND b.blocked_id = p.owner_id)
              OR (b.blocker_id = p.owner_id AND b.blocked_id = ?)
         )
       ORDER BY COALESCE(last_message_at, c.created_at) DESC
       LIMIT 30`
    )
    .all(user.id, user.id, user.id, user.id, user.id) as Record<string, unknown>[];

  res.json({
    conversations: rows.map((r) => ({
      id: Number(r.id),
      createdAt: String(r.created_at),
      lastMessage: r.last_message ? String(r.last_message) : '',
      lastMessageAt: r.last_message_at ? String(r.last_message_at) : String(r.created_at),
      peer: {
        userId: Number(r.peer_id),
        accountNumber: Number(r.account_number),
        displayName: String(r.display_name),
        age: Number(r.age),
        city: String(r.city),
        photoData: String(r.photo_data),
      },
    })),
  });
});

app.get('/api/conversations/:conversationId/messages', requireUserAuth, readLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const conversationId = Number(req.params.conversationId);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 40));
  const beforeId = req.query.beforeId ? Number(req.query.beforeId) : null;

  const conv = db
    .prepare(
      `SELECT id, user_one_id, user_two_id FROM conversations
       WHERE id = ? AND (user_one_id = ? OR user_two_id = ?)`
    )
    .get(conversationId, user.id, user.id) as { id: number; user_one_id: number; user_two_id: number } | undefined;

  if (!conv) {
    res.status(403).json({ error: 'دسترسی به این گفت‌وگو مجاز نیست.' });
    return;
  }

  const peerId = conv.user_one_id === user.id ? conv.user_two_id : conv.user_one_id;
  if (areBlocked(user.id, peerId)) {
    res.status(403).json({ error: 'این گفت‌وگو به دلیل مسدودسازی در دسترس نیست.' });
    return;
  }

  const rows = (
    beforeId
      ? db
          .prepare(
            `SELECT id, sender_id, body, created_at FROM conversation_messages
             WHERE conversation_id = ? AND id < ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(conversationId, beforeId, limit)
      : db
          .prepare(
            `SELECT id, sender_id, body, created_at FROM conversation_messages
             WHERE conversation_id = ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(conversationId, limit)
  ) as Record<string, unknown>[];

  // Return chronologically (oldest to newest within the requested page)
  rows.reverse();

  res.json({
    messages: rows.map((m) => ({
      id: Number(m.id),
      senderId: Number(m.sender_id),
      body: String(m.body),
      createdAt: String(m.created_at),
    })),
    hasMore: rows.length === limit,
  });
});

app.post('/api/conversations/:conversationId/messages', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;

  const conversationId = Number(req.params.conversationId);
  const conv = db
    .prepare(
      `SELECT id, user_one_id, user_two_id FROM conversations
       WHERE id = ? AND (user_one_id = ? OR user_two_id = ?)`
    )
    .get(conversationId, user.id, user.id) as { id: number; user_one_id: number; user_two_id: number } | undefined;

  if (!conv) {
    res.status(403).json({ error: 'دسترسی به این گفت‌وگو مجاز نیست.' });
    return;
  }

  const peerId = conv.user_one_id === user.id ? conv.user_two_id : conv.user_one_id;
  if (areBlocked(user.id, peerId)) {
    res.status(403).json({ error: 'امکان ارسال پیام به کاربر مسدودشده وجود ندارد.' });
    return;
  }

  const body = String(req.body?.body || '').trim();
  if (!body || body.length > 2000) {
    res.status(400).json({ error: 'متن پیام باید بین ۱ تا ۲۰۰۰ کاراکتر باشد.' });
    return;
  }

  const now = new Date().toISOString();
  const result = db
    .prepare(`INSERT INTO conversation_messages (conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)`)
    .run(conversationId, user.id, body, now);

  res.status(201).json({
    message: {
      id: Number(result.lastInsertRowid),
      senderId: user.id,
      body,
      createdAt: now,
    },
  });
});

// -------------------------
// BLOCK & REPORT SYSTEM
// -------------------------

app.post('/api/users/:targetUserId/block', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const targetUserId = Number(req.params.targetUserId);
  if (!targetUserId || targetUserId === user.id) {
    res.status(400).json({ error: 'شناسه کاربر نامعتبر است.' });
    return;
  }

  db.prepare(`INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)`)
    .run(user.id, targetUserId, new Date().toISOString());

  res.json({ message: 'کاربر با موفقیت مسدود شد و دیگر در فهرست یا چت شما نمایش داده نمی‌شود.' });
});

app.post('/api/reports', requireUserAuth, writeLimiter, (req: AuthedRequest, res) => {
  const user = req.currentUser!;
  const targetUserId = Number(req.body?.targetUserId);
  const conversationId = req.body?.conversationId ? Number(req.body.conversationId) : null;
  const reason = String(req.body?.reason || '').trim();
  const details = String(req.body?.details || '').trim().slice(0, 1000);

  if (!targetUserId || targetUserId === user.id || reason.length < 3) {
    res.status(400).json({ error: 'لطفاً دلیل گزارش را به صورت دقیق وارد کنید.' });
    return;
  }

  const result = db
    .prepare(
      `INSERT INTO abuse_reports (reporter_id, target_user_id, conversation_id, reason, details, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`
    )
    .run(user.id, targetUserId, conversationId, reason.slice(0, 120), details, new Date().toISOString());

  res.status(201).json({
    message: 'گزارش شما ثبت شد و توسط تیم نظارت بررسی خواهد شد.',
    reportId: Number(result.lastInsertRowid),
  });
});

// -------------------------
// SEPARATED ADMIN AUTH (MFA + ALLOWLIST + AUDIT LOGS)
// -------------------------

app.get('/api/admin/status', readLimiter, (_req, res) => {
  const envPasscodeConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const adminCount = (db.prepare('SELECT COUNT(*) as cnt FROM admin_accounts').get() as { cnt: number }).cnt;
  const allowlist = Array.from(getAdminAllowlist());
  res.json({
    needsBootstrap: !envPasscodeConfigured && adminCount === 0,
    envPasscodeConfigured,
    allowlistedIdentifiersHint: allowlist,
  });
});

app.post('/api/admin/bootstrap', authLimiter, (req, res) => {
  const envPasscodeConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const adminCount = (db.prepare('SELECT COUNT(*) as cnt FROM admin_accounts').get() as { cnt: number }).cnt;

  if (envPasscodeConfigured || adminCount > 0) {
    res.status(403).json({ error: 'حساب مدیریتی قبلاً راه‌اندازی شده است.' });
    return;
  }

  const adminIdentifier = String(req.body?.adminIdentifier || '').trim().toLowerCase();
  const displayName = String(req.body?.displayName || 'مدیر امنیتی').trim();
  const password = String(req.body?.password || '');

  const allowlist = getAdminAllowlist();
  if (!allowlist.has(adminIdentifier)) {
    res.status(403).json({ error: 'این شناسه در فهرست شناسه‌های مجاز مدیر قرار ندارد.' });
    return;
  }
  if (password.length < 10) {
    res.status(400).json({ error: 'رمز عبور مدیریتی باید حداقل ۱۰ کاراکتر باشد.' });
    return;
  }

  const totpSecret = generateTotpSecret();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO admin_accounts (admin_identifier, display_name, password_hash, totp_secret, mfa_enabled, is_active, created_at)
     VALUES (?, ?, ?, ?, 1, 1, ?)`
  ).run(adminIdentifier, displayName, hashPassword(password), totpSecret, now);

  logAdminAudit(adminIdentifier, 'ADMIN_BOOTSTRAP', 'admin_account', adminIdentifier, 'راه‌اندازی اولیه حساب مدیریتی و فعال‌سازی MFA', req);

  const otpauthUrl = `otpauth://totp/partnerAdmin:${encodeURIComponent(adminIdentifier)}?secret=${totpSecret}&issuer=partner`;
  res.status(201).json({
    message: 'حساب مدیریتی ایجاد شد. کلید MFA را در برنامه احراز هویت خود ذخیره کنید.',
    totpSecret,
    otpauthUrl,
    currentSampleCodeForInitialBind: generateTotpCode(totpSecret),
  });
});

app.post('/api/admin/login', authLimiter, (req, res) => {
  const adminIdentifier = String(req.body?.adminIdentifier || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const allowlist = getAdminAllowlist();

  if (!allowlist.has(adminIdentifier)) {
    logAdminAudit(adminIdentifier || 'unknown', 'ADMIN_LOGIN_DENIED', 'admin_account', adminIdentifier || 'unknown', 'شناسه در فهرست مجاز نیست', req);
    res.status(403).json({ error: 'شناسه مدیریتی در فهرست شناسه‌های مجاز سرور قرار ندارد.' });
    return;
  }

  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  let adminRow = db
    .prepare('SELECT id, admin_identifier, password_hash, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?')
    .get(adminIdentifier) as
    | { id: number; admin_identifier: string; password_hash: string; totp_secret: string; is_active: number }
    | undefined;

  let passwordValid = false;
  let initialMfaSetup: {
    totpSecret: string;
    otpauthUrl: string;
    currentSampleCodeForInitialBind: string;
  } | null = null;

  if (envPasscode.length > 0) {
    const a = Buffer.from(password);
    const b = Buffer.from(envPasscode);
    passwordValid = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (passwordValid && !adminRow) {
      const totpSecret = generateTotpSecret();
      db.prepare(
        `INSERT INTO admin_accounts (admin_identifier, display_name, password_hash, totp_secret, mfa_enabled, is_active, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?)`
      ).run(adminIdentifier, 'مدیر سرور', hashPassword(envPasscode), totpSecret, new Date().toISOString());
      adminRow = db
        .prepare('SELECT id, admin_identifier, password_hash, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?')
        .get(adminIdentifier) as typeof adminRow;
      initialMfaSetup = {
        totpSecret,
        otpauthUrl: `otpauth://totp/partnerAdmin:${encodeURIComponent(adminIdentifier)}?secret=${totpSecret}&issuer=partner`,
        currentSampleCodeForInitialBind: generateTotpCode(totpSecret),
      };
    }
  } else if (adminRow && adminRow.is_active) {
    passwordValid = verifyPassword(password, adminRow.password_hash);
  }

  if (!passwordValid || !adminRow) {
    logAdminAudit(adminIdentifier, 'ADMIN_LOGIN_FAILED', 'admin_account', adminIdentifier, 'رمز عبور مدیریتی نادرست', req);
    res.status(401).json({ error: 'اطلاعات ورود مدیریتی نادرست است.' });
    return;
  }

  const mfaChallengeToken = signSessionToken(
    {
      sub: adminRow.id,
      role: 'admin',
      mfaVerified: false,
      adminIdentifier,
    },
    300
  );

  logAdminAudit(adminIdentifier, 'ADMIN_STEP1_OK', 'admin_account', adminIdentifier, 'تایید مرحله اول ورود، انتظار کد MFA', req);

  res.json({
    mfaRequired: true,
    mfaChallengeToken,
    mfaSetupInfo: initialMfaSetup,
    message: 'کد ۶ رقمی احراز هویت چندمرحله‌ای (TOTP) را وارد کنید.',
  });
});

app.post('/api/admin/mfa/verify', authLimiter, (req, res) => {
  const challengeToken = String(req.body?.mfaChallengeToken || '');
  const code = String(req.body?.code || '');
  const payload = verifySessionToken(challengeToken);

  if (!payload || payload.role !== 'admin' || !payload.adminIdentifier) {
    res.status(401).json({ error: 'توکن چالش MFA نامعتبر یا منقضی شده است.' });
    return;
  }

  const adminRow = db
    .prepare('SELECT id, admin_identifier, display_name, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?')
    .get(payload.adminIdentifier) as
    | { id: number; admin_identifier: string; display_name: string; totp_secret: string; is_active: number }
    | undefined;

  if (!adminRow || !adminRow.is_active) {
    res.status(403).json({ error: 'حساب مدیریتی فعال نیست.' });
    return;
  }

  if (!verifyTotpCode(adminRow.totp_secret, code)) {
    logAdminAudit(adminRow.admin_identifier, 'ADMIN_MFA_FAILED', 'admin_account', adminRow.admin_identifier, 'کد MFA نادرست', req);
    res.status(401).json({ error: 'کد ۶ رقمی MFA نادرست یا منقضی شده است.' });
    return;
  }

  const adminToken = signSessionToken(
    {
      sub: adminRow.id,
      role: 'admin',
      mfaVerified: true,
      adminIdentifier: adminRow.admin_identifier,
    },
    60 * 60 * 4
  );

  logAdminAudit(adminRow.admin_identifier, 'ADMIN_MFA_VERIFIED', 'admin_account', adminRow.admin_identifier, 'ورود کامل مدیریتی با MFA انجام شد', req);

  res.json({
    adminToken,
    admin: {
      identifier: adminRow.admin_identifier,
      displayName: adminRow.display_name,
    },
  });
});

// Protected Admin Endpoints
app.get('/api/admin/accounting', requireAdminAuth, readLimiter, (_req, res) => {
  const userStats = db
    .prepare(
      `SELECT
         COUNT(*) as total_users,
         SUM(CASE WHEN account_tier = 'active' AND is_suspended = 0 THEN 1 ELSE 0 END) as active_users,
         SUM(CASE WHEN account_tier = 'free' AND is_suspended = 0 THEN 1 ELSE 0 END) as free_users,
         SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END) as suspended_users,
         COALESCE(SUM(star_balance), 0) as total_stars_in_circulation
       FROM users`
    )
    .get() as Record<string, number>;

  const profileStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_profiles,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_profiles,
         SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected_profiles
       FROM profiles`
    )
    .get() as Record<string, number>;

  const convCount = (db.prepare(`SELECT COUNT(*) as cnt FROM conversations`).get() as { cnt: number }).cnt;
  const openReports = (
    db.prepare(`SELECT COUNT(*) as cnt FROM abuse_reports WHERE status = 'open'`).get() as { cnt: number }
  ).cnt;
  const receiptStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_receipts,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN usd_cents ELSE 0 END), 0) as pending_receipts_cents,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_receipts,
         COALESCE(SUM(CASE WHEN status = 'approved' THEN usd_cents ELSE 0 END), 0) as approved_receipts_cents
       FROM payment_receipts`
    )
    .get() as Record<string, number>;

  const ledgerTotals = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN tx_type = 'purchase' THEN usd_amount_cents ELSE 0 END), 0) as total_ledger_usd_cents,
         COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) as total_stars_issued,
         COALESCE(SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END), 0) as total_stars_spent
       FROM star_transactions`
    )
    .get() as Record<string, number>;

  const breakdownRows = db
    .prepare(
      `SELECT tx_type,
              COUNT(*) as tx_count,
              COALESCE(SUM(ABS(delta)), 0) as stars_total,
              COALESCE(SUM(usd_amount_cents), 0) as usd_cents
       FROM star_transactions
       GROUP BY tx_type
       ORDER BY stars_total DESC`
    )
    .all() as Record<string, unknown>[];

  const recentRows = db
    .prepare(
      `SELECT st.id, st.user_id, st.delta, st.balance_after, st.tx_type, st.usd_amount_cents, st.description, st.created_at,
              p.account_number, p.display_name
       FROM star_transactions st
       LEFT JOIN profiles p ON p.owner_id = st.user_id
       ORDER BY st.id DESC
       LIMIT 40`
    )
    .all() as Record<string, unknown>[];

  res.json({
    counts: {
      totalUsers: Number(userStats.total_users || 0),
      activeUsers: Number(userStats.active_users || 0),
      freeUsers: Number(userStats.free_users || 0),
      suspendedUsers: Number(userStats.suspended_users || 0),
      pendingProfiles: Number(profileStats.pending_profiles || 0),
      approvedProfiles: Number(profileStats.approved_profiles || 0),
      rejectedProfiles: Number(profileStats.rejected_profiles || 0),
      totalConversations: Number(convCount || 0),
      openReports: Number(openReports || 0),
      pendingReceipts: Number(receiptStats.pending_receipts || 0),
      approvedReceipts: Number(receiptStats.approved_receipts || 0),
    },
    financials: {
      approvedReceiptsRevenueCents: Number(receiptStats.approved_receipts_cents || 0),
      totalLedgerUsdCents: Number(ledgerTotals.total_ledger_usd_cents || 0),
      pendingReceiptsCents: Number(receiptStats.pending_receipts_cents || 0),
      totalStarsInCirculation: Number(userStats.total_stars_in_circulation || 0),
      totalStarsIssued: Number(ledgerTotals.total_stars_issued || 0),
      totalStarsSpent: Number(ledgerTotals.total_stars_spent || 0),
    },
    breakdown: breakdownRows.map((b) => ({
      txType: String(b.tx_type),
      txCount: Number(b.tx_count),
      starsTotal: Number(b.stars_total),
      usdCents: Number(b.usd_cents),
    })),
    recentTransactions: recentRows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      accountNumber: r.account_number ? Number(r.account_number) : Number(r.user_id),
      displayName: r.display_name ? String(r.display_name) : `#${r.user_id}`,
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      txType: String(r.tx_type),
      usdAmountCents: Number(r.usd_amount_cents),
      description: String(r.description),
      createdAt: String(r.created_at),
    })),
    pricing: getLivePricingConfig(true),
  });
});

app.put('/api/admin/pricing', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const body = req.body ?? {};
  const settingPairs: [string, number][] = [
    ['welcome_bonus', Number(body.welcomeBonus)],
    ['search_cost', Number(body.searchCost)],
    ['profile_view_cost', Number(body.profileViewCost)],
    ['like_cost', Number(body.likeCost)],
    ['save_cost', Number(body.saveCost)],
    ['request_cost', Number(body.requestCost)],
    ['start_chat_cost', Number(body.startChatCost)],
  ];

  for (const [key, val] of settingPairs) {
    if (!Number.isInteger(val) || val < 0 || val > 10000) {
      res.status(400).json({ error: `Invalid integer Star value for ${key} (0–10000).` });
      return;
    }
  }

  const packages = Array.isArray(body.packages) ? body.packages : [];
  if (packages.length === 0 || packages.length > 10) {
    res.status(400).json({ error: 'Between 1 and 10 packages must be configured.' });
    return;
  }

  const sanitizedPkgs: { id: string; stars: number; usdCents: number; isActive: boolean }[] = [];
  for (const raw of packages) {
    const id = String(raw?.id || '').trim();
    const stars = Number(raw?.stars);
    const usdCents = Number(raw?.usdCents);
    const isActive = raw?.isActive !== false;
    if (!/^[a-z0-9_-]{2,40}$/i.test(id)) {
      res.status(400).json({ error: `Invalid package ID: ${id}` });
      return;
    }
    if (!Number.isInteger(stars) || stars < 1 || stars > 100000) {
      res.status(400).json({ error: `Invalid Stars quantity for ${id}.` });
      return;
    }
    if (!Number.isInteger(usdCents) || usdCents < 50 || usdCents > 1000000) {
      res.status(400).json({ error: `Invalid USD cents for ${id} (minimum $0.50).` });
      return;
    }
    sanitizedPkgs.push({ id, stars, usdCents, isActive });
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const upsertSet = db.prepare(
      `INSERT INTO platform_pricing_settings (key, value_int, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_int = excluded.value_int, updated_at = excluded.updated_at`
    );
    for (const [key, val] of settingPairs) {
      upsertSet.run(key, val, now);
    }

    const upsertPkg = db.prepare(
      `INSERT INTO star_packages_config (id, stars, usd_cents, sort_order, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         stars = excluded.stars,
         usd_cents = excluded.usd_cents,
         sort_order = excluded.sort_order,
         is_active = excluded.is_active,
         updated_at = excluded.updated_at`
    );
    sanitizedPkgs.forEach((p, idx) => {
      upsertPkg.run(p.id, p.stars, p.usdCents, idx, p.isActive ? 1 : 0, now);
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Pricing update error:', err);
    res.status(500).json({ error: 'Failed to save pricing configuration.' });
    return;
  }

  logAdminAudit(
    req.session!.adminIdentifier!,
    'UPDATE_PRICING',
    'pricing_config',
    'global',
    `Updated USD packages (${sanitizedPkgs.length}) and Star costs`,
    req
  );

  res.json({
    message: 'Live USD packages and Star costs saved.',
    pricing: getLivePricingConfig(true),
  });
});

app.get('/api/admin/receipts', requireAdminAuth, readLimiter, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT pr.*, p.account_number, p.display_name, u.star_balance, u.account_tier
       FROM payment_receipts pr
       JOIN users u ON u.id = pr.user_id
       LEFT JOIN profiles p ON p.owner_id = pr.user_id
       ORDER BY CASE pr.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, pr.id DESC
       LIMIT 60`
    )
    .all() as Record<string, unknown>[];

  res.json({
    receipts: rows.map((r) => ({
      id: Number(r.id),
      userId: Number(r.user_id),
      accountNumber: r.account_number ? Number(r.account_number) : Number(r.user_id),
      displayName: r.display_name ? String(r.display_name) : `#${r.user_id}`,
      userStarBalance: Number(r.star_balance),
      packageId: String(r.package_id),
      starsRequested: Number(r.stars_requested),
      usdCents: Number(r.usd_cents),
      receiptPhoto: String(r.receipt_photo),
      referenceNote: String(r.reference_note || ''),
      status: String(r.status),
      adminNote: String(r.admin_note || ''),
      reviewedBy: String(r.reviewed_by || ''),
      createdAt: String(r.created_at),
      reviewedAt: String(r.reviewed_at || ''),
    })),
  });
});

app.post('/api/admin/receipts/:receiptId/review', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const receiptId = Number(req.params.receiptId);
  const status = req.body?.status === 'approved' || req.body?.status === 'rejected' ? req.body.status : null;
  const note = String(req.body?.note || '').trim().slice(0, 240);

  if (!status) {
    res.status(400).json({ error: 'Invalid receipt review status.' });
    return;
  }

  const now = new Date().toISOString();
  const adminId = req.session!.adminIdentifier!;

  db.exec('BEGIN IMMEDIATE');
  try {
    const receipt = db
      .prepare(`SELECT * FROM payment_receipts WHERE id = ?`)
      .get(receiptId) as
      | {
          id: number;
          user_id: number;
          stars_requested: number;
          usd_cents: number;
          status: string;
        }
      | undefined;

    if (!receipt) {
      db.exec('ROLLBACK');
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    if (receipt.status !== 'pending') {
      db.exec('ROLLBACK');
      res.status(409).json({ error: `Receipt #${receiptId} was already ${receipt.status}.` });
      return;
    }

    let nextBalance = 0;
    if (status === 'approved') {
      db.prepare(`UPDATE users SET star_balance = star_balance + ?, account_tier = 'active' WHERE id = ?`).run(
        receipt.stars_requested,
        receipt.user_id
      );
      const uRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(receipt.user_id) as {
        star_balance: number;
      };
      nextBalance = Number(uRow.star_balance);
      const usdStr = (Number(receipt.usd_cents) / 100).toFixed(2);
      db.prepare(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'purchase', ?, ?, ?)`
      ).run(
        receipt.user_id,
        receipt.stars_requested,
        nextBalance,
        receipt.usd_cents,
        `Receipt #${receiptId} approved (${receipt.stars_requested} ★ · $${usdStr})`,
        now
      );
    } else {
      const uRow = db.prepare(`SELECT star_balance FROM users WHERE id = ?`).get(receipt.user_id) as {
        star_balance: number;
      };
      nextBalance = Number(uRow?.star_balance || 0);
    }

    const finalNote =
      note || (status === 'approved' ? 'Payment receipt verified and Stars credited.' : 'Payment receipt rejected.');
    db.prepare(
      `UPDATE payment_receipts SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`
    ).run(status, finalNote, adminId, now, receiptId);

    db.exec('COMMIT');

    logAdminAudit(
      adminId,
      status === 'approved' ? 'APPROVE_PAYMENT_RECEIPT' : 'REJECT_PAYMENT_RECEIPT',
      'payment_receipt',
      receiptId,
      `User #${receipt.user_id} · ${receipt.stars_requested} ★ ($${(receipt.usd_cents / 100).toFixed(2)}) · ${finalNote}`,
      req
    );

    res.json({
      message:
        status === 'approved'
          ? `Receipt #${receiptId} approved — ${receipt.stars_requested} ★ credited to user #${receipt.user_id}.`
          : `Receipt #${receiptId} rejected.`,
      status,
      userStarBalance: nextBalance,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Receipt review error:', err);
    res.status(500).json({ error: 'Failed to process receipt review.' });
  }
});

app.get('/api/admin/profiles', requireAdminAuth, readLimiter, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT p.*, u.account_tier, u.is_suspended, u.star_balance, u.created_at as user_created_at
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, p.id DESC
       LIMIT 100`
    )
    .all() as Record<string, unknown>[];

  res.json({
    profiles: rows.map((r) => ({
      ...serializePublicProfile(r),
      accountTier: String(r.account_tier),
      isSuspended: Boolean(r.is_suspended),
      starBalance: Number(r.star_balance),
      createdAt: String(r.user_created_at || r.created_at),
      photoReviewNote: String(r.photo_review_note || ''),
    })),
  });
});

app.post('/api/admin/profiles/:profileId/review', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const profileId = Number(req.params.profileId);
  const status = req.body?.status === 'approved' || req.body?.status === 'rejected' ? req.body.status : null;
  const note = String(req.body?.note || '').trim().slice(0, 240);

  if (!status) {
    res.status(400).json({ error: 'وضعیت بررسی نامعتبر است.' });
    return;
  }

  const result = db
    .prepare(`UPDATE profiles SET status = ?, photo_review_note = ?, updated_at = ? WHERE id = ?`)
    .run(status, note || (status === 'approved' ? 'تایید اصالت چهره واقعی' : 'رد تصویر غیرواقعی'), new Date().toISOString(), profileId);

  if (result.changes === 0) {
    res.status(404).json({ error: 'پروفایل یافت نشد.' });
    return;
  }

  logAdminAudit(
    req.session!.adminIdentifier!,
    status === 'approved' ? 'APPROVE_PROFILE_PHOTO' : 'REJECT_PROFILE_PHOTO',
    'profile',
    profileId,
    note || status,
    req
  );

  res.json({ message: 'وضعیت پروفایل به‌روزرسانی شد.', status });
});

app.get('/api/admin/conversations', requireAdminAuth, readLimiter, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.id, c.created_at,
              p1.account_number as u1_num, p1.display_name as u1_name,
              p2.account_number as u2_num, p2.display_name as u2_name,
              (SELECT COUNT(*) FROM conversation_messages m WHERE m.conversation_id = c.id) as msg_count,
              (SELECT COUNT(*) FROM abuse_reports r WHERE r.conversation_id = c.id AND r.status = 'open') as open_reports
       FROM conversations c
       JOIN profiles p1 ON p1.owner_id = c.user_one_id
       JOIN profiles p2 ON p2.owner_id = c.user_two_id
       ORDER BY c.id DESC
       LIMIT 50`
    )
    .all() as Record<string, unknown>[];

  res.json({
    conversations: rows.map((r) => ({
      id: Number(r.id),
      createdAt: String(r.created_at),
      userOne: { accountNumber: Number(r.u1_num), displayName: String(r.u1_name) },
      userTwo: { accountNumber: Number(r.u2_num), displayName: String(r.u2_name) },
      messageCount: Number(r.msg_count),
      openReports: Number(r.open_reports),
    })),
  });
});

// Audited admin inspection of any chat conversation
app.get('/api/admin/conversations/:conversationId/messages', requireAdminAuth, readLimiter, (req: AuthedRequest, res) => {
  const conversationId = Number(req.params.conversationId);
  const reason = String(req.query.reason || '').trim();
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 50));

  if (reason.length < 4) {
    res.status(400).json({ error: 'برای مشاهده چت توسط مدیر، ثبت دلیل ممیزی الزامی است (حداقل ۴ کاراکتر).' });
    return;
  }

  const conv = db.prepare('SELECT id FROM conversations WHERE id = ?').get(conversationId);
  if (!conv) {
    res.status(404).json({ error: 'گفت‌وگو یافت نشد.' });
    return;
  }

  // Mandatory audit log entry before returning messages
  logAdminAudit(
    req.session!.adminIdentifier!,
    'VIEW_CONVERSATION',
    'conversation',
    conversationId,
    reason.slice(0, 200),
    req
  );

  const rows = db
    .prepare(
      `SELECT m.id, m.sender_id, m.body, m.created_at, p.account_number, p.display_name
       FROM conversation_messages m
       JOIN profiles p ON p.owner_id = m.sender_id
       WHERE m.conversation_id = ?
       ORDER BY m.id DESC
       LIMIT ?`
    )
    .all(conversationId, limit) as Record<string, unknown>[];

  rows.reverse();

  res.json({
    messages: rows.map((m) => ({
      id: Number(m.id),
      senderId: Number(m.sender_id),
      senderAccountNumber: Number(m.account_number),
      senderName: String(m.display_name),
      body: String(m.body),
      createdAt: String(m.created_at),
    })),
  });
});

app.get('/api/admin/reports', requireAdminAuth, readLimiter, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT r.*,
              rep.account_number as reporter_num, rep.display_name as reporter_name,
              tgt.account_number as target_num, tgt.display_name as target_name,
              u_tgt.is_suspended as target_suspended
       FROM abuse_reports r
       JOIN profiles rep ON rep.owner_id = r.reporter_id
       JOIN profiles tgt ON tgt.owner_id = r.target_user_id
       JOIN users u_tgt ON u_tgt.id = r.target_user_id
       ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.id DESC
       LIMIT 60`
    )
    .all() as Record<string, unknown>[];

  res.json({
    reports: rows.map((r) => ({
      id: Number(r.id),
      conversationId: r.conversation_id ? Number(r.conversation_id) : null,
      reason: String(r.reason),
      details: String(r.details || ''),
      status: String(r.status),
      createdAt: String(r.created_at),
      reporter: { accountNumber: Number(r.reporter_num), displayName: String(r.reporter_name) },
      target: {
        userId: Number(r.target_user_id),
        accountNumber: Number(r.target_num),
        displayName: String(r.target_name),
        isSuspended: Boolean(r.target_suspended),
      },
    })),
  });
});

app.post('/api/admin/reports/:reportId/resolve', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const reportId = Number(req.params.reportId);
  const status = req.body?.status === 'reviewed' || req.body?.status === 'dismissed' ? req.body.status : null;
  const suspendTarget = Boolean(req.body?.suspendTarget);

  if (!status) {
    res.status(400).json({ error: 'وضعیت گزارش نامعتبر است.' });
    return;
  }

  const report = db.prepare('SELECT id, target_user_id FROM abuse_reports WHERE id = ?').get(reportId) as
    | { id: number; target_user_id: number }
    | undefined;
  if (!report) {
    res.status(404).json({ error: 'گزارش یافت نشد.' });
    return;
  }

  db.prepare('UPDATE abuse_reports SET status = ? WHERE id = ?').run(status, reportId);
  if (suspendTarget) {
    db.prepare('UPDATE users SET is_suspended = 1 WHERE id = ?').run(report.target_user_id);
  }

  logAdminAudit(
    req.session!.adminIdentifier!,
    suspendTarget ? 'RESOLVE_REPORT_AND_SUSPEND' : 'RESOLVE_REPORT',
    'report',
    reportId,
    `وضعیت: ${status}${suspendTarget ? ' + تعلیق کاربر' : ''}`,
    req
  );

  res.json({ message: 'گزارش با موفقیت رسیدگی شد.' });
});

app.post('/api/admin/users/:userId/suspend', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const userId = Number(req.params.userId);
  const suspended = Boolean(req.body?.suspended);
  const reason = String(req.body?.reason || 'اقدام مدیریتی').trim().slice(0, 200);

  const result = db.prepare('UPDATE users SET is_suspended = ? WHERE id = ?').run(suspended ? 1 : 0, userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'کاربر یافت نشد.' });
    return;
  }

  logAdminAudit(
    req.session!.adminIdentifier!,
    suspended ? 'SUSPEND_USER' : 'UNSUSPEND_USER',
    'user',
    userId,
    reason,
    req
  );

  res.json({ message: suspended ? 'حساب کاربری مسدود شد.' : 'مسدودیت حساب کاربری رفع شد.' });
});

app.post('/api/admin/users/:userId/stars', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const userId = Number(req.params.userId);
  const delta = Number(req.body?.delta);
  const reason = String(req.body?.reason || '').trim().slice(0, 200);

  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000) {
    res.status(400).json({ error: 'Star adjustment must be a non-zero integer between -100000 and 100000.' });
    return;
  }
  if (reason.length < 3) {
    res.status(400).json({ error: 'Please provide an audit reason (min 3 characters).' });
    return;
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const userRow = db
      .prepare(`SELECT id, star_balance, account_tier FROM users WHERE id = ?`)
      .get(userId) as { id: number; star_balance: number; account_tier: string } | undefined;

    if (!userRow) {
      db.exec('ROLLBACK');
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const nextBalance = Number(userRow.star_balance) + delta;
    if (nextBalance < 0) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: `Cannot reduce balance below 0 (current: ${userRow.star_balance} ★).` });
      return;
    }

    const nextTier = delta > 0 ? 'active' : userRow.account_tier;
    db.prepare(`UPDATE users SET star_balance = ?, account_tier = ? WHERE id = ?`).run(nextBalance, nextTier, userId);

    db.prepare(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'admin_grant', 0, ?, ?)`
    ).run(userId, delta, nextBalance, `Admin adjustment (${delta >= 0 ? '+' : ''}${delta} ★): ${reason}`, now);

    db.exec('COMMIT');

    logAdminAudit(
      req.session!.adminIdentifier!,
      'ADJUST_USER_STARS',
      'user',
      userId,
      `${delta >= 0 ? '+' : ''}${delta} ★ — ${reason}`,
      req
    );

    res.json({
      message: `Updated user #${userId} Stars balance to ${nextBalance} ★.`,
      starBalance: nextBalance,
    });
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('Admin star adjust error:', err);
    res.status(500).json({ error: 'Failed to adjust user Stars.' });
  }
});

app.delete('/api/admin/users/:userId', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const userId = Number(req.params.userId);
  const reason = String(req.body?.reason || req.query?.reason || '').trim().slice(0, 240);

  if (reason.length < 3) {
    res.status(400).json({ error: 'Deletion requires an audit reason (min 3 characters).' });
    return;
  }

  const target = db
    .prepare(
      `SELECT u.id, p.account_number, p.display_name
       FROM users u
       LEFT JOIN profiles p ON p.owner_id = u.id
       WHERE u.id = ?`
    )
    .get(userId) as { id: number; account_number?: number; display_name?: string } | undefined;

  if (!target) {
    res.status(404).json({ error: 'User account not found.' });
    return;
  }

  db.prepare(`DELETE FROM users WHERE id = ?`).run(userId);

  logAdminAudit(
    req.session!.adminIdentifier!,
    'DELETE_FRAUD_USER',
    'user',
    userId,
    `Deleted #${target.account_number || userId} (${target.display_name || 'user'}) — ${reason}`,
    req
  );

  res.json({
    message: `Account #${target.account_number || userId} and all associated chats/data permanently deleted.`,
  });
});

app.delete('/api/admin/conversations/:conversationId', requireAdminAuth, writeLimiter, (req: AuthedRequest, res) => {
  const conversationId = Number(req.params.conversationId);
  const reason = String(req.body?.reason || req.query?.reason || '').trim().slice(0, 240);

  if (reason.length < 3) {
    res.status(400).json({ error: 'Deletion requires an audit reason (min 3 characters).' });
    return;
  }

  const conv = db.prepare(`SELECT id FROM conversations WHERE id = ?`).get(conversationId);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }

  db.prepare(`DELETE FROM conversations WHERE id = ?`).run(conversationId);

  logAdminAudit(
    req.session!.adminIdentifier!,
    'DELETE_CONVERSATION',
    'conversation',
    conversationId,
    reason,
    req
  );

  res.json({ message: `Conversation #${conversationId} and all messages deleted.` });
});

app.delete(
  '/api/admin/conversations/:conversationId/messages/:messageId',
  requireAdminAuth,
  writeLimiter,
  (req: AuthedRequest, res) => {
    const conversationId = Number(req.params.conversationId);
    const messageId = Number(req.params.messageId);
    const reason = String(req.body?.reason || req.query?.reason || '').trim().slice(0, 240);

    if (reason.length < 3) {
      res.status(400).json({ error: 'Deleting a message requires an audit reason (min 3 characters).' });
      return;
    }

    const msg = db
      .prepare(`SELECT id, sender_id FROM conversation_messages WHERE id = ? AND conversation_id = ?`)
      .get(messageId, conversationId) as { id: number; sender_id: number } | undefined;

    if (!msg) {
      res.status(404).json({ error: 'Message not found in this conversation.' });
      return;
    }

    db.prepare(`DELETE FROM conversation_messages WHERE id = ?`).run(messageId);

    logAdminAudit(
      req.session!.adminIdentifier!,
      'DELETE_CHAT_MESSAGE',
      'conversation_message',
      `${conversationId}:${messageId}`,
      `Sender #${msg.sender_id} — ${reason}`,
      req
    );

    res.json({ message: `Message #${messageId} permanently deleted.` });
  }
);

app.get('/api/admin/audit-logs', requireAdminAuth, readLimiter, (_req, res) => {
  const rows = db
    .prepare('SELECT * FROM admin_audit_logs ORDER BY id DESC LIMIT 100')
    .all() as Record<string, unknown>[];

  res.json({
    logs: rows.map((l) => ({
      id: Number(l.id),
      adminIdentifier: String(l.admin_identifier),
      action: String(l.action),
      targetType: String(l.target_type),
      targetId: String(l.target_id),
      reason: String(l.reason),
      ipAddress: String(l.ip_address),
      createdAt: String(l.created_at),
    })),
  });
});

// -------------------------
// SERVER BOOTSTRAP (VITE IN DEV, STATIC IN PROD)
// -------------------------

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = isProd ? Number(process.env.PORT) || 3000 : 3000;

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
