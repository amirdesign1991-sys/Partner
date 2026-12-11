const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getWebCrypto(): Crypto {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error('Web Crypto API is unavailable in this runtime.');
  }
  return globalThis.crypto;
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  getWebCrypto().getRandomValues(buf);
  return buf;
}

export function randomHex(bytes: number): string {
  return bytesToHex(randomBytes(bytes));
}

export function randomInt(minInclusive: number, maxExclusive: number): number {
  const span = maxExclusive - minInclusive;
  const arr = new Uint32Array(1);
  getWebCrypto().getRandomValues(arr);
  return minInclusive + (arr[0] % span);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlEncodeStr(str: string): string {
  return base64UrlEncodeBytes(textEncoder.encode(str));
}

export function base64UrlDecodeToStr(b64u: string): string {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  return textDecoder.decode(base64ToBytes(padded));
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const av = i < a.length ? a[i] : 0;
    const bv = i < b.length ? b[i] : 0;
    diff |= av ^ bv;
  }
  return diff === 0;
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  return timingSafeEqualBytes(textEncoder.encode(a), textEncoder.encode(b));
}

const PBKDF2_ITERATIONS = 100_000;

export async function hashPassword(password: string): Promise<string> {
  const subtle = getWebCrypto().subtle;
  const salt = randomBytes(16);
  const keyMaterial = await subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const derivedBits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as unknown as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derivedBits))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 1000 || !saltHex || !expectedHex) return false;

    const subtle = getWebCrypto().subtle;
    const keyMaterial = await subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
    const derivedBits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: hexToBytes(saltHex) as unknown as BufferSource,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return timingSafeEqualBytes(new Uint8Array(derivedBits), hexToBytes(expectedHex));
  }

  // Legacy Node scrypt format (salt:scryptHex) preserved for existing local SQLite databases
  const legacyParts = storedHash.split(':');
  if (legacyParts.length !== 2) return false;
  const [salt, hex] = legacyParts;
  if (!salt || !hex) return false;
  try {
    const nodeCrypto = await import('node:crypto');
    const expected = hexToBytes(hex);
    const actual = new Uint8Array(nodeCrypto.scryptSync(password, salt, 64));
    return timingSafeEqualBytes(expected, actual);
  } catch {
    return false;
  }
}

async function hmacSign(hashAlg: 'SHA-256' | 'SHA-1', keyBytes: Uint8Array, dataBytes: Uint8Array): Promise<Uint8Array> {
  const subtle = getWebCrypto().subtle;
  const cryptoKey = await subtle.importKey(
    'raw',
    keyBytes as unknown as BufferSource,
    { name: 'HMAC', hash: hashAlg },
    false,
    ['sign']
  );
  const sig = await subtle.sign('HMAC', cryptoKey, dataBytes as unknown as BufferSource);
  return new Uint8Array(sig);
}

export async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const sig = await hmacSign('SHA-256', textEncoder.encode(secret), textEncoder.encode(value));
  return bytesToHex(sig);
}

export async function hmacSha256Base64Url(secret: string, value: string): Promise<string> {
  const sig = await hmacSign('SHA-256', textEncoder.encode(secret), textEncoder.encode(value));
  return base64UrlEncodeBytes(sig);
}

export async function hashSensitiveValue(secret: string, namespace: string, raw: string): Promise<string> {
  const normalized = raw.replace(/\s+/g, '').trim().toLowerCase();
  return hmacSha256Hex(secret, `${namespace}:${normalized}`);
}

export async function hashSensitivePhone(secret: string, phone: string): Promise<string> {
  const digits = phone.replace(/[^\d+]/g, '').trim();
  return hashSensitiveValue(secret, 'phone', digits);
}

export async function signWelcomeLockCookie(secret: string, claimId: string): Promise<string> {
  const sig = await hmacSha256Base64Url(secret, `wblock:${claimId}`);
  return `${claimId}.${sig}`;
}

export async function verifyWelcomeLockCookie(secret: string, cookieVal: string): Promise<string | null> {
  const parts = String(cookieVal || '').split('.');
  if (parts.length !== 2) return null;
  const [claimId, sig] = parts;
  if (!claimId || !sig) return null;
  const expected = await hmacSha256Base64Url(secret, `wblock:${claimId}`);
  return timingSafeEqualStr(sig, expected) ? claimId : null;
}

export interface SessionPayload {
  sub: number | string;
  role: 'user' | 'admin';
  mfaVerified?: boolean;
  adminIdentifier?: string;
  exp: number;
}

export async function signSessionToken(
  secret: string,
  payload: Omit<SessionPayload, 'exp'>,
  ttlSeconds = 60 * 60 * 8
): Promise<string> {
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = base64UrlEncodeStr(JSON.stringify(fullPayload));
  const sig = await hmacSha256Base64Url(secret, body);
  return `${body}.${sig}`;
}

