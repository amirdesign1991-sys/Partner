import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

// Ephemeral fallback ensures server starts cleanly in preview without hardcoding secrets
const RUNTIME_SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hex] = parts;
  if (!salt || !hex) return false;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function hashSensitiveValue(namespace: string, raw: string): string {
  const normalized = raw.replace(/\s+/g, '').trim().toLowerCase();
  return crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(`${namespace}:${normalized}`)
    .digest('hex');
}

export function hashSensitivePhone(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '').trim();
  return hashSensitiveValue('phone', digits);
}

export function signWelcomeLockCookie(claimId: string): string {
  const sig = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(`wblock:${claimId}`)
    .digest('base64url');
  return `${claimId}.${sig}`;
}

export function verifyWelcomeLockCookie(cookieVal: string): string | null {
  const parts = String(cookieVal || '').split('.');
  if (parts.length !== 2) return null;
  const [claimId, sig] = parts;
  if (!claimId || !sig) return null;
  const expected = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(`wblock:${claimId}`)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return claimId;
}

export interface SessionPayload {
  sub: number | string;
  role: 'user' | 'admin';
  mfaVerified?: boolean;
  adminIdentifier?: string;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionPayload, 'exp'>, ttlSeconds = 60 * 60 * 8): string {
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', RUNTIME_SESSION_SECRET)
    .update(body)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

// RFC 6238 Base32 TOTP utilities for Admin MFA
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytes = 20): string {
  const buf = crypto.randomBytes(bytes);
  let bits = '';
  for (const byte of buf) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let output = '';
  for (let i = 0; i + 5 <= bits.length; i += 5) {
    output += BASE32_ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  }
  return output;
}

function decodeBase32(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx !== -1) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secret: string, stepOffset = 0): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, candidate: string): boolean {
  const clean = candidate.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    const expected = generateTotpCode(secret, offset);
    const a = Buffer.from(clean);
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }
  return false;
}

// Anti-bot math challenge (signed stateless token)
export function createBotChallenge() {
  const a = crypto.randomInt(3, 18);
  const b = crypto.randomInt(2, 14);
  const exp = Math.floor(Date.now() / 1000) + 300;
  const payload = Buffer.from(JSON.stringify({ sum: a + b, exp, nonce: crypto.randomBytes(6).toString('hex') })).toString('base64url');
  const sig = crypto.createHmac('sha256', RUNTIME_SESSION_SECRET).update(`bot:${payload}`).digest('base64url');
  return {
    question: `${a} + ${b}`,
    challengeToken: `${payload}.${sig}`,
  };
}

export function verifyBotChallenge(challengeToken: string, answer: number | string): boolean {
  const parts = String(challengeToken || '').split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', RUNTIME_SESSION_SECRET).update(`bot:${payload}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sum: number; exp: number };
    if (parsed.exp < Math.floor(Date.now() / 1000)) return false;
    return Number(answer) === parsed.sum;
  } catch {
    return false;
  }
}

// Sliding-window in-memory rate limiter to protect against bots and bulk scraping
interface Bucket {
  timestamps: number[];
}

export function createRateLimiter(options: { windowMs: number; maxRequests: number; label: string }) {
  const buckets = new Map<string, Bucket>();

  // Periodic cleanup
  setInterval(() => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, bucket] of buckets.entries()) {
      bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
      if (bucket.timestamps.length === 0) {
        buckets.delete(key);
      }
    }
  }, Math.max(30_000, options.windowMs)).unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.label}:${ip}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const bucket = buckets.get(key) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= options.maxRequests) {
      const retryAfterSec = Math.ceil((bucket.timestamps[0] + options.windowMs - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(1, retryAfterSec)));
      res.status(429).json({
        error: 'تعداد درخواست‌ها بیش از حد مجاز است. لطفاً چند لحظه دیگر تلاش کنید.',
      });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    next();
  };
}

// Strict real-photo validator: rejects emojis, SVGs, fake small files, or invalid formats
export function validateRealPhotoUpload(photoData: string): { ok: true; mime: string; buffer: Buffer } | { ok: false; error: string } {
  if (!photoData || typeof photoData !== 'string') {
    return { ok: false, error: 'آپلود عکس پروفایل واقعی الزامی است.' };
  }

  // Reject raw emojis or plain text
  const trimmed = photoData.trim();
  if (!trimmed.startsWith('data:image/')) {
    return { ok: false, error: 'فقط تصویر واقعی (JPEG، PNG یا WebP) پذیرفته می‌شود. ایموجی یا لینک متفرقه مجاز نیست.' };
  }

  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'فرمت تصویر مجاز نیست. لطفاً عکس واقعی با فرمت JPG، PNG یا WebP آپلود کنید (SVG و GIF پذیرفته نمی‌شود).' };
  }

  const mime = match[1].toLowerCase();
  const base64 = match[2];
  const buffer = Buffer.from(base64, 'base64');

  if (buffer.length < 4096) {
    return { ok: false, error: 'حجم و کیفیت تصویر برای تایید چهره واقعی کافی نیست (حداقل ۴ کیلوبایت).' };
  }
  if (buffer.length > 2_500_000) {
    return { ok: false, error: 'حجم تصویر نباید بیشتر از ۲.۵ مگابایت باشد.' };
  }

  // Verify binary magic bytes
  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp =
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if ((mime.includes('jpeg') || mime.includes('jpg')) && !isJpeg) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی JPEG مطابقت ندارد.' };
  }
  if (mime === 'image/png' && !isPng) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی PNG مطابقت ندارد.' };
  }
  if (mime === 'image/webp' && !isWebp) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی WebP مطابقت ندارد.' };
  }

  return { ok: true, mime, buffer };
}

export function getAdminAllowlist(): Set<string> {
  const raw = process.env.ADMIN_ALLOWLIST_IDS || 'admin@hammasir.local,amirdesign1991@gmail.com';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}
