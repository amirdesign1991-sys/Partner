import { AGE_BRACKETS, REFERRAL_BONUS_STARS, VALID_AGE_BRACKET_IDS, getAgeBracketForAge } from './constants.ts';
import { findCountryAliases } from '../src/countries.ts';
import {
  createBotChallenge,
  generateTotpCode,
  generateTotpSecret,
  getAdminAllowlist,
  hashPassword,
  hashSensitivePhone,
  hashSensitiveValue,
  randomHex,
  signSessionToken,
  signWelcomeLockCookie,
  timingSafeEqualStr,
  validateRealPhotoUpload,
  verifyBotChallenge,
  verifyPassword,
  verifySessionToken,
  verifyTotpCode,
  verifyWelcomeLockCookie,
  type SessionPayload,
} from './crypto-web.ts';
import type { AsyncDb } from './db-adapter.ts';
import { getLivePricingConfig } from './schema.ts';

export interface AppRuntimeEnv {
  ADMIN_PASSCODE?: string;
  ADMIN_ALLOWLIST_IDS?: string;
  SESSION_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  ADMIN_TELEGRAM_CHAT_ID?: string;
}

export interface ApiContext {
  db: AsyncDb;
  env: AppRuntimeEnv;
  sessionSecret: string;
  clientIp: string;
}

interface AuthedUser {
  id: number;
  email: string;
  account_tier: 'free' | 'active';
  star_balance: number;
  is_suspended: number;
}

// Lazy isolate-safe rate limiter (zero top-level setInterval timers)
const rateBuckets = new Map<string, number[]>();

function checkRateLimit(
  label: string,
  clientIp: string,
  windowMs: number,
  maxRequests: number
): Response | null {
  const now = Date.now();
  const cutoff = now - windowMs;
  if (rateBuckets.size > 1000) {
    for (const [k, stamps] of rateBuckets.entries()) {
      const fresh = stamps.filter((t) => t > cutoff);
      if (fresh.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, fresh);
    }
  }

  const key = `${label}:${clientIp}`;
  const list = (rateBuckets.get(key) || []).filter((t) => t > cutoff);
  if (list.length >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((list[0] + windowMs - now) / 1000));
    return jsonResponse(
      { error: 'تعداد درخواست‌ها بیش از حد مجاز است. لطفاً چند لحظه دیگر تلاش کنید.' },
      429,
      { 'Retry-After': String(retryAfterSec) }
    );
  }
  list.push(now);
  rateBuckets.set(key, list);
  return null;
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const text = await request.text();
    if (!text) return {};
    if (text.length > 4_500_000) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7).trim();
}

