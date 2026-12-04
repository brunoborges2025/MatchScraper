import 'dotenv/config';
import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  ackCloudSyncItems,
  backfillLeadPublishedAt,
  computePostHash,
  deleteAllDiscardedLeads,
  deleteLead,
  deleteLeadsByIds,
  enqueueCloudSyncItem,
  filterUnseenHashes,
  finishScanRun,
  getCloudSchedulerConfig,
  getConfigValue,
  getExtensionSyncMetadata,
  getLastScanRun,
  getOrCreateExtensionToken,
  getStats,
  insertLead,
  listLeads,
  listPendingCloudSyncItems,
  markPostsSeen,
  recordExtensionSyncEvent,
  rotateExtensionToken,
  setCloudSchedulerConfig,
  setConfigValue,
  startScanRun,
  updateLeadStatus,
  verifyExtensionToken,
} from './server/db';
import {
  isApifyConfigured,
  scrapeFacebookGroupWithApify,
} from './server/apifyFbScraper';
import {
  clearCloudFacebookSession,
  configureCloudFacebookSession,
  getCloudFacebookSessionStatus,
  scrapeFacebookGroupInCloud,
} from './server/cloudFbScraper';
import { normalizeSchedulerInterval } from './src/lib/apifyFacebookParser';
import {
  buildChromeExtensionFiles,
  buildChromeExtensionZip,
} from './server/extensionBuilder';
import {
  buildLocalAgentFiles,
  buildLocalAgentZip,
} from './server/localAgentBuilder';
import {
  disconnectFacebookSession,
  getLocalBrowserStatus,
  openFacebookLoginBrowser,
  scrapeGroupInLocalBrowser,
  verifyFacebookLoginSession,
} from './server/localBrowserScraper';
import {
  buildFullLocalProjectZip,
  LOCAL_EXTENSION_DIR,
  writeLocalExtensionFolder,
} from './server/localProjectExporter';
import { classifyPostsWithGemini } from './server/geminiFilter';
import { loadGroups, saveGroups, validateGroupPayload } from './server/groupsStore';
import {
  buildPythonProjectZip,
  getPythonProjectBundle,
  listPythonProjectFiles,
  readPythonProjectFile,
} from './server/zipExport';
import {
  extractPostId,
  isSafeHttpUrl,
  isValidFacebookGroupUrl,
  normalizePublishedAt,
  parseManualPostsBatch,
} from './src/lib/radarRules';
import { normalizeSearchCriteria } from './src/lib/searchCriteria';
import type {
  LeadStatus,
  MonitoredGroup,
  RawPostInput,
  SearchCriteriaConfig,
} from './src/types/radar';