export async function verifySessionToken(secret: string, token: string): Promise<SessionPayload | null> {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  const expectedSig = await hmacSha256Base64Url(secret, body);
  if (!timingSafeEqualStr(sig, expectedSig)) return null;

  try {
    const parsed = JSON.parse(base64UrlDecodeToStr(body)) as SessionPayload;
    if (!parsed || typeof parsed.exp !== 'number') return null;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

// RFC 6238 Base32 TOTP utilities for Admin MFA (pure Web Crypto)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(bytes = 20): string {
  const buf = randomBytes(bytes);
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

function decodeBase32(secret: string): Uint8Array {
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
  return new Uint8Array(bytes);
}

export async function generateTotpCode(secret: string, stepOffset = 0): Promise<string> {
  const key = decodeBase32(secret);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setBigUint64(0, BigInt(counter), false);
  const hmac = await hmacSign('SHA-1', key, msg);
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export async function verifyTotpCode(secret: string, candidate: string): Promise<boolean> {
  const clean = candidate.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (const offset of [-1, 0, 1]) {
    const expected = await generateTotpCode(secret, offset);
    if (timingSafeEqualStr(clean, expected)) {
      return true;
    }
  }
  return false;
}

// Anti-bot math challenge (signed stateless token)
export async function createBotChallenge(secret: string) {
  const a = randomInt(3, 18);
  const b = randomInt(2, 14);
  const exp = Math.floor(Date.now() / 1000) + 300;
  const payload = base64UrlEncodeStr(JSON.stringify({ sum: a + b, exp, nonce: randomHex(6) }));
  const sig = await hmacSha256Base64Url(secret, `bot:${payload}`);
  return {
    question: `${a} + ${b}`,
    challengeToken: `${payload}.${sig}`,
  };
}

export async function verifyBotChallenge(
  secret: string,
  challengeToken: string,
  answer: number | string
): Promise<boolean> {
  const parts = String(challengeToken || '').split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = await hmacSha256Base64Url(secret, `bot:${payload}`);
  if (!timingSafeEqualStr(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(base64UrlDecodeToStr(payload)) as { sum: number; exp: number };
    if (parsed.exp < Math.floor(Date.now() / 1000)) return false;
    return Number(answer) === parsed.sum;
  } catch {
    return false;
  }
}

// Strict real-photo validator: rejects emojis, SVGs, fake small files, or invalid formats
export function validateRealPhotoUpload(
  photoData: string
): { ok: true; mime: string; byteLength: number } | { ok: false; error: string } {
  if (!photoData || typeof photoData !== 'string') {
    return { ok: false, error: 'آپلود عکس پروفایل واقعی الزامی است.' };
  }

  const trimmed = photoData.trim();
  if (!trimmed.startsWith('data:image/')) {
    return {
      ok: false,
      error: 'فقط تصویر واقعی (JPEG، PNG یا WebP) پذیرفته می‌شود. ایموجی یا لینک متفرقه مجاز نیست.',
    };
  }

  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error: 'فرمت تصویر مجاز نیست. لطفاً عکس واقعی با فرمت JPG، PNG یا WebP آپلود کنید (SVG و GIF پذیرفته نمی‌شود).',
    };
  }

  const mime = match[1].toLowerCase();
  const base64 = match[2];
  let buffer: Uint8Array;
  try {
    buffer = base64ToBytes(base64);
  } catch {
    return { ok: false, error: 'فرمت پایه تصویر نامعتبر است.' };
  }

  if (buffer.length < 4096) {
    return { ok: false, error: 'حجم و کیفیت تصویر برای تایید چهره واقعی کافی نیست (حداقل ۴ کیلوبایت).' };
  }
  if (buffer.length > 2_500_000) {
    return { ok: false, error: 'حجم تصویر نباید بیشتر از ۲.۵ مگابایت باشد.' };
  }

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp =
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50;

  if ((mime.includes('jpeg') || mime.includes('jpg')) && !isJpeg) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی JPEG مطابقت ندارد.' };
  }
  if (mime === 'image/png' && !isPng) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی PNG مطابقت ندارد.' };
  }
  if (mime === 'image/webp' && !isWebp) {
    return { ok: false, error: 'محتوای فایل با تصویر واقعی WebP مطابقت ندارد.' };
  }

  return { ok: true, mime, byteLength: buffer.length };
}

export function getAdminAllowlist(envAllowlist?: string): Set<string> {
  const raw = envAllowlist || 'admin@hammasir.local,amirdesign1991@gmail.com';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}