function getCookieValue(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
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

async function resolveOptionalUser(request: Request, ctx: ApiContext): Promise<AuthedUser | null> {
  const token = parseBearerToken(request);
  if (!token) return null;
  const payload = await verifySessionToken(ctx.sessionSecret, token);
  if (!payload || payload.role !== 'user') return null;
  const user = await ctx.db.get<AuthedUser>(
    'SELECT id, email, account_tier, star_balance, is_suspended FROM users WHERE id = ?',
    Number(payload.sub)
  );
  if (!user || user.is_suspended) return null;
  return user;
}

async function requireUserAuth(
  request: Request,
  ctx: ApiContext
): Promise<{ user: AuthedUser; payload: SessionPayload } | { error: Response }> {
  const token = parseBearerToken(request);
  if (!token) {
    return { error: jsonResponse({ error: 'Please sign in first.' }, 401) };
  }
  const payload = await verifySessionToken(ctx.sessionSecret, token);
  if (!payload || payload.role !== 'user') {
    return { error: jsonResponse({ error: 'Invalid or expired session.' }, 401) };
  }
  const user = await ctx.db.get<AuthedUser>(
    'SELECT id, email, account_tier, star_balance, is_suspended FROM users WHERE id = ?',
    Number(payload.sub)
  );
  if (!user) {
    return { error: jsonResponse({ error: 'Account not found.' }, 401) };
  }
  if (user.is_suspended) {
    return { error: jsonResponse({ error: 'This account has been suspended.' }, 403) };
  }
  return { user, payload };
}

async function requireAdminAuth(
  request: Request,
  ctx: ApiContext
): Promise<{ session: SessionPayload } | { error: Response }> {
  const token = parseBearerToken(request);
  if (!token) {
    return { error: jsonResponse({ error: 'دسترسی نیازمند ورود مدیریتی و احراز هویت چندمرحله‌ای است.' }, 401) };
  }
  const payload = await verifySessionToken(ctx.sessionSecret, token);
  if (!payload || payload.role !== 'admin' || !payload.mfaVerified || !payload.adminIdentifier) {
    return { error: jsonResponse({ error: 'احراز هویت چندمرحله‌ای مدیر تکمیل نشده است.' }, 403) };
  }
  const allowlist = getAdminAllowlist(ctx.env.ADMIN_ALLOWLIST_IDS);
  if (!allowlist.has(payload.adminIdentifier.toLowerCase())) {
    return { error: jsonResponse({ error: 'شناسه مدیریتی در فهرست شناسه‌های مجاز سرور قرار ندارد.' }, 403) };
  }
  return { session: payload };
}

async function logAdminAudit(
  ctx: ApiContext,
  adminIdentifier: string,
  action: string,
  targetType: string,
  targetId: string | number,
  reason: string
) {
  await ctx.db.run(
    `INSERT INTO admin_audit_logs (admin_identifier, action, target_type, target_id, reason, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    adminIdentifier,
    action,
    targetType,
    String(targetId),
    reason,
    ctx.clientIp.slice(0, 64),
    new Date().toISOString()
  );
}

async function resolveTelegramAlertsConfig(ctx: ApiContext): Promise<{
  botToken: string;
  adminChatId: string;
  botUsername: string;
  tokenSource: 'env' | 'db' | 'none';
  chatIdSource: 'env' | 'db' | 'none';
}> {
  const envToken = (ctx.env.TELEGRAM_BOT_TOKEN || '').trim();
  const envChatId = (ctx.env.ADMIN_TELEGRAM_CHAT_ID || '').trim();

  const rows = await ctx.db.all<{ key: string; value_text: string }>(
    `SELECT key, value_text FROM platform_runtime_config WHERE key IN ('telegram_bot_token', 'admin_telegram_chat_id', 'telegram_bot_username')`
  );
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.key, String(r.value_text || '').trim());

  const dbToken = map.get('telegram_bot_token') || '';
  const dbChatId = map.get('admin_telegram_chat_id') || '';
  const botUsername = (map.get('telegram_bot_username') || '').replace(/^@+/, '');

  const botToken = envToken || dbToken;
  const adminChatId = envChatId || dbChatId;

  return {
    botToken,
    adminChatId,
    botUsername,
    tokenSource: envToken ? 'env' : dbToken ? 'db' : 'none',
    chatIdSource: envChatId ? 'env' : dbChatId ? 'db' : 'none',
  };
}

async function notifyAdminTelegram(
  ctx: ApiContext,
  text: string
): Promise<{ sent: boolean; error?: string }> {
  try {
    const cfg = await resolveTelegramAlertsConfig(ctx);
    if (!cfg.botToken || !cfg.adminChatId) {
      return { sent: false, error: 'Telegram bot token or admin chat ID is not configured.' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const res = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: cfg.adminChatId,
          text: text.slice(0, 3800),
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { description?: string };
        return {
          sent: false,
          error: errBody.description || `Telegram API HTTP ${res.status}`,
        };
      }
      return { sent: true };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'Telegram request failed',
    };
  }
}

async function serializePublicProfile(db: AsyncDb, row: Record<string, unknown>, viewerId?: number) {
  let seekingBrackets: string[] = [];
  try {
    seekingBrackets = JSON.parse(String(row.seeking_age_brackets || '[]')) as string[];
  } catch {
    seekingBrackets = [];
  }
  const profileId = Number(row.id);
  const likeCountRow = await db.get<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM profile_likes WHERE profile_id = ?',
    profileId
  );
  const likedByMe = viewerId
    ? Boolean(await db.get('SELECT 1 FROM profile_likes WHERE user_id = ? AND profile_id = ?', viewerId, profileId))
    : false;
  const savedByMe = viewerId
    ? Boolean(await db.get('SELECT 1 FROM profile_saves WHERE user_id = ? AND profile_id = ?', viewerId, profileId))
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
    likeCount: Number(likeCountRow?.cnt ?? 0),
    likedByMe,
    savedByMe,
  };
}

async function serializeDirectoryCard(db: AsyncDb, row: Record<string, unknown>, viewerId?: number) {
  const full = await serializePublicProfile(db, row, viewerId);
  return {
    ...full,
    approxLocation: '',
    seekingAgeBrackets: [] as string[],
    bio: '',
    isPreviewCard: true,
  };
}

async function areBlocked(db: AsyncDb, userA: number, userB: number): Promise<boolean> {
  const row = await db.get(
    `SELECT 1 FROM user_blocks
     WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
     LIMIT 1`,
    userA,
    userB,
    userB,
    userA
  );
  return Boolean(row);
}

export async function handleApiRequest(request: Request, ctx: ApiContext): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const method = request.method.toUpperCase();
  const db = ctx.db;

  const authRate = () => checkRateLimit('auth', ctx.clientIp, 5 * 60_000, 25);
  const writeRate = () => checkRateLimit('write', ctx.clientIp, 60_000, 30);
  const readRate = () => checkRateLimit('read', ctx.clientIp, 60_000, 80);

  // Health & Metadata
  if (method === 'GET' && pathname === '/api/health') {
    return jsonResponse({ ok: true, dialect: db.dialect });
  }

  if (method === 'GET' && pathname === '/api/meta') {
    return jsonResponse({ ageBrackets: AGE_BRACKETS });
  }

  if (method === 'GET' && pathname === '/api/auth/challenge') {
    const limited = readRate();
    if (limited) return limited;
    return jsonResponse(await createBotChallenge(ctx.sessionSecret));
  }

  // -------------------------
  // USER AUTH & ONBOARDING
  // -------------------------
  if (method === 'POST' && pathname === '/api/auth/register') {
    const limited = authRate();
    if (limited) return limited;

    const body = await readJsonBody(request);
    if (!(await verifyBotChallenge(ctx.sessionSecret, String(body.challengeToken || ''), String(body.challengeAnswer ?? '')))) {
      return jsonResponse({ error: 'تایید ضدربات نادرست یا منقضی شده است.' }, 400);
    }

    const cleanEmail = String(body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse({ error: 'ایمیل معتبر وارد کنید.' }, 400);
    }

    const cleanPassword = String(body.password || '');
    if (cleanPassword.length < 8) {
      return jsonResponse({ error: 'رمز عبور باید حداقل ۸ کاراکتر باشد.' }, 400);
    }

    const cleanPhone = String(body.phone || '').trim();
    const phoneDigits = cleanPhone.replace(/\D/g, '');
    if (phoneDigits.length < 8 || phoneDigits.length > 18) {
      return jsonResponse(
        { error: 'A valid phone number (8–18 digits) is required to prevent duplicate bonus abuse; it is never displayed.' },
        400
      );
    }

    const cleanName = String(body.displayName || '').trim();
    if (cleanName.length < 2 || cleanName.length > 60) {
      return jsonResponse({ error: 'نام نمایشی باید بین ۲ تا ۶۰ کاراکتر باشد.' }, 400);
    }

    const gender = body.gender;
    if (gender !== 'female' && gender !== 'male') {
      return jsonResponse({ error: 'جنسیت باید مشخص شود.' }, 400);
    }

    const numericAge = Number(body.age);
    if (!Number.isInteger(numericAge) || numericAge < 18 || numericAge > 110) {
      return jsonResponse({ error: 'سن باید عدد صحیح بین ۱۸ تا ۱۱۰ سال باشد.' }, 400);
    }

    const cleanCountry = String(body.country || '').trim();
    const cleanCity = String(body.city || '').trim();
    const cleanApprox = String(body.approxLocation || '').trim();
    if (cleanCountry.length < 2 || cleanCity.length < 2 || cleanApprox.length < 2) {
      return jsonResponse({ error: 'کشور، شهر و لوکیشن حدودی الزامی است.' }, 400);
    }

    const seekingGender = body.seekingGender;
    if (seekingGender !== 'female' && seekingGender !== 'male') {
      return jsonResponse({ error: 'لطفاً مشخص کنید به دنبال آشنایی با چه جنسیتی هستید.' }, 400);
    }

    const seekingAgeBrackets = body.seekingAgeBrackets;
    if (!Array.isArray(seekingAgeBrackets) || seekingAgeBrackets.length === 0) {
      return jsonResponse({ error: 'حداقل یک محدوده سنی مورد نظر خود را انتخاب کنید.' }, 400);
    }
    const sanitizedBrackets = Array.from(
      new Set(seekingAgeBrackets.map((b) => String(b)).filter((b) => VALID_AGE_BRACKET_IDS.has(b)))
    );
    if (sanitizedBrackets.length === 0) {
      return jsonResponse({ error: 'محدوده‌های سنی انتخاب‌شده معتبر نیستند.' }, 400);
    }

    const photoCheck = validateRealPhotoUpload(String(body.photoData || ''));
    if (!photoCheck.ok) {
      return jsonResponse({ error: photoCheck.error }, 400);
    }

    const existing = await db.get('SELECT id FROM users WHERE email = ?', cleanEmail);
    if (existing) {
      return jsonResponse({ error: 'این ایمیل قبلاً ثبت شده است.' }, 409);
    }

    const phoneHash = await hashSensitivePhone(ctx.sessionSecret, cleanPhone);
    const existingPhoneUser = await db.get('SELECT id FROM users WHERE phone_hash = ?', phoneHash);
    if (existingPhoneUser) {
      return jsonResponse({ error: 'This phone number is already registered on another active account.' }, 409);
    }

    const emailHash = await hashSensitiveValue(ctx.sessionSecret, 'email', cleanEmail);
    const ipHash = await hashSensitiveValue(ctx.sessionSecret, 'ip', ctx.clientIp);
    const rawDeviceSignal =
      String(body.deviceFingerprint || '').trim() ||
      `${request.headers.get('user-agent') || ''}|${request.headers.get('accept-language') || ''}`;
    const deviceHash = rawDeviceSignal
      ? await hashSensitiveValue(ctx.sessionSecret, 'device', rawDeviceSignal.slice(0, 400))
      : null;
    const cookieClaimId = await verifyWelcomeLockCookie(
      ctx.sessionSecret,
      getCookieValue(request, 'partner_wb_lock') || ''
    );

    const priorClaim = await db.get(
      `SELECT id FROM welcome_bonus_claims
       WHERE phone_hash = ?
          OR email_hash = ?
          OR (device_hash IS NOT NULL AND device_hash = ?)
          OR (claim_id IS NOT NULL AND claim_id = ?)
       LIMIT 1`,
      phoneHash,
      emailHash,
      deviceHash,
      cookieClaimId
    );
    const ipClaimCountRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM welcome_bonus_claims WHERE ip_hash = ?`,
      ipHash
    );

    const pricing = await getLivePricingConfig(db, false);
    const welcomeBonusGranted = !priorClaim && Number(ipClaimCountRow?.cnt ?? 0) < 2;
    const startingStars = welcomeBonusGranted ? pricing.welcomeBonus : 0;

    const now = new Date().toISOString();
    const ageBracket = getAgeBracketForAge(numericAge);
    const passwordHash = await hashPassword(cleanPassword);

    let createdUserId = 0;
    let extraHeaders: Record<string, string> | undefined;
    try {
      const userRes = await db.run(
        `INSERT INTO users (email, phone_hash, password_hash, account_tier, star_balance, is_demo, created_at)
         VALUES (?, ?, ?, 'free', ?, 0, ?)`,
        cleanEmail,
        phoneHash,
        passwordHash,
        startingStars,
        now
      );
      createdUserId = userRes.lastInsertRowid;

      if (welcomeBonusGranted) {
        const claimId = randomHex(16);
        await db.run(
          `INSERT INTO welcome_bonus_claims (claim_id, phone_hash, device_hash, ip_hash, email_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          claimId,
          phoneHash,
          deviceHash,
          ipHash,
          emailHash,
          now
        );
        await db.run(
          `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
           VALUES (?, ?, ?, 'welcome_bonus', 0, ?, ?)`,
          createdUserId,
          pricing.welcomeBonus,
          pricing.welcomeBonus,
          `Welcome bonus: ${pricing.welcomeBonus} Stars`,
          now
        );
        const signedCookie = await signWelcomeLockCookie(ctx.sessionSecret, claimId);
        const secureSuffix = url.protocol === 'https:' ? '; Secure' : '';
        extraHeaders = {
          'Set-Cookie': `partner_wb_lock=${encodeURIComponent(signedCookie)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secureSuffix}`,
        };
      }

      await db.run(
        `INSERT INTO profiles (
          owner_id, account_number, display_name, gender, age, age_bracket,
          country, city, approx_location, seeking_gender, seeking_age_brackets,
          photo_data, photo_review_note, status, bio, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        createdUserId,
        createdUserId,
        cleanName,
        gender,
        numericAge,
        ageBracket,
        cleanCountry,
        cleanCity,
        cleanApprox,
        seekingGender,
        JSON.stringify(sanitizedBrackets),
        String(body.photoData),
        'Real photo received and queued for admin review.',
        String(body.bio || '').trim().slice(0, 400),
        now,
        now
      );

      // Process optional referral invite code (anti-abuse: only pays out when welcomeBonusGranted is true)
      const rawReferralCode = String(body.referralCode || '')
        .trim()
        .replace(/^ref_/i, '')
        .replace(/^#/, '');
      const referrerCandidateId = /^\d{1,12}$/.test(rawReferralCode) ? Number(rawReferralCode) : 0;
      let referralApplied = false;
      if (referrerCandidateId > 0 && referrerCandidateId !== createdUserId) {
        const referrerRow = await db.get<{ id: number; is_suspended: number }>(
          `SELECT id, is_suspended FROM users WHERE id = ?`,
          referrerCandidateId
        );
        if (referrerRow && !referrerRow.is_suspended) {
          if (welcomeBonusGranted && pricing.referralBonus > 0) {
            await db.run(
              `UPDATE users SET star_balance = star_balance + ? WHERE id = ?`,
              pricing.referralBonus,
              referrerRow.id
            );
            const refBalRow = await db.get<{ star_balance: number }>(
              `SELECT star_balance FROM users WHERE id = ?`,
              referrerRow.id
            );
            const refNextBal = Number(refBalRow?.star_balance ?? 0);
            await db.run(
              `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
               VALUES (?, ?, ?, 'welcome_bonus', 0, ?, ?)`,
              referrerRow.id,
              pricing.referralBonus,
              refNextBal,
              `Referral bonus: invited #${createdUserId} (+${pricing.referralBonus} ★)`,
              now
            );
            await db.run(
              `INSERT INTO referrals (referrer_user_id, referred_user_id, stars_awarded, reward_status, created_at)
               VALUES (?, ?, ?, 'awarded', ?)`,
              referrerRow.id,
              createdUserId,
              pricing.referralBonus,
              now
            );
            referralApplied = true;
          } else {
            await db.run(
              `INSERT INTO referrals (referrer_user_id, referred_user_id, stars_awarded, reward_status, created_at)
               VALUES (?, ?, 0, ?, ?)`,
              referrerRow.id,
              createdUserId,
              welcomeBonusGranted ? 'disabled' : 'skipped_abuse',
              now
            );
          }
        }
      }

      const token = await signSessionToken(ctx.sessionSecret, { sub: createdUserId, role: 'user' });
      const profileRow = (await db.get<Record<string, unknown>>(
        'SELECT * FROM profiles WHERE owner_id = ?',
        createdUserId
      ))!;

      return jsonResponse(
        {
          token,
          welcomeBonusGranted,
          referralApplied,
          user: {
            id: createdUserId,
            accountNumber: createdUserId,
            accountTier: 'free',
            starBalance: startingStars,
          },
          profile: await serializePublicProfile(db, profileRow, createdUserId),
        },
        201,
        extraHeaders
      );
    } catch (err) {
      if (createdUserId) {
        await db.run('DELETE FROM users WHERE id = ?', createdUserId).catch(() => {});
      }
      console.error('Register error:', err);
      return jsonResponse({ error: 'Registration failed.' }, 500);
    }
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const limited = authRate();
    if (limited) return limited;

    const body = await readJsonBody(request);
    if (!(await verifyBotChallenge(ctx.sessionSecret, String(body.challengeToken || ''), String(body.challengeAnswer ?? '')))) {
      return jsonResponse({ error: 'تایید ضدربات نادرست یا منقضی شده است.' }, 400);
    }

    const cleanEmail = String(body.email || '').trim().toLowerCase();
    const user = await db.get<{
      id: number;
      email: string;
      password_hash: string;
      account_tier: string;
      star_balance: number;
      is_suspended: number;
    }>('SELECT id, email, password_hash, account_tier, star_balance, is_suspended FROM users WHERE email = ?', cleanEmail);

    if (!user || !(await verifyPassword(String(body.password || ''), user.password_hash))) {
      return jsonResponse({ error: 'Invalid email or password.' }, 401);
    }
    if (user.is_suspended) {
      return jsonResponse({ error: 'This account is suspended.' }, 403);
    }

    const token = await signSessionToken(ctx.sessionSecret, { sub: user.id, role: 'user' });
    const profileRow = await db.get<Record<string, unknown>>('SELECT * FROM profiles WHERE owner_id = ?', user.id);

    return jsonResponse({
      token,
      user: {
        id: user.id,
        accountNumber: user.id,
        accountTier: user.account_tier,
        starBalance: user.star_balance,
      },
      profile: profileRow ? await serializePublicProfile(db, profileRow, user.id) : null,
    });
  }

  if (method === 'POST' && pathname === '/api/auth/demo-switch') {
    const limited = authRate();
    if (limited) return limited;

    const body = await readJsonBody(request);
    const accountNumber = Number(body.accountNumber);
    const user = await db.get<{
      id: number;
      account_tier: string;
      star_balance: number;
      is_demo: number;
      is_suspended: number;
    }>('SELECT id, account_tier, star_balance, is_demo, is_suspended FROM users WHERE id = ?', accountNumber);

    if (!user || !user.is_demo) {
      return jsonResponse({ error: 'Quick switching is only allowed for preview demo accounts.' }, 403);
    }
    if (user.is_suspended) {
      return jsonResponse({ error: 'This preview account is suspended.' }, 403);
    }

    const token = await signSessionToken(ctx.sessionSecret, { sub: user.id, role: 'user' });
    const profileRow = (await db.get<Record<string, unknown>>('SELECT * FROM profiles WHERE owner_id = ?', user.id))!;

    return jsonResponse({
      token,
      user: {
        id: user.id,
        accountNumber: user.id,
        accountTier: user.account_tier,
        starBalance: user.star_balance,
      },
      profile: await serializePublicProfile(db, profileRow, user.id),
    });
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const profileRow = await db.get<Record<string, unknown>>('SELECT * FROM profiles WHERE owner_id = ?', user.id);

    return jsonResponse({
      user: {
        id: user.id,
        accountNumber: user.id,
        accountTier: user.account_tier,
        starBalance: user.star_balance,
      },
      profile: profileRow ? await serializePublicProfile(db, profileRow, user.id) : null,
    });
  }

  if (method === 'DELETE' && pathname === '/api/users/me') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const row = await db.get<{ id: number; password_hash: string; is_demo: number }>(
      'SELECT id, password_hash, is_demo FROM users WHERE id = ?',
      user.id
    );
    if (!row) return jsonResponse({ error: 'Account not found.' }, 404);
    if (row.is_demo) return jsonResponse({ error: 'Preview demo accounts cannot be deleted.' }, 403);

    const body = await readJsonBody(request);
    if (!(await verifyPassword(String(body.password || ''), row.password_hash))) {
      return jsonResponse({ error: 'Incorrect password.' }, 401);
    }

    await db.run('DELETE FROM users WHERE id = ?', user.id);
    return jsonResponse({
      message: 'Account deleted. Note: free welcome bonus eligibility remains permanently used for this phone/device.',
    });
  }

  // -------------------------
  // STARS WALLET, PACKAGES & RECEIPTS
  // -------------------------
  if (method === 'GET' && pathname === '/api/stars/packages') {
    const limited = readRate();
    if (limited) return limited;
    return jsonResponse(await getLivePricingConfig(db, false));
  }

  if (method === 'GET' && pathname === '/api/stars/wallet') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const txs = await db.all<Record<string, unknown>>(
      `SELECT id, delta, balance_after, tx_type, usd_amount_cents, description, created_at
       FROM star_transactions
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 30`,
      user.id
    );

    return jsonResponse({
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
  }

  if (method === 'GET' && pathname === '/api/referrals/me') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const pricing = await getLivePricingConfig(db, false);
    const stats = await db.get<{ total_invited: number; awarded_count: number; total_stars_earned: number }>(
      `SELECT COUNT(*) as total_invited,
              SUM(CASE WHEN reward_status = 'awarded' THEN 1 ELSE 0 END) as awarded_count,
              COALESCE(SUM(stars_awarded), 0) as total_stars_earned
       FROM referrals
       WHERE referrer_user_id = ?`,
      user.id
    );
    const recentRows = await db.all<Record<string, unknown>>(
      `SELECT r.id, r.referred_user_id, r.stars_awarded, r.reward_status, r.created_at,
              COALESCE(p.account_number, r.referred_user_id) as account_number,
              COALESCE(p.display_name, 'User') as display_name
       FROM referrals r
       LEFT JOIN profiles p ON p.owner_id = r.referred_user_id
       WHERE r.referrer_user_id = ?
       ORDER BY r.id DESC
       LIMIT 20`,
      user.id
    );

    return jsonResponse({
      referralCode: `ref_${user.id}`,
      totalInvited: Number(stats?.total_invited ?? 0),
      awardedCount: Number(stats?.awarded_count ?? 0),
      totalStarsEarned: Number(stats?.total_stars_earned ?? 0),
      referralBonus: pricing.referralBonus,
      botUsername: pricing.botUsername,
      recentReferrals: recentRows.map((r) => ({
        id: Number(r.id),
        accountNumber: Number(r.account_number),
        displayName: String(r.display_name || `User #${r.referred_user_id}`),
        starsAwarded: Number(r.stars_awarded),
        rewardStatus: String(r.reward_status) as 'awarded' | 'skipped_abuse' | 'disabled',
        createdAt: String(r.created_at),
      })),
    });
  }

  if (method === 'GET' && pathname === '/api/stars/receipts/mine') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT id, user_id, package_id, stars_requested, usd_cents, receipt_photo, reference_note,
              status, admin_note, created_at, reviewed_at
       FROM payment_receipts
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 30`,
      user.id
    );

    return jsonResponse({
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
  }

  if (method === 'POST' && pathname === '/api/stars/receipts') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const body = await readJsonBody(request);
    const packageId = String(body.packageId || '').trim();
    const receiptPhoto = String(body.receiptPhoto || '');
    const referenceNote = String(body.referenceNote || '').trim().slice(0, 240);

    const pkg = await db.get<{ id: string; stars: number; usd_cents: number }>(
      `SELECT id, stars, usd_cents FROM star_packages_config WHERE id = ? AND is_active = 1`,
      packageId
    );
    if (!pkg) {
      return jsonResponse({ error: 'Selected Stars package is invalid or inactive.' }, 400);
    }

    const photoCheck = validateRealPhotoUpload(receiptPhoto);
    if (!photoCheck.ok) {
      return jsonResponse({ error: photoCheck.error }, 400);
    }

    const now = new Date().toISOString();
    const result = await db.run(
      `INSERT INTO payment_receipts (user_id, package_id, stars_requested, usd_cents, receipt_photo, reference_note, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
      user.id,
      pkg.id,
      pkg.stars,
      pkg.usd_cents,
      receiptPhoto,
      referenceNote,
      now
    );

    const usdStr = (Number(pkg.usd_cents) / 100).toFixed(2);
    const senderProfile = await db.get<{ display_name?: string; account_number?: number }>(
      `SELECT display_name, account_number FROM profiles WHERE owner_id = ?`,
      user.id
    );
    const senderLabel = senderProfile?.display_name
      ? `${senderProfile.display_name} (#${senderProfile.account_number || user.id})`
      : `User #${user.id}`;
    await notifyAdminTelegram(
      ctx,
      [
        `💳 فیش واریزی جدید دریافت شد (#${result.lastInsertRowid})`,
        `کاربر: ${senderLabel}`,
        `بسته: ${pkg.stars} ★ · $${usdStr}`,
        `توضیح کاربر: ${referenceNote || '—'}`,
        '',
        'برای مشاهده تصویر فیش و تایید وارد مینی‌اپ -> پنل مدیر -> فیش‌های واریزی شوید.',
      ].join('\n')
    );

    return jsonResponse(
      {
        message: `Payment receipt submitted for ${pkg.stars} ★ ($${usdStr}). Stars will be credited once verified by admin.`,
        receipt: {
          id: result.lastInsertRowid,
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
      },
      201
    );
  }

  if (method === 'POST' && pathname === '/api/stars/purchase') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    return jsonResponse(
      { error: 'Direct self-credit is disabled. Please upload your payment receipt for admin verification.' },
      403
    );
  }

  // -------------------------
  // PROFILES DISCOVERY
  // -------------------------
  if (method === 'GET' && pathname === '/api/profiles') {
    const limited = readRate();
    if (limited) return limited;
    const currentUser = await resolveOptionalUser(request, ctx);
    const limit = Math.min(30, Math.max(1, Number(url.searchParams.get('limit')) || 24));
    const conditions = [`p.status = 'approved'`, `u.is_suspended = 0`];
    const params: unknown[] = [];

    if (currentUser) {
      conditions.push(`p.owner_id != ?`);
      params.push(currentUser.id);
      conditions.push(`
        NOT EXISTS (
          SELECT 1 FROM user_blocks b
          WHERE (b.blocker_id = ? AND b.blocked_id = p.owner_id)
             OR (b.blocker_id = p.owner_id AND b.blocked_id = ?)
        )
      `);
      params.push(currentUser.id, currentUser.id);
    }
    params.push(limit);

    const rows = await db.all<Record<string, unknown>>(
      `SELECT p.*
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.id ASC
       LIMIT ?`,
      ...params
    );

    const cards = await Promise.all(rows.map((r) => serializeDirectoryCard(db, r, currentUser?.id)));
    return jsonResponse({ profiles: cards });
  }

  if (method === 'POST' && pathname === '/api/profiles/search') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const body = await readJsonBody(request);
    const limit = Math.min(30, Math.max(1, Number(body.limit) || 24));
    const gender = body.gender === 'female' || body.gender === 'male' ? body.gender : null;
    const country = String(body.country || '').trim();
    const city = String(body.city || '').trim();
    const rawBrackets = Array.isArray(body.ageBrackets)
      ? body.ageBrackets.map((s) => String(s).trim()).filter((s) => VALID_AGE_BRACKET_IDS.has(s))
      : [];

    const conditions = [`p.status = 'approved'`, `u.is_suspended = 0`, `p.owner_id != ?`];
    const params: unknown[] = [user.id];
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
    if (country) {
      const aliases = findCountryAliases(country)
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean);
      if (aliases.length > 0) {
        const placeholders = aliases.map(() => '?').join(', ');
        conditions.push(`LOWER(TRIM(p.country)) IN (${placeholders})`);
        params.push(...aliases);
      }
    }
    if (city) {
      conditions.push(`(p.country LIKE ? OR p.city LIKE ? OR p.approx_location LIKE ?)`);
      params.push(`%${city}%`, `%${city}%`, `%${city}%`);
    }
    if (rawBrackets.length > 0) {
      const placeholders = rawBrackets.map(() => '?').join(', ');
      conditions.push(`p.age_bracket IN (${placeholders})`);
      params.push(...rawBrackets);
    }
    params.push(limit);

    const searchCost = (await getLivePricingConfig(db, false)).searchCost;
    const now = new Date().toISOString();

    const deduct = await db.run(
      `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
      searchCost,
      user.id,
      searchCost
    );
    if (deduct.changes === 0) {
      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const bal = Number(balRow?.star_balance ?? 0);
      return jsonResponse(
        {
          error: `Search requires ${searchCost} ★. Your balance is ${bal} ★.`,
          requiresStars: true,
          needed: searchCost,
          starBalance: bal,
        },
        402
      );
    }

    try {
      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const nextBal = Number(balRow?.star_balance ?? 0);
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'search', 0, ?, ?)`,
        user.id,
        -searchCost,
        nextBal,
        `Filtered profile search (-${searchCost} ★)`,
        now
      );

      const rows = await db.all<Record<string, unknown>>(
        `SELECT p.*
         FROM profiles p
         JOIN users u ON u.id = p.owner_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY p.id ASC
         LIMIT ?`,
        ...params
      );

      const cards = await Promise.all(rows.map((r) => serializeDirectoryCard(db, r, user.id)));
      return jsonResponse({
        profiles: cards,
        starBalance: nextBal,
        deducted: searchCost,
      });
    } catch (err) {
      await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, searchCost, user.id).catch(() => {});
      console.error('Search error:', err);
      return jsonResponse({ error: 'Search failed.' }, 500);
    }
  }

  if (method === 'GET' && pathname === '/api/profiles/saved') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT p.*
       FROM profile_saves ps
       JOIN profiles p ON p.id = ps.profile_id
       JOIN users u ON u.id = p.owner_id
       WHERE ps.user_id = ? AND p.status = 'approved' AND u.is_suspended = 0
       ORDER BY ps.created_at DESC
       LIMIT 30`,
      user.id
    );

    return jsonResponse({
      profiles: await Promise.all(rows.map((r) => serializePublicProfile(db, r, user.id))),
    });
  }

  const profileActionMatch = /^\/api\/profiles\/(\d+)\/(view|like|save|conversation-request)$/.exec(pathname);
  if (method === 'POST' && profileActionMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const profileId = Number(profileActionMatch[1]);
    const action = profileActionMatch[2];

    const profileRow = await db.get<Record<string, unknown> & { owner_id: number; account_number: number; status: string; is_suspended: number }>(
      `SELECT p.*, u.is_suspended
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       WHERE p.id = ?`,
      profileId
    );

    if (!profileRow || profileRow.status !== 'approved' || profileRow.is_suspended) {
      return jsonResponse({ error: 'Profile not found or unavailable.' }, 404);
    }

    if (action === 'view') {
      if (profileRow.owner_id === user.id) {
        return jsonResponse({
          profile: await serializePublicProfile(db, profileRow, user.id),
          starBalance: user.star_balance,
          deducted: 0,
        });
      }
      if (await areBlocked(db, user.id, profileRow.owner_id)) {
        return jsonResponse({ error: 'Cannot view this profile.' }, 403);
      }
      const viewCost = (await getLivePricingConfig(db, false)).profileViewCost;
      const now = new Date().toISOString();
      const deduct = await db.run(
        `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
        viewCost,
        user.id,
        viewCost
      );
      if (deduct.changes === 0) {
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const bal = Number(balRow?.star_balance ?? 0);
        return jsonResponse(
          {
            error: `Visiting a full profile requires ${viewCost} ★. Your balance is ${bal} ★.`,
            requiresStars: true,
            needed: viewCost,
            starBalance: bal,
          },
          402
        );
      }
      try {
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const nextBal = Number(balRow?.star_balance ?? 0);
        await db.run(`INSERT INTO profile_views (viewer_id, profile_id, created_at) VALUES (?, ?, ?)`, user.id, profileId, now);
        await db.run(
          `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
           VALUES (?, ?, ?, 'profile_view', 0, ?, ?)`,
          user.id,
          -viewCost,
          nextBal,
          `Profile visit #${profileRow.account_number} (-${viewCost} ★)`,
          now
        );
        return jsonResponse({
          profile: await serializePublicProfile(db, profileRow, user.id),
          starBalance: nextBal,
          deducted: viewCost,
        });
      } catch (err) {
        await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, viewCost, user.id).catch(() => {});
        console.error('Profile view error:', err);
        return jsonResponse({ error: 'Failed to open profile.' }, 500);
      }
    }

    if (profileRow.owner_id === user.id) {
      const msg =
        action === 'like'
          ? 'You cannot like your own profile.'
          : action === 'save'
            ? 'You cannot save your own profile.'
            : 'You cannot send a conversation request to yourself.';
      return jsonResponse({ error: msg }, 400);
    }

    if (await areBlocked(db, user.id, profileRow.owner_id)) {
      return jsonResponse({ error: 'Cannot interact with this user.' }, 403);
    }

    if (action === 'like') {
      const alreadyLiked = await db.get('SELECT 1 FROM profile_likes WHERE user_id = ? AND profile_id = ?', user.id, profileId);
      if (alreadyLiked) return jsonResponse({ error: 'You have already liked this profile.' }, 409);

      const likeCost = (await getLivePricingConfig(db, false)).likeCost;
      const now = new Date().toISOString();
      const deduct = await db.run(
        `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
        likeCost,
        user.id,
        likeCost
      );
      if (deduct.changes === 0) {
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const bal = Number(balRow?.star_balance ?? 0);
        return jsonResponse(
          {
            error: `Liking a profile requires ${likeCost} ★. Your balance is ${bal} ★.`,
            requiresStars: true,
            needed: likeCost,
            starBalance: bal,
          },
          402
        );
      }
      try {
        await db.run(`INSERT INTO profile_likes (user_id, profile_id, created_at) VALUES (?, ?, ?)`, user.id, profileId, now);
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const nextBal = Number(balRow?.star_balance ?? 0);
        const likeCountRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM profile_likes WHERE profile_id = ?', profileId);
        await db.run(
          `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
           VALUES (?, ?, ?, 'profile_like', 0, ?, ?)`,
          user.id,
          -likeCost,
          nextBal,
          `Liked profile #${profileRow.account_number} (-${likeCost} ★)`,
          now
        );
        return jsonResponse({
          message: `Profile liked (-${likeCost} ★).`,
          liked: true,
          likeCount: Number(likeCountRow?.cnt ?? 1),
          starBalance: nextBal,
          deducted: likeCost,
        });
      } catch {
        await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, likeCost, user.id).catch(() => {});
        return jsonResponse({ error: 'You have already liked this profile.' }, 409);
      }
    }

    if (action === 'save') {
      const alreadySaved = await db.get('SELECT 1 FROM profile_saves WHERE user_id = ? AND profile_id = ?', user.id, profileId);
      if (alreadySaved) return jsonResponse({ error: 'This profile is already saved.' }, 409);

      const saveCost = (await getLivePricingConfig(db, false)).saveCost;
      const now = new Date().toISOString();
      const deduct = await db.run(
        `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
        saveCost,
        user.id,
        saveCost
      );
      if (deduct.changes === 0) {
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const bal = Number(balRow?.star_balance ?? 0);
        return jsonResponse(
          {
            error: `Saving a profile requires ${saveCost} ★. Your balance is ${bal} ★.`,
            requiresStars: true,
            needed: saveCost,
            starBalance: bal,
          },
          402
        );
      }
      try {
        await db.run(`INSERT INTO profile_saves (user_id, profile_id, created_at) VALUES (?, ?, ?)`, user.id, profileId, now);
        const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
        const nextBal = Number(balRow?.star_balance ?? 0);
        await db.run(
          `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
           VALUES (?, ?, ?, 'profile_save', 0, ?, ?)`,
          user.id,
          -saveCost,
          nextBal,
          `Saved profile #${profileRow.account_number} (-${saveCost} ★)`,
          now
        );
        return jsonResponse({
          message: `Profile saved (-${saveCost} ★).`,
          saved: true,
          starBalance: nextBal,
          deducted: saveCost,
        });
      } catch {
        await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, saveCost, user.id).catch(() => {});
        return jsonResponse({ error: 'This profile is already saved.' }, 409);
      }
    }

    // action === 'conversation-request'
    const receiverId = profileRow.owner_id;
    const existingPending = await db.get(
      `SELECT id FROM conversation_requests
       WHERE status = 'pending'
         AND ((requester_id = ? AND receiver_id = ?) OR (requester_id = ? AND receiver_id = ?))
       LIMIT 1`,
      user.id,
      receiverId,
      receiverId,
      user.id
    );
    if (existingPending) {
      return jsonResponse({ error: 'A pending request already exists with this user.' }, 409);
    }

    const u1 = Math.min(user.id, receiverId);
    const u2 = Math.max(user.id, receiverId);
    const activeConv = await db.get('SELECT id FROM conversations WHERE user_one_id = ? AND user_two_id = ?', u1, u2);
    if (activeConv) {
      return jsonResponse({ error: 'An active conversation already exists with this user.' }, 409);
    }

    const requestCost = (await getLivePricingConfig(db, false)).requestCost;
    const now = new Date().toISOString();
    const deduct = await db.run(
      `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
      requestCost,
      user.id,
      requestCost
    );
    if (deduct.changes === 0) {
      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const bal = Number(balRow?.star_balance ?? 0);
      return jsonResponse(
        {
          error: `Sending a conversation request requires ${requestCost} ★. Your balance is ${bal} ★.`,
          requiresStars: true,
          needed: requestCost,
          starBalance: bal,
        },
        402
      );
    }

    try {
      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const nextBal = Number(balRow?.star_balance ?? 0);
      const result = await db.run(
        `INSERT INTO conversation_requests (requester_id, profile_id, receiver_id, status, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', ?, ?)`,
        user.id,
        profileId,
        receiverId,
        now,
        now
      );
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'conversation_request', 0, ?, ?)`,
        user.id,
        -requestCost,
        nextBal,
        `Conversation request to profile #${profileId} (-${requestCost} ★)`,
        now
      );
      return jsonResponse(
        {
          message: `Conversation request sent (-${requestCost} ★).`,
          requestId: result.lastInsertRowid,
          status: 'pending',
          starBalance: nextBal,
          deducted: requestCost,
        },
        201
      );
    } catch {
      await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, requestCost, user.id).catch(() => {});
      return jsonResponse({ error: 'Duplicate request.' }, 409);
    }
  }

  // -------------------------
  // CONVERSATION REQUESTS & MESSAGING
  // -------------------------
  if (method === 'GET' && pathname === '/api/conversation-requests/incoming') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT cr.id, cr.requester_id, cr.profile_id, cr.status, cr.created_at,
              p.account_number, p.display_name, p.age, p.age_bracket, p.city, p.approx_location, p.photo_data
       FROM conversation_requests cr
       JOIN profiles p ON p.owner_id = cr.requester_id
       WHERE cr.receiver_id = ? AND cr.status = 'pending'
       ORDER BY cr.created_at DESC
       LIMIT 30`,
      user.id
    );

    return jsonResponse({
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
  }

  if (method === 'GET' && pathname === '/api/conversation-requests/outgoing') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT cr.id, cr.receiver_id, cr.profile_id, cr.status, cr.created_at,
              p.account_number, p.display_name, p.city, p.age, p.photo_data
       FROM conversation_requests cr
       JOIN profiles p ON p.id = cr.profile_id
       WHERE cr.requester_id = ?
       ORDER BY cr.created_at DESC
       LIMIT 30`,
      user.id
    );

    return jsonResponse({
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
  }

  const reqActionMatch = /^\/api\/conversation-requests\/(\d+)\/(accept|reject)$/.exec(pathname);
  if (method === 'POST' && reqActionMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const requestId = Number(reqActionMatch[1]);
    const action = reqActionMatch[2];
    const now = new Date().toISOString();

    if (action === 'reject') {
      const result = await db.run(
        `UPDATE conversation_requests
         SET status = 'rejected', updated_at = ?
         WHERE id = ? AND receiver_id = ? AND status = 'pending'`,
        now,
        requestId,
        user.id
      );
      if (result.changes === 0) {
        return jsonResponse({ error: 'درخواست در انتظار تایید یافت نشد.' }, 404);
      }
      return jsonResponse({ message: 'درخواست رد شد.' });
    }

    const reqRow = await db.get<{
      id: number;
      requester_id: number;
      profile_id: number;
      receiver_id: number;
      status: string;
    }>(
      `SELECT id, requester_id, profile_id, receiver_id, status
       FROM conversation_requests
       WHERE id = ? AND receiver_id = ? AND status = 'pending'`,
      requestId,
      user.id
    );
    if (!reqRow) return jsonResponse({ error: 'درخواست در انتظار تایید یافت نشد.' }, 404);

    const ownProfile = await db.get(
      `SELECT id FROM profiles WHERE id = ? AND owner_id = ? AND status = 'approved'`,
      reqRow.profile_id,
      user.id
    );
    if (!ownProfile) return jsonResponse({ error: 'پروفایل شما تایید نشده یا مجوز لازم وجود ندارد.' }, 403);
    if (await areBlocked(db, reqRow.requester_id, reqRow.receiver_id)) {
      return jsonResponse({ error: 'امکان پذیرش درخواست بین کاربران مسدودشده وجود ندارد.' }, 403);
    }

    const startChatCost = (await getLivePricingConfig(db, false)).startChatCost;
    const deduct = await db.run(
      `UPDATE users SET star_balance = star_balance - ? WHERE id = ? AND star_balance >= ?`,
      startChatCost,
      user.id,
      startChatCost
    );
    if (deduct.changes === 0) {
      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const bal = Number(balRow?.star_balance ?? 0);
      return jsonResponse(
        {
          error: `Starting a chat requires ${startChatCost} ★. Your balance is ${bal} ★.`,
          requiresStars: true,
          needed: startChatCost,
          starBalance: bal,
        },
        402
      );
    }

    try {
      const acceptUpd = await db.run(
        `UPDATE conversation_requests SET status = 'accepted', updated_at = ? WHERE id = ? AND status = 'pending'`,
        now,
        reqRow.id
      );
      if (acceptUpd.changes === 0) {
        await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, startChatCost, user.id);
        return jsonResponse({ error: 'درخواست در انتظار تایید یافت نشد.' }, 409);
      }

      const u1 = Math.min(reqRow.requester_id, reqRow.receiver_id);
      const u2 = Math.max(reqRow.requester_id, reqRow.receiver_id);
      const existingConv = await db.get<{ id: number }>(
        'SELECT id FROM conversations WHERE user_one_id = ? AND user_two_id = ?',
        u1,
        u2
      );

      let conversationId: number;
      if (existingConv) {
        conversationId = existingConv.id;
      } else {
        const convRes = await db.run(
          `INSERT INTO conversations (request_id, user_one_id, user_two_id, created_at) VALUES (?, ?, ?, ?)`,
          reqRow.id,
          u1,
          u2,
          now
        );
        conversationId = convRes.lastInsertRowid;
      }

      const balRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, user.id);
      const nextBal = Number(balRow?.star_balance ?? 0);
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'start_chat', 0, ?, ?)`,
        user.id,
        -startChatCost,
        nextBal,
        `Started conversation #${conversationId} (-${startChatCost} ★)`,
        now
      );

      return jsonResponse({
        message: `Chat started (-${startChatCost} ★).`,
        conversationId,
        status: 'active',
        starBalance: nextBal,
        deducted: startChatCost,
      });
    } catch (err) {
      await db.run(`UPDATE users SET star_balance = star_balance + ? WHERE id = ?`, startChatCost, user.id).catch(() => {});
      console.error('Accept request error:', err);
      return jsonResponse({ error: 'خطا در تایید درخواست یا مکالمه تکراری.' }, 409);
    }
  }

  if (method === 'GET' && pathname === '/api/conversations') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const rows = await db.all<Record<string, unknown>>(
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
       LIMIT 30`,
      user.id,
      user.id,
      user.id,
      user.id,
      user.id
    );

    const supportUnreadRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM support_messages WHERE user_id = ? AND sender_role = 'admin' AND is_read_by_user = 0`,
      user.id
    );

    return jsonResponse({
      unreadSupportReplies: Number(supportUnreadRow?.cnt ?? 0),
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
  }

  const convMsgsMatch = /^\/api\/conversations\/(\d+)\/messages$/.exec(pathname);
  if (convMsgsMatch && method === 'GET') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const conversationId = Number(convMsgsMatch[1]);
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 40));
    const beforeId = url.searchParams.get('beforeId') ? Number(url.searchParams.get('beforeId')) : null;

    const conv = await db.get<{ id: number; user_one_id: number; user_two_id: number }>(
      `SELECT id, user_one_id, user_two_id FROM conversations WHERE id = ? AND (user_one_id = ? OR user_two_id = ?)`,
      conversationId,
      user.id,
      user.id
    );
    if (!conv) return jsonResponse({ error: 'دسترسی به این گفت‌وگو مجاز نیست.' }, 403);

    const peerId = conv.user_one_id === user.id ? conv.user_two_id : conv.user_one_id;
    if (await areBlocked(db, user.id, peerId)) {
      return jsonResponse({ error: 'این گفت‌وگو به دلیل مسدودسازی در دسترس نیست.' }, 403);
    }

    const rows = beforeId
      ? await db.all<Record<string, unknown>>(
          `SELECT id, sender_id, body, created_at FROM conversation_messages
           WHERE conversation_id = ? AND id < ?
           ORDER BY id DESC LIMIT ?`,
          conversationId,
          beforeId,
          limit
        )
      : await db.all<Record<string, unknown>>(
          `SELECT id, sender_id, body, created_at FROM conversation_messages
           WHERE conversation_id = ?
           ORDER BY id DESC LIMIT ?`,
          conversationId,
          limit
        );

    rows.reverse();
    return jsonResponse({
      messages: rows.map((m) => ({
        id: Number(m.id),
        senderId: Number(m.sender_id),
        body: String(m.body),
        createdAt: String(m.created_at),
      })),
      hasMore: rows.length === limit,
    });
  }

  if (convMsgsMatch && method === 'POST') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const conversationId = Number(convMsgsMatch[1]);

    const conv = await db.get<{ id: number; user_one_id: number; user_two_id: number }>(
      `SELECT id, user_one_id, user_two_id FROM conversations WHERE id = ? AND (user_one_id = ? OR user_two_id = ?)`,
      conversationId,
      user.id,
      user.id
    );
    if (!conv) return jsonResponse({ error: 'دسترسی به این گفت‌وگو مجاز نیست.' }, 403);

    const peerId = conv.user_one_id === user.id ? conv.user_two_id : conv.user_one_id;
    if (await areBlocked(db, user.id, peerId)) {
      return jsonResponse({ error: 'امکان ارسال پیام به کاربر مسدودشده وجود ندارد.' }, 403);
    }

    const bodyJson = await readJsonBody(request);
    const bodyText = String(bodyJson.body || '').trim();
    if (!bodyText || bodyText.length > 2000) {
      return jsonResponse({ error: 'متن پیام باید بین ۱ تا ۲۰۰۰ کاراکتر باشد.' }, 400);
    }

    const now = new Date().toISOString();
    const result = await db.run(
      `INSERT INTO conversation_messages (conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?)`,
      conversationId,
      user.id,
      bodyText,
      now
    );

    return jsonResponse(
      {
        message: {
          id: result.lastInsertRowid,
          senderId: user.id,
          body: bodyText,
          createdAt: now,
        },
      },
      201
    );
  }

  // -------------------------
  // BLOCK & REPORT SYSTEM
  // -------------------------
  const blockMatch = /^\/api\/users\/(\d+)\/block$/.exec(pathname);
  if (method === 'POST' && blockMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;
    const targetUserId = Number(blockMatch[1]);
    if (!targetUserId || targetUserId === user.id) {
      return jsonResponse({ error: 'شناسه کاربر نامعتبر است.' }, 400);
    }

    await db.run(
      `INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)`,
      user.id,
      targetUserId,
      new Date().toISOString()
    );
    return jsonResponse({ message: 'کاربر با موفقیت مسدود شد و دیگر در فهرست یا چت شما نمایش داده نمی‌شود.' });
  }

  if (method === 'POST' && pathname === '/api/reports') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const body = await readJsonBody(request);
    const targetUserId = Number(body.targetUserId);
    const conversationId = body.conversationId ? Number(body.conversationId) : null;
    const reason = String(body.reason || '').trim();
    const details = String(body.details || '').trim().slice(0, 1000);

    if (!targetUserId || targetUserId === user.id || reason.length < 3) {
      return jsonResponse({ error: 'لطفاً دلیل گزارش را به صورت دقیق وارد کنید.' }, 400);
    }

    const result = await db.run(
      `INSERT INTO abuse_reports (reporter_id, target_user_id, conversation_id, reason, details, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`,
      user.id,
      targetUserId,
      conversationId,
      reason.slice(0, 120),
      details,
      new Date().toISOString()
    );
    return jsonResponse(
      {
        message: 'گزارش شما ثبت شد و توسط تیم نظارت بررسی خواهد شد.',
        reportId: result.lastInsertRowid,
      },
      201
    );
  }

  // -------------------------
  // USER SUPPORT / ADMIN CHAT
  // -------------------------
  if (method === 'GET' && pathname === '/api/support/messages') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    await db.run(
      `UPDATE support_messages SET is_read_by_user = 1 WHERE user_id = ? AND sender_role = 'admin' AND is_read_by_user = 0`,
      user.id
    );

    const rows = await db.all<Record<string, unknown>>(
      `SELECT id, user_id, sender_role, admin_identifier, body, created_at
       FROM support_messages
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 100`,
      user.id
    );

    return jsonResponse({
      messages: rows.reverse().map((m) => ({
        id: Number(m.id),
        userId: Number(m.user_id),
        senderRole: String(m.sender_role) as 'user' | 'admin',
        adminIdentifier: String(m.admin_identifier || ''),
        body: String(m.body),
        createdAt: String(m.created_at),
      })),
    });
  }

  if (method === 'POST' && pathname === '/api/support/messages') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireUserAuth(request, ctx);
    if ('error' in auth) return auth.error;
    const { user } = auth;

    const body = await readJsonBody(request);
    const text = String(body.body || '').trim();
    if (text.length < 1 || text.length > 1200) {
      return jsonResponse({ error: 'Message must be between 1 and 1200 characters.' }, 400);
    }

    const now = new Date().toISOString();
    const res = await db.run(
      `INSERT INTO support_messages (user_id, sender_role, admin_identifier, body, is_read_by_admin, is_read_by_user, created_at)
       VALUES (?, 'user', '', ?, 0, 1, ?)`,
      user.id,
      text,
      now
    );

    const senderProfile = await db.get<{ display_name?: string; account_number?: number }>(
      `SELECT display_name, account_number FROM profiles WHERE owner_id = ?`,
      user.id
    );
    const senderLabel = senderProfile?.display_name
      ? `${senderProfile.display_name} (#${senderProfile.account_number || user.id})`
      : `User #${user.id}`;

    await notifyAdminTelegram(
      ctx,
      [
        '💬 پیام جدید در چت مدیریت (پشتیبانی)',
        `کاربر: ${senderLabel}`,
        'متن پیام:',
        `«${text.slice(0, 600)}»`,
        '',
        'برای خواندن و پاسخ وارد مینی‌اپ -> پنل مدیر -> چت مدیریت شوید.',
      ].join('\n')
    );

    return jsonResponse(
      {
        message: {
          id: res.lastInsertRowid,
          userId: user.id,
          senderRole: 'user',
          adminIdentifier: '',
          body: text,
          createdAt: now,
        },
      },
      201
    );
  }

  // -------------------------
  // ADMIN AUTH (MFA + ALLOWLIST + AUDIT LOGS)
  // -------------------------
  if (method === 'GET' && pathname === '/api/admin/status') {
    const limited = readRate();
    if (limited) return limited;
    const envPasscodeConfigured = Boolean(ctx.env.ADMIN_PASSCODE && ctx.env.ADMIN_PASSCODE.trim().length > 0);
    const countRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM admin_accounts');
    const allowlist = Array.from(getAdminAllowlist(ctx.env.ADMIN_ALLOWLIST_IDS));
    return jsonResponse({
      needsBootstrap: !envPasscodeConfigured && Number(countRow?.cnt ?? 0) === 0,
      envPasscodeConfigured,
      allowlistedIdentifiersHint: allowlist,
    });
  }

  if (method === 'POST' && pathname === '/api/admin/bootstrap') {
    const limited = authRate();
    if (limited) return limited;
    const envPasscodeConfigured = Boolean(ctx.env.ADMIN_PASSCODE && ctx.env.ADMIN_PASSCODE.trim().length > 0);
    const countRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM admin_accounts');
    if (envPasscodeConfigured || Number(countRow?.cnt ?? 0) > 0) {
      return jsonResponse({ error: 'حساب مدیریتی قبلاً راه‌اندازی شده است.' }, 403);
    }

    const body = await readJsonBody(request);
    const adminIdentifier = String(body.adminIdentifier || '').trim().toLowerCase();
    const displayName = String(body.displayName || 'مدیر امنیتی').trim();
    const password = String(body.password || '');

    const allowlist = getAdminAllowlist(ctx.env.ADMIN_ALLOWLIST_IDS);
    if (!allowlist.has(adminIdentifier)) {
      return jsonResponse({ error: 'این شناسه در فهرست شناسه‌های مجاز مدیر قرار ندارد.' }, 403);
    }
    if (password.length < 10) {
      return jsonResponse({ error: 'رمز عبور مدیریتی باید حداقل ۱۰ کاراکتر باشد.' }, 400);
    }

    const totpSecret = generateTotpSecret();
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO admin_accounts (admin_identifier, display_name, password_hash, totp_secret, mfa_enabled, is_active, created_at)
       VALUES (?, ?, ?, ?, 1, 1, ?)`,
      adminIdentifier,
      displayName,
      await hashPassword(password),
      totpSecret,
      now
    );

    await logAdminAudit(ctx, adminIdentifier, 'ADMIN_BOOTSTRAP', 'admin_account', adminIdentifier, 'راه‌اندازی اولیه حساب مدیریتی و فعال‌سازی MFA');

    const otpauthUrl = `otpauth://totp/partnerAdmin:${encodeURIComponent(adminIdentifier)}?secret=${totpSecret}&issuer=partner`;
    return jsonResponse(
      {
        message: 'حساب مدیریتی ایجاد شد. کلید MFA را در برنامه احراز هویت خود ذخیره کنید.',
        totpSecret,
        otpauthUrl,
        currentSampleCodeForInitialBind: await generateTotpCode(totpSecret),
      },
      201
    );
  }

  if (method === 'POST' && pathname === '/api/admin/login') {
    const limited = authRate();
    if (limited) return limited;

    const body = await readJsonBody(request);
    const adminIdentifier = String(body.adminIdentifier || '').trim().toLowerCase();
    const password = String(body.password || '');
    const allowlist = getAdminAllowlist(ctx.env.ADMIN_ALLOWLIST_IDS);

    if (!allowlist.has(adminIdentifier)) {
      await logAdminAudit(
        ctx,
        adminIdentifier || 'unknown',
        'ADMIN_LOGIN_DENIED',
        'admin_account',
        adminIdentifier || 'unknown',
        'شناسه در فهرست مجاز نیست'
      );
      return jsonResponse({ error: 'شناسه مدیریتی در فهرست شناسه‌های مجاز سرور قرار ندارد.' }, 403);
    }

    const envPasscode = (ctx.env.ADMIN_PASSCODE || '').trim();
    let adminRow = await db.get<{
      id: number;
      admin_identifier: string;
      password_hash: string;
      totp_secret: string;
      is_active: number;
    }>('SELECT id, admin_identifier, password_hash, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?', adminIdentifier);

    let passwordValid = false;
    let initialMfaSetup: { totpSecret: string; otpauthUrl: string; currentSampleCodeForInitialBind: string } | null = null;

    if (envPasscode.length > 0) {
      passwordValid = timingSafeEqualStr(password, envPasscode);
      if (passwordValid && !adminRow) {
        const totpSecret = generateTotpSecret();
        await db.run(
          `INSERT INTO admin_accounts (admin_identifier, display_name, password_hash, totp_secret, mfa_enabled, is_active, created_at)
           VALUES (?, ?, ?, ?, 1, 1, ?)`,
          adminIdentifier,
          'مدیر سرور',
          await hashPassword(envPasscode),
          totpSecret,
          new Date().toISOString()
        );
        adminRow = await db.get(
          'SELECT id, admin_identifier, password_hash, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?',
          adminIdentifier
        );
        initialMfaSetup = {
          totpSecret,
          otpauthUrl: `otpauth://totp/partnerAdmin:${encodeURIComponent(adminIdentifier)}?secret=${totpSecret}&issuer=partner`,
          currentSampleCodeForInitialBind: await generateTotpCode(totpSecret),
        };
      }
    } else if (adminRow && adminRow.is_active) {
      passwordValid = await verifyPassword(password, adminRow.password_hash);
    }

    if (!passwordValid || !adminRow) {
      await logAdminAudit(ctx, adminIdentifier, 'ADMIN_LOGIN_FAILED', 'admin_account', adminIdentifier, 'رمز عبور مدیریتی نادرست');
      return jsonResponse({ error: 'اطلاعات ورود مدیریتی نادرست است.' }, 401);
    }

    const mfaChallengeToken = await signSessionToken(
      ctx.sessionSecret,
      { sub: adminRow.id, role: 'admin', mfaVerified: false, adminIdentifier },
      300
    );

    await logAdminAudit(ctx, adminIdentifier, 'ADMIN_STEP1_OK', 'admin_account', adminIdentifier, 'تایید مرحله اول ورود، انتظار کد MFA');

    return jsonResponse({
      mfaRequired: true,
      mfaChallengeToken,
      mfaSetupInfo: initialMfaSetup,
      message: 'کد ۶ رقمی احراز هویت چندمرحله‌ای (TOTP) را وارد کنید.',
    });
  }

  if (method === 'POST' && pathname === '/api/admin/mfa/verify') {
    const limited = authRate();
    if (limited) return limited;

    const body = await readJsonBody(request);
    const challengeToken = String(body.mfaChallengeToken || '');
    const code = String(body.code || '');
    const payload = await verifySessionToken(ctx.sessionSecret, challengeToken);
    if (!payload || payload.role !== 'admin' || !payload.adminIdentifier) {
      return jsonResponse({ error: 'توکن چالش MFA نامعتبر یا منقضی شده است.' }, 401);
    }

    const adminRow = await db.get<{
      id: number;
      admin_identifier: string;
      display_name: string;
      totp_secret: string;
      is_active: number;
    }>(
      'SELECT id, admin_identifier, display_name, totp_secret, is_active FROM admin_accounts WHERE admin_identifier = ?',
      payload.adminIdentifier
    );
    if (!adminRow || !adminRow.is_active) {
      return jsonResponse({ error: 'حساب مدیریتی فعال نیست.' }, 403);
    }

    if (!(await verifyTotpCode(adminRow.totp_secret, code))) {
      await logAdminAudit(ctx, adminRow.admin_identifier, 'ADMIN_MFA_FAILED', 'admin_account', adminRow.admin_identifier, 'کد MFA نادرست');
      return jsonResponse({ error: 'کد ۶ رقمی MFA نادرست یا منقضی شده است.' }, 401);
    }

    const adminToken = await signSessionToken(
      ctx.sessionSecret,
      { sub: adminRow.id, role: 'admin', mfaVerified: true, adminIdentifier: adminRow.admin_identifier },
      60 * 60 * 4
    );

    await logAdminAudit(ctx, adminRow.admin_identifier, 'ADMIN_MFA_VERIFIED', 'admin_account', adminRow.admin_identifier, 'ورود کامل مدیریتی با MFA انجام شد');

    return jsonResponse({
      adminToken,
      admin: {
        identifier: adminRow.admin_identifier,
        displayName: adminRow.display_name,
      },
    });
  }

  // -------------------------
  // PROTECTED ADMIN ROUTES
  // -------------------------
  if (method === 'GET' && pathname === '/api/admin/accounting') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const userStats = (await db.get<Record<string, number>>(
      `SELECT
         COUNT(*) as total_users,
         SUM(CASE WHEN account_tier = 'active' AND is_suspended = 0 THEN 1 ELSE 0 END) as active_users,
         SUM(CASE WHEN account_tier = 'free' AND is_suspended = 0 THEN 1 ELSE 0 END) as free_users,
         SUM(CASE WHEN is_suspended = 1 THEN 1 ELSE 0 END) as suspended_users,
         COALESCE(SUM(star_balance), 0) as total_stars_in_circulation
       FROM users`
    )) || {};

    const profileStats = (await db.get<Record<string, number>>(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_profiles,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_profiles,
         SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected_profiles
       FROM profiles`
    )) || {};

    const convCountRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM conversations`);
    const openReportsRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM abuse_reports WHERE status = 'open'`);
    const receiptStats = (await db.get<Record<string, number>>(
      `SELECT
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_receipts,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN usd_cents ELSE 0 END), 0) as pending_receipts_cents,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_receipts,
         COALESCE(SUM(CASE WHEN status = 'approved' THEN usd_cents ELSE 0 END), 0) as approved_receipts_cents
       FROM payment_receipts`
    )) || {};

    const ledgerTotals = (await db.get<Record<string, number>>(
      `SELECT
         COALESCE(SUM(CASE WHEN tx_type = 'purchase' THEN usd_amount_cents ELSE 0 END), 0) as total_ledger_usd_cents,
         COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) as total_stars_issued,
         COALESCE(SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END), 0) as total_stars_spent
       FROM star_transactions`
    )) || {};

    const breakdownRows = await db.all<Record<string, unknown>>(
      `SELECT tx_type,
              COUNT(*) as tx_count,
              COALESCE(SUM(ABS(delta)), 0) as stars_total,
              COALESCE(SUM(usd_amount_cents), 0) as usd_cents
       FROM star_transactions
       GROUP BY tx_type
       ORDER BY stars_total DESC`
    );

    const recentRows = await db.all<Record<string, unknown>>(
      `SELECT st.id, st.user_id, st.delta, st.balance_after, st.tx_type, st.usd_amount_cents, st.description, st.created_at,
              p.account_number, p.display_name
       FROM star_transactions st
       LEFT JOIN profiles p ON p.owner_id = st.user_id
       ORDER BY st.id DESC
       LIMIT 40`
    );

    return jsonResponse({
      counts: {
        totalUsers: Number(userStats.total_users || 0),
        activeUsers: Number(userStats.active_users || 0),
        freeUsers: Number(userStats.free_users || 0),
        suspendedUsers: Number(userStats.suspended_users || 0),
        pendingProfiles: Number(profileStats.pending_profiles || 0),
        approvedProfiles: Number(profileStats.approved_profiles || 0),
        rejectedProfiles: Number(profileStats.rejected_profiles || 0),
        totalConversations: Number(convCountRow?.cnt || 0),
        openReports: Number(openReportsRow?.cnt || 0),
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
      pricing: await getLivePricingConfig(db, true),
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/pricing') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const body = await readJsonBody(request);
    const settingPairs: [string, number][] = [
      ['welcome_bonus', Number(body.welcomeBonus)],
      [
        'referral_bonus',
        body.referralBonus === undefined ? REFERRAL_BONUS_STARS : Number(body.referralBonus),
      ],
      ['search_cost', Number(body.searchCost)],
      ['profile_view_cost', Number(body.profileViewCost)],
      ['like_cost', Number(body.likeCost)],
      ['save_cost', Number(body.saveCost)],
      ['request_cost', Number(body.requestCost)],
      ['start_chat_cost', Number(body.startChatCost)],
    ];

    for (const [key, val] of settingPairs) {
      if (!Number.isInteger(val) || val < 0 || val > 10000) {
        return jsonResponse({ error: `Invalid integer Star value for ${key} (0–10000).` }, 400);
      }
    }

    const packages = Array.isArray(body.packages) ? body.packages : [];
    if (packages.length === 0 || packages.length > 10) {
      return jsonResponse({ error: 'Between 1 and 10 packages must be configured.' }, 400);
    }

    const sanitizedPkgs: { id: string; stars: number; usdCents: number; isActive: boolean }[] = [];
    for (const raw of packages) {
      const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const id = String(obj.id || '').trim();
      const stars = Number(obj.stars);
      const usdCents = Number(obj.usdCents);
      const isActive = obj.isActive !== false;
      if (!/^[a-z0-9_-]{2,40}$/i.test(id)) {
        return jsonResponse({ error: `Invalid package ID: ${id}` }, 400);
      }
      if (!Number.isInteger(stars) || stars < 1 || stars > 100000) {
        return jsonResponse({ error: `Invalid Stars quantity for ${id}.` }, 400);
      }
      if (!Number.isInteger(usdCents) || usdCents < 50 || usdCents > 1000000) {
        return jsonResponse({ error: `Invalid USD cents for ${id} (minimum $0.50).` }, 400);
      }
      sanitizedPkgs.push({ id, stars, usdCents, isActive });
    }

    const now = new Date().toISOString();
    for (const [key, val] of settingPairs) {
      await db.run(
        `INSERT INTO platform_pricing_settings (key, value_int, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_int = excluded.value_int, updated_at = excluded.updated_at`,
        key,
        val,
        now
      );
    }
    for (let idx = 0; idx < sanitizedPkgs.length; idx++) {
      const p = sanitizedPkgs[idx];
      await db.run(
        `INSERT INTO star_packages_config (id, stars, usd_cents, sort_order, is_active, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           stars = excluded.stars,
           usd_cents = excluded.usd_cents,
           sort_order = excluded.sort_order,
           is_active = excluded.is_active,
           updated_at = excluded.updated_at`,
        p.id,
        p.stars,
        p.usdCents,
        idx,
        p.isActive ? 1 : 0,
        now
      );
    }

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'UPDATE_PRICING',
      'pricing_config',
      'global',
      `Updated USD packages (${sanitizedPkgs.length}) and Star costs`
    );

    return jsonResponse({
      message: 'Live USD packages and Star costs saved.',
      pricing: await getLivePricingConfig(db, true),
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/deposit-wallet') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const body = await readJsonBody(request);
    const address = String(body.address || '').trim();
    const network = String(body.network || 'USDT (TRC20)').trim();
    const note = String(body.note || '').trim();

    if (address.length > 0 && address.length < 6) {
      return jsonResponse({ error: 'Wallet address looks too short (minimum 6 characters).' }, 400);
    }
    if (address.length > 240) {
      return jsonResponse({ error: 'Wallet address cannot exceed 240 characters.' }, 400);
    }
    if (network.length > 80) {
      return jsonResponse({ error: 'Network label cannot exceed 80 characters.' }, 400);
    }
    if (note.length > 400) {
      return jsonResponse({ error: 'Payment instructions cannot exceed 400 characters.' }, 400);
    }

    const now = new Date().toISOString();
    const pairs: [string, string][] = [
      ['deposit_wallet_address', address],
      ['deposit_network', network],
      ['deposit_note', note],
    ];
    for (const [key, val] of pairs) {
      await db.run(
        `INSERT INTO platform_runtime_config (key, value_text, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text, updated_at = excluded.updated_at`,
        key,
        val,
        now
      );
    }

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'UPDATE_DEPOSIT_WALLET',
      'deposit_wallet',
      network || 'default',
      address ? `Updated deposit wallet (${network || 'default'})` : 'Cleared deposit wallet address'
    );

    return jsonResponse({
      message: 'Deposit wallet settings saved and live for all users.',
      pricing: await getLivePricingConfig(db, true),
    });
  }

  if (method === 'GET' && pathname === '/api/admin/receipts') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT pr.*, p.account_number, p.display_name, u.star_balance, u.account_tier
       FROM payment_receipts pr
       JOIN users u ON u.id = pr.user_id
       LEFT JOIN profiles p ON p.owner_id = pr.user_id
       ORDER BY CASE pr.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, pr.id DESC
       LIMIT 60`
    );

    return jsonResponse({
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
  }

  const receiptReviewMatch = /^\/api\/admin\/receipts\/(\d+)\/review$/.exec(pathname);
  if (method === 'POST' && receiptReviewMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const receiptId = Number(receiptReviewMatch[1]);
    const body = await readJsonBody(request);
    const status = body.status === 'approved' || body.status === 'rejected' ? body.status : null;
    const note = String(body.note || '').trim().slice(0, 240);
    if (!status) return jsonResponse({ error: 'Invalid receipt review status.' }, 400);

    const receipt = await db.get<{
      id: number;
      user_id: number;
      stars_requested: number;
      usd_cents: number;
      status: string;
    }>(`SELECT id, user_id, stars_requested, usd_cents, status FROM payment_receipts WHERE id = ?`, receiptId);

    if (!receipt) return jsonResponse({ error: 'Receipt not found.' }, 404);
    if (receipt.status !== 'pending') {
      return jsonResponse({ error: `Receipt #${receiptId} was already ${receipt.status}.` }, 409);
    }

    const now = new Date().toISOString();
    const adminId = auth.session.adminIdentifier!;
    const finalNote =
      note || (status === 'approved' ? 'Payment receipt verified and Stars credited.' : 'Payment receipt rejected.');

    // Atomic state transition prevents double-approval race across requests/workers
    const upd = await db.run(
      `UPDATE payment_receipts SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'`,
      status,
      finalNote,
      adminId,
      now,
      receiptId
    );
    if (upd.changes === 0) {
      return jsonResponse({ error: `Receipt #${receiptId} was already processed.` }, 409);
    }

    let nextBalance = 0;
    if (status === 'approved') {
      await db.run(
        `UPDATE users SET star_balance = star_balance + ?, account_tier = 'active' WHERE id = ?`,
        receipt.stars_requested,
        receipt.user_id
      );
      const uRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, receipt.user_id);
      nextBalance = Number(uRow?.star_balance ?? 0);
      const usdStr = (Number(receipt.usd_cents) / 100).toFixed(2);
      await db.run(
        `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
         VALUES (?, ?, ?, 'purchase', ?, ?, ?)`,
        receipt.user_id,
        receipt.stars_requested,
        nextBalance,
        receipt.usd_cents,
        `Receipt #${receiptId} approved (${receipt.stars_requested} ★ · $${usdStr})`,
        now
      );
    } else {
      const uRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, receipt.user_id);
      nextBalance = Number(uRow?.star_balance ?? 0);
    }

    await logAdminAudit(
      ctx,
      adminId,
      status === 'approved' ? 'APPROVE_PAYMENT_RECEIPT' : 'REJECT_PAYMENT_RECEIPT',
      'payment_receipt',
      receiptId,
      `User #${receipt.user_id} · ${receipt.stars_requested} ★ ($${(receipt.usd_cents / 100).toFixed(2)}) · ${finalNote}`
    );

    return jsonResponse({
      message:
        status === 'approved'
          ? `Receipt #${receiptId} approved — ${receipt.stars_requested} ★ credited to user #${receipt.user_id}.`
          : `Receipt #${receiptId} rejected.`,
      status,
      userStarBalance: nextBalance,
    });
  }

  if (method === 'GET' && pathname === '/api/admin/profiles') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT p.*, u.account_tier, u.is_suspended, u.star_balance, u.created_at as user_created_at
       FROM profiles p
       JOIN users u ON u.id = p.owner_id
       ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, p.id DESC
       LIMIT 100`
    );

    const profiles = await Promise.all(
      rows.map(async (r) => ({
        ...(await serializePublicProfile(db, r)),
        accountTier: String(r.account_tier),
        isSuspended: Boolean(r.is_suspended),
        starBalance: Number(r.star_balance),
        createdAt: String(r.user_created_at || r.created_at),
        photoReviewNote: String(r.photo_review_note || ''),
      }))
    );

    return jsonResponse({ profiles });
  }

  const profileReviewMatch = /^\/api\/admin\/profiles\/(\d+)\/review$/.exec(pathname);
  if (method === 'POST' && profileReviewMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const profileId = Number(profileReviewMatch[1]);
    const body = await readJsonBody(request);
    const status = body.status === 'approved' || body.status === 'rejected' ? body.status : null;
    const note = String(body.note || '').trim().slice(0, 240);
    if (!status) return jsonResponse({ error: 'وضعیت بررسی نامعتبر است.' }, 400);

    const result = await db.run(
      `UPDATE profiles SET status = ?, photo_review_note = ?, updated_at = ? WHERE id = ?`,
      status,
      note || (status === 'approved' ? 'تایید اصالت چهره واقعی' : 'رد تصویر غیرواقعی'),
      new Date().toISOString(),
      profileId
    );
    if (result.changes === 0) return jsonResponse({ error: 'پروفایل یافت نشد.' }, 404);

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      status === 'approved' ? 'APPROVE_PROFILE_PHOTO' : 'REJECT_PROFILE_PHOTO',
      'profile',
      profileId,
      note || status
    );

    return jsonResponse({ message: 'وضعیت پروفایل به‌روزرسانی شد.', status });
  }

  if (method === 'GET' && pathname === '/api/admin/conversations') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>(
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
    );

    return jsonResponse({
      conversations: rows.map((r) => ({
        id: Number(r.id),
        createdAt: String(r.created_at),
        userOne: { accountNumber: Number(r.u1_num), displayName: String(r.u1_name) },
        userTwo: { accountNumber: Number(r.u2_num), displayName: String(r.u2_name) },
        messageCount: Number(r.msg_count),
        openReports: Number(r.open_reports),
      })),
    });
  }

  const adminConvMsgsMatch = /^\/api\/admin\/conversations\/(\d+)\/messages$/.exec(pathname);
  if (method === 'GET' && adminConvMsgsMatch) {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const conversationId = Number(adminConvMsgsMatch[1]);
    const reason = String(url.searchParams.get('reason') || '').trim();
    const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 50));

    if (reason.length < 4) {
      return jsonResponse({ error: 'برای مشاهده چت توسط مدیر، ثبت دلیل ممیزی الزامی است (حداقل ۴ کاراکتر).' }, 400);
    }

    const conv = await db.get('SELECT id FROM conversations WHERE id = ?', conversationId);
    if (!conv) return jsonResponse({ error: 'گفت‌وگو یافت نشد.' }, 404);

    await logAdminAudit(ctx, auth.session.adminIdentifier!, 'VIEW_CONVERSATION', 'conversation', conversationId, reason.slice(0, 200));

    const rows = await db.all<Record<string, unknown>>(
      `SELECT m.id, m.sender_id, m.body, m.created_at, p.account_number, p.display_name
       FROM conversation_messages m
       JOIN profiles p ON p.owner_id = m.sender_id
       WHERE m.conversation_id = ?
       ORDER BY m.id DESC
       LIMIT ?`,
      conversationId,
      limit
    );
    rows.reverse();

    return jsonResponse({
      messages: rows.map((m) => ({
        id: Number(m.id),
        senderId: Number(m.sender_id),
        senderAccountNumber: Number(m.account_number),
        senderName: String(m.display_name),
        body: String(m.body),
        createdAt: String(m.created_at),
      })),
    });
  }

  if (method === 'GET' && pathname === '/api/admin/reports') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>(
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
    );

    return jsonResponse({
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
  }

  const reportResolveMatch = /^\/api\/admin\/reports\/(\d+)\/resolve$/.exec(pathname);
  if (method === 'POST' && reportResolveMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const reportId = Number(reportResolveMatch[1]);
    const body = await readJsonBody(request);
    const status = body.status === 'reviewed' || body.status === 'dismissed' ? body.status : null;
    const suspendTarget = Boolean(body.suspendTarget);
    if (!status) return jsonResponse({ error: 'وضعیت گزارش نامعتبر است.' }, 400);

    const report = await db.get<{ id: number; target_user_id: number }>(
      'SELECT id, target_user_id FROM abuse_reports WHERE id = ?',
      reportId
    );
    if (!report) return jsonResponse({ error: 'گزارش یافت نشد.' }, 404);

    await db.run('UPDATE abuse_reports SET status = ? WHERE id = ?', status, reportId);
    if (suspendTarget) {
      await db.run('UPDATE users SET is_suspended = 1 WHERE id = ?', report.target_user_id);
    }

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      suspendTarget ? 'RESOLVE_REPORT_AND_SUSPEND' : 'RESOLVE_REPORT',
      'report',
      reportId,
      `وضعیت: ${status}${suspendTarget ? ' + تعلیق کاربر' : ''}`
    );

    return jsonResponse({ message: 'گزارش با موفقیت رسیدگی شد.' });
  }

  const suspendMatch = /^\/api\/admin\/users\/(\d+)\/suspend$/.exec(pathname);
  if (method === 'POST' && suspendMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const userId = Number(suspendMatch[1]);
    const body = await readJsonBody(request);
    const suspended = Boolean(body.suspended);
    const reason = String(body.reason || 'اقدام مدیریتی').trim().slice(0, 200);

    const result = await db.run('UPDATE users SET is_suspended = ? WHERE id = ?', suspended ? 1 : 0, userId);
    if (result.changes === 0) return jsonResponse({ error: 'کاربر یافت نشد.' }, 404);

    await logAdminAudit(ctx, auth.session.adminIdentifier!, suspended ? 'SUSPEND_USER' : 'UNSUSPEND_USER', 'user', userId, reason);
    return jsonResponse({ message: suspended ? 'حساب کاربری مسدود شد.' : 'مسدودیت حساب کاربری رفع شد.' });
  }

  const starsAdjustMatch = /^\/api\/admin\/users\/(\d+)\/stars$/.exec(pathname);
  if (method === 'POST' && starsAdjustMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const userId = Number(starsAdjustMatch[1]);
    const body = await readJsonBody(request);
    const delta = Number(body.delta);
    const reason = String(body.reason || '').trim().slice(0, 200);

    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 100000) {
      return jsonResponse({ error: 'Star adjustment must be a non-zero integer between -100000 and 100000.' }, 400);
    }
    if (reason.length < 3) {
      return jsonResponse({ error: 'Please provide an audit reason (min 3 characters).' }, 400);
    }

    const userRow = await db.get<{ id: number; star_balance: number; account_tier: string }>(
      `SELECT id, star_balance, account_tier FROM users WHERE id = ?`,
      userId
    );
    if (!userRow) return jsonResponse({ error: 'User not found.' }, 404);

    if (delta < 0) {
      const upd = await db.run(
        `UPDATE users SET star_balance = star_balance + ? WHERE id = ? AND star_balance + ? >= 0`,
        delta,
        userId,
        delta
      );
      if (upd.changes === 0) {
        return jsonResponse({ error: `Cannot reduce balance below 0 (current: ${userRow.star_balance} ★).` }, 400);
      }
    } else {
      await db.run(
        `UPDATE users SET star_balance = star_balance + ?, account_tier = 'active' WHERE id = ?`,
        delta,
        userId
      );
    }

    const afterRow = await db.get<{ star_balance: number }>(`SELECT star_balance FROM users WHERE id = ?`, userId);
    const nextBalance = Number(afterRow?.star_balance ?? 0);
    const now = new Date().toISOString();

    await db.run(
      `INSERT INTO star_transactions (user_id, delta, balance_after, tx_type, usd_amount_cents, description, created_at)
       VALUES (?, ?, ?, 'admin_grant', 0, ?, ?)`,
      userId,
      delta,
      nextBalance,
      `Admin adjustment (${delta >= 0 ? '+' : ''}${delta} ★): ${reason}`,
      now
    );

    await logAdminAudit(ctx, auth.session.adminIdentifier!, 'ADJUST_USER_STARS', 'user', userId, `${delta >= 0 ? '+' : ''}${delta} ★ — ${reason}`);

    return jsonResponse({
      message: `Updated user #${userId} Stars balance to ${nextBalance} ★.`,
      starBalance: nextBalance,
    });
  }

  const deleteUserMatch = /^\/api\/admin\/users\/(\d+)$/.exec(pathname);
  if (method === 'DELETE' && deleteUserMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const userId = Number(deleteUserMatch[1]);
    const body = await readJsonBody(request);
    const reason = String(body.reason || url.searchParams.get('reason') || '').trim().slice(0, 240);
    if (reason.length < 3) {
      return jsonResponse({ error: 'Deletion requires an audit reason (min 3 characters).' }, 400);
    }

    const target = await db.get<{ id: number; account_number?: number; display_name?: string }>(
      `SELECT u.id, p.account_number, p.display_name
       FROM users u
       LEFT JOIN profiles p ON p.owner_id = u.id
       WHERE u.id = ?`,
      userId
    );
    if (!target) return jsonResponse({ error: 'User account not found.' }, 404);

    await db.run(`DELETE FROM users WHERE id = ?`, userId);
    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'DELETE_FRAUD_USER',
      'user',
      userId,
      `Deleted #${target.account_number || userId} (${target.display_name || 'user'}) — ${reason}`
    );

    return jsonResponse({
      message: `Account #${target.account_number || userId} and all associated chats/data permanently deleted.`,
    });
  }

  const deleteConvMatch = /^\/api\/admin\/conversations\/(\d+)$/.exec(pathname);
  if (method === 'DELETE' && deleteConvMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const conversationId = Number(deleteConvMatch[1]);
    const body = await readJsonBody(request);
    const reason = String(body.reason || url.searchParams.get('reason') || '').trim().slice(0, 240);
    if (reason.length < 3) {
      return jsonResponse({ error: 'Deletion requires an audit reason (min 3 characters).' }, 400);
    }

    const conv = await db.get(`SELECT id FROM conversations WHERE id = ?`, conversationId);
    if (!conv) return jsonResponse({ error: 'Conversation not found.' }, 404);

    await db.run(`DELETE FROM conversations WHERE id = ?`, conversationId);
    await logAdminAudit(ctx, auth.session.adminIdentifier!, 'DELETE_CONVERSATION', 'conversation', conversationId, reason);
    return jsonResponse({ message: `Conversation #${conversationId} and all messages deleted.` });
  }

  const deleteMsgMatch = /^\/api\/admin\/conversations\/(\d+)\/messages\/(\d+)$/.exec(pathname);
  if (method === 'DELETE' && deleteMsgMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const conversationId = Number(deleteMsgMatch[1]);
    const messageId = Number(deleteMsgMatch[2]);
    const body = await readJsonBody(request);
    const reason = String(body.reason || url.searchParams.get('reason') || '').trim().slice(0, 240);
    if (reason.length < 3) {
      return jsonResponse({ error: 'Deleting a message requires an audit reason (min 3 characters).' }, 400);
    }

    const msg = await db.get<{ id: number; sender_id: number }>(
      `SELECT id, sender_id FROM conversation_messages WHERE id = ? AND conversation_id = ?`,
      messageId,
      conversationId
    );
    if (!msg) return jsonResponse({ error: 'Message not found in this conversation.' }, 404);

    await db.run(`DELETE FROM conversation_messages WHERE id = ?`, messageId);
    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'DELETE_CHAT_MESSAGE',
      'conversation_message',
      `${conversationId}:${messageId}`,
      `Sender #${msg.sender_id} — ${reason}`
    );

    return jsonResponse({ message: `Message #${messageId} permanently deleted.` });
  }

  if (method === 'GET' && pathname === '/api/admin/alerts') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const pendingRow = await db.get<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM payment_receipts WHERE status = 'pending'`
    );
    const unreadRow = await db.get<{ msg_cnt: number; user_cnt: number }>(
      `SELECT COUNT(*) as msg_cnt, COUNT(DISTINCT user_id) as user_cnt
       FROM support_messages
       WHERE sender_role = 'user' AND is_read_by_admin = 0`
    );

    const latestReceipt = await db.get<Record<string, unknown>>(
      `SELECT pr.id, pr.stars_requested, pr.usd_cents, pr.created_at, p.display_name, p.account_number
       FROM payment_receipts pr
       LEFT JOIN profiles p ON p.owner_id = pr.user_id
       WHERE pr.status = 'pending'
       ORDER BY pr.id DESC
       LIMIT 1`
    );
    const latestSupport = await db.get<Record<string, unknown>>(
      `SELECT sm.user_id, sm.body, sm.created_at, p.display_name, p.account_number
       FROM support_messages sm
       LEFT JOIN profiles p ON p.owner_id = sm.user_id
       WHERE sm.sender_role = 'user' AND sm.is_read_by_admin = 0
       ORDER BY sm.id DESC
       LIMIT 1`
    );

    return jsonResponse({
      pendingReceipts: Number(pendingRow?.cnt ?? 0),
      unreadSupportMessages: Number(unreadRow?.msg_cnt ?? 0),
      unreadSupportUsers: Number(unreadRow?.user_cnt ?? 0),
      latestReceipt: latestReceipt
        ? {
            id: Number(latestReceipt.id),
            displayName: String(latestReceipt.display_name || 'User'),
            accountNumber: Number(latestReceipt.account_number || 0),
            starsRequested: Number(latestReceipt.stars_requested),
            usdCents: Number(latestReceipt.usd_cents),
            createdAt: String(latestReceipt.created_at),
          }
        : null,
      latestSupportMessage: latestSupport
        ? {
            userId: Number(latestSupport.user_id),
            displayName: String(latestSupport.display_name || 'User'),
            accountNumber: Number(latestSupport.account_number || latestSupport.user_id),
            body: String(latestSupport.body),
            createdAt: String(latestSupport.created_at),
          }
        : null,
    });
  }

  if (method === 'GET' && pathname === '/api/admin/support/threads') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>(
      `SELECT sm.user_id,
              COALESCE(p.account_number, sm.user_id) as account_number,
              COALESCE(p.display_name, u.email) as display_name,
              COALESCE(p.photo_data, '') as photo_data,
              SUM(CASE WHEN sm.sender_role = 'user' AND sm.is_read_by_admin = 0 THEN 1 ELSE 0 END) as unread_count,
              MAX(sm.id) as last_msg_id
       FROM support_messages sm
       JOIN users u ON u.id = sm.user_id
       LEFT JOIN profiles p ON p.owner_id = sm.user_id
       GROUP BY sm.user_id
       ORDER BY last_msg_id DESC
       LIMIT 80`
    );

    const threads = [];
    for (const r of rows) {
      const lastMsg = await db.get<{ body: string; sender_role: string; created_at: string }>(
        `SELECT body, sender_role, created_at FROM support_messages WHERE id = ?`,
        Number(r.last_msg_id)
      );
      threads.push({
        userId: Number(r.user_id),
        accountNumber: Number(r.account_number),
        displayName: String(r.display_name || `User #${r.user_id}`),
        photoData: String(r.photo_data || ''),
        unreadCount: Number(r.unread_count || 0),
        lastMessage: lastMsg ? String(lastMsg.body) : '',
        lastSenderRole: (lastMsg?.sender_role === 'admin' ? 'admin' : 'user') as 'user' | 'admin',
        lastMessageAt: lastMsg ? String(lastMsg.created_at) : '',
      });
    }

    return jsonResponse({ threads });
  }

  const adminSupportMsgsMatch = /^\/api\/admin\/support\/(\d+)\/messages$/.exec(pathname);
  if (method === 'GET' && adminSupportMsgsMatch) {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const targetUserId = Number(adminSupportMsgsMatch[1]);
    await db.run(
      `UPDATE support_messages SET is_read_by_admin = 1 WHERE user_id = ? AND sender_role = 'user' AND is_read_by_admin = 0`,
      targetUserId
    );

    const rows = await db.all<Record<string, unknown>>(
      `SELECT id, user_id, sender_role, admin_identifier, body, created_at
       FROM support_messages
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 120`,
      targetUserId
    );

    return jsonResponse({
      messages: rows.reverse().map((m) => ({
        id: Number(m.id),
        userId: Number(m.user_id),
        senderRole: String(m.sender_role) as 'user' | 'admin',
        adminIdentifier: String(m.admin_identifier || ''),
        body: String(m.body),
        createdAt: String(m.created_at),
      })),
    });
  }

  if (method === 'POST' && adminSupportMsgsMatch) {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const targetUserId = Number(adminSupportMsgsMatch[1]);
    const userExists = await db.get<{ id: number }>(`SELECT id FROM users WHERE id = ?`, targetUserId);
    if (!userExists) {
      return jsonResponse({ error: 'User account not found.' }, 404);
    }

    const body = await readJsonBody(request);
    const text = String(body.body || '').trim();
    if (text.length < 1 || text.length > 1200) {
      return jsonResponse({ error: 'Reply must be between 1 and 1200 characters.' }, 400);
    }

    const now = new Date().toISOString();
    const res = await db.run(
      `INSERT INTO support_messages (user_id, sender_role, admin_identifier, body, is_read_by_admin, is_read_by_user, created_at)
       VALUES (?, 'admin', ?, ?, 1, 0, ?)`,
      targetUserId,
      auth.session.adminIdentifier!,
      text,
      now
    );

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'ADMIN_SUPPORT_REPLY',
      'user',
      targetUserId,
      `Replied to support chat (${text.slice(0, 60)})`
    );

    return jsonResponse(
      {
        message: {
          id: res.lastInsertRowid,
          userId: targetUserId,
          senderRole: 'admin',
          adminIdentifier: auth.session.adminIdentifier!,
          body: text,
          createdAt: now,
        },
      },
      201
    );
  }

  if (method === 'GET' && pathname === '/api/admin/telegram-alerts') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const cfg = await resolveTelegramAlertsConfig(ctx);
    return jsonResponse({
      botTokenConfigured: Boolean(cfg.botToken),
      tokenSource: cfg.tokenSource,
      adminChatId: cfg.adminChatId,
      chatIdSource: cfg.chatIdSource,
      botUsername: cfg.botUsername,
    });
  }

  if (method === 'PUT' && pathname === '/api/admin/telegram-alerts') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const body = await readJsonBody(request);
    const adminChatId = String(body.adminChatId || '').trim();
    const botToken = String(body.botToken || '').trim();
    const clearBotToken = Boolean(body.clearBotToken);
    const hasBotUsername = body.botUsername !== undefined;
    const botUsername = String(body.botUsername || '').trim().replace(/^@+/, '');

    if (adminChatId.length > 64 || (adminChatId.length > 0 && !/^-?\d{4,30}$/.test(adminChatId))) {
      return jsonResponse({ error: 'Telegram Chat ID must be a valid numeric ID (e.g. 123456789).' }, 400);
    }
    if (botToken.length > 0 && (botToken.length < 20 || botToken.length > 160 || !botToken.includes(':'))) {
      return jsonResponse({ error: 'BotFather token format looks invalid (expected digits:secret).' }, 400);
    }
    if (hasBotUsername && botUsername.length > 0 && !/^[a-zA-Z0-9_]{3,64}$/.test(botUsername)) {
      return jsonResponse({ error: 'Bot username must contain 3–64 letters, numbers, or underscores (without @).' }, 400);
    }

    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO platform_runtime_config (key, value_text, updated_at)
       VALUES ('admin_telegram_chat_id', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text, updated_at = excluded.updated_at`,
      adminChatId,
      now
    );

    if (hasBotUsername) {
      await db.run(
        `INSERT INTO platform_runtime_config (key, value_text, updated_at)
         VALUES ('telegram_bot_username', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text, updated_at = excluded.updated_at`,
        botUsername,
        now
      );
    }

    if (clearBotToken) {
      await db.run(
        `INSERT INTO platform_runtime_config (key, value_text, updated_at)
         VALUES ('telegram_bot_token', '', ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text, updated_at = excluded.updated_at`,
        now
      );
    } else if (botToken.length > 0) {
      await db.run(
        `INSERT INTO platform_runtime_config (key, value_text, updated_at)
         VALUES ('telegram_bot_token', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text, updated_at = excluded.updated_at`,
        botToken,
        now
      );
    }

    await logAdminAudit(
      ctx,
      auth.session.adminIdentifier!,
      'UPDATE_TELEGRAM_ALERTS',
      'telegram_alerts',
      adminChatId || 'none',
      `Updated Telegram settings (chatId=${adminChatId || 'cleared'}, bot=${botUsername || 'unchanged'}, tokenUpdated=${botToken.length > 0 || clearBotToken})`
    );

    const cfg = await resolveTelegramAlertsConfig(ctx);
    return jsonResponse({
      message: 'Telegram alert settings saved.',
      config: {
        botTokenConfigured: Boolean(cfg.botToken),
        tokenSource: cfg.tokenSource,
        adminChatId: cfg.adminChatId,
        chatIdSource: cfg.chatIdSource,
        botUsername: cfg.botUsername,
      },
    });
  }

  if (method === 'POST' && pathname === '/api/admin/telegram-alerts/test') {
    const limited = writeRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const result = await notifyAdminTelegram(
      ctx,
      '✅ پیام تست اعلان‌های مدیر (Partner)\nاز این پس هر فیش واریزی جدید یا پیام جدید در چت مدیریت بلافاصله اینجا برای شما ارسال می‌شود.'
    );
    if (!result.sent) {
      const hint =
        result.error && /initiate conversation|bot was blocked|chat not found/i.test(result.error)
          ? ' — لطفاً ابتدا وارد ربات تلگرام خودتان شوید و یک بار دکمه Start (/start) را بزنید.'
          : '';
      return jsonResponse({ error: `${result.error || 'Failed to send test message'}${hint}` }, 400);
    }
    return jsonResponse({ message: 'Test Telegram notification sent! Check your bot chat.' });
  }

  if (method === 'GET' && pathname === '/api/admin/audit-logs') {
    const limited = readRate();
    if (limited) return limited;
    const auth = await requireAdminAuth(request, ctx);
    if ('error' in auth) return auth.error;

    const rows = await db.all<Record<string, unknown>>('SELECT * FROM admin_audit_logs ORDER BY id DESC LIMIT 100');
    return jsonResponse({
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
  }

  return jsonResponse({ error: 'API route not found.' }, 404);
}
