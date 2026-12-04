import { isSafeHttpUrl, isValidFacebookGroupUrl, normalizePublishedAt } from './radarRules';

export interface ApifyNormalizedPost {
  post_id: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
  published_at: string | null;
}

export const ALLOWED_SCHEDULER_INTERVALS = [10, 30, 60, 120, 300, 1440] as const;
export type AllowedSchedulerInterval = (typeof ALLOWED_SCHEDULER_INTERVALS)[number];

export function formatSchedulerIntervalLabel(minutes: number): string {
  if (minutes === 10) return '10 minutos';
  if (minutes === 30) return '30 minutos';
  if (minutes === 60) return '1 hora';
  if (minutes === 120) return '2 horas';
  if (minutes === 300) return '5 horas';
  if (minutes === 1440) return '24 horas';
  if (minutes >= 60 && minutes % 60 === 0) {
    const hrs = minutes / 60;
    return hrs === 1 ? '1 hora' : `${hrs} horas`;
  }
  return `${minutes} minutos`;
}

const APIFY_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function isValidApifyIdentifier(id: unknown): id is string {
  return typeof id === 'string' && APIFY_ID_RE.test(id.trim());
}

export function normalizeSchedulerInterval(value: unknown): AllowedSchedulerInterval {
  const num = Number(value);
  if (ALLOWED_SCHEDULER_INTERVALS.includes(num as AllowedSchedulerInterval)) {
    return num as AllowedSchedulerInterval;
  }
  return 60;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isPureVideoOrReelApifyItem(item: Record<string, unknown>, text: string): boolean {
  const url = asString(item.url || item.postUrl || item.topLevelUrl).toLowerCase();
  if ((url.includes('/reel/') || url.includes('/watch')) && text.length < 35) {
    return true;
  }

  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  if (attachments.length > 0 && text.length < 25) {
    const hasVideoAttachment = attachments.some((att) => {
      const rec = asRecord(att);
      if (!rec) return false;
      const typeName = asString(rec.__typename || rec.type || rec.media_type).toLowerCase();
      return (
        typeName.includes('video') ||
        typeName.includes('reel') ||
        Boolean(rec.is_playable)
      );
    });
    if (hasVideoAttachment) return true;
  }

  return false;
}

/**
 * Normalizes raw JSON items returned by Apify's `apify/facebook-groups-scraper`
 * actor dataset into clean, deduplicated, safe post objects ready for Gemini.
 */
export function parseApifyDatasetItems(
  items: unknown,
  fallbackGroup: { url: string; name: string },
  maxPosts = 100
): ApifyNormalizedPost[] {
  if (!Array.isArray(items)) return [];

  const safeGroupUrl = isValidFacebookGroupUrl(fallbackGroup.url)
    ? fallbackGroup.url
    : 'https://www.facebook.com/groups/';

  const results: ApifyNormalizedPost[] = [];
  const seenKeys = new Set<string>();
  const cappedMax = Math.max(1, Math.min(200, Math.round(maxPosts)));

  for (const raw of items) {
    if (results.length >= cappedMax) break;
    const item = asRecord(raw);
    if (!item) continue;

    // Apify sometimes emits error sentinel objects inside datasets when a group is private/inaccessible
    if (typeof item.error === 'string' && !item.text && !item.message) {
      continue;
    }

    const textParts: string[] = [];
    const primaryText = asString(item.text || item.message || item.postText);
    if (primaryText) textParts.push(primaryText);

    const sharedText = asString(item.sharedPostText || item.title);
    if (sharedText && !primaryText.includes(sharedText)) {
      textParts.push(sharedText);
    }

    const rawText = textParts.join('\n').replace(/\s+\n/g, '\n').trim();
    if (rawText.length < 18) continue;
    if (isPureVideoOrReelApifyItem(item, rawText)) continue;

    const userObj = asRecord(item.user);
    const authorName =
      asString(userObj?.name) ||
      asString(item.authorName) ||
      asString(item.pageName) ||
      'Membro do grupo';

    const candidateAuthorUrl =
      asString(userObj?.facebookUrl) ||
      asString(userObj?.url) ||
      asString(userObj?.profileUrl) ||
      asString(item.authorUrl);
    const authorUrl =
      candidateAuthorUrl && isSafeHttpUrl(candidateAuthorUrl)
        ? candidateAuthorUrl
        : null;

    const candidatePostUrl =
      asString(item.url) ||
      asString(item.postUrl) ||
      asString(item.topLevelUrl) ||
      asString(item.facebookUrl);
    const postUrl =
      candidatePostUrl && isSafeHttpUrl(candidatePostUrl)
        ? candidatePostUrl
        : safeGroupUrl;

    const postId =
      asString(item.id) ||
      asString(item.postId) ||
      asString(item.legacyId) ||
      `apify_${results.length + 1}_${rawText.slice(0, 24)}`;

    const dedupeKey = `${postId}::${rawText.slice(0, 80).toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const publishedAt = normalizePublishedAt(
      item.time ?? item.timestamp ?? item.createdAt ?? item.createdTime ?? item.date ?? null
    );

    results.push({
      post_id: postId.slice(0, 120),
      author_name: authorName.slice(0, 120),
      author_url: authorUrl,
      post_url: postUrl,
      raw_text: rawText.slice(0, 3500),
      published_at: publishedAt,
    });
  }

  return results;
}

/**
 * Inspects an Apify dataset for sentinel error entries (such as private/inaccessible group).
 */
export function extractApifyDatasetError(items: unknown): {
  isPrivateOrRestricted: boolean;
  message: string | null;
} {
  if (!Array.isArray(items)) {
    return { isPrivateOrRestricted: false, message: null };
  }

  for (const raw of items) {
    const item = asRecord(raw);
    if (!item) continue;
    const errText = asString(item.errorDescription || item.error || item.errorMessage);
    if (!errText) continue;
    const lower = errText.toLowerCase();
    const isPrivate =
      lower.includes('private') ||
      lower.includes('login') ||
      lower.includes('not available') ||
      lower.includes('no content') ||
      lower.includes('restricted') ||
      lower.includes('permission');
    return {
      isPrivateOrRestricted: isPrivate,
      message: errText.slice(0, 280),
    };
  }

  return { isPrivateOrRestricted: false, message: null };
}
