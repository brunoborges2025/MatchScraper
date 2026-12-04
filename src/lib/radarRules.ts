import type {
  IntentLabelsConfig,
  Lead,
  LeadIntent,
  LeadStatus,
  RawPostInput,
} from '../types/radar';

export const MIN_POST_LENGTH = 20;

const POST_ID_PATTERNS: RegExp[] = [
  /\/posts\/(\d+)/,
  /\/permalink\/(\d+)/,
  /[?&]multi_permalinks=(\d+)/,
  /story_fbid=(\d+)/,
];

const ALLOWED_FB_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'web.facebook.com',
]);

export function extractPostId(postUrl: string | null | undefined): string | null {
  if (!postUrl) return null;
  for (const pattern of POST_ID_PATTERNS) {
    const match = postUrl.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

export function normalizePostText(text: string): string {
  return (text || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function buildPostHashSeed(
  groupUrl: string,
  rawText: string,
  postUrl?: string | null
): string {
  const postId = extractPostId(postUrl);
  if (postId) {
    return `fb_post_id:${postId}`;
  }
  const cleanGroup = (groupUrl || '').split('?')[0].replace(/\/+$/, '').toLowerCase();
  return `${cleanGroup}::${normalizePostText(rawText)}`;
}

export function prefilterRawPosts<T extends { raw_text: string }>(posts: T[]): T[] {
  return posts.filter((post) => (post.raw_text || '').trim().length >= MIN_POST_LENGTH);
}

export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}

export function sanitizePhoneDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = String(raw).replace(/\D+/g, '');
  if (digits.length < 10 || digits.length > 13) {
    return null;
  }
  return digits;
}

export function buildWhatsAppUrl(raw: string | null | undefined): string | null {
  const digits = sanitizePhoneDigits(raw);
  if (!digits) return null;
  const withCountry = digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
  return `https://wa.me/${withCountry}`;
}

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isValidFacebookGroupUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_FB_HOSTS.has(host)) {
      return false;
    }
    return parsed.pathname.toLowerCase().includes('/groups/');
  } catch {
    return false;
  }
}

export function parseManualPostsBatch(
  rawInput: string,
  groupName: string,
  groupUrl: string
): RawPostInput[] {
  const normalized = (rawInput || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized
    .split(/\n\s*---+\s*\n|\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);

  return blocks.map((block, idx) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    let authorName = `Membro #${idx + 1}`;
    let postText = block;

    const firstLineMatch = lines[0]?.match(/^([^:]{2,45}):\s+(.+)$/);
    if (firstLineMatch) {
      authorName = firstLineMatch[1].trim();
      postText = [firstLineMatch[2].trim(), ...lines.slice(1)].join('\n');
    }

    return {
      group_name: groupName.trim() || 'Grupo Manual',
      group_url: groupUrl.trim() || 'https://www.facebook.com/groups/manual/',
      author_name: authorName,
      author_url: null,
      post_url: groupUrl.trim() || 'https://www.facebook.com/groups/manual/',
      raw_text: postText,
    };
  });
}

export function filterLeads(
  leads: Lead[],
  filters: {
    status?: LeadStatus | 'TODOS';
    intent?: LeadIntent | 'TODOS';
    search?: string;
  }
): Lead[] {
  const status = filters.status ?? 'TODOS';
  const intent = filters.intent ?? 'TODOS';
  const term = (filters.search ?? '').trim().toLowerCase();

  return leads.filter((lead) => {
    if (status !== 'TODOS' && lead.status !== status) return false;
    if (intent !== 'TODOS' && lead.intent_type !== intent) return false;
    if (term) {
      const haystack = [
        lead.author_name,
        lead.group_name,
        lead.summary,
        lead.property_type,
        lead.location_mentioned,
        lead.budget_mentioned,
        lead.raw_text,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(term)) return false;
    }
    return true;
  });
}

export function formatIntentLabel(
  intent: LeadIntent,
  labels?: Partial<IntentLabelsConfig> | null
): string {
  switch (intent) {
    case 'COMPRA':
      return labels?.primary?.trim() || 'Compra';
    case 'ALUGUEL':
      return labels?.secondary?.trim() || 'Aluguel';
    default:
      return labels?.other?.trim() || 'Permuta / Outro';
  }
}

export function formatStatusLabel(status: LeadStatus): string {
  switch (status) {
    case 'NOVO':
      return 'Novo';
    case 'CONTATADO':
      return 'Contatado';
    case 'DESCARTADO':
      return 'Descartado';
  }
}

