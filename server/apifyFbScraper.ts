import {
  extractApifyDatasetError,
  isValidApifyIdentifier,
  parseApifyDatasetItems,
} from '../src/lib/apifyFacebookParser';
import { isValidFacebookGroupUrl } from '../src/lib/radarRules';
import type { MonitoredGroup } from '../src/types/radar';
import type { CloudGroupScrapeResult } from './cloudFbScraper';

const APIFY_BASE_URL = 'https://api.apify.com/v2';
const APIFY_ACTOR_ID = 'apify~facebook-groups-scraper';

export function isApifyConfigured(): boolean {
  const token = (process.env.APIFY_API_TOKEN ?? '').trim();
  return token.length >= 10 && token !== 'MY_APIFY_API_TOKEN';
}

function getApifyToken(): string {
  const token = (process.env.APIFY_API_TOKEN ?? '').trim();
  if (!token || token === 'MY_APIFY_API_TOKEN') {
    throw new Error(
      'APIFY_API_TOKEN não configurado no servidor. Adicione sua chave gratuita em Settings > Secrets.'
    );
  }
  return token;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function apifyFetchJson<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<{ status: number; ok: boolean; data: T | null; rawText: string }> {
  const token = getApifyToken();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);

  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${APIFY_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const rawText = await res.text();
    let data: T | null = null;
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      data = null;
    }

    return { status: res.status, ok: res.ok, data, rawText };
  } finally {
    clearTimeout(timeout);
  }
}

async function abortApifyRunQuietly(runId: string): Promise<void> {
  if (!isValidApifyIdentifier(runId)) return;
  try {
    await apifyFetchJson(`/actor-runs/${runId}/abort`, { method: 'POST', timeoutMs: 8_000 });
  } catch {
    // Best-effort abort so credits are not wasted
  }
}

interface ApifyRunRecord {
  data?: {
    id?: string;
    status?: string;
    defaultDatasetId?: string;
    statusMessage?: string;
  };
  error?: {
    type?: string;
    message?: string;
  };
}

/**
 * Scrapes a Facebook Group 100% in the cloud using Apify's official
 * `apify/facebook-groups-scraper` actor (managed residential proxies,
 * zero F12, zero cookies, zero Chrome extension).
 */
export async function scrapeFacebookGroupWithApify(
  group: MonitoredGroup,
  options: {
    shouldStop?: () => boolean;
    onProgress?: (text: string) => void;
  } = {}
): Promise<CloudGroupScrapeResult> {
  if (!isValidFacebookGroupUrl(group.url)) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `URL inválida para grupo do Facebook: ${group.url}`,
    };
  }

  const maxPosts = Math.max(5, Math.min(150, Math.round(Number(group.max_posts ?? 100) || 100)));

  options.onProgress?.(`Apify Cloud: iniciando coleta em "${group.name}" (até ${maxPosts} posts)...`);

  const startRes = await apifyFetchJson<ApifyRunRecord>(
    `/acts/${APIFY_ACTOR_ID}/runs?timeout=240&memory=1024`,
    {
      method: 'POST',
      body: {
        startUrls: [{ url: group.url }],
        resultsLimit: maxPosts,
        viewOption: 'CHRONOLOGICAL',
      },
      timeoutMs: 30_000,
    }
  );

  if (startRes.status === 401 || startRes.status === 403) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error:
        'APIFY_API_TOKEN inválido ou sem permissão. Verifique a chave em Settings > Secrets.',
    };
  }

  if (startRes.status === 402) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error:
        'Créditos mensais da conta Apify esgotados. Verifique seu plano gratuito em apify.com.',
    };
  }

  if (!startRes.ok || !startRes.data?.data?.id) {
    const apiErr = startRes.data?.error?.message || `HTTP ${startRes.status}`;
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `Apify Cloud retornou erro ao iniciar "${group.name}": ${apiErr}`,
    };
  }

  const runId = startRes.data.data.id;
  if (!isValidApifyIdentifier(runId)) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: 'Resposta inesperada do Apify Cloud (identificador de execução inválido).',
    };
  }

  let datasetId = startRes.data.data.defaultDatasetId ?? '';
  let finalStatus = startRes.data.data.status ?? 'RUNNING';

  // Poll Apify run up to ~4 minutes (70 ticks * 3.5s)
  for (let tick = 0; tick < 70; tick++) {
    if (options.shouldStop?.()) {
      await abortApifyRunQuietly(runId);
      return {
        group_name: group.name,
        group_url: group.url,
        posts: [],
        pagesFetched: 0,
        error: 'Coleta cancelada pelo usuário.',
      };
    }

    await sleep(3500);

    const pollRes = await apifyFetchJson<ApifyRunRecord>(`/actor-runs/${runId}`, {
      timeoutMs: 15_000,
    });
    if (!pollRes.ok || !pollRes.data?.data) continue;

    finalStatus = pollRes.data.data.status ?? finalStatus;
    if (pollRes.data.data.defaultDatasetId) {
      datasetId = pollRes.data.data.defaultDatasetId;
    }

    const elapsedSec = Math.round((tick + 1) * 3.5);
    options.onProgress?.(
      `Apify Cloud: coletando "${group.name}" (${elapsedSec}s · status ${finalStatus})...`
    );

    if (
      finalStatus === 'SUCCEEDED' ||
      finalStatus === 'FAILED' ||
      finalStatus === 'ABORTED' ||
      finalStatus === 'TIMED-OUT'
    ) {
      break;
    }
  }

  if (finalStatus === 'FAILED' || finalStatus === 'ABORTED') {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `Apify Cloud encerrou "${group.name}" com status ${finalStatus}.`,
    };
  }

  if (!isValidApifyIdentifier(datasetId)) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `Apify Cloud concluiu "${group.name}", mas sem dataset disponível.`,
    };
  }

  const itemsRes = await apifyFetchJson<unknown[]>(
    `/datasets/${datasetId}/items?clean=true&limit=${maxPosts}`,
    { timeoutMs: 30_000 }
  );

  if (!itemsRes.ok || !Array.isArray(itemsRes.data)) {
    return {
      group_name: group.name,
      group_url: group.url,
      posts: [],
      pagesFetched: 0,
      error: `Não foi possível ler os posts coletados de "${group.name}" (HTTP ${itemsRes.status}).`,
    };
  }

  const posts = parseApifyDatasetItems(itemsRes.data, group, maxPosts);
  if (posts.length === 0) {
    const datasetErr = extractApifyDatasetError(itemsRes.data);
    if (datasetErr.isPrivateOrRestricted) {
      return {
        group_name: group.name,
        group_url: group.url,
        posts: [],
        pagesFetched: 1,
        loginRequired: true,
        error: `O grupo "${group.name}" parece ser privado no Facebook. O modo automático sem login/F12 lê apenas grupos públicos.`,
      };
    }
  }

  return {
    group_name: group.name,
    group_url: group.url,
    posts,
    pagesFetched: 1,
  };
}
