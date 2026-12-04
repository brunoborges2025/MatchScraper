import {
  extractFacebookTokensFromHtml,
  extractPostFromStoryNode,
  extractStoriesAndCursor,
  FB_GROUP_FEED_DOC_ID,
  parseFacebookGraphqlBlocks,
  resolveGroupIdFromUrlOrHtml,
} from '../src/lib/fbGraphqlParser';
import {
  isAllowedFacebookCloudUrl,
  maskFacebookUserId,
  parseFacebookSessionInput,
} from '../src/lib/fbSessionAuth';
import type { MonitoredGroup } from '../src/types/radar';

export interface CloudFacebookSessionState {
  cookies: Record<string, string>;
  cookieHeader: string;
  userId: string | null;
  fbDtsg: string | null;
  lsd: string | null;
  updatedAt: string | null;
}

export interface CloudFacebookSessionStatus {
  connected: boolean;
  cookie_count: number;
  has_dtsg: boolean;
  masked_user_id: string | null;
  updated_at: string | null;
}

export interface CloudScrapedPost {
  post_id: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
}

export interface CloudGroupScrapeResult {
  group_name: string;
  group_url: string;
  posts: CloudScrapedPost[];
  pagesFetched: number;
  checkpointDetected?: boolean;
  loginRequired?: boolean;
  ipBlocked?: boolean;
  error?: string;
}

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

// Kept strictly in server RAM only — never written to disk or returned back to the browser
let activeSession: CloudFacebookSessionState = {
  cookies: {},
  cookieHeader: '',
  userId: null,
  fbDtsg: null,
  lsd: null,
  updatedAt: null,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getCloudFacebookSessionStatus(): CloudFacebookSessionStatus {
  const cookieCount = Object.keys(activeSession.cookies).length;
  return {
    connected: cookieCount > 0 || Boolean(activeSession.fbDtsg),
    cookie_count: cookieCount,
    has_dtsg: Boolean(activeSession.fbDtsg),
    masked_user_id: maskFacebookUserId(activeSession.userId),
    updated_at: activeSession.updatedAt,
  };
}

export function clearCloudFacebookSession(): CloudFacebookSessionStatus {
  activeSession = {
    cookies: {},
    cookieHeader: '',
    userId: null,
    fbDtsg: null,
    lsd: null,
    updatedAt: null,
  };
  return getCloudFacebookSessionStatus();
}

/**
 * SSRF-safe fetch wrapper strictly allowlisted to HTTPS facebook.com origins,
 * verifying redirect targets before following them.
 */
async function safeFacebookFetch(
  initialUrl: string,
  init: RequestInit = {},
  maxRedirects = 3
): Promise<{ status: number; ok: boolean; finalUrl: string; text: string }> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isAllowedFacebookCloudUrl(currentUrl)) {
      throw new Error('URL bloqueada: apenas endereços HTTPS oficiais do facebook.com são permitidos.');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 22_000);

    try {
      const res = await fetch(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) {
          return { status: res.status, ok: false, finalUrl: currentUrl, text: '' };
        }
        const resolved = new URL(location, currentUrl).toString();
        if (!isAllowedFacebookCloudUrl(resolved)) {
          throw new Error('Redirecionamento fora de facebook.com bloqueado por segurança.');
        }
        currentUrl = resolved;
        // Redirects on POST become GET only if 301/302/303
        if (init.method === 'POST' && (res.status === 301 || res.status === 302 || res.status === 303)) {
          init = { ...init, method: 'GET', body: undefined };
        }
        continue;
      }

      const text = await res.text();
      return { status: res.status, ok: res.ok, finalUrl: currentUrl, text };
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error('Muitos redirecionamentos ao acessar o Facebook.');
}

async function fetchFacebookHtmlPage(url: string, cookieHeader: string): Promise<{
  status: number;
  finalUrl: string;
  html: string;
}> {
  const headers: Record<string, string> = {
    'User-Agent': DESKTOP_UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
  };
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  const res = await safeFacebookFetch(url, { method: 'GET', headers });
  return { status: res.status, finalUrl: res.finalUrl, html: res.text };
}

export async function configureCloudFacebookSession(input: {
  cookies?: string;
  curl?: string;
  fbDtsg?: string;
}): Promise<{
  status: CloudFacebookSessionStatus;
  verifiedNotice: string;
}> {
  const parsed = parseFacebookSessionInput(input);
  const cookieCount = Object.keys(parsed.cookies).length;

  if (cookieCount === 0 && !parsed.fbDtsg) {
    throw new Error('Cole uma string de cookies (c_user=...; xs=...) ou um comando "Copy as cURL" do Facebook.');
  }

  let fbDtsg = parsed.fbDtsg;
  let lsd = parsed.lsd;
  let userId = parsed.userId;

  // If cookies were provided without fb_dtsg, try fetching facebook.com to auto-extract fb_dtsg
  if (parsed.cookieHeader && !fbDtsg) {
    try {
      const home = await fetchFacebookHtmlPage('https://www.facebook.com/', parsed.cookieHeader);
      const discovered = extractFacebookTokensFromHtml(home.html, parsed.cookieHeader);
      if (discovered.fbDtsg) fbDtsg = discovered.fbDtsg;
      if (discovered.lsd && !lsd) lsd = discovered.lsd;
      if (discovered.userId && !userId) userId = discovered.userId;
    } catch {
      // Best effort — fb_dtsg can still be resolved on first group page load
    }
  }

  activeSession = {
    cookies: parsed.cookies,
    cookieHeader: parsed.cookieHeader,
    userId,
    fbDtsg,
    lsd,
    updatedAt: new Date().toISOString(),
  };

  const status = getCloudFacebookSessionStatus();
  const verifiedNotice = status.has_dtsg
    ? `Sessão conectada na nuvem (${status.cookie_count} cookies + token fb_dtsg pronto).`
    : `Sessão salva na nuvem (${status.cookie_count} cookies). O token fb_dtsg será obtido automaticamente ao ler os grupos.`;

  return { status, verifiedNotice };
}

function normalizeGroupUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    // Canonicalize web/m subdomains to www.facebook.com for GraphQL compatibility
    const host = parsed.hostname.toLowerCase();
    if (host === 'm.facebook.com' || host === 'web.facebook.com' || host === 'facebook.com') {
      parsed.hostname = 'www.facebook.com';
    }
    parsed.protocol = 'https:';
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

export async function scrapeFacebookGroupInCloud(
  group: MonitoredGroup,
  options: {
    shouldStop?: () => boolean;
    onProgress?: (text: string) => void;
  } = {}
): Promise<CloudGroupScrapeResult> {
  const canonicalUrl = normalizeGroupUrl(group.url);
  if (!isAllowedFacebookCloudUrl(canonicalUrl)) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `Link inválido para "${group.name}". Use um link oficial https://www.facebook.com/groups/...`,
    };
  }

  const targetLimit = Math.max(1, Math.min(150, Number(group.max_posts) || 100));
  let groupId = resolveGroupIdFromUrlOrHtml(canonicalUrl, '');
  let fbDtsg = activeSession.fbDtsg;
  let lsd = activeSession.lsd;
  let userId = activeSession.userId || '0';
  const cookieHeader = activeSession.cookieHeader;

  // Fetch group HTML when we need numeric groupId (slug URL) OR when we need fb_dtsg
  if (!groupId || !fbDtsg) {
    options.onProgress?.(`Resolvendo acesso na nuvem para "${group.name}"...`);
    try {
      const page = await fetchFacebookHtmlPage(canonicalUrl, cookieHeader);
      const lowerUrl = page.finalUrl.toLowerCase();
      const lowerHead = page.html.slice(0, 1500).toLowerCase();

      if (lowerUrl.includes('/checkpoint') || lowerUrl.includes('/two_step_verification')) {
        return {
          group_name: group.name,
          group_url: group.url,
          posts: [],
          pagesFetched: 0,
          checkpointDetected: true,
          error: 'O Facebook solicitou verificação de segurança (checkpoint) para esta sessão.',
        };
      }

      if (page.status === 403 || page.status === 429) {
        return {
          group_name: group.name,
          group_url: group.url,
          posts: [],
          pagesFetched: 0,
          ipBlocked: true,
          error: `O Facebook limitou temporariamente o IP da nuvem (HTTP ${page.status}).`,
        };
      }

      const discoveredId = resolveGroupIdFromUrlOrHtml(page.finalUrl, page.html);
      if (discoveredId) groupId = discoveredId;

      const tokens = extractFacebookTokensFromHtml(page.html, cookieHeader);
      if (tokens.fbDtsg) {
        fbDtsg = tokens.fbDtsg;
        if (activeSession.cookieHeader) activeSession.fbDtsg = tokens.fbDtsg;
      }
      if (tokens.lsd && !lsd) {
        lsd = tokens.lsd;
        if (activeSession.cookieHeader) activeSession.lsd = tokens.lsd;
      }
      if (tokens.userId && userId === '0') {
        userId = tokens.userId;
        if (activeSession.cookieHeader) activeSession.userId = tokens.userId;
      }

      if (
        !groupId &&
        (lowerUrl.includes('/login') ||
          lowerHead.includes('you must log in') ||
          lowerHead.includes('faça login para continuar'))
      ) {
        return {
          group_name: group.name,
          group_url: group.url,
          posts: [],
          pagesFetched: 0,
          loginRequired: true,
          error: `O grupo "${group.name}" exige sessão autenticada. Conecte sua sessão do Facebook em Configurações.`,
        };
      }
    } catch (err) {
      return {
        group_name: group.name,
        group_url: group.url,
        posts: [],
        pagesFetched: 0,
        error: err instanceof Error ? err.message : `Falha ao abrir "${group.name}" na nuvem.`,
      };
    }
  }

  if (!groupId) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      loginRequired: !cookieHeader,
      error: cookieHeader
        ? `Não foi possível identificar o ID numérico de "${group.name}". Verifique se a sessão conectada tem acesso a este grupo.`
        : `Não foi possível ler "${group.name}" sem sessão (grupo privado ou restrito). Conecte sua sessão do Facebook em Configurações.`,
    };
  }

  const collectedPosts: CloudScrapedPost[] = [];
  const seenKeys = new Set<string>();
  let cursor: string | null = null;
  let pageNum = 1;
  let emptyPages = 0;
  const maxPages = Math.min(45, Math.max(8, Math.ceil(targetLimit / 2)));

  while (collectedPosts.length < targetLimit && pageNum <= maxPages) {
    if (options.shouldStop?.()) {
      break;
    }

    const variables = {
      count: 5,
      cursor,
      feedLocation: 'GROUP',
      feedType: 'DISCUSSION',
      feedbackSource: 0,
      filterTopicId: null,
      focusCommentID: null,
      privacySelectorRenderLocation: 'COMET_STREAM',
      renderLocation: 'group',
      scale: 2,
      stream_initial_count: 1,
      useDefaultActor: false,
      id: groupId,
    };

    const form = new URLSearchParams({
      av: userId,
      __user: userId,
      __a: '1',
      __comet_req: '15',
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: 'GroupsCometFeedRegularStoriesPaginationQuery',
      server_timestamps: 'true',
      fb_dtsg: fbDtsg || '',
      doc_id: FB_GROUP_FEED_DOC_ID,
      variables: JSON.stringify(variables),
    });
    if (lsd) {
      form.set('lsd', lsd);
    }

    const headers: Record<string, string> = {
      'User-Agent': DESKTOP_UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://www.facebook.com',
      Referer: `https://www.facebook.com/groups/${groupId}/`,
      'X-FB-Friendly-Name': 'GroupsCometFeedRegularStoriesPaginationQuery',
      'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8',
    };
    if (lsd) {
      headers['X-FB-LSD'] = lsd;
    }
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    let responseText = '';
    let gotValidPage = false;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (options.shouldStop?.()) break;

      try {
        const res = await safeFacebookFetch('https://www.facebook.com/api/graphql/', {
          method: 'POST',
          headers,
          body: form.toString(),
        });

        const snippet = res.text.slice(0, 600).toLowerCase();

        if (snippet.includes('checkpoint') || snippet.includes('two_step_verification')) {
          return {
            group_name: group.name,
            group_url: group.url,
            posts: collectedPosts,
            pagesFetched: pageNum - 1,
            checkpointDetected: true,
            error: 'O Facebook solicitou verificação de segurança (checkpoint). Varredura pausada por segurança.',
          };
        }

        if (snippet.includes('login_required') || snippet.includes('you must log in')) {
          return {
            group_name: group.name,
            group_url: group.url,
            posts: collectedPosts,
            pagesFetched: pageNum - 1,
            loginRequired: true,
            error: cookieHeader
              ? `Sessão do Facebook recusada ou expirada ao ler "${group.name}". Atualize o cURL/cookies em Configurações.`
              : `O grupo "${group.name}" exige login. Conecte sua sessão do Facebook na aba Configurações.`,
          };
        }

        if (res.status === 403 || res.status === 429 || res.status === 503) {
          if (attempt < 2) {
            options.onProgress?.(
              `"${group.name}": pausa preventiva (Facebook HTTP ${res.status}), tentando novamente...`
            );
            await sleep(2500 * (attempt + 1));
            continue;
          }
          return {
            group_name: group.name,
            group_url: group.url,
            posts: collectedPosts,
            pagesFetched: pageNum - 1,
            ipBlocked: true,
            error: `O Facebook bloqueou ou limitou o acesso direto da nuvem (HTTP ${res.status}).`,
          };
        }

        if (res.ok && res.text.trim()) {
          responseText = res.text;
          gotValidPage = true;
          break;
        }
      } catch {
        // retry on transient network error
      }

      if (attempt < 2) {
        await sleep(1500 * (attempt + 1));
      }
    }

    if (!gotValidPage) {
      break;
    }

    const blocks = parseFacebookGraphqlBlocks(responseText);
    const { stories, nextCursor } = extractStoriesAndCursor(blocks);

    let addedOnPage = 0;
    for (const story of stories) {
      if (collectedPosts.length >= targetLimit) break;
      const post = extractPostFromStoryNode(story, canonicalUrl);
      if (!post) continue;

      const dedupeKey = post.post_id
        ? `id:${post.post_id}`
        : `txt:${post.raw_text.toLowerCase().slice(0, 140)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      collectedPosts.push({
        post_id: post.post_id,
        author_name: post.author_name,
        author_url: post.author_url,
        post_url: post.post_url,
        raw_text: post.raw_text,
      });
      addedOnPage += 1;
    }

    if (addedOnPage > 0 || stories.length > 0) {
      emptyPages = 0;
    } else {
      emptyPages += 1;
    }

    options.onProgress?.(
      `"${group.name}": ${collectedPosts.length}/${targetLimit} posts coletados na nuvem (página ${pageNum})...`
    );

    if (!nextCursor || collectedPosts.length >= targetLimit || emptyPages >= 3) {
      break;
    }

    cursor = nextCursor;
    pageNum += 1;
    await sleep(1400);
  }

  return {
    group_name: group.name,
    group_url: group.url,
    posts: collectedPosts,
    pagesFetched: pageNum,
  };
}