const PORT = Number(process.env.PORT ?? 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

let scanRunning = false;

interface CloudScanJobState {
  running: boolean;
  jobId: string | null;
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  progressText: string;
  groupsScanned: number;
  totalGroups: number;
  postsCollected: number;
  postsNew: number;
  leadsCreated: number;
  cancelled: boolean;
  loginRequired: boolean;
  ipBlocked: boolean;
  checkpointDetected: boolean;
  error: string | null;
  message: string | null;
  finishedAt: string | null;
}

let cloudScanCancelRequested = false;
let cloudScanState: CloudScanJobState = {
  running: false,
  jobId: null,
  status: 'idle',
  progressText: '',
  groupsScanned: 0,
  totalGroups: 0,
  postsCollected: 0,
  postsNew: 0,
  leadsCreated: 0,
  cancelled: false,
  loginRequired: false,
  ipBlocked: false,
  checkpointDetected: false,
  error: null,
  message: null,
  finishedAt: null,
};

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/leads', (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'NOVO';
      const intent = typeof req.query.intent === 'string' ? req.query.intent : 'TODOS';
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';
      const leads = listLeads({ status, intent, search, sort });
      const activeGroups = loadGroups().filter((g) => g.active).length;
      res.json({
        leads,
        stats: getStats(activeGroups),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Parâmetros inválidos.' });
    }
  });

  app.patch('/api/leads/:id/status', (req, res) => {
    const leadId = Number(req.params.id);
    const status = req.body?.status as LeadStatus;
    if (!Number.isInteger(leadId) || leadId <= 0) {
      res.status(400).json({ error: 'ID de lead inválido.' });
      return;
    }
    try {
      const updated = updateLeadStatus(leadId, status);
      if (!updated) {
        res.status(404).json({ error: 'Lead não encontrado.' });
        return;
      }
      const activeGroups = loadGroups().filter((g) => g.active).length;
      res.json({
        id: leadId,
        status,
        stats: getStats(activeGroups),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Status inválido.' });
    }
  });

  app.delete('/api/leads/discarded', (_req, res) => {
    const deletedCount = deleteAllDiscardedLeads();
    const activeGroups = loadGroups().filter((g) => g.active).length;
    res.json({ deletedCount, stats: getStats(activeGroups) });
  });

  app.post('/api/leads/delete-batch', (req, res) => {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const parsedIds = rawIds
      .map((id: unknown) => Number(id))
      .filter((id: number) => Number.isInteger(id) && id > 0);
    if (parsedIds.length === 0) {
      res.status(400).json({ error: 'Informe ao menos um ID de lead válido para excluir.' });
      return;
    }
    const deletedCount = deleteLeadsByIds(parsedIds);
    const activeGroups = loadGroups().filter((g) => g.active).length;
    res.json({ deletedCount, stats: getStats(activeGroups) });
  });

  app.delete('/api/leads/:id', (req, res) => {
    const leadId = Number(req.params.id);
    if (!Number.isInteger(leadId) || leadId <= 0) {
      res.status(400).json({ error: 'ID de lead inválido.' });
      return;
    }
    const deleted = deleteLead(leadId);
    if (!deleted) {
      res.status(404).json({ error: 'Lead não encontrado.' });
      return;
    }
    const activeGroups = loadGroups().filter((g) => g.active).length;
    res.json({ deleted: true, stats: getStats(activeGroups) });
  });

  app.get('/api/stats', (_req, res) => {
    const activeGroups = loadGroups().filter((g) => g.active).length;
    res.json({
      stats: getStats(activeGroups),
      last_scan: getLastScanRun(),
      running: scanRunning,
    });
  });

  app.get('/api/scan/status', (_req, res) => {
    const activeGroups = loadGroups().filter((g) => g.active).length;
    res.json({
      running: scanRunning,
      last_scan: getLastScanRun(),
      stats: getStats(activeGroups),
    });
  });

  app.get('/api/cloud/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      gemini_configured: Boolean(process.env.GEMINI_API_KEY),
      apify_configured: isApifyConfigured(),
      local_agent_connected: isLocalAgentConnected(),
      scheduler: getCloudSchedulerConfig(),
      available_models: [
        {
          id: 'gemini-4-hydrogen',
          label: 'Gemini 4 Flash (Recomendado)',
          description: 'Melhor precisão para separar compradores reais de corretores.',
        },
        {
          id: 'gemini-3.1-flash-lite',
          label: 'Gemini 3.1 Flash Lite',
          description: 'Mais rápido e econômico para lotes grandes de classificados.',
        },
      ],
    });
  });

  app.post('/api/cloud/classify', async (req, res) => {
    const model = typeof req.body?.model === 'string' ? req.body.model : 'gemini-4-hydrogen';
    const priorityLocations =
      typeof req.body?.priority_locations === 'string' ? req.body.priority_locations : '';
    const minConfidence = Math.max(
      0,
      Math.min(100, Math.round(Number(req.body?.min_confidence ?? 0) || 0))
    );
    const seenHashes = new Set<string>(
      Array.isArray(req.body?.seen_hashes)
        ? req.body.seen_hashes.filter((h: unknown): h is string => typeof h === 'string')
        : []
    );

    const rawText = typeof req.body?.raw_text === 'string' ? req.body.raw_text : '';
    const groupName =
      typeof req.body?.group_name === 'string' && req.body.group_name.trim()
        ? req.body.group_name.trim().slice(0, 120)
        : 'Grupo Colado Manualmente';
    const groupUrl =
      typeof req.body?.group_url === 'string' && isSafeHttpUrl(req.body.group_url)
        ? req.body.group_url.trim()
        : 'https://www.facebook.com/groups/analise-manual/';

    if (!rawText.trim()) {
      res.status(400).json({ error: 'Cole pelo menos um post real para analisar com o Gemini.' });
      return;
    }

    const parsed = parseManualPostsBatch(rawText, groupName, groupUrl).slice(0, 16);
    const candidatePosts: Array<RawPostInput & { post_hash: string }> = parsed.map((p) => ({
      ...p,
      post_hash: computePostHash(p.group_url, p.raw_text, null),
    }));

    const uniqueMap = new Map(candidatePosts.map((p) => [p.post_hash, p]));
    const uniquePosts = Array.from(uniqueMap.values());
    const toClassify = uniquePosts.filter((p) => !seenHashes.has(p.post_hash));
    const duplicatesSkipped = uniquePosts.length - toClassify.length;

    if (toClassify.length === 0) {
      res.json({
        total_submitted: uniquePosts.length,
        posts_new: 0,
        duplicates_skipped: duplicatesSkipped,
        results: [],
        message: 'Todos os posts enviados já foram analisados anteriormente (deduplicação ativa no Firebase).',
      });
      return;
    }

    try {
      const effectiveSearchCriteria =
        req.body?.search_criteria && typeof req.body.search_criteria === 'object'
          ? normalizeSearchCriteria(req.body.search_criteria)
          : loadEffectiveExtensionSettings().searchCriteria;
      const classifications = await classifyPostsWithGemini(toClassify, {
        model,
        priorityLocations,
        searchCriteria: effectiveSearchCriteria,
      });

      const enriched = classifications.map((item) => {
        const source = uniqueMap.get(item.post_hash);
        const meetsConfidence = item.confidence_score >= minConfidence;
        return {
          ...item,
          is_lead: item.is_lead && meetsConfidence,
          group_name: source?.group_name ?? 'Grupo',
          author_name: source?.author_name ?? 'Membro',
          author_url: isSafeHttpUrl(source?.author_url) ? source?.author_url ?? null : null,
          post_url: isSafeHttpUrl(source?.post_url)
            ? source!.post_url
            : 'https://www.facebook.com/groups/radar-online/',
          raw_text: source?.raw_text ?? '',
        };
      });

      const approvedCount = enriched.filter((r) => r.is_lead).length;
      res.json({
        total_submitted: uniquePosts.length,
        posts_new: toClassify.length,
        duplicates_skipped: duplicatesSkipped,
        leads_created: approvedCount,
        results: enriched,
        message: `${toClassify.length} posts analisados pelo Gemini (${model}): ${approvedCount} leads qualificados (confiança >= ${minConfidence}%) e ${toClassify.length - approvedCount} descartados.`,
      });
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Falha na chamada à API Gemini.',
      });
    }
  });

  app.post('/api/scan', (_req, res) => {
    const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active);
    if (activeGroups.length === 0) {
      res.status(400).json({
        started: false,
        running: false,
        error: 'Ative pelo menos um grupo na aba Grupos antes de iniciar a varredura.',
      });
      return;
    }

    const pendingCount = listPendingCloudSyncItems().length;
    res.json({
      status: 'EXTENSION_REQUIRED',
      needs_extension: true,
      active_groups: activeGroups.length,
      pending_items: pendingCount,
      stats: getStats(activeGroups.length),
      last_scan: getLastScanRun(),
      message: `Seus ${activeGroups.length} grupo(s) ativo(s) estão prontos. Para varrer o Facebook automaticamente usando sua conta logada no Chrome, instale (ou recarregue a página após instalar) a Extensão do Chrome na aba Configurações.`,
    });
  });

  app.post('/api/analyze-batch', async (req, res) => {
    const rawText = typeof req.body?.raw_text === 'string' ? req.body.raw_text : '';
    const model = typeof req.body?.model === 'string' ? req.body.model : 'gemini-4-hydrogen';
    const priorityLocations =
      typeof req.body?.priority_locations === 'string' ? req.body.priority_locations : '';
    const minConfidence = Math.max(
      0,
      Math.min(100, Math.round(Number(req.body?.min_confidence ?? 0) || 0))
    );
    const groupName =
      typeof req.body?.group_name === 'string' && req.body.group_name.trim()
        ? req.body.group_name.trim().slice(0, 120)
        : 'Grupo Colado Manualmente';
    const groupUrl =
      typeof req.body?.group_url === 'string' && isSafeHttpUrl(req.body.group_url)
        ? req.body.group_url.trim()
        : 'https://www.facebook.com/groups/analise-manual/';

    if (!rawText.trim()) {
      res.status(400).json({ error: 'Cole pelo menos um post para analisar com o Gemini.' });
      return;
    }

    const parsedPosts = parseManualPostsBatch(rawText, groupName, groupUrl).slice(0, 16);
    if (parsedPosts.length === 0) {
      res.status(400).json({ error: 'Nenhum post válido encontrado no texto enviado.' });
      return;
    }

    const indexed = parsedPosts.map((p) => ({
      ...p,
      post_hash: computePostHash(p.group_url, p.raw_text, null),
    }));

    const uniqueMap = new Map(indexed.map((p) => [p.post_hash, p]));
    const uniquePosts = Array.from(uniqueMap.values());
    const unseen = filterUnseenHashes(uniquePosts.map((p) => p.post_hash));
    const toClassify = uniquePosts.filter((p) => unseen.has(p.post_hash));
    const skippedDuplicates = uniquePosts.length - toClassify.length;

    if (toClassify.length === 0) {
      const activeGroups = loadGroups().filter((g) => g.active).length;
      res.json({
        total_submitted: uniquePosts.length,
        duplicates_skipped: skippedDuplicates,
        leads_created: 0,
        results: [],
        message: 'Todos os posts enviados já foram analisados anteriormente (deduplicação ativa).',
        stats: getStats(activeGroups),
      });
      return;
    }

    try {
      const effectiveSearchCriteria =
        req.body?.search_criteria && typeof req.body.search_criteria === 'object'
          ? normalizeSearchCriteria(req.body.search_criteria)
          : loadEffectiveExtensionSettings().searchCriteria;
      const classifications = await classifyPostsWithGemini(toClassify, {
        model,
        priorityLocations,
        searchCriteria: effectiveSearchCriteria,
      });
      markPostsSeen(toClassify.map((p) => p.post_hash));

      let leadsCreated = 0;
      const enriched = classifications.map((item) => {
        const source = uniqueMap.get(item.post_hash);
        const approved = item.is_lead && item.confidence_score >= minConfidence;
        if (approved && source) {
          const insertedId = insertLead({
            post_hash: item.post_hash,
            group_name: source.group_name,
            author_name: source.author_name,
            author_url: null,
            post_url: source.post_url,
            raw_text: source.raw_text,
            intent_type: item.intent_type,
            confidence_score: item.confidence_score,
            property_type: item.property_type,
            location_mentioned: item.location_mentioned,
            budget_mentioned: item.budget_mentioned,
            contact_in_text: item.contact_in_text,
            summary: item.summary,
            suggested_opener: item.suggested_opener,
            status: 'NOVO',
          });
          if (insertedId !== null) {
            leadsCreated += 1;
          }
        }
        return {
          ...item,
          is_lead: approved,
          author_name: source?.author_name ?? 'Membro',
          raw_text: source?.raw_text ?? '',
        };
      });

      const activeGroups = loadGroups().filter((g) => g.active).length;
      res.json({
        total_submitted: uniquePosts.length,
        duplicates_skipped: skippedDuplicates,
        leads_created: leadsCreated,
        results: enriched,
        message: `${toClassify.length} posts analisados pelo Gemini: ${leadsCreated} leads salvos e ${toClassify.length - leadsCreated} ruídos filtrados.`,
        stats: getStats(activeGroups),
      });
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Falha na chamada à API Gemini.',
      });
    }
  });

  app.get('/api/groups', (_req, res) => {
    res.json({ groups: loadGroups() });
  });

  app.post('/api/groups', (req, res) => {
    const validation = validateGroupPayload(req.body ?? {});
    if (!validation.valid || !validation.group) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const groups = loadGroups();
    groups.push(validation.group);
    saveGroups(groups);
    res.status(201).json({ groups });
  });

  app.patch('/api/groups/:index', (req, res) => {
    const idx = Number(req.params.index);
    const groups = loadGroups();
    if (!Number.isInteger(idx) || idx < 0 || idx >= groups.length) {
      res.status(404).json({ error: 'Grupo não encontrado.' });
      return;
    }
    const merged = {
      ...groups[idx],
      ...(req.body ?? {}),
    };
    const validation = validateGroupPayload(merged);
    if (!validation.valid || !validation.group) {
      res.status(400).json({ error: validation.error });
      return;
    }
    groups[idx] = validation.group;
    saveGroups(groups);
    res.json({ groups });
  });

  app.delete('/api/groups/:index', (req, res) => {
    const idx = Number(req.params.index);
    const groups = loadGroups();
    if (!Number.isInteger(idx) || idx < 0 || idx >= groups.length) {
      res.status(404).json({ error: 'Grupo não encontrado.' });
      return;
    }
    groups.splice(idx, 1);
    saveGroups(groups);
    res.json({ groups });
  });

  app.get('/api/python-project/files', (_req, res) => {
    res.json({ files: listPythonProjectFiles() });
  });

  app.get('/api/python-project/file', (req, res) => {
    const relPath = typeof req.query.path === 'string' ? req.query.path : '';
    const file = readPythonProjectFile(relPath);
    if (!file) {
      res.status(404).json({ error: 'Arquivo não encontrado no projeto Python.' });
      return;
    }
    res.json(file);
  });

  app.get('/api/python-project/bundle', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files: getPythonProjectBundle() });
  });

  app.get('/api/python-project/download', async (_req, res) => {
    try {
      const zipBuffer = await buildPythonProjectZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="radar-imobiliario.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.end(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao gerar arquivo ZIP.',
      });
    }
  });

  // ===========================================================================
  // Chrome Extension (Manifest V3) Automatic Background Sync Routes
  // ===========================================================================
  app.use('/api/extension', (req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Radar-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  function resolveAppUrl(req: express.Request): string {
    const queryOrigin = typeof req.query.origin === 'string' ? req.query.origin.trim() : '';
    if (isSafeHttpUrl(queryOrigin)) {
      return queryOrigin.replace(/\/+$/, '');
    }
    if (process.env.APP_URL && isSafeHttpUrl(process.env.APP_URL)) {
      return process.env.APP_URL.replace(/\/+$/, '');
    }
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    return `${proto}://${host}`;
  }

  function loadEffectiveExtensionGroups(): MonitoredGroup[] {
    const mirrored = getConfigValue('extension_groups_json');
    if (mirrored) {
      try {
        const parsed = JSON.parse(mirrored) as MonitoredGroup[];
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fallback to groups.json
      }
    }
    return loadGroups();
  }

  function loadEffectiveExtensionSettings(): {
    geminiModel: string;
    minConfidence: number;
    priorityLocations: string;
    searchCriteria: SearchCriteriaConfig;
  } {
    const raw = getConfigValue('extension_settings_json');
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as {
          geminiModel?: string;
          minConfidence?: number;
          priorityLocations?: string;
          searchCriteria?: Partial<SearchCriteriaConfig>;
        };
        return {
          geminiModel:
            parsed.geminiModel === 'gemini-3.1-flash-lite'
              ? 'gemini-3.1-flash-lite'
              : 'gemini-4-hydrogen',
          minConfidence: Math.max(0, Math.min(100, Math.round(Number(parsed.minConfidence ?? 70)))),
          priorityLocations: String(parsed.priorityLocations ?? '').slice(0, 300),
          searchCriteria: normalizeSearchCriteria(parsed.searchCriteria),
        };
      } catch {
        // Fallback defaults
      }
    }
    return {
      geminiModel: 'gemini-4-hydrogen',
      minConfidence: 70,
      priorityLocations: '',
      searchCriteria: normalizeSearchCriteria(null),
    };
  }

  app.get('/api/search-criteria', (_req, res) => {
    const settings = loadEffectiveExtensionSettings();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      searchCriteria: settings.searchCriteria,
    });
  });

  app.post('/api/search-criteria', (req, res) => {
    const current = loadEffectiveExtensionSettings();
    const nextCriteria = normalizeSearchCriteria(
      (req.body?.searchCriteria ?? req.body) as Partial<SearchCriteriaConfig>
    );
    setConfigValue(
      'extension_settings_json',
      JSON.stringify({
        ...current,
        searchCriteria: nextCriteria,
      })
    );
    res.json({
      ok: true,
      searchCriteria: nextCriteria,
    });
  });

  app.get('/api/extension/meta', (req, res) => {
    const meta = getExtensionSyncMetadata();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token: meta.token,
      last_sync_at: meta.lastSyncAt,
      last_message: meta.lastMessage,
      total_posts_received: meta.totalPostsReceived,
      app_url: resolveAppUrl(req),
    });
  });

  app.post('/api/extension/rotate-token', (_req, res) => {
    const nextToken = rotateExtensionToken();
    res.json({ token: nextToken });
  });

  app.post('/api/extension/sync-mirror', (req, res) => {
    if (Array.isArray(req.body?.groups)) {
      const sanitizedGroups: MonitoredGroup[] = req.body.groups
        .filter((g: unknown): g is MonitoredGroup => Boolean(g && typeof g === 'object'))
        .filter((g: MonitoredGroup) => isValidFacebookGroupUrl(g.url))
        .slice(0, 50)
        .map((g: MonitoredGroup) => ({
          id: g.id,
          name: String(g.name || 'Grupo').trim().slice(0, 120),
          url: String(g.url).trim().slice(0, 400),
          active: Boolean(g.active),
          max_posts: Math.max(1, Math.min(150, Math.round(Number(g.max_posts ?? 100) || 100))),
        }));
      if (sanitizedGroups.length > 0) {
        setConfigValue('extension_groups_json', JSON.stringify(sanitizedGroups));
      }
    }

    if (req.body?.settings && typeof req.body.settings === 'object') {
      const prev = loadEffectiveExtensionSettings();
      const s = req.body.settings as {
        geminiModel?: string;
        minConfidence?: number;
        priorityLocations?: string;
        searchCriteria?: Partial<SearchCriteriaConfig>;
      };
      setConfigValue(
        'extension_settings_json',
        JSON.stringify({
          geminiModel:
            s.geminiModel === 'gemini-3.1-flash-lite'
              ? 'gemini-3.1-flash-lite'
              : 'gemini-4-hydrogen',
          minConfidence: Math.max(0, Math.min(100, Math.round(Number(s.minConfidence ?? 70)))),
          priorityLocations: String(s.priorityLocations ?? '').trim().slice(0, 300),
          searchCriteria: s.searchCriteria
            ? normalizeSearchCriteria(s.searchCriteria)
            : prev.searchCriteria,
        })
      );
    }

    res.json({ ok: true });
  });

  app.get('/api/extension/config', (req, res) => {
    const token = req.headers['x-radar-token'];
    if (!verifyExtensionToken(typeof token === 'string' ? token : '')) {
      res.status(401).json({ error: 'Token de sincronização inválido ou ausente.' });
      return;
    }

    const groups = loadEffectiveExtensionGroups();
    const settings = loadEffectiveExtensionSettings();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      groups,
      settings,
    });
  });

  app.post('/api/extension/ingest', async (req, res) => {
    const token = req.headers['x-radar-token'];
    if (!verifyExtensionToken(typeof token === 'string' ? token : '')) {
      res.status(401).json({ error: 'Token de sincronização inválido ou ausente.' });
      return;
    }

    const groupName =
      typeof req.body?.group_name === 'string' && req.body.group_name.trim()
        ? req.body.group_name.trim().slice(0, 140)
        : 'Grupo do Facebook';
    const groupUrl =
      typeof req.body?.group_url === 'string' && isSafeHttpUrl(req.body.group_url)
        ? req.body.group_url.trim().slice(0, 400)
        : 'https://www.facebook.com/groups/extensao-chrome/';
    const rawPosts = Array.isArray(req.body?.posts) ? req.body.posts.slice(0, 120) : [];

    const normalizedPosts: Array<RawPostInput & { post_hash: string }> = [];
    for (const item of rawPosts) {
      if (!item || typeof item !== 'object') continue;
      const rawText = String((item as { raw_text?: unknown }).raw_text ?? '').trim().slice(0, 4000);
      if (rawText.length < 20) continue;

      const rawAuthor = String((item as { author_name?: unknown }).author_name ?? 'Membro do Grupo')
        .trim()
        .slice(0, 120);
      const rawAuthorUrl = (item as { author_url?: unknown }).author_url;
      const rawPostUrl = (item as { post_url?: unknown }).post_url;
      const rawPublished =
        (item as { published_at?: unknown }).published_at ??
        (item as { created_at?: unknown }).created_at;
      const publishedAt = normalizePublishedAt(rawPublished);
      const postUrl =
        typeof rawPostUrl === 'string' && isSafeHttpUrl(rawPostUrl)
          ? rawPostUrl.trim().slice(0, 400)
          : groupUrl;
      const authorUrl =
        typeof rawAuthorUrl === 'string' && isSafeHttpUrl(rawAuthorUrl)
          ? rawAuthorUrl.trim().slice(0, 400)
          : null;

      normalizedPosts.push({
        group_name: groupName,
        group_url: groupUrl,
        author_name: rawAuthor || 'Membro do Grupo',
        author_url: authorUrl,
        post_url: postUrl,
        raw_text: rawText,
        published_at: publishedAt,
        post_hash: computePostHash(groupUrl, rawText, postUrl),
      });
    }

    const uniqueMap = new Map(normalizedPosts.map((p) => [p.post_hash, p]));
    const uniquePosts = Array.from(uniqueMap.values());

    if (uniquePosts.length === 0) {
      res.json({
        posts_received: 0,
        posts_new: 0,
        leads_created: 0,
        message: 'Nenhum post válido (>= 20 caracteres) recebido neste grupo.',
      });
      return;
    }

    const backfilledDates = backfillLeadPublishedAt(uniquePosts);
    const unseenHashes = filterUnseenHashes(uniquePosts.map((p) => p.post_hash));
    const newPosts = uniquePosts.filter((p) => unseenHashes.has(p.post_hash));

    if (newPosts.length === 0) {
      const dateNote =
        backfilledDates > 0
          ? ` (${backfilledDates} lead(s) existente(s) atualizados com a data original do post)`
          : '';
      const msg = `Extensão Chrome (${groupName}): ${uniquePosts.length} posts já constavam na deduplicação (0 chamadas Gemini)${dateNote}.`;
      recordExtensionSyncEvent({ postsReceived: uniquePosts.length, leadsCreated: 0, message: msg });
      res.json({
        posts_received: uniquePosts.length,
        posts_new: 0,
        leads_created: 0,
        message: msg,
      });
      return;
    }

    const runId = startScanRun();
    const settings = loadEffectiveExtensionSettings();

    try {
      const classifications = await classifyPostsWithGemini(newPosts, {
        model: settings.geminiModel,
        priorityLocations: settings.priorityLocations,
        searchCriteria: settings.searchCriteria,
      });

      markPostsSeen(Array.from(unseenHashes));

      let leadsCreated = 0;
      for (const result of classifications) {
        const source = uniqueMap.get(result.post_hash);
        if (!source) continue;
        const isQualified = result.is_lead && result.confidence_score >= settings.minConfidence;

        if (isQualified) {
          const insertedId = insertLead({
            post_hash: result.post_hash,
            group_name: source.group_name,
            author_name: source.author_name,
            author_url: source.author_url ?? null,
            post_url: source.post_url,
            raw_text: source.raw_text,
            intent_type: result.intent_type,
            confidence_score: result.confidence_score,
            property_type: result.property_type,
            location_mentioned: result.location_mentioned,
            budget_mentioned: result.budget_mentioned,
            contact_in_text: result.contact_in_text,
            summary: result.summary,
            suggested_opener: result.suggested_opener,
            status: 'NOVO',
            published_at: source.published_at ?? null,
          });
          if (insertedId !== null) {
            leadsCreated += 1;
          }
        }

        enqueueCloudSyncItem({
          postHash: result.post_hash,
          isLead: isQualified,
          payload: {
            post_hash: result.post_hash,
            group_name: source.group_name,
            author_name: source.author_name,
            author_url: source.author_url ?? null,
            post_url: source.post_url,
            raw_text: source.raw_text,
            intent_type: result.intent_type,
            confidence_score: result.confidence_score,
            property_type: result.property_type,
            location_mentioned: result.location_mentioned,
            budget_mentioned: result.budget_mentioned,
            contact_in_text: result.contact_in_text,
            summary: result.summary,
            suggested_opener: result.suggested_opener,
            status: 'NOVO',
            published_at: source.published_at ?? null,
          },
        });
      }

      const isLocalAgentSource =
        req.body?.source === 'local-agent' ||
        String(req.header('user-agent') || '').includes('RadarImobiliarioLocalAgent');
      const sourceLabel = isLocalAgentSource ? 'Agente Local' : 'Extensão Chrome';
      const msg = `${sourceLabel} (${groupName}): ${uniquePosts.length} posts lidos, ${newPosts.length} novos avaliados pelo Gemini e ${leadsCreated} leads qualificados.`;
      finishScanRun({
        runId,
        status: 'COMPLETED',
        postsCollected: uniquePosts.length,
        postsNew: newPosts.length,
        leadsCreated,
        message: msg,
      });
      recordExtensionSyncEvent({
        postsReceived: uniquePosts.length,
        leadsCreated,
        message: msg,
      });

      res.json({
        posts_received: uniquePosts.length,
        posts_new: newPosts.length,
        leads_created: leadsCreated,
        message: msg,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Erro na classificação Gemini.';
      finishScanRun({
        runId,
        status: 'ERROR',
        postsCollected: uniquePosts.length,
        postsNew: newPosts.length,
        leadsCreated: 0,
        message: errMsg,
      });
      res.status(422).json({ error: errMsg });
    }
  });

  app.get('/api/extension/pending', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: listPendingCloudSyncItems() });
  });

  app.post('/api/extension/ack', (req, res) => {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n))
      : [];
    ackCloudSyncItems(ids);
    res.json({ ok: true });
  });

  app.get('/api/extension/bundle', (req, res) => {
    const appUrl = resolveAppUrl(req);
    const syncToken = getOrCreateExtensionToken();
    const groups = loadEffectiveExtensionGroups();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      app_url: appUrl,
      files: buildChromeExtensionFiles({ appUrl, syncToken, groups }),
    });
  });

  app.get('/api/extension/download', async (req, res) => {
    try {
      const appUrl = resolveAppUrl(req);
      const syncToken = getOrCreateExtensionToken();
      const groups = loadEffectiveExtensionGroups();
      const zipBuffer = await buildChromeExtensionZip({ appUrl, syncToken, groups });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="matchscraper-extensao-chrome.zip"'
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.end(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao gerar ZIP da extensão Chrome.',
      });
    }
  });

  // ===========================================================================
  // Cloud Direct Facebook GraphQL Routes (Zero Chrome Extension Required)
  // ===========================================================================
  app.get('/api/cloud-fb/session', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getCloudFacebookSessionStatus());
  });

  app.post('/api/cloud-fb/session', async (req, res) => {
    try {
      const cookies = typeof req.body?.cookies === 'string' ? req.body.cookies : '';
      const curl = typeof req.body?.curl === 'string' ? req.body.curl : '';
      const fbDtsg = typeof req.body?.fb_dtsg === 'string' ? req.body.fb_dtsg : '';

      const result = await configureCloudFacebookSession({ cookies, curl, fbDtsg });
      res.json({
        ok: true,
        ...result.status,
        message: result.verifiedNotice,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Não foi possível configurar a sessão na nuvem.',
      });
    }
  });

  app.delete('/api/cloud-fb/session', (_req, res) => {
    const status = clearCloudFacebookSession();
    res.json({
      ok: true,
      ...status,
      message: 'Sessão do Facebook removida da memória do servidor.',
    });
  });

  app.get('/api/cloud-fb/scan/status', (_req, res) => {
    const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active).length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...cloudScanState,
      session: getCloudFacebookSessionStatus(),
      stats: getStats(activeGroups),
      last_scan: getLastScanRun(),
    });
  });

  app.post('/api/cloud-fb/scan/cancel', (_req, res) => {
    if (!cloudScanState.running) {
      res.json({ ok: true, running: false });
      return;
    }
    cloudScanCancelRequested = true;
    cloudScanState.progressText =
      'Cancelamento solicitado — encerrando a varredura na nuvem com segurança...';
    res.json({ ok: true, running: true });
  });

  app.get('/api/cloud-scheduler', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...getCloudSchedulerConfig(),
      apify_configured: isApifyConfigured(),
    });
  });

  app.post('/api/cloud-scheduler', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const intervalMinutes = normalizeSchedulerInterval(req.body?.interval_minutes ?? req.body?.intervalMinutes);
    const nextRunAt = enabled
      ? new Date(Date.now() + intervalMinutes * 60_000).toISOString()
      : '';
    const updated = setCloudSchedulerConfig({
      enabled,
      intervalMinutes,
      nextRunAt,
    });
    res.json({
      ok: true,
      ...updated,
      apify_configured: isApifyConfigured(),
      local_agent_connected: isLocalAgentConnected(),
    });
  });

  // ===========================================================================
  // Local Residential-IP Agent Routes (Zero Extension, Zero F12, Zero Apify)
  // ===========================================================================
  const LOCAL_AGENT_TTL_MS = 25_000;
  let localAgentState = {
    lastSeenAt: 0,
    agentHost: '' as string,
    running: false,
    pendingTrigger: false,
    cancelRequested: false,
    progressText: '' as string,
    lastError: null as string | null,
    lastFinishedAt: null as string | null,
  };

  function isLocalAgentConnected(): boolean {
    return localAgentState.lastSeenAt > 0 && Date.now() - localAgentState.lastSeenAt <= LOCAL_AGENT_TTL_MS;
  }

  app.get('/api/local-agent/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const connected = isLocalAgentConnected();
    const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active).length;
    res.json({
      connected,
      agent_host: connected ? localAgentState.agentHost || 'Seu computador' : null,
      last_seen_at: localAgentState.lastSeenAt ? new Date(localAgentState.lastSeenAt).toISOString() : null,
      running: connected ? localAgentState.running : false,
      pending_trigger: connected ? localAgentState.pendingTrigger : false,
      progress_text: localAgentState.progressText,
      last_error: localAgentState.lastError,
      last_finished_at: localAgentState.lastFinishedAt,
      scheduler: getCloudSchedulerConfig(),
      stats: getStats(activeGroups),
      last_scan: getLastScanRun(),
    });
  });

  app.get('/api/local-agent/poll', (req, res) => {
    const token = req.header('x-radar-token');
    if (!verifyExtensionToken(token)) {
      res.status(401).json({ error: 'Token de sincronização inválido.' });
      return;
    }

    const host = typeof req.query.host === 'string' ? req.query.host.trim().slice(0, 80) : '';
    const peekOnly = req.query.peek === '1';

    localAgentState.lastSeenAt = Date.now();
    if (host) {
      localAgentState.agentHost = host;
    }

    let triggerScan = false;
    if (!peekOnly && localAgentState.pendingTrigger) {
      triggerScan = true;
      localAgentState.pendingTrigger = false;
      localAgentState.running = true;
      localAgentState.lastError = null;
    }

    const sched = getCloudSchedulerConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      trigger_scan: triggerScan,
      cancel_requested: localAgentState.cancelRequested,
      scheduler_enabled: sched.enabled,
      interval_minutes: sched.intervalMinutes,
    });
  });

  app.post('/api/local-agent/progress', (req, res) => {
    const token = req.header('x-radar-token');
    if (!verifyExtensionToken(token)) {
      res.status(401).json({ error: 'Token de sincronização inválido.' });
      return;
    }

    localAgentState.lastSeenAt = Date.now();
    if (typeof req.body?.agent_host === 'string' && req.body.agent_host.trim()) {
      localAgentState.agentHost = req.body.agent_host.trim().slice(0, 80);
    }
    if (typeof req.body?.running === 'boolean') {
      localAgentState.running = req.body.running;
    }
    if (typeof req.body?.progress_text === 'string') {
      localAgentState.progressText = req.body.progress_text.trim().slice(0, 320);
    }
    if (typeof req.body?.error === 'string' && req.body.error.trim()) {
      localAgentState.lastError = req.body.error.trim().slice(0, 320);
    } else if (req.body?.error === null) {
      localAgentState.lastError = null;
    }
    if (req.body?.finished === true) {
      localAgentState.running = false;
      localAgentState.pendingTrigger = false;
      localAgentState.cancelRequested = false;
      localAgentState.lastFinishedAt = new Date().toISOString();
    }

    res.json({ ok: true });
  });

  app.post('/api/local-agent/trigger', (_req, res) => {
    if (!isLocalAgentConnected()) {
      res.status(409).json({
        error:
          'Agente Local não detectado rodando no seu computador. Baixe o pacote em Configurações e dê dois cliques em "Iniciar_Radar.bat" (Windows) ou "Iniciar_Radar.command" (Mac).',
      });
      return;
    }
    localAgentState.pendingTrigger = true;
    localAgentState.cancelRequested = false;
    localAgentState.running = true;
    localAgentState.lastError = null;
    localAgentState.progressText = 'Comando enviado ao Agente Local no seu computador (aguardando início)...';
    res.json({ ok: true, status: 'queued' });
  });

  app.post('/api/local-agent/cancel', (_req, res) => {
    localAgentState.cancelRequested = true;
    localAgentState.pendingTrigger = false;
    localAgentState.progressText = 'Cancelamento enviado ao Agente Local...';
    res.json({ ok: true });
  });

  app.get('/api/local-agent/bundle', (req, res) => {
    try {
      const appUrl = resolveAppUrl(req);
      const token = getOrCreateExtensionToken();
      const sched = getCloudSchedulerConfig();
      const groups = loadEffectiveExtensionGroups().map((g) => ({
        name: g.name,
        url: g.url,
        active: Boolean(g.active),
        max_posts: Number(g.max_posts) || 100,
      }));
      const files = buildLocalAgentFiles({
        appUrl,
        syncToken: token,
        intervalMinutes: sched.intervalMinutes,
        groups,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        folder: 'radar-imobiliario-agente-local',
        app_url: appUrl,
        files,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao preparar arquivos do Agente Local.',
      });
    }
  });

  app.get('/api/local-agent/download', async (req, res) => {
    try {
      const appUrl = resolveAppUrl(req);
      const token = getOrCreateExtensionToken();
      const sched = getCloudSchedulerConfig();
      const groups = loadEffectiveExtensionGroups().map((g) => ({
        name: g.name,
        url: g.url,
        active: Boolean(g.active),
        max_posts: Number(g.max_posts) || 100,
      }));
      const zipBuffer = await buildLocalAgentZip({
        appUrl,
        syncToken: token,
        intervalMinutes: sched.intervalMinutes,
        groups,
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="radar-imobiliario-agente-local.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao gerar o ZIP do Agente Local.',
      });
    }
  });

  function launchCloudScanJob(params: {
    activeGroups: MonitoredGroup[];
    model: string;
    minConfidence: number;
    priorityLocations: string;
    externalSeenHashes?: Set<string>;
    triggerSource: 'manual' | 'scheduler';
  }): { jobId: string } {
    const {
      activeGroups,
      model,
      minConfidence,
      priorityLocations,
      externalSeenHashes = new Set<string>(),
      triggerSource,
    } = params;

    const useApify = isApifyConfigured();
    const jobId = `cloud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    cloudScanCancelRequested = false;
    scanRunning = true;
    cloudScanState = {
      running: true,
      jobId,
      status: 'running',
      progressText: useApify
        ? `Apify Cloud: iniciando coleta automática em ${activeGroups.length} grupo(s)...`
        : `Iniciando varredura na nuvem em ${activeGroups.length} grupo(s)...`,
      groupsScanned: 0,
      totalGroups: activeGroups.length,
      postsCollected: 0,
      postsNew: 0,
      leadsCreated: 0,
      cancelled: false,
      loginRequired: false,
      ipBlocked: false,
      checkpointDetected: false,
      error: null,
      message: null,
      finishedAt: null,
    };

    const runId = startScanRun();

    // Launch background async cloud scan without blocking HTTP response
    (async () => {
      const groupErrors: string[] = [];
      let anyLoginRequired = false;
      let anyIpBlocked = false;
      let anyCheckpoint = false;

      try {
        for (let i = 0; i < activeGroups.length; i++) {
          if (cloudScanCancelRequested) {
            cloudScanState.cancelled = true;
            break;
          }

          const group = activeGroups[i];
          const stepLabel = `${i + 1}/${activeGroups.length}`;
          cloudScanState.progressText = useApify
            ? `Apify Cloud · Grupo ${stepLabel} ("${group.name}"): iniciando coleta...`
            : `Nuvem · Grupo ${stepLabel} ("${group.name}"): conectando via GraphQL...`;

          const scraped = useApify
            ? await scrapeFacebookGroupWithApify(group, {
                shouldStop: () => cloudScanCancelRequested,
                onProgress: (text) => {
                  cloudScanState.progressText = `Grupo ${stepLabel} — ${text}`;
                },
              })
            : await scrapeFacebookGroupInCloud(group, {
                shouldStop: () => cloudScanCancelRequested,
                onProgress: (text) => {
                  cloudScanState.progressText = `Nuvem · Grupo ${stepLabel} — ${text}`;
                },
              });

          if (scraped.checkpointDetected) {
            anyCheckpoint = true;
            cloudScanState.checkpointDetected = true;
            groupErrors.push(scraped.error || 'Checkpoint de segurança detectado.');
            break;
          }
          if (scraped.loginRequired) {
            anyLoginRequired = true;
            cloudScanState.loginRequired = true;
          }
          if (scraped.ipBlocked) {
            anyIpBlocked = true;
            cloudScanState.ipBlocked = true;
          }
          if (scraped.error) {
            groupErrors.push(scraped.error);
          }

          cloudScanState.groupsScanned += 1;

          const posts = scraped.posts || [];
          if (posts.length === 0) {
            continue;
          }

          const indexed = posts.map((p) => {
            const postUrl = isSafeHttpUrl(p.post_url) ? p.post_url : group.url;
            const postId = extractPostId(postUrl) || p.post_id || null;
            const rawDate =
              (p as { published_at?: unknown }).published_at ??
              (p as { created_at?: unknown }).created_at ??
              null;
            return {
              group_name: group.name,
              group_url: group.url,
              author_name: p.author_name || 'Membro do Grupo',
              author_url: isSafeHttpUrl(p.author_url) ? p.author_url : null,
              post_url: postUrl,
              raw_text: p.raw_text.slice(0, 4000),
              published_at: normalizePublishedAt(rawDate),
              post_hash: computePostHash(group.url, p.raw_text, postId),
            };
          });

          const uniqueMap = new Map(indexed.map((p) => [p.post_hash, p]));
          const uniquePosts = Array.from(uniqueMap.values());
          cloudScanState.postsCollected += uniquePosts.length;
          backfillLeadPublishedAt(uniquePosts);

          const unseenLocal = filterUnseenHashes(uniquePosts.map((p) => p.post_hash));
          const unseenPosts = uniquePosts.filter(
            (p) => unseenLocal.has(p.post_hash) && !externalSeenHashes.has(p.post_hash)
          );

          if (unseenPosts.length === 0) {
            continue;
          }

          cloudScanState.postsNew += unseenPosts.length;

          // Classify unseen posts in safe chunks of 25
          const CHUNK_SIZE = 25;
          for (let offset = 0; offset < unseenPosts.length; offset += CHUNK_SIZE) {
            if (cloudScanCancelRequested) {
              cloudScanState.cancelled = true;
              break;
            }
            const chunk = unseenPosts.slice(offset, offset + CHUNK_SIZE);
            const doneCount = Math.min(offset + chunk.length, unseenPosts.length);
            cloudScanState.progressText = `Grupo ${stepLabel} ("${group.name}"): classificando ${doneCount}/${unseenPosts.length} posts inéditos no Gemini AI...`;

            try {
              const classifications = await classifyPostsWithGemini(chunk, {
                model,
                priorityLocations,
                searchCriteria: loadEffectiveExtensionSettings().searchCriteria,
              });
              markPostsSeen(chunk.map((p) => p.post_hash));

              for (const item of classifications) {
                const source = uniqueMap.get(item.post_hash);
                const approved = item.is_lead && item.confidence_score >= minConfidence;
                if (source) {
                  enqueueCloudSyncItem({
                    postHash: item.post_hash,
                    isLead: approved,
                    payload: {
                      post_hash: item.post_hash,
                      group_name: source.group_name,
                      author_name: source.author_name,
                      author_url: source.author_url ?? null,
                      post_url: source.post_url,
                      raw_text: source.raw_text,
                      intent_type: item.intent_type,
                      confidence_score: item.confidence_score,
                      property_type: item.property_type,
                      location_mentioned: item.location_mentioned,
                      budget_mentioned: item.budget_mentioned,
                      contact_in_text: item.contact_in_text,
                      summary: item.summary,
                      suggested_opener: item.suggested_opener,
                      status: 'NOVO',
                      published_at: source.published_at ?? null,
                    },
                  });
                }

                if (approved && source) {
                  const insertedId = insertLead({
                    post_hash: item.post_hash,
                    group_name: source.group_name,
                    author_name: source.author_name,
                    author_url: source.author_url,
                    post_url: source.post_url,
                    raw_text: source.raw_text,
                    intent_type: item.intent_type,
                    confidence_score: item.confidence_score,
                    property_type: item.property_type,
                    location_mentioned: item.location_mentioned,
                    budget_mentioned: item.budget_mentioned,
                    contact_in_text: item.contact_in_text,
                    summary: item.summary,
                    suggested_opener: item.suggested_opener,
                    status: 'NOVO',
                    published_at: source.published_at ?? null,
                  });
                  if (insertedId !== null) {
                    cloudScanState.leadsCreated += 1;
                  }
                }
              }
            } catch (err) {
              groupErrors.push(
                err instanceof Error
                  ? err.message
                  : `Erro na classificação Gemini de "${group.name}".`
              );
            }
          }
        }

        const hadFatalBlock =
          cloudScanState.postsCollected === 0 &&
          (anyCheckpoint || anyLoginRequired || anyIpBlocked || groupErrors.length > 0);

        if (hadFatalBlock) {
          const errText =
            groupErrors[0] ||
            'Não foi possível coletar posts na nuvem. Verifique se APIFY_API_TOKEN está configurado em Settings > Secrets.';
          cloudScanState.status = 'error';
          cloudScanState.error = errText;
          cloudScanState.message = errText;
          finishScanRun({
            runId,
            status: anyCheckpoint ? 'CHECKPOINT' : 'ERROR',
            postsCollected: 0,
            postsNew: 0,
            leadsCreated: 0,
            checkpointAlert: anyCheckpoint,
            message: errText,
          });
        } else {
          const modeLabel =
            triggerSource === 'scheduler'
              ? 'Varredura automática concluída:'
              : cloudScanState.cancelled
                ? 'Varredura na nuvem cancelada — parcial:'
                : 'Nuvem concluída:';
          const partialNote = groupErrors.length > 0 ? ` (aviso: ${groupErrors[0]})` : '';
          const summaryMsg = `${modeLabel} ${cloudScanState.groupsScanned} grupo(s) varrido(s), ${cloudScanState.postsCollected} post(s) lido(s), ${cloudScanState.postsNew} inédito(s) avaliado(s) pelo Gemini e ${cloudScanState.leadsCreated} novo(s) lead(s) qualificado(s).${partialNote}`;

          cloudScanState.status = cloudScanState.cancelled ? 'cancelled' : 'completed';
          cloudScanState.message = summaryMsg;
          cloudScanState.progressText = summaryMsg;
          finishScanRun({
            runId,
            status: 'COMPLETED',
            postsCollected: cloudScanState.postsCollected,
            postsNew: cloudScanState.postsNew,
            leadsCreated: cloudScanState.leadsCreated,
            message: summaryMsg,
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Erro inesperado na varredura na nuvem.';
        cloudScanState.status = 'error';
        cloudScanState.error = errMsg;
        cloudScanState.message = errMsg;
        finishScanRun({
          runId,
          status: 'ERROR',
          postsCollected: cloudScanState.postsCollected,
          postsNew: cloudScanState.postsNew,
          leadsCreated: cloudScanState.leadsCreated,
          message: errMsg,
        });
      } finally {
        cloudScanState.running = false;
        cloudScanState.finishedAt = new Date().toISOString();
        scanRunning = false;
      }
    })();

    return { jobId };
  }

  app.post('/api/cloud-fb/scan', (req, res) => {
    if (cloudScanState.running) {
      res.status(409).json({
        error: 'Já existe uma varredura na nuvem em andamento.',
        jobId: cloudScanState.jobId,
      });
      return;
    }

    const apifyReady = isApifyConfigured();
    const sessionReady = getCloudFacebookSessionStatus().connected;
    if (!apifyReady && !sessionReady) {
      res.status(400).json({
        error:
          'Configure a chave gratuita APIFY_API_TOKEN em Settings > Secrets para ativar a coleta automática na nuvem (sem F12 e sem extensões). Veja o passo a passo em Configurações.',
      });
      return;
    }

    const bodyGroups: MonitoredGroup[] = Array.isArray(req.body?.groups)
      ? req.body.groups
          .filter((g: unknown): g is MonitoredGroup => Boolean(g && typeof g === 'object'))
          .filter((g: MonitoredGroup) => g.active !== false && isValidFacebookGroupUrl(g.url))
          .slice(0, 50)
          .map((g: MonitoredGroup) => ({
            id: g.id,
            name: String(g.name || 'Grupo').trim().slice(0, 120),
            url: String(g.url).trim().slice(0, 400),
            active: true,
            max_posts: Math.max(1, Math.min(150, Math.round(Number(g.max_posts ?? 100) || 100))),
          }))
      : [];

    const activeGroups =
      bodyGroups.length > 0
        ? bodyGroups
        : loadEffectiveExtensionGroups().filter((g) => g.active);

    if (activeGroups.length === 0) {
      res.status(400).json({
        error: 'Ative pelo menos um grupo na aba Grupos antes de iniciar a varredura.',
      });
      return;
    }

    const effectiveSettings = loadEffectiveExtensionSettings();
    const model =
      req.body?.settings?.geminiModel === 'gemini-3.1-flash-lite'
        ? 'gemini-3.1-flash-lite'
        : req.body?.settings?.geminiModel === 'gemini-4-hydrogen'
          ? 'gemini-4-hydrogen'
          : effectiveSettings.geminiModel;
    const minConfidence =
      req.body?.settings?.minConfidence !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(req.body.settings.minConfidence) || 0)))
        : effectiveSettings.minConfidence;
    const priorityLocations =
      typeof req.body?.settings?.priorityLocations === 'string'
        ? req.body.settings.priorityLocations.trim().slice(0, 300)
        : effectiveSettings.priorityLocations;

    const externalSeenHashes = new Set<string>(
      Array.isArray(req.body?.seen_hashes)
        ? req.body.seen_hashes.filter((h: unknown): h is string => typeof h === 'string')
        : []
    );

    const { jobId } = launchCloudScanJob({
      activeGroups,
      model,
      minConfidence,
      priorityLocations,
      externalSeenHashes,
      triggerSource: 'manual',
    });

    res.status(202).json({
      ok: true,
      jobId,
      status: 'running',
      engine: apifyReady ? 'apify-cloud' : 'direct-graphql',
    });
  });

  // ===========================================================================
  // 100% Local Desktop Mode (Full Project ZIP + Real Chrome/Edge Login & Scan)
  // ===========================================================================
  let localBrowserCancelRequested = false;
  let localBrowserScanState: {
    running: boolean;
    jobId: string | null;
    status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
    progressText: string;
    groupsScanned: number;
    totalGroups: number;
    postsCollected: number;
    postsNew: number;
    leadsCreated: number;
    error: string | null;
    message: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  } = {
    running: false,
    jobId: null,
    status: 'idle',
    progressText: '',
    groupsScanned: 0,
    totalGroups: 0,
    postsCollected: 0,
    postsNew: 0,
    leadsCreated: 0,
    error: null,
    message: null,
    startedAt: null,
    finishedAt: null,
  };

  function launchLocalBrowserScanJob(params: {
    activeGroups: MonitoredGroup[];
    model: string;
    minConfidence: number;
    priorityLocations: string;
    externalSeenHashes?: Set<string>;
    triggerSource: 'manual' | 'scheduler';
  }): { jobId: string } {
    const {
      activeGroups,
      model,
      minConfidence,
      priorityLocations,
      externalSeenHashes = new Set<string>(),
      triggerSource,
    } = params;

    const jobId = `local_browser_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    localBrowserCancelRequested = false;
    scanRunning = true;
    localBrowserScanState = {
      running: true,
      jobId,
      status: 'running',
      progressText: `Iniciando navegador local para varrer ${activeGroups.length} grupo(s)...`,
      groupsScanned: 0,
      totalGroups: activeGroups.length,
      postsCollected: 0,
      postsNew: 0,
      leadsCreated: 0,
      error: null,
      message: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };

    const runId = startScanRun();

    void (async () => {
      const groupErrors: string[] = [];
      let anyCheckpoint = false;

      try {
        for (let idx = 0; idx < activeGroups.length; idx++) {
          if (localBrowserCancelRequested) break;
          const group = activeGroups[idx];

          localBrowserScanState.progressText = `Grupo ${idx + 1}/${activeGroups.length}: abrindo "${group.name}" no seu navegador local...`;

          const scraped = await scrapeGroupInLocalBrowser({
            group,
            shouldCancel: () => localBrowserCancelRequested,
            onProgress: (text) => {
              localBrowserScanState.progressText = `Grupo ${idx + 1}/${activeGroups.length}: ${text}`;
            },
          });

          localBrowserScanState.groupsScanned = idx + 1;

          if (scraped.checkpoint) anyCheckpoint = true;
          if (scraped.error) {
            groupErrors.push(scraped.error);
          }

          const posts = scraped.posts;
          if (posts.length === 0) continue;

          const uniqueByHash = new Map<
            string,
            {
              post_hash: string;
              group_name: string;
              author_name: string;
              author_url: string | null;
              post_url: string;
              raw_text: string;
              published_at: string | null;
            }
          >();

          for (const p of posts) {
            const hash = computePostHash(group.url, p.raw_text, p.post_url);
            if (!uniqueByHash.has(hash)) {
              uniqueByHash.set(hash, {
                post_hash: hash,
                group_name: group.name,
                author_name: p.author_name || 'Membro do grupo',
                author_url: p.author_url ?? null,
                post_url: p.post_url || group.url,
                raw_text: p.raw_text,
                published_at: normalizePublishedAt(p.published_at),
              });
            }
          }

          const allPosts = Array.from(uniqueByHash.values());
          localBrowserScanState.postsCollected += allPosts.length;
          backfillLeadPublishedAt(allPosts);

          const unseenLocal = filterUnseenHashes(allPosts.map((p) => p.post_hash));
          const newPosts = allPosts.filter(
            (p) => unseenLocal.has(p.post_hash) && !externalSeenHashes.has(p.post_hash)
          );
          if (newPosts.length === 0) continue;

          localBrowserScanState.postsNew += newPosts.length;
          localBrowserScanState.progressText = `Grupo ${idx + 1}/${activeGroups.length} ("${group.name}"): classificando ${newPosts.length} post(s) inédito(s) no Gemini AI...`;

          const classified = await classifyPostsWithGemini(
            newPosts.map((p) => ({
              post_hash: p.post_hash,
              group_name: p.group_name,
              group_url: group.url,
              author_name: p.author_name,
              author_url: p.author_url,
              post_url: p.post_url,
              raw_text: p.raw_text,
            })),
            {
              model,
              priorityLocations,
              searchCriteria: loadEffectiveExtensionSettings().searchCriteria,
            }
          );

          markPostsSeen(newPosts.map((p) => p.post_hash));
          const byHash = new Map(newPosts.map((p) => [p.post_hash, p]));

          for (const result of classified) {
            const source = byHash.get(result.post_hash);
            if (!source) continue;
            const isQualified = result.is_lead && result.confidence_score >= minConfidence;

            if (isQualified) {
              const insertedId = insertLead({
                post_hash: result.post_hash,
                group_name: source.group_name,
                author_name: source.author_name,
                author_url: source.author_url,
                post_url: source.post_url,
                raw_text: source.raw_text,
                intent_type: result.intent_type,
                confidence_score: result.confidence_score,
                property_type: result.property_type,
                location_mentioned: result.location_mentioned,
                budget_mentioned: result.budget_mentioned,
                contact_in_text: result.contact_in_text,
                summary: result.summary,
                suggested_opener: result.suggested_opener,
                status: 'NOVO',
                published_at: source.published_at ?? null,
              });
              if (insertedId !== null) {
                localBrowserScanState.leadsCreated += 1;
              }
            }

            enqueueCloudSyncItem({
              postHash: result.post_hash,
              isLead: isQualified,
              payload: {
                post_hash: result.post_hash,
                group_name: source.group_name,
                author_name: source.author_name,
                author_url: source.author_url,
                post_url: source.post_url,
                raw_text: source.raw_text,
                intent_type: result.intent_type,
                confidence_score: result.confidence_score,
                property_type: result.property_type,
                location_mentioned: result.location_mentioned,
                budget_mentioned: result.budget_mentioned,
                contact_in_text: result.contact_in_text,
                summary: result.summary,
                suggested_opener: result.suggested_opener,
                status: 'NOVO',
                published_at: source.published_at ?? null,
              },
            });
          }
        }

        if (localBrowserScanState.postsCollected === 0 && groupErrors.length > 0) {
          const errText = groupErrors[0];
          localBrowserScanState.status = 'error';
          localBrowserScanState.error = errText;
          localBrowserScanState.message = errText;
          finishScanRun({
            runId,
            status: anyCheckpoint ? 'CHECKPOINT' : 'ERROR',
            postsCollected: 0,
            postsNew: 0,
            leadsCreated: 0,
            checkpointAlert: anyCheckpoint,
            message: errText,
          });
        } else {
          const prefix =
            triggerSource === 'scheduler'
              ? 'Varredura automática local concluída:'
              : localBrowserCancelRequested
                ? 'Varredura local cancelada — parcial:'
                : 'Varredura local concluída:';
          const warn = groupErrors.length > 0 ? ` (aviso: ${groupErrors[0]})` : '';
          const msg = `${prefix} ${localBrowserScanState.groupsScanned} grupo(s) varrido(s), ${localBrowserScanState.postsCollected} post(s) lido(s), ${localBrowserScanState.postsNew} inédito(s) avaliado(s) pelo Gemini e ${localBrowserScanState.leadsCreated} novo(s) lead(s) qualificado(s).${warn}`;
          localBrowserScanState.status = localBrowserCancelRequested ? 'cancelled' : 'completed';
          localBrowserScanState.message = msg;
          localBrowserScanState.progressText = msg;
          finishScanRun({
            runId,
            status: 'COMPLETED',
            postsCollected: localBrowserScanState.postsCollected,
            postsNew: localBrowserScanState.postsNew,
            leadsCreated: localBrowserScanState.leadsCreated,
            message: msg,
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Erro inesperado na varredura local.';
        localBrowserScanState.status = 'error';
        localBrowserScanState.error = errMsg;
        localBrowserScanState.message = errMsg;
        finishScanRun({
          runId,
          status: 'ERROR',
          postsCollected: localBrowserScanState.postsCollected,
          postsNew: localBrowserScanState.postsNew,
          leadsCreated: localBrowserScanState.leadsCreated,
          message: errMsg,
        });
      } finally {
        localBrowserScanState.running = false;
        localBrowserScanState.finishedAt = new Date().toISOString();
        scanRunning = false;
      }
    })();

    return { jobId };
  }

  app.get('/api/local-project/download', async (_req, res) => {
    try {
      const groups = loadEffectiveExtensionGroups();
      const zipBuffer = await buildFullLocalProjectZip(undefined, { groups });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="radar-imobiliario-local.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.end(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao gerar o ZIP completo do Radar Local.',
      });
    }
  });

  app.get('/api/local-extension/status', (req, res) => {
    const isDesktop = !process.env.K_SERVICE && (process.platform === 'win32' || process.platform === 'darwin' || getLocalBrowserStatus().is_local_desktop);
    const folderReady = fs.existsSync(path.join(LOCAL_EXTENSION_DIR, 'manifest.json'));
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      is_local_desktop: isDesktop,
      folder_path: LOCAL_EXTENSION_DIR,
      folder_ready: folderReady,
      extension_version: '2.2.0',
      app_url: resolveAppUrl(req),
      gemini_configured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
      scheduler: getCloudSchedulerConfig(),
    });
  });

  app.post('/api/local-extension/prepare', (req, res) => {
    const isDesktop = !process.env.K_SERVICE && (process.platform === 'win32' || process.platform === 'darwin' || getLocalBrowserStatus().is_local_desktop);
    const appUrl = resolveAppUrl(req);
    const syncToken = getOrCreateExtensionToken();
    const groups = loadEffectiveExtensionGroups();

    try {
      const { dir, filesWritten } = writeLocalExtensionFolder({
        appUrl,
        syncToken,
        groups,
      });

      let openedExplorer = false;
      if (isDesktop && req.body?.open_folder !== false) {
        try {
          if (process.platform === 'win32') {
            const child = spawn('explorer.exe', [dir], {
              detached: true,
              stdio: 'ignore',
              shell: false,
            });
            child.unref();
            openedExplorer = true;
          } else if (process.platform === 'darwin') {
            const child = spawn('open', [dir], {
              detached: true,
              stdio: 'ignore',
              shell: false,
            });
            child.unref();
            openedExplorer = true;
          }
        } catch {
          openedExplorer = false;
        }
      }

      res.json({
        ok: true,
        is_local_desktop: isDesktop,
        folder_path: dir,
        files_written: filesWritten,
        opened_explorer: openedExplorer,
        message: openedExplorer
          ? 'Pasta "extensao-chrome" atualizada e aberta no Explorador de Arquivos! Agora carregue essa pasta uma única vez em chrome://extensions.'
          : 'Pasta "extensao-chrome" pronta! Carregue essa pasta uma única vez em chrome://extensions.',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Não foi possível preparar a pasta da extensão.',
      });
    }
  });

  app.get('/api/local-browser/status', (_req, res) => {
    const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active).length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...getLocalBrowserStatus(),
      scan: localBrowserScanState,
      gemini_configured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
      scheduler: getCloudSchedulerConfig(),
      stats: getStats(activeGroups),
      last_scan: getLastScanRun(),
    });
  });

  app.post('/api/local-browser/connect', async (_req, res) => {
    try {
      const status = await openFacebookLoginBrowser();
      res.json({
        ok: true,
        status,
        message:
          'Janela do navegador aberta em facebook.com! Faça login normalmente lá e depois clique em "Verificar Login" aqui no Radar.',
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Não foi possível abrir o navegador local.',
      });
    }
  });

  app.post('/api/local-browser/verify', async (_req, res) => {
    try {
      const result = await verifyFacebookLoginSession();
      res.json({
        ok: result.connected,
        ...result,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Não foi possível verificar o login do Facebook.',
      });
    }
  });

  app.post('/api/local-browser/disconnect', async (_req, res) => {
    try {
      const status = await disconnectFacebookSession();
      res.json({
        ok: true,
        status,
        message: 'Sessão local do Facebook removida deste computador.',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Erro ao desconectar sessão local.',
      });
    }
  });

  app.post('/api/local-browser/scan', (req, res) => {
    const browserStatus = getLocalBrowserStatus();
    if (!browserStatus.is_local_desktop) {
      res.status(400).json({
        error:
          'A varredura local com navegador real funciona quando o Radar está rodando no seu computador. Baixe o Projeto Completo Local (.zip) em Configurações e abra Iniciar_Radar_Local.bat.',
      });
      return;
    }

    if (localBrowserScanState.running) {
      res.status(409).json({
        error: 'Já existe uma varredura local em andamento.',
        jobId: localBrowserScanState.jobId,
      });
      return;
    }

    const bodyGroups: MonitoredGroup[] = Array.isArray(req.body?.groups)
      ? req.body.groups
          .filter((g: unknown): g is MonitoredGroup => Boolean(g && typeof g === 'object'))
          .filter((g: MonitoredGroup) => g.active !== false && isValidFacebookGroupUrl(g.url))
          .slice(0, 50)
          .map((g: MonitoredGroup) => ({
            id: g.id,
            name: String(g.name || 'Grupo').trim().slice(0, 120),
            url: String(g.url).trim().slice(0, 400),
            active: true,
            max_posts: Math.max(1, Math.min(150, Math.round(Number(g.max_posts ?? 100) || 100))),
          }))
      : [];

    const activeGroups =
      bodyGroups.length > 0
        ? bodyGroups
        : loadEffectiveExtensionGroups().filter((g) => g.active);

    if (activeGroups.length === 0) {
      res.status(400).json({
        error: 'Ative pelo menos um grupo na aba Grupos antes de iniciar a varredura.',
      });
      return;
    }

    const effectiveSettings = loadEffectiveExtensionSettings();
    const model =
      req.body?.settings?.geminiModel === 'gemini-3.1-flash-lite'
        ? 'gemini-3.1-flash-lite'
        : req.body?.settings?.geminiModel === 'gemini-4-hydrogen'
          ? 'gemini-4-hydrogen'
          : effectiveSettings.geminiModel;
    const minConfidence =
      req.body?.settings?.minConfidence !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(req.body.settings.minConfidence) || 0)))
        : effectiveSettings.minConfidence;
    const priorityLocations =
      typeof req.body?.settings?.priorityLocations === 'string'
        ? req.body.settings.priorityLocations.trim().slice(0, 300)
        : effectiveSettings.priorityLocations;

    const externalSeenHashes = new Set<string>(
      Array.isArray(req.body?.seen_hashes)
        ? req.body.seen_hashes.filter((h: unknown): h is string => typeof h === 'string')
        : []
    );

    const { jobId } = launchLocalBrowserScanJob({
      activeGroups,
      model,
      minConfidence,
      priorityLocations,
      externalSeenHashes,
      triggerSource: 'manual',
    });

    res.status(202).json({ ok: true, jobId, status: 'running' });
  });

  app.get('/api/local-browser/scan/status', (_req, res) => {
    const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active).length;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...localBrowserScanState,
      browser: getLocalBrowserStatus(),
      stats: getStats(activeGroups),
      last_scan: getLastScanRun(),
    });
  });

  app.post('/api/local-browser/scan/cancel', (_req, res) => {
    if (!localBrowserScanState.running) {
      res.json({ ok: true, running: false });
      return;
    }
    localBrowserCancelRequested = true;
    localBrowserScanState.progressText = 'Cancelando varredura local com segurança...';
    res.json({ ok: true, running: true });
  });

  // Automatic background scheduler (runs local Chrome/Edge scan on desktop or Apify in cloud)
  setInterval(() => {
    try {
      if (cloudScanState.running || localBrowserScanState.running || scanRunning) return;
      const sched = getCloudSchedulerConfig();
      if (!sched.enabled) return;

      const now = Date.now();
      const nextDue = sched.nextRunAt ? Date.parse(sched.nextRunAt) : 0;
      if (Number.isFinite(nextDue) && nextDue > now) return;

      const activeGroups = loadEffectiveExtensionGroups().filter((g) => g.active);
      if (activeGroups.length === 0) return;

      const effectiveSettings = loadEffectiveExtensionSettings();
      const localBrowser = getLocalBrowserStatus();

      if (localBrowser.is_local_desktop && localBrowser.session_connected) {
        setCloudSchedulerConfig({
          lastAutoRunAt: new Date(now).toISOString(),
          nextRunAt: new Date(now + sched.intervalMinutes * 60_000).toISOString(),
        });
        launchLocalBrowserScanJob({
          activeGroups,
          model: effectiveSettings.geminiModel,
          minConfidence: effectiveSettings.minConfidence,
          priorityLocations: effectiveSettings.priorityLocations,
          triggerSource: 'scheduler',
        });
        return;
      }

      if (!isApifyConfigured()) return;
      setCloudSchedulerConfig({
        lastAutoRunAt: new Date(now).toISOString(),
        nextRunAt: new Date(now + sched.intervalMinutes * 60_000).toISOString(),
      });

      launchCloudScanJob({
        activeGroups,
        model: effectiveSettings.geminiModel,
        minConfidence: effectiveSettings.minConfidence,
        priorityLocations: effectiveSettings.priorityLocations,
        triggerSource: 'scheduler',
      });
    } catch {
      // Never crash background scheduler tick
    }
  }, 60_000).unref();

  // Ensure any /api/* 404 or middleware error (e.g. body-parser) always returns JSON, never HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Rota de API não encontrada.' });
  });
  app.use(
    '/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const msg = err instanceof Error ? err.message : 'Erro interno no processamento da API.';
      res.status(400).json({ error: msg });
    }
  );

  if (IS_PROD) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`MatchScraper server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
