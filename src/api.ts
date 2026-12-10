export class ApiError extends Error {
  status: number;
  requiresUpgrade?: boolean;
  requiresStars?: boolean;

  constructor(message: string, status: number, requiresUpgrade = false, requiresStars = false) {
    super(message);
    this.status = status;
    this.requiresUpgrade = requiresUpgrade;
    this.requiresStars = requiresStars;
  }
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    token?: string | null;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    credentials: 'same-origin',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      String(data.error || 'Server communication error'),
      res.status,
      Boolean(data.requiresUpgrade),
      Boolean(data.requiresStars)
    );
  }
  return data as T;
}

export function getStableDeviceFingerprint(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const raw = [
      navigator.userAgent || '',
      navigator.language || '',
      `${window.screen?.width || 0}x${window.screen?.height || 0}x${window.screen?.colorDepth || 0}`,
      tz,
      String(navigator.hardwareConcurrency || ''),
      navigator.platform || '',
    ].join('|');
    // Fast deterministic FNV-1a 64-bit style hex signature + truncated platform tag
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + i;
      h2 = Math.imul(h2, 0x01000193);
    }
    return `dev_${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
  } catch {
    return 'dev_fallback';
  }
}

export function formatLocalizedDate(iso: string, lang: 'en' | 'fa'): string {
  try {
    return new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
