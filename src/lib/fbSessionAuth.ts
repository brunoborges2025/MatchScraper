/**
 * Pure parsers for Facebook cookie strings and DevTools "Copy as cURL" commands.
 * Adapted for safe server-side cloud scraping without storing passwords or using an extension.
 */

export interface ParsedFacebookSessionInput {
  cookies: Record<string, string>;
  cookieHeader: string;
  userId: string | null;
  fbDtsg: string | null;
  lsd: string | null;
}

export function parseCookieString(rawCookieStr: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  const cleaned = String(rawCookieStr || '')
    .replace(/^cookie:\s*/i, '')
    .trim();
  if (!cleaned) return cookies;

  for (const part of cleaned.split(';')) {
    const trimmed = part.trim();
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!key || !val) continue;
    // Block control characters / header injection
    if (/[\r\n]/.test(key) || /[\r\n]/.test(val)) continue;
    cookies[key] = val;
  }
  return cookies;
}

export function serializeCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([k, v]) => Boolean(k) && Boolean(v) && !/[\r\n;]/.test(k) && !/[\r\n;]/.test(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function safeDecodeURIComponent(val: string): string {
  try {
    return decodeURIComponent(val.replace(/\+/g, ' '));
  } catch {
    return val;
  }
}

export function parseFacebookCurlCommand(curlText: string): {
  cookieString: string;
  fbDtsg: string | null;
  lsd: string | null;
} {
  const normalized = String(curlText || '')
    .replace(/\\\r?\n/g, ' ')
    .replace(/\^\r?\n/g, ' ')
    .trim();

  let cookieString = '';

  // Match -b '...' / --cookie '...' / -H 'cookie: ...'
  const bMatch =
    normalized.match(/(?:^|\s)(?:-b|--cookie)\s+\$?'([^']+)'/) ||
    normalized.match(/(?:^|\s)(?:-b|--cookie)\s+"([^"]+)"/) ||
    normalized.match(/-H\s+\$?'cookie:\s*([^']+)'/i) ||
    normalized.match(/-H\s+"cookie:\s*([^"]+)"/i);

  if (bMatch?.[1]) {
    cookieString = bMatch[1].trim();
  }

  let fbDtsg: string | null = null;
  let lsd: string | null = null;

  const dataMatch =
    normalized.match(/(?:--data-raw|--data-urlencode|--data|-d)\s+\$?'([^']+)'/) ||
    normalized.match(/(?:--data-raw|--data-urlencode|--data|-d)\s+"([^"]+)"/);

  if (dataMatch?.[1]) {
    const body = dataMatch[1].trim();
    const dtsgMatch = body.match(/(?:^|&)fb_dtsg=([^&\s]+)/);
    if (dtsgMatch?.[1]) {
      fbDtsg = safeDecodeURIComponent(dtsgMatch[1]);
    }
    const lsdMatch = body.match(/(?:^|&)lsd=([^&\s]+)/);
    if (lsdMatch?.[1]) {
      lsd = safeDecodeURIComponent(lsdMatch[1]);
    }
  }

  return { cookieString, fbDtsg, lsd };
}

export function parseFacebookSessionInput(input: {
  cookies?: string;
  curl?: string;
  fbDtsg?: string;
  lsd?: string;
}): ParsedFacebookSessionInput {
  let rawCookieStr = String(input.cookies || '').trim();
  let fbDtsg = String(input.fbDtsg || '').trim() || null;
  let lsd = String(input.lsd || '').trim() || null;

  const rawCurl = String(input.curl || '').trim();
  if (rawCurl) {
    const parsedCurl = parseFacebookCurlCommand(rawCurl);
    if (parsedCurl.cookieString) {
      rawCookieStr = parsedCurl.cookieString;
    }
    if (parsedCurl.fbDtsg && !fbDtsg) {
      fbDtsg = parsedCurl.fbDtsg;
    }
    if (parsedCurl.lsd && !lsd) {
      lsd = parsedCurl.lsd;
    }
  }

  const cookies = parseCookieString(rawCookieStr);
  const cookieHeader = serializeCookieHeader(cookies);
  const userId = cookies.c_user && /^\d+$/.test(cookies.c_user) ? cookies.c_user : null;

  return {
    cookies,
    cookieHeader,
    userId,
    fbDtsg,
    lsd,
  };
}

export function maskFacebookUserId(userId: string | null): string | null {
  if (!userId || userId.length < 4) return null;
  return `${userId.slice(0, 3)}•••${userId.slice(-3)}`;
}

/**
 * Strict SSRF guard: only allows HTTPS URLs targeting official facebook.com hosts.
 */
export function isAllowedFacebookCloudUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'www.facebook.com' || host === 'web.facebook.com' || host === 'm.facebook.com';
  } catch {
    return false;
  }
}