export function formatCapturedTimestamp(isoOrSqlDate: string): string {
  if (!isoOrSqlDate) return '—';
  const normalized = isoOrSqlDate.includes('T')
    ? isoOrSqlDate
    : `${isoOrSqlDate.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return isoOrSqlDate;
  }
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatPublishedTimestamp(isoDate: string | null | undefined): string {
  if (!isoDate) return '—';
  const normalized = isoDate.includes('T') ? isoDate : `${isoDate.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const PT_MONTHS: Record<string, number> = {
  jan: 0,
  janeiro: 0,
  january: 0,
  fev: 1,
  fevereiro: 1,
  feb: 1,
  february: 1,
  mar: 2,
  marco: 2,
  março: 2,
  march: 2,
  abr: 3,
  abril: 3,
  apr: 3,
  april: 3,
  mai: 4,
  maio: 4,
  may: 4,
  jun: 5,
  junho: 5,
  june: 5,
  jul: 6,
  julho: 6,
  july: 6,
  ago: 7,
  agosto: 7,
  aug: 7,
  august: 7,
  set: 8,
  setembro: 8,
  sep: 8,
  sept: 8,
  september: 8,
  out: 9,
  outubro: 9,
  oct: 9,
  october: 9,
  nov: 10,
  novembro: 10,
  november: 10,
  dez: 11,
  dezembro: 11,
  dec: 11,
  december: 11,
};

export function normalizePublishedAt(raw: unknown, referenceMs: number = Date.now()): string | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw > 1e9 ? raw * 1000 : NaN;
    if (Number.isFinite(ms)) {
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    return null;
  }

  const str = String(raw)
    .replace(/[\u034f\u200b\u200c\u200d\ufeff]/g, '')
    .trim();
  if (!str) return null;

  if (/^\d{10,13}$/.test(str)) {
    return normalizePublishedAt(Number(str), referenceMs);
  }

  // ISO-8601 or SQL timestamp
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    const normalized = str.includes('T') ? str : `${str.replace(' ', 'T')}Z`;
    const d = new Date(normalized);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }

  const lower = str.toLowerCase().replace(/\s+/g, ' ');

  if (
    lower === 'agora' ||
    lower === 'agora mesmo' ||
    lower === 'just now' ||
    lower === 'há poucos segundos'
  ) {
    return new Date(referenceMs).toISOString();
  }

  // "Hoje às 14:30" / "Today at 2:30 PM"
  const todayMatch = lower.match(/(?:hoje|today)(?:\s+(?:às|as|at)\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?)?/);
  if (todayMatch && todayMatch[1] !== undefined && todayMatch[2] !== undefined) {
    const d = new Date(referenceMs);
    let hour = Number(todayMatch[1]);
    const minute = Number(todayMatch[2]);
    const ampm = todayMatch[3];
    if (ampm === 'pm' && hour < 12) hour += 12;
    if (ampm === 'am' && hour === 12) hour = 0;
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  }

  // "Ontem às 14:30" / "Yesterday at 2:30 PM"
  const yesterdayMatch = lower.match(
    /(?:ontem|yesterday)(?:\s+(?:às|as|at)\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?)?/
  );
  if (yesterdayMatch) {
    const d = new Date(referenceMs - 86_400_000);
    if (yesterdayMatch[1] !== undefined && yesterdayMatch[2] !== undefined) {
      let hour = Number(yesterdayMatch[1]);
      const minute = Number(yesterdayMatch[2]);
      const ampm = yesterdayMatch[3];
      if (ampm === 'pm' && hour < 12) hour += 12;
      if (ampm === 'am' && hour === 12) hour = 0;
      d.setHours(hour, minute, 0, 0);
    }
    return d.toISOString();
  }

  // "DD/MM/YYYY" or "DD/MM/YYYY às HH:mm"
  const brSlashMatch = lower.match(
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[,\s]+(?:às\s+|as\s+)?(\d{1,2}):(\d{2}))?/
  );
  if (brSlashMatch) {
    const day = Number(brSlashMatch[1]);
    const month = Number(brSlashMatch[2]) - 1;
    const year = Number(brSlashMatch[3]);
    const hour = brSlashMatch[4] ? Number(brSlashMatch[4]) : 12;
    const minute = brSlashMatch[5] ? Number(brSlashMatch[5]) : 0;
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      const candidate = new Date(year, month, day, hour, minute, 0, 0);
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  // "quinta-feira, 3 de dezembro de 2026 às 17:16" or "12 de nov. de 2025 às 09:15"
  const ptDateMatch = lower.match(
    /(\d{1,2})\s+de\s+([a-zç]+\.?)(?:\s+de\s+(\d{4}))?(?:[,\s]+(?:às|as)\s+(\d{1,2}):(\d{2}))?/
  );
  if (ptDateMatch) {
    const day = Number(ptDateMatch[1]);
    const monthKey = ptDateMatch[2].replace(/\.$/, '');
    const month = PT_MONTHS[monthKey];
    if (month !== undefined && day >= 1 && day <= 31) {
      const refDate = new Date(referenceMs);
      let year = ptDateMatch[3] ? Number(ptDateMatch[3]) : refDate.getFullYear();
      const hour = ptDateMatch[4] ? Number(ptDateMatch[4]) : 12;
      const minute = ptDateMatch[5] ? Number(ptDateMatch[5]) : 0;
      let candidate = new Date(year, month, day, hour, minute, 0, 0);
      if (!ptDateMatch[3] && candidate.getTime() > referenceMs + 2 * 86_400_000) {
        year -= 1;
        candidate = new Date(year, month, day, hour, minute, 0, 0);
      }
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  // English Facebook format: "Thursday, December 3, 2026 at 5:16 PM" or "Nov 12, 2024"
  const enDateMatch = lower.match(
    /\b([a-z]{3,9})\.?\s+(\d{1,2})(?:,\s*(\d{4}))?(?:[,\s]+at\s+(\d{1,2}):(\d{2})(?:\s*(am|pm))?)?/
  );
  if (enDateMatch) {
    const month = PT_MONTHS[enDateMatch[1]];
    const day = Number(enDateMatch[2]);
    if (month !== undefined && day >= 1 && day <= 31) {
      const refDate = new Date(referenceMs);
      let year = enDateMatch[3] ? Number(enDateMatch[3]) : refDate.getFullYear();
      let hour = enDateMatch[4] ? Number(enDateMatch[4]) : 12;
      const minute = enDateMatch[5] ? Number(enDateMatch[5]) : 0;
      const ampm = enDateMatch[6];
      if (ampm === 'pm' && hour < 12) hour += 12;
      if (ampm === 'am' && hour === 12) hour = 0;
      let candidate = new Date(year, month, day, hour, minute, 0, 0);
      if (!enDateMatch[3] && candidate.getTime() > referenceMs + 2 * 86_400_000) {
        year -= 1;
        candidate = new Date(year, month, day, hour, minute, 0, 0);
      }
      if (!Number.isNaN(candidate.getTime())) {
        return candidate.toISOString();
      }
    }
  }

  // Relative durations: "15 min", "2 h", "3 d", "1 sem", "2 meses", "1 ano", "5m", "2h", "3d", "1w", "2mo", "1y"
  // Checked AFTER explicit full dates so strings like "3 de dezembro" do not falsely match "3 d"!
  const relMatch = lower.match(
    /(?:há\s+)?(\d+)\s*(seg(?:undos?)?|s|min(?:utos?)?|mês|meses|mo(?:nths?)?|m|h(?:oras?)?|hr|d(?:ias?)?|sem(?:anas?)?|w(?:eeks?)?|anos?|y(?:ears?|r)?)\b/
  );
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2];
    if (Number.isFinite(amount) && amount >= 0) {
      let deltaMs = 0;
      if (unit.startsWith('seg') || unit === 's') deltaMs = amount * 1000;
      else if (unit.startsWith('min') || unit === 'm') deltaMs = amount * 60_000;
      else if (unit.startsWith('h')) deltaMs = amount * 3_600_000;
      else if (unit.startsWith('d')) deltaMs = amount * 86_400_000;
      else if (unit.startsWith('sem') || unit.startsWith('w')) deltaMs = amount * 7 * 86_400_000;
      else if (unit.startsWith('mês') || unit.startsWith('mes') || unit.startsWith('mo'))
        deltaMs = amount * 30 * 86_400_000;
      else if (unit.startsWith('ano') || unit.startsWith('y'))
        deltaMs = amount * 365 * 86_400_000;
      if (deltaMs > 0) {
        return new Date(referenceMs - deltaMs).toISOString();
      }
    }
  }

  return null;
}

export function getLeadSortTimestamp(lead: Pick<Lead, 'published_at' | 'captured_at'>): number {
  const candidate = lead.published_at || lead.captured_at;
  if (!candidate) return 0;
  const normalized = candidate.includes('T') ? candidate : `${candidate.replace(' ', 'T')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sortLeadsByDate(leads: Lead[], order: 'newest' | 'oldest' = 'newest'): Lead[] {
  return [...leads].sort((a, b) => {
    const diff = getLeadSortTimestamp(b) - getLeadSortTimestamp(a);
    if (diff !== 0) {
      return order === 'newest' ? diff : -diff;
    }
    return b.confidence_score - a.confidence_score;
  });
}
