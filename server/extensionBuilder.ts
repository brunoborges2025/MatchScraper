import JSZip from 'jszip';
import type { MonitoredGroup } from '../src/types/radar';

export interface ExtensionFileEntry {
  path: string;
  content: string;
}

function normalizeAppOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'http://localhost:3000';
  }
}

export function buildChromeExtensionFiles(params: {
  appUrl: string;
  syncToken: string;
  groups: MonitoredGroup[];
}): ExtensionFileEntry[] {
  const appOrigin = normalizeAppOrigin(params.appUrl);

  const matchPatterns = Array.from(
    new Set([`${appOrigin}/*`, 'https://*.run.app/*', 'http://localhost:3000/*'])
  );

  const manifest = {
    manifest_version: 3,
    name: 'MatchScraper — Captura Automática',
    version: '2.2.0',
    description:
      'Extrai automaticamente posts dos seus grupos do Facebook (inclusive privados) via sessão autenticada no Chrome e envia ao MatchScraper.',
    permissions: ['tabs', 'scripting', 'storage', 'alarms'],
    host_permissions: [
      'https://www.facebook.com/*',
      'https://m.facebook.com/*',
      'https://web.facebook.com/*',
      ...matchPatterns,
    ],
    background: {
      service_worker: 'background.js',
    },
    content_scripts: [
      {
        matches: matchPatterns,
        js: ['bridge.js'],
        run_at: 'document_idle',
        all_frames: true,
      },
    ],
    action: {
      default_popup: 'popup.html',
      default_title: 'MatchScraper — Captura Automática',
    },
  };

  const defaultConfig = {
    appUrl: appOrigin,
    syncToken: params.syncToken,
    autoIntervalMinutes: 60,
    groups: params.groups.map((g) => ({
      name: g.name,
      url: g.url,
      active: Boolean(g.active),
      max_posts: Math.max(1, Math.min(150, Number(g.max_posts) || 100)),
    })),
  };

  const backgroundJs = `const ALARM_NAME = 'radar_imobiliario_auto_sync';
const SYNC_LOCK_TTL_MS = 420000;
const DEFAULT_GROUP_FEED_DOC_ID = '25716860671307636';
let activeCancelFlag = false;

async function loadBundleDefaults() {
  const resp = await fetch(chrome.runtime.getURL('config.json'));
  return resp.json();
}

async function loadConfig() {
  const stored = await chrome.storage.local.get([
    'appUrl',
    'syncToken',
    'autoIntervalMinutes',
    'groups',
  ]);
  const defaults = await loadBundleDefaults();

  const normalized = {
    appUrl: String(stored.appUrl || defaults.appUrl || '').replace(/\\/+$/, ''),
    syncToken: String(stored.syncToken || defaults.syncToken || ''),
    autoIntervalMinutes:
      stored.autoIntervalMinutes !== undefined
        ? Number(stored.autoIntervalMinutes)
        : Number(defaults.autoIntervalMinutes ?? 60),
    groups:
      Array.isArray(stored.groups) && stored.groups.length > 0
        ? stored.groups
        : Array.isArray(defaults.groups)
          ? defaults.groups
          : [],
  };

  await chrome.storage.local.set(normalized);
  return normalized;
}

async function configureAlarm(intervalMinutes) {
  await chrome.alarms.clear(ALARM_NAME);
  if (intervalMinutes && Number(intervalMinutes) >= 10) {
    chrome.alarms.create(ALARM_NAME, {
      periodInMinutes: Number(intervalMinutes),
    });
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await loadConfig();
  await chrome.storage.local.set({ syncStartedAt: 0 });
  await configureAlarm(cfg.autoIntervalMinutes);
});

chrome.runtime.onStartup.addListener(async () => {
  const cfg = await loadConfig();
  await chrome.storage.local.set({ syncStartedAt: 0 });
  await configureAlarm(cfg.autoIntervalMinutes);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    runAutomaticSync({ deliverDirectly: true }).catch((err) => {
      console.error('[Radar Imobiliário] Erro na sincronização agendada:', err);
    });
  }
});

// Long-lived MV3 Port handler: keeps Service Worker alive and streams live per-group progress!
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'radar-sync') return;

  let disconnected = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });

  const safePost = (payload) => {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch {
      disconnected = true;
    }
  };

  port.onMessage.addListener((msg) => {
    if (msg?.type === 'CANCEL_STREAM_SYNC') {
      activeCancelFlag = true;
      safePost({
        type: 'PROGRESS',
        requestId: msg.requestId,
        text: 'Cancelamento solicitado — encerrando com segurança e preservando o que já foi coletado...',
      });
      return;
    }

    if (msg?.type === 'START_STREAM_SYNC') {
      const requestId = msg.requestId;
      activeCancelFlag = false;
      const keepAliveTimer = setInterval(() => {
        safePost({ type: 'HEARTBEAT', requestId });
      }, 10000);

      runAutomaticSync({
        overrideGroups: Array.isArray(msg.groups) ? msg.groups : undefined,
        deliverDirectly: false,
        shouldStop: () => activeCancelFlag,
        onProgress: (text) => {
          safePost({ type: 'PROGRESS', requestId, text });
        },
        onGroupBatch: (batch, meta) => {
          safePost({
            type: 'GROUP_BATCH',
            requestId,
            batch,
            groupIndex: meta.groupIndex,
            totalGroups: meta.totalGroups,
          });
        },
      })
        .then((result) => {
          clearInterval(keepAliveTimer);
          safePost({
            type: 'DONE',
            requestId,
            ok: true,
            cancelled: Boolean(result.cancelled),
            groupsScanned: result.groupsScanned,
            postsCollected: result.postsCollected,
            message: result.message,
          });
        })
        .catch((err) => {
          clearInterval(keepAliveTimer);
          safePost({
            type: 'DONE',
            requestId,
            ok: false,
            error: err?.message || String(err),
          });
        });
    }
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'SYNC_GROUPS_FROM_APP') {
    (async () => {
      const updates = {};
      if (Array.isArray(message.groups) && message.groups.length > 0) {
        updates.groups = message.groups;
      }
      if (typeof message.appUrl === 'string' && message.appUrl.startsWith('http')) {
        updates.appUrl = message.appUrl.replace(/\\/+$/, '');
      }
      if (typeof message.syncToken === 'string' && message.syncToken.length >= 20) {
        updates.syncToken = message.syncToken;
      }
      if (Object.keys(updates).length > 0) {
        await chrome.storage.local.set(updates);
      }
      const { pendingUploads } = await chrome.storage.local.get(['pendingUploads']);
      sendResponse({
        ok: true,
        pendingUploads: Array.isArray(pendingUploads) ? pendingUploads : [],
      });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message?.type === 'CLEAR_PENDING_UPLOADS') {
    chrome.storage.local
      .set({ pendingUploads: [] })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message?.type === 'CANCEL_SYNC') {
    activeCancelFlag = true;
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === 'RUN_SYNC_NOW') {
    activeCancelFlag = false;
    runAutomaticSync({ deliverDirectly: true, shouldStop: () => activeCancelFlag })
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message?.type === 'UPDATE_CONFIG') {
    (async () => {
      const next = {
        appUrl: String(message.appUrl || '').trim().replace(/\\/+$/, ''),
        syncToken: String(message.syncToken || '').trim(),
        autoIntervalMinutes: Number(message.autoIntervalMinutes ?? 0),
      };
      await chrome.storage.local.set(next);
      await configureAlarm(next.autoIntervalMinutes);
      sendResponse({ ok: true, config: next });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (message?.type === 'GET_STATUS') {
    (async () => {
      const cfg = await loadConfig();
      const state = await chrome.storage.local.get([
        'syncStartedAt',
        'lastSyncAt',
        'lastMessage',
        'lastError',
        'lastGroupsCount',
        'lastLeadsCreated',
      ]);
      const isSyncing =
        Boolean(state.syncStartedAt) && Date.now() - Number(state.syncStartedAt) < SYNC_LOCK_TTL_MS;
      sendResponse({ ok: true, config: cfg, state: { ...state, isSyncing } });
    })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function buildChronologicalGroupUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('sorting_setting')) {
      parsed.searchParams.set('sorting_setting', 'CHRONOLOGICAL');
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  try {
    const current = await chrome.tabs.get(tabId);
    if (current?.status === 'complete') return current;
  } catch {
    return null;
  }

  return new Promise((resolve) => {
    let finished = false;
    const finish = (tab) => {
      if (finished) return;
      finished = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve(tab);
    };

    const listener = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish(tab);
      }
    };

    const timer = setTimeout(async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        finish(tab);
      } catch {
        finish(null);
      }
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function safeFetchJson(url, options) {
  const res = await fetch(url, options);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const bodyText = await res.text();
  const looksHtml =
    !contentType.includes('application/json') ||
    bodyText.trim().startsWith('<');

  if (looksHtml) {
    return { ok: false, proxyBlocked: true, status: res.status, data: null };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return { ok: false, proxyBlocked: true, status: res.status, data: null };
  }

  return { ok: res.ok, proxyBlocked: false, status: res.status, data: parsed };
}

async function relayBatchesToOpenAppTab(batches) {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id) continue;
      const url = tab.url || '';
      const isCandidate =
        url.includes('aistudio.google.com') ||
        url.includes('.run.app') ||
        url.includes('localhost:3000');
      if (!isCandidate) continue;

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'RADAR_RELAY_INGEST',
          batches,
        });
        if (response?.ok) {
          return response;
        }
      } catch {
        // Tab does not host our bridge frame
      }
    }
  } catch {
    // Ignore tab query errors
  }
  return null;
}

// Executed in MAIN world inside the logged-in Facebook group tab to read session tokens,
// resolve numeric group_id (even for slug URLs), and detect live Relay doc_id
function inspectGroupSessionInPage(fallbackUrl) {
  const currentHref = String(window.location.href || '').toLowerCase();
  if (currentHref.includes('/checkpoint') || currentHref.includes('/two_step_verification')) {
    return { checkpointDetected: true, loginRequired: false };
  }
  if (currentHref.includes('/login')) {
    return { checkpointDetected: false, loginRequired: true };
  }
  const loginForm = document.querySelector('form[action*="login"], input[name="pass"]');
  if (loginForm && !document.querySelector('div[role="feed"], div[role="main"]')) {
    return { checkpointDetected: false, loginRequired: true };
  }

  const safeRequire = (modName) => {
    try {
      if (typeof window.require === 'function') {
        return window.require(modName);
      }
    } catch {
      // module unavailable
    }
    return null;
  };

  let html = '';
  try {
    html = document.documentElement ? document.documentElement.innerHTML : '';
  } catch {
    html = '';
  }

  // 1. Resolve numeric group ID (URL first, then HTML/Relay scripts)
  let groupId = null;
  const candidateUrls = [String(window.location.href || ''), String(fallbackUrl || '')];
  for (const u of candidateUrls) {
    const m =
      u.match(/\\/groups\\/(\\d+)/) ||
      u.match(/group_id=(\\d+)/) ||
      u.match(/gid=(\\d+)/);
    if (m && m[1]) {
      groupId = m[1];
      break;
    }
  }
  if (!groupId && html) {
    const htmlPatterns = [
      /fb:\\/\\/group\\/(\\d+)/,
      /fb:\\/\\/group\\/\\?id=(\\d+)/,
      /"group_id"\\s*:\\s*"(\\d+)"/,
      /"groupID"\\s*:\\s*"(\\d+)"/,
      /"__typename"\\s*:\\s*"Group"\\s*,\\s*"id"\\s*:\\s*"(\\d+)"/,
    ];
    for (const re of htmlPatterns) {
      const m = html.match(re);
      if (m && m[1]) {
        groupId = m[1];
        break;
      }
    }
  }

  // 2. Resolve logged-in c_user / USER_ID
  let userId = null;
  const currentUserMod = safeRequire('CurrentUserInitialData');
  if (currentUserMod && (currentUserMod.USER_ID || currentUserMod.ACCOUNT_ID)) {
    const idVal = String(currentUserMod.USER_ID || currentUserMod.ACCOUNT_ID);
    if (idVal && idVal !== '0') userId = idVal;
  }
  if (!userId) {
    const cMatch = String(document.cookie || '').match(/(?:^|;\\s*)c_user=(\\d+)/);
    if (cMatch && cMatch[1]) userId = cMatch[1];
  }
  if (!userId && html) {
    const uMatch =
      html.match(/"USER_ID"\\s*:\\s*"(\\d+)"/) ||
      html.match(/"ACCOUNT_ID"\\s*:\\s*"(\\d+)"/) ||
      html.match(/"actorID"\\s*:\\s*"(\\d+)"/);
    if (uMatch && uMatch[1] && uMatch[1] !== '0') userId = uMatch[1];
  }

  // 3. Resolve fb_dtsg CSRF token
  let fbDtsg = null;
  const dtsgMod = safeRequire('DTSGInitialData') || safeRequire('DTSGInitData');
  if (dtsgMod && typeof dtsgMod.token === 'string' && dtsgMod.token) {
    fbDtsg = dtsgMod.token;
  }
  if (!fbDtsg) {
    const input = document.querySelector('input[name="fb_dtsg"]');
    if (input && input.value) fbDtsg = String(input.value);
  }
  if (!fbDtsg && html) {
    const dtsgPatterns = [
      /\\["DTSGInitialData",\\[\\],\\{"token":"([^"]+)"/,
      /\\["DTSGInitData",\\[\\],\\{"token":"([^"]+)"/,
      /"dtsg"\\s*:\\s*\\{"token"\\s*:\\s*"([^"]+)"/,
      /name="fb_dtsg"\\s+value="([^"]+)"/,
      /"fb_dtsg"\\s*:\\s*"([^"]+)"/,
    ];
    for (const re of dtsgPatterns) {
      const m = html.match(re);
      if (m && m[1]) {
        fbDtsg = m[1];
        break;
      }
    }
  }

  // 4. Resolve optional LSD token
  let lsd = null;
  const lsdMod = safeRequire('LSD');
  if (lsdMod && typeof lsdMod.token === 'string' && lsdMod.token) {
    lsd = lsdMod.token;
  }
  if (!lsd && html) {
    const lsdMatch =
      html.match(/\\["LSD",\\[\\],\\{"token":"([^"]+)"/) ||
      html.match(/"lsd"\\s*:\\s*"([^"]+)"/);
    if (lsdMatch && lsdMatch[1]) lsd = lsdMatch[1];
  }

  // 5. Auto-discover live GroupsCometFeedRegularStoriesPaginationQuery doc_id if loaded
  let liveDocId = null;
  const relayOpNames = [
    'GroupsCometFeedRegularStoriesPaginationQuery_facebookRelayOperation',
    'GroupsCometFeedRegularStoriesPaginationQuery$Parameters',
  ];
  for (const opName of relayOpNames) {
    const mod = safeRequire(opName);
    if (typeof mod === 'string' && /^\\d{10,25}$/.test(mod)) {
      liveDocId = mod;
      break;
    }
    if (mod && typeof mod.id === 'string' && /^\\d{10,25}$/.test(mod.id)) {
      liveDocId = mod.id;
      break;
    }
    if (mod && mod.params && typeof mod.params.id === 'string' && /^\\d{10,25}$/.test(mod.params.id)) {
      liveDocId = mod.params.id;
      break;
    }
  }

  return {
    checkpointDetected: false,
    loginRequired: !userId && !fbDtsg && Boolean(loginForm),
    groupId,
    userId,
    fbDtsg,
    lsd,
    liveDocId,
  };
}

// Executed inside the logged-in Facebook tab to fetch ONE GraphQL pagination page directly
async function fetchGraphqlGroupPageInPage(params) {
  const { groupId, groupUrl, userId, fbDtsg, lsd, docId, cursor } = params || {};

  function cleanText(input) {
    return String(input || '')
      .replace(/[\\u034f\\u200b\\u200c\\u200d\\ufeff]/g, '')
      .replace(/\\s+/g, ' ')
      .trim();
  }

  function getPath(obj, path) {
    let curr = obj;
    for (const key of path) {
      if (!curr || typeof curr !== 'object') return undefined;
      curr = curr[key];
    }
    return curr;
  }

  function parseBlocks(rawText) {
    const cleaned = String(rawText || '').replace(/^\\s*for\\s*\\(;;\\);/, '').trim();
    if (!cleaned) return [];
    const blocks = [];

    const lines = cleaned.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
    let parsedAnyLine = false;
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      try {
        const obj = JSON.parse(line);
        parsedAnyLine = true;
        if (obj && typeof obj === 'object') {
          if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
            const copy = { ...obj.data };
            delete copy.errors;
            delete copy.extensions;
            blocks.push(copy);
          } else if (obj.node || obj.group || obj.page_info) {
            const copy = { ...obj };
            delete copy.errors;
            delete copy.extensions;
            blocks.push(copy);
          }
        }
      } catch {
        // fall through to balanced scanner
      }
    }

    if (blocks.length > 0 || parsedAnyLine) return blocks;

    let idxCursor = 0;
    const len = cleaned.length;
    while (idxCursor < len) {
      const idx = cleaned.indexOf('"data"', idxCursor);
      if (idx === -1) break;
      const braceStart = cleaned.indexOf('{', idx);
      if (braceStart === -1) break;

      let depth = 0;
      let inStr = false;
      let escaped = false;
      let closed = false;

      for (let j = braceStart; j < len; j++) {
        const ch = cleaned[j];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\\\' && inStr) {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inStr = !inStr;
          continue;
        }
        if (inStr) continue;

        if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            try {
              const parsed = JSON.parse(cleaned.slice(braceStart, j + 1));
              if (parsed && typeof parsed === 'object') {
                delete parsed.errors;
                delete parsed.extensions;
                blocks.push(parsed);
              }
            } catch {
              // ignore malformed block
            }
            idxCursor = j + 1;
            closed = true;
            break;
          }
        }
      }
      if (!closed) break;
    }

    return blocks;
  }

  function isReelOrVideo(node) {
    if (!node || (node.__typename && node.__typename !== 'Story')) return false;
    const attachments = Array.isArray(node.attachments) ? node.attachments : [];
    for (const att of attachments) {
      if (!att || typeof att !== 'object') continue;
      const media = att.media || null;
      const stylesMedia = getPath(att, ['styles', 'attachment', 'media']) || null;
      for (const m of [media, stylesMedia]) {
        if (!m || typeof m !== 'object') continue;
        if (m.__typename === 'Video' || JSON.stringify(m).toLowerCase().includes('reel')) {
          return true;
        }
      }
      const subNodes = getPath(att, ['all_subattachments', 'nodes']);
      if (Array.isArray(subNodes)) {
        for (const sub of subNodes) {
          const m = sub && sub.media;
          if (m && (m.__typename === 'Video' || JSON.stringify(m).toLowerCase().includes('reel'))) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function extractPost(node) {
    if (!node || typeof node !== 'object') return null;

    const textCandidates = [
      getPath(node, ['comet_sections', 'content', 'story', 'message', 'text']),
      getPath(node, ['comet_sections', 'content', 'story', 'comet_sections', 'message', 'story', 'message', 'text']),
      getPath(node, ['comet_sections', 'content', 'story', 'comet_sections', 'message_container', 'story', 'message', 'text']),
      getPath(node, ['message', 'text']),
      getPath(node, ['comet_sections', 'content', 'story', 'attached_story', 'message', 'text']),
    ];

    let rawText = '';
    for (const c of textCandidates) {
      if (typeof c === 'string' && c.trim().length > 0) {
        rawText = cleanText(c);
        break;
      }
    }

    if (isReelOrVideo(node) && rawText.length < 35) return null;
    if (rawText.length < 15) return null;

    const actorCandidates = [
      (getPath(node, ['comet_sections', 'content', 'story', 'actors']) || [])[0],
      (getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'actor_photo', 'story', 'actors']) || [])[0],
      (Array.isArray(node.actors) ? node.actors : [])[0],
    ];

    let authorName = 'Membro do Grupo';
    let authorUrl = null;
    for (const actor of actorCandidates) {
      if (!actor || typeof actor !== 'object') continue;
      if (typeof actor.name === 'string' && actor.name.trim().length >= 2) {
        authorName = cleanText(actor.name).slice(0, 120);
      }
      const u = actor.url || actor.profile_url;
      if (typeof u === 'string' && u.startsWith('http')) {
        authorUrl = u.split('?')[0];
      }
      if (authorName !== 'Membro do Grupo') break;
    }

    const postIdRaw = node.post_id || getPath(node, ['comet_sections', 'content', 'story', 'post_id']);
    const postId = postIdRaw ? String(postIdRaw) : '';
    const permalink =
      (typeof node.permalink_url === 'string' && node.permalink_url) ||
      (typeof node.wwwURL === 'string' && node.wwwURL) ||
      (typeof getPath(node, ['comet_sections', 'content', 'story', 'wwwURL']) === 'string'
        ? getPath(node, ['comet_sections', 'content', 'story', 'wwwURL'])
        : '');

    const cleanGroupUrl = String(groupUrl || window.location.href.split('?')[0]).replace(/\\/+$/, '');
    const postUrl = permalink
      ? permalink.split('&__cft__')[0]
      : postId
        ? cleanGroupUrl + '/posts/' + postId + '/'
        : cleanGroupUrl;

    const rawCreationCandidates = [
      node.creation_time,
      getPath(node, ['comet_sections', 'timestamp', 'story', 'creation_time']),
      getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'metadata', 0, 'story', 'creation_time']),
      getPath(node, ['comet_sections', 'context_layout', 'story', 'comet_sections', 'metadata', 1, 'story', 'creation_time']),
      getPath(node, ['comet_sections', 'content', 'story', 'creation_time']),
      getPath(node, ['comet_sections', 'context_layout', 'story', 'creation_time']),
    ];
    function toEpochNum(val) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 1000000000 && val < 4102444800000) {
        return val;
      }
      if (typeof val === 'string' && /^\\d{10,13}$/.test(val.trim())) {
        const n = Number(val.trim());
        if (n > 1000000000 && n < 4102444800000) return n;
      }
      return null;
    }

    function findDeepCreationTime(obj, depth) {
      if (!obj || typeof obj !== 'object' || depth > 7) return null;
      if (Array.isArray(obj)) {
        for (const item of obj) {
          const found = findDeepCreationTime(item, depth + 1);
          if (found) return found;
        }
        return null;
      }
      const direct =
        toEpochNum(obj.creation_time) ||
        toEpochNum(obj.creationTime) ||
        toEpochNum(obj.publish_time) ||
        toEpochNum(obj.publishTime);
      if (direct) return direct;
      for (const key of Object.keys(obj)) {
        if (key === 'attachments' || key === 'feedback' || key === 'comments') continue;
        const found = findDeepCreationTime(obj[key], depth + 1);
        if (found) return found;
      }
      return null;
    }

    let creationEpoch = null;
    for (const c of rawCreationCandidates) {
      const parsed = toEpochNum(c);
      if (parsed) {
        creationEpoch = parsed;
        break;
      }
    }
    if (!creationEpoch) {
      creationEpoch = findDeepCreationTime(node, 0);
    }
    const publishedAtIso = creationEpoch
      ? new Date(creationEpoch > 1e12 ? creationEpoch : creationEpoch * 1000).toISOString()
      : null;

    return {
      post_id: postId || postUrl,
      author_name: authorName,
      author_url: authorUrl,
      post_url: postUrl,
      raw_text: rawText.slice(0, 4000),
      created_at: creationEpoch,
      published_at: publishedAtIso,
    };
  }

  const variables = {
    count: 5,
    cursor: cursor || null,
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
    id: String(groupId),
  };

  const body = new URLSearchParams({
    av: String(userId || '0'),
    __user: String(userId || '0'),
    __a: '1',
    __comet_req: '15',
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: 'GroupsCometFeedRegularStoriesPaginationQuery',
    server_timestamps: 'true',
    fb_dtsg: String(fbDtsg || ''),
    doc_id: String(docId),
    variables: JSON.stringify(variables),
  });
  if (lsd) {
    body.set('lsd', String(lsd));
  }

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    'X-FB-Friendly-Name': 'GroupsCometFeedRegularStoriesPaginationQuery',
  };
  if (lsd) {
    headers['X-FB-LSD'] = String(lsd);
  }

  try {
    const res = await fetch('https://www.facebook.com/api/graphql/', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: body.toString(),
    });

    const text = await res.text();
    const snippet = text.slice(0, 600).toLowerCase();

    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return { ok: false, status: res.status, rateLimited: true, posts: [], nextCursor: null };
    }
    if (snippet.includes('checkpoint') || snippet.includes('two_step_verification')) {
      return { ok: false, status: res.status, checkpointDetected: true, posts: [], nextCursor: null };
    }
    if (snippet.includes('login_required') || snippet.includes('you must log in')) {
      return { ok: false, status: res.status, loginRequired: true, posts: [], nextCursor: null };
    }

    const blocks = parseBlocks(text);
    const stories = [];
    let nextCursor = null;

    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const node = block.node;
      if (node && typeof node === 'object') {
        if (node.__typename === 'Story') {
          stories.push(node);
        } else if (node.__typename === 'Group' || node.group_feed) {
          const edges = (node.group_feed && Array.isArray(node.group_feed.edges)) ? node.group_feed.edges : [];
          for (const e of edges) {
            if (e && e.node && (e.node.__typename === 'Story' || e.node.post_id || e.node.comet_sections)) {
              stories.push(e.node);
            }
          }
          const pi = node.group_feed && node.group_feed.page_info;
          if (pi && pi.has_next_page && pi.end_cursor) nextCursor = pi.end_cursor;
        }
      }
      if (block.group && block.group.group_feed) {
        const edges = Array.isArray(block.group.group_feed.edges) ? block.group.group_feed.edges : [];
        for (const e of edges) {
          if (e && e.node && (e.node.__typename === 'Story' || e.node.post_id || e.node.comet_sections)) {
            stories.push(e.node);
          }
        }
        const pi = block.group.group_feed.page_info;
        if (pi && pi.has_next_page && pi.end_cursor) nextCursor = pi.end_cursor;
      }
      if (block.page_info && block.page_info.has_next_page && block.page_info.end_cursor) {
        nextCursor = block.page_info.end_cursor;
      }
    }

    const posts = [];
    for (const story of stories) {
      try {
        const extracted = extractPost(story);
        if (extracted) posts.push(extracted);
      } catch {
        // skip malformed story node
      }
    }

    return {
      ok: res.ok && blocks.length > 0,
      status: res.status,
      storiesCount: stories.length,
      posts,
      nextCursor,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.message || String(err),
      posts: [],
      nextCursor: null,
    };
  }
}

// Executed step-by-step inside the visible Facebook group reader window (DOM fallback engine)
async function harvestOneScrollStepInPage(maxPosts, resetState) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const limit = Math.max(1, Math.min(150, Number(maxPosts) || 100));

  const currentHref = window.location.href.toLowerCase();
  if (currentHref.includes('/checkpoint') || currentHref.includes('/two_step_verification')) {
    return { checkpointDetected: true, loginRequired: false, newPosts: [], totalCount: 0 };
  }
  if (currentHref.includes('/login')) {
    return { checkpointDetected: false, loginRequired: true, newPosts: [], totalCount: 0 };
  }

  const loginForm = document.querySelector('form[action*="login"], input[name="pass"]');
  if (loginForm && !document.querySelector('div[role="feed"], div[role="main"] div[role="article"]')) {
    return { checkpointDetected: false, loginRequired: true, newPosts: [], totalCount: 0 };
  }

  if (resetState || !window.__radarHarvestState) {
    window.__radarHarvestState = {
      seenKeys: {},
      totalCount: 0,
    };
    // Wait up to 6s on first step for Facebook group feed to render
    for (let w = 0; w < 12; w++) {
      if (
        document.querySelector(
          'div[role="feed"] div[role="article"], div[role="feed"] > div, div[role="main"] div[role="article"]'
        )
      ) {
        break;
      }
      await wait(500);
    }
  }

  const state = window.__radarHarvestState;

  function cleanFacebookText(input) {
    return String(input || '')
      .replace(/[\\u034f\\u200b\\u200c\\u200d\\ufeff]/g, '')
      .replace(/\\b[A-Za-z0-9]{22,}\\b/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim();
  }

  const UI_NOISE_EXACT = new Set([
    'ver mais',
    'see more',
    'ver menos',
    'curtir',
    'like',
    'comentar',
    'comment',
    'compartilhar',
    'share',
    'enviar',
    'send',
    'responder',
    'reply',
    'seguir',
    'follow',
    'participar',
    'join',
    'escreva algo...',
    'write something...',
    'escreva um comentário...',
    'escreva um comentario...',
    'write a comment...',
    'mais relevantes',
    'most relevant',
    'todos os comentários',
    'all comments',
    'foto/vídeo',
    'vídeo ao vivo',
    'enquete',
    'publicação anônima',
    'membro anônimo',
  ]);

  function isUiNoiseLine(text) {
    const lower = text.toLowerCase().trim();
    if (!lower) return true;
    if (UI_NOISE_EXACT.has(lower)) return true;
    if (
      /^\\d+\\s*(comentário|comentários|compartilhamento|compartilhamentos|curtida|curtidas|min|h|d|sem)\\b/i.test(
        lower
      )
    ) {
      return true;
    }
    if (
      lower.startsWith('todos os comentários') ||
      lower.startsWith('mais relevantes') ||
      lower.startsWith('ver mais comentários') ||
      lower.startsWith('ver todos os') ||
      lower.startsWith('escreva um comentário') ||
      lower.startsWith('escreva uma resposta') ||
      lower.startsWith('todas as reações')
    ) {
      return true;
    }
    return false;
  }

  function isComposerCard(el) {
    if (el.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"]')) {
      return false;
    }
    const hasPostPermalink = Boolean(
      el.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="multi_permalinks="]')
    );
    if (hasPostPermalink) return false;
    const txt = cleanFacebookText(el.innerText || '').toLowerCase();
    return (
      txt.includes('escreva algo') ||
      txt.includes('write something') ||
      txt.includes('criar publicação') ||
      txt.includes('create a public post')
    );
  }

  function getPostContainers() {
    const ordered = [];
    const seenEl = new Set();

    const feedRoot =
      document.querySelector('div[role="feed"]') ||
      document.querySelector('div[role="main"]') ||
      document.body;

    const ACTION_SELECTOR = [
      'div[role="button"][aria-label="Comentar"]',
      'div[role="button"][aria-label="Deixe um comentário"]',
      'div[role="button"][aria-label="Comment"]',
      'div[role="button"][aria-label="Leave a comment"]',
      'div[role="button"][aria-label="Compartilhar"]',
      'div[role="button"][aria-label="Share"]',
    ].join(', ');

    const MESSAGE_SELECTOR = [
      '[data-ad-rendering-role="story_message"]',
      '[data-ad-preview="message"]',
      '[data-ad-comet-preview="message"]',
    ].join(', ');

    const isSinglePostBoundary = (candidate) => {
      if (!candidate || candidate === document.body || candidate === document.documentElement) {
        return false;
      }
      if (candidate === feedRoot) return false;
      // Stop before an ancestor that wraps 2+ distinct post message blocks or 2+ comment bars
      const msgCount = candidate.querySelectorAll(MESSAGE_SELECTOR).length;
      if (msgCount > 1) return false;
      const commentBars = candidate.querySelectorAll(
        'div[role="button"][aria-label="Comentar"], div[role="button"][aria-label="Deixe um comentário"], div[role="button"][aria-label="Comment"], div[role="button"][aria-label="Leave a comment"]'
      ).length;
      if (commentBars > 1) return false;
      return true;
    };

    const climbToPostCard = (anchor) => {
      let current = anchor;
      let best = null;
      for (let depth = 0; depth < 14 && current && current.parentElement; depth++) {
        const parent = current.parentElement;
        if (!isSinglePostBoundary(parent)) {
          break;
        }
        current = parent;
        const hasAuthor = Boolean(
          current.querySelector(
            '[data-ad-rendering-role="profile_name"], h2, h3, h4, strong, a[href*="/user/"], a[href*="profile.php"]'
          )
        );
        const textLen = (current.innerText || '').trim().length;
        if (hasAuthor && textLen >= 25) {
          best = current;
        }
      }
      return best || current;
    };

    const addIfValid = (el) => {
      if (!el || seenEl.has(el)) return;
      if (el === feedRoot || el === document.body) return;
      if (isComposerCard(el)) return;
      // Skip if an existing smaller card is already inside el, or el is inside an existing card
      for (const existing of seenEl) {
        if (existing === el) return;
        if (existing.contains(el)) return;
        if (el.contains(existing)) {
          // Only replace if el is still a single post boundary (e.g. full card wrapping a message node)
          if (isSinglePostBoundary(el)) {
            seenEl.delete(existing);
            const idx = ordered.indexOf(existing);
            if (idx >= 0) ordered.splice(idx, 1);
            break;
          }
          return;
        }
      }
      seenEl.add(el);
      ordered.push(el);
    };

    // Strategy 1 (Most reliable on 2025/2026 Facebook Comet): climb from every post message block
    for (const msgEl of Array.from(feedRoot.querySelectorAll(MESSAGE_SELECTOR))) {
      addIfValid(climbToPostCard(msgEl));
    }

    // Strategy 2 (Catches colored-background short posts & photo posts without data-ad-preview):
    // climb from every post-level Comentar / Compartilhar action bar
    for (const actionEl of Array.from(feedRoot.querySelectorAll(ACTION_SELECTOR))) {
      // Ignore buttons inside nested comment articles
      const parentArt = actionEl.closest('div[role="article"]');
      if (parentArt && parentArt.parentElement?.closest('div[role="article"]')) continue;
      addIfValid(climbToPostCard(actionEl));
    }

    // Strategy 3: explicit role="article" / aria-posinset fallback
    const articles = feedRoot.querySelectorAll('div[role="article"], div[aria-posinset]');
    for (const el of Array.from(articles)) {
      if (!el.parentElement?.closest('div[role="article"]') && isSinglePostBoundary(el)) {
        addIfValid(el);
      }
    }

    // Strategy 4: post permalink anchors (/posts/ or /permalink/)
    for (const link of Array.from(
      feedRoot.querySelectorAll('a[href*="/posts/"], a[href*="/permalink/"], a[href*="multi_permalinks="]')
    )) {
      addIfValid(climbToPostCard(link));
    }

    return ordered;
  }

  // Expand "Ver mais" buttons currently visible
  const seeMoreBtns = Array.from(document.querySelectorAll('div[role="button"], span[role="button"]'))
    .filter((btn) => {
      const label = (btn.textContent || '').trim().toLowerCase();
      return label === 'ver mais' || label === 'see more';
    })
    .slice(0, 6);

  for (const btn of seeMoreBtns) {
    try {
      btn.click();
    } catch {
      // ignore click failures
    }
  }
  if (seeMoreBtns.length > 0) {
    await wait(250);
  }

  const containers = getPostContainers();
  const newPosts = [];

  function parseEpochNumber(val) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 1000000000 && val < 4102444800000) {
      return val;
    }
    if (typeof val === 'string' && /^\\d{10,13}$/.test(val.trim())) {
      const n = Number(val.trim());
      if (n > 1000000000 && n < 4102444800000) return n;
    }
    return null;
  }

  function looksLikeDateText(str) {
    const cleaned = cleanFacebookText(str || '');
    if (!cleaned || cleaned.length < 2 || cleaned.length > 95) return false;
    return (
      /^(agora|agora mesmo|just now|hoje|today|ontem|yesterday)\\b/i.test(cleaned) ||
      /^(há\\s+)?\\d+\\s*(seg|segundos?|s|min|minutos?|m|h|hr|horas?|d|dias?|sem|semanas?|w|mês|meses|mo|anos?|y|yr)\\b/i.test(
        cleaned
      ) ||
      /\\b\\d{1,2}\\s+de\\s+[a-zç]{3,12}\\.?/i.test(cleaned) ||
      /\\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}/i.test(
        cleaned
      ) ||
      /\\b\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b/.test(cleaned) ||
      /\\b(às|as|at)\\s+\\d{1,2}:\\d{2}\\b/i.test(cleaned)
    );
  }

  function extractDateFromObject(obj, depth, seen) {
    if (!obj || typeof obj !== 'object' || depth > 6 || seen.has(obj)) return null;
    seen.add(obj);
    if (Array.isArray(obj)) {
      for (let i = 0; i < Math.min(obj.length, 10); i++) {
        const found = extractDateFromObject(obj[i], depth + 1, seen);
        if (found) return found;
      }
      return null;
    }
    let keys;
    try {
      keys = Object.keys(obj);
    } catch {
      return null;
    }
    for (const k of keys) {
      if (
        k === 'creation_time' ||
        k === 'creationTime' ||
        k === 'publish_time' ||
        k === 'publishTime' ||
        k === 'timestamp'
      ) {
        const epoch = parseEpochNumber(obj[k]);
        if (epoch) {
          return new Date(epoch > 1e12 ? epoch : epoch * 1000).toISOString();
        }
      }
    }
    for (const k of ['tooltip', 'tooltipText', 'label']) {
      const v = obj[k];
      if (typeof v === 'string' && looksLikeDateText(v)) {
        return cleanFacebookText(v);
      }
    }
    for (const k of keys) {
      if (
        k.startsWith('_') ||
        k === 'children' ||
        k === 'ownerDocument' ||
        k === 'stateNode' ||
        k === 'return' ||
        k === 'sibling' ||
        k === 'child' ||
        k === 'alternate' ||
        k === 'attachments' ||
        k === 'feedback' ||
        k === 'comments'
      ) {
        continue;
      }
      let val;
      try {
        val = obj[k];
      } catch {
        continue;
      }
      if (
        val &&
        typeof val === 'object' &&
        !(val instanceof Node) &&
        val !== window
      ) {
        const found = extractDateFromObject(val, depth + 1, seen);
        if (found) return found;
      }
    }
    return null;
  }

  function extractDateFromReactFiber(domNode) {
    if (!domNode) return null;
    let propKeys;
    try {
      propKeys = Object.keys(domNode);
    } catch {
      return null;
    }
    const propsKey = propKeys.find((k) => k.startsWith('__reactProps$'));
    if (propsKey) {
      const fromProps = extractDateFromObject(domNode[propsKey], 0, new Set());
      if (fromProps) return fromProps;
    }
    const fiberKey = propKeys.find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
    );
    if (!fiberKey) return null;
    let fiber = domNode[fiberKey];
    for (let hop = 0; hop < 18 && fiber; hop++) {
      const found = extractDateFromObject(fiber.memoizedProps, 0, new Set());
      if (found) return found;
      fiber = fiber.return;
    }
    return null;
  }

  function readDeobfuscatedVisualText(rootEl) {
    if (!rootEl) return '';
    try {
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      const pieces = [];
      let current;
      while ((current = walker.nextNode())) {
        const raw = String(current.nodeValue || '').replace(/[\\u034f\\u200b\\u200c\\u200d\\ufeff]/g, '');
        if (!raw.trim()) continue;
        const parent = current.parentElement;
        if (!parent) continue;
        const style = window.getComputedStyle(parent);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.opacity === '0' ||
          parseFloat(style.fontSize || '12') <= 1
        ) {
          continue;
        }
        const range = document.createRange();
        range.selectNodeContents(current);
        const rect = range.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.left < -50 || rect.top < -50) {
          continue;
        }
        pieces.push({ text: raw, top: Math.round(rect.top / 4), left: rect.left });
      }
      if (pieces.length === 0) return cleanFacebookText(rootEl.innerText || '');
      pieces.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left));
      return cleanFacebookText(pieces.map((p) => p.text).join(''));
    } catch {
      return cleanFacebookText(rootEl.innerText || '');
    }
  }

  async function probeHoverTooltipDate(anchorEl) {
    if (!anchorEl) return null;
    try {
      const before = new Set(
        Array.from(document.querySelectorAll('[role="tooltip"]')).map((n) =>
          cleanFacebookText(n.textContent || '')
        )
      );
      const target = anchorEl.querySelector('span') || anchorEl;
      for (const evtName of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']) {
        target.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true }));
        anchorEl.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true }));
      }
      await wait(220);
      let found = null;
      for (const tip of Array.from(document.querySelectorAll('[role="tooltip"]'))) {
        const txt = cleanFacebookText(tip.textContent || '');
        if (txt && !before.has(txt) && looksLikeDateText(txt)) {
          found = txt;
          break;
        }
      }
      for (const evtName of ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']) {
        target.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true }));
        anchorEl.dispatchEvent(new MouseEvent(evtName, { bubbles: true, cancelable: true }));
      }
      return found;
    } catch {
      return null;
    }
  }

  let hoverProbesUsed = 0;

  for (const el of containers) {
    if (state.totalCount >= limit) break;

    let authorName = 'Membro do Grupo';
    let authorUrl = null;
    const authorAnchor =
      el.querySelector(
        '[data-ad-rendering-role="profile_name"] a[href], h2 a[href], h3 a[href], h4 a[href], strong a[href]'
      ) ||
      el.querySelector(
        'a[role="link"][href*="/user/"], a[role="link"][href*="profile.php"], a[href*="/user/"], a[href*="profile.php"]'
      );
    if (authorAnchor) {
      const nameCandidate = cleanFacebookText(authorAnchor.textContent || '').split('\\n')[0].trim();
      if (nameCandidate.length >= 2) authorName = nameCandidate.slice(0, 120);
      if (authorAnchor.href && authorAnchor.href.startsWith('http')) {
        authorUrl = authorAnchor.href.split('?')[0];
      }
    } else {
      const heading = el.querySelector('[data-ad-rendering-role="profile_name"], h2, h3, h4, strong');
      const fallbackName = cleanFacebookText(heading?.textContent || '').split('\\n')[0].trim();
      if (fallbackName.length >= 2) authorName = fallbackName.slice(0, 120);
    }

    const explicitMessageNodes = Array.from(
      el.querySelectorAll(
        '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'
      )
    ).filter((node) => {
      const nestedArticle = node.closest('div[role="article"]');
      return !nestedArticle || nestedArticle === el;
    });

    const candidateNodes =
      explicitMessageNodes.length > 0
        ? explicitMessageNodes
        : Array.from(el.querySelectorAll('div[dir="auto"], span[dir="auto"], blockquote'));

    const chunks = [];
    for (const node of candidateNodes) {
      if (node.closest('form')) continue;
      if (node.closest('[aria-hidden="true"]')) continue;
      if (node.closest('h2, h3, h4, [data-ad-rendering-role="profile_name"]')) continue;

      const closestArticle = node.closest('div[role="article"]');
      if (closestArticle && closestArticle !== el && el.contains(closestArticle)) {
        continue;
      }

      const parentLink = node.closest('a[href]');
      if (
        parentLink &&
        !node.matches(
          '[data-ad-rendering-role="story_message"], [data-ad-preview="message"], [data-ad-comet-preview="message"]'
        )
      ) {
        const linkText = cleanFacebookText(node.innerText || '');
        if (linkText.length < 30) continue;
      }

      const txt = cleanFacebookText(node.innerText || '');
      if (txt.length < 6) continue;
      if (isUiNoiseLine(txt)) continue;
      if (authorName !== 'Membro do Grupo' && txt.toLowerCase() === authorName.toLowerCase()) {
        continue;
      }

      if (!chunks.some((existing) => existing.includes(txt) || txt.includes(existing))) {
        chunks.push(txt);
      }
    }

    // Fallback for colored-background cards or Comet layouts without story_message / dir="auto"
    if (chunks.length === 0) {
      const lines = String(el.innerText || '')
        .split(/\\r?\\n/)
        .map((l) => cleanFacebookText(l))
        .filter(Boolean);
      for (const line of lines) {
        if (line.length < 12) continue;
        if (isUiNoiseLine(line)) continue;
        if (/^\\d+\\s*(min|m|h|d|sem|s)$/i.test(line)) continue;
        if (authorName !== 'Membro do Grupo' && line.toLowerCase() === authorName.toLowerCase()) {
          continue;
        }
        if (!chunks.some((existing) => existing.includes(line) || line.includes(existing))) {
          chunks.push(line);
        }
      }
    }

    const rawText = cleanFacebookText(chunks.join(' '));
    if (rawText.length < 18) continue;

    const dedupeKey = rawText.toLowerCase().slice(0, 140);
    if (state.seenKeys[dedupeKey]) continue;
    state.seenKeys[dedupeKey] = 1;
    state.totalCount += 1;

    let postUrl = window.location.href.split('?')[0];
    let publishedAtRaw = null;
    let timestampAnchor = null;

    const anchors = Array.from(el.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const href = a.href || '';
      if (
        href.includes('/posts/') ||
        href.includes('/permalink/') ||
        href.includes('multi_permalinks=') ||
        href.includes('story_fbid=')
      ) {
        postUrl = href.split('&__cft__')[0];
        if (!timestampAnchor) timestampAnchor = a;
        break;
      }
    }

    // Layer 1 (Instant & exact to the second): React Fiber / Relay creation_time or tooltip
    if (timestampAnchor) {
      publishedAtRaw = extractDateFromReactFiber(timestampAnchor);
    }
    if (!publishedAtRaw) {
      publishedAtRaw = extractDateFromReactFiber(el);
    }

    // Layer 2: Explicit DOM timestamp attributes (<abbr data-utime>, <time datetime>, aria-labelledby)
    if (!publishedAtRaw) {
      const utimeEl = el.querySelector('abbr[data-utime], [data-utime]');
      const utimeVal = utimeEl ? Number(utimeEl.getAttribute('data-utime')) : NaN;
      if (Number.isFinite(utimeVal) && utimeVal > 1000000000) {
        publishedAtRaw = new Date(utimeVal * 1000).toISOString();
      }
    }
    if (!publishedAtRaw) {
      const timeEl = el.querySelector('time[datetime]');
      const dt = timeEl ? (timeEl.getAttribute('datetime') || '').trim() : '';
      if (dt) publishedAtRaw = dt;
    }

    const inspectAnchorForDate = (a) => {
      if (!a) return null;
      const aria = cleanFacebookText(a.getAttribute('aria-label') || '');
      if (looksLikeDateText(aria)) return aria;
      const title = cleanFacebookText(a.getAttribute('title') || '');
      if (looksLikeDateText(title)) return title;
      const labelledBy = (a.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        for (const id of labelledBy.split(/\\s+/)) {
          const refEl = document.getElementById(id);
          if (!refEl) continue;
          const fromRefFiber = extractDateFromReactFiber(refEl);
          if (fromRefFiber) return fromRefFiber;
          const refVis = readDeobfuscatedVisualText(refEl);
          if (looksLikeDateText(refVis)) return refVis;
        }
      }
      // Layer 3: Visually rendered text (defeats hidden decoy spans & \\u034f obfuscation)
      const visText = readDeobfuscatedVisualText(a);
      if (looksLikeDateText(visText)) return visText;
      return null;
    };

    if (!publishedAtRaw && timestampAnchor) {
      publishedAtRaw = inspectAnchorForDate(timestampAnchor);
    }

    if (!publishedAtRaw) {
      for (const a of anchors) {
        if (a.closest('form')) continue;
        const candidate = inspectAnchorForDate(a);
        if (candidate) {
          publishedAtRaw = candidate;
          if (!timestampAnchor) timestampAnchor = a;
          break;
        }
      }
    }

    // Layer 4 (Exact hover tooltip fallback — reads Facebook's [role="tooltip"] balloon)
    if (!publishedAtRaw && timestampAnchor && hoverProbesUsed < 6) {
      hoverProbesUsed += 1;
      const tipDate = await probeHoverTooltipDate(timestampAnchor);
      if (tipDate) publishedAtRaw = tipDate;
    }

    newPosts.push({
      author_name: authorName,
      author_url: authorUrl,
      post_url: postUrl,
      raw_text: rawText.slice(0, 4000),
      published_at: publishedAtRaw,
    });
  }

  // Scroll smoothly by ~1.25 viewports so no short post is ever skipped between harvest steps
  if (state.totalCount < limit) {
    const stepDelta = 1100;
    const beforeY = window.scrollY || document.documentElement.scrollTop || 0;
    window.scrollBy(0, stepDelta);
    const afterY = window.scrollY || document.documentElement.scrollTop || 0;

    // Fallback: if window did not scroll, scroll any nested overflow container around main/feed
    if (Math.abs(afterY - beforeY) < 20) {
      let node = document.querySelector('div[role="feed"]') || document.querySelector('div[role="main"]');
      for (let k = 0; k < 8 && node && node !== document.body; k++) {
        const style = window.getComputedStyle(node);
        if (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          node.scrollHeight > node.clientHeight + 80
        ) {
          node.scrollTop += stepDelta;
        }
        node = node.parentElement;
      }
    }

    window.dispatchEvent(new Event('scroll'));
  }

  const scrollY = Math.round(
    window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0
  );
  const scrollHeight = Math.round(
    Math.max(document.documentElement.scrollHeight || 0, document.body.scrollHeight || 0)
  );

  return {
    checkpointDetected: false,
    loginRequired: false,
    newPosts,
    totalCount: state.totalCount,
    visibleContainers: containers.length,
    scrollY,
    scrollHeight,
  };
}

async function runAutomaticSync(options = {}) {
  const existing = await chrome.storage.local.get(['syncStartedAt']);
  if (existing.syncStartedAt && Date.now() - Number(existing.syncStartedAt) < SYNC_LOCK_TTL_MS) {
    throw new Error('Já existe uma varredura em andamento. Aguarde alguns segundos.');
  }

  const cfg = await loadConfig();
  await chrome.storage.local.set({ syncStartedAt: Date.now(), lastError: null });

  let readerWindowId = null;
  let readerTabId = null;

  try {
    const groupsList =
      Array.isArray(options.overrideGroups) && options.overrideGroups.length > 0
        ? options.overrideGroups
        : cfg.groups;

    const activeGroups = (groupsList || []).filter((g) => g && g.active !== false && g.url);

    if (activeGroups.length === 0) {
      const msg = 'Nenhum grupo ativo encontrado. Adicione links na aba Grupos do Radar Imobiliário.';
      await chrome.storage.local.set({
        lastSyncAt: new Date().toISOString(),
        lastMessage: msg,
        lastGroupsCount: 0,
        lastLeadsCreated: 0,
      });
      return { message: msg, groupsScanned: 0, postsCollected: 0, leadsCreated: 0, batches: [] };
    }

    const extractedBatches = [];
    let totalPostsCollected = 0;
    let groupsScanned = 0;
    let wasCancelled = false;
    const isStopped = () => Boolean(activeCancelFlag || (options.shouldStop && options.shouldStop()));

    for (let i = 0; i < activeGroups.length; i++) {
      if (isStopped()) {
        wasCancelled = true;
        break;
      }

      const group = activeGroups[i];
      const stepLabel = (i + 1) + '/' + activeGroups.length;
      const targetLimit = Math.max(1, Math.min(150, Number(group.max_posts) || 100));
      const targetUrl = buildChronologicalGroupUrl(group.url);

      if (options.onProgress) {
        options.onProgress(
          'Grupo ' + stepLabel + ' — Conectando em "' + group.name + '" no Facebook...'
        );
      }

      // Open a visible non-focused reader window so both GraphQL tokens and DOM fallback work reliably
      if (readerWindowId === null || readerTabId === null) {
        const win = await chrome.windows.create({
          url: targetUrl,
          type: 'popup',
          width: 1020,
          height: 880,
          left: 60,
          top: 60,
          focused: false,
        });
        readerWindowId = win.id ?? null;
        readerTabId = win.tabs?.[0]?.id ?? null;
      } else {
        await chrome.tabs.update(readerTabId, { url: targetUrl });
      }

      if (readerTabId === null) {
        throw new Error('Não foi possível abrir a janela de leitura do Facebook.');
      }

      await waitForTabComplete(readerTabId, 18000);
      await sleep(1800);

      if (isStopped()) {
        wasCancelled = true;
        break;
      }

      // 1. Inspect group ID + logged-in session tokens in MAIN world
      const metaExec = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId: readerTabId },
          world: 'MAIN',
          func: inspectGroupSessionInPage,
          args: [group.url],
        }),
        15000,
        'Tempo limite atingido ao identificar sessão em "' + group.name + '".'
      );
      const sessionMeta = metaExec?.[0]?.result || {};

      if (sessionMeta.checkpointDetected) {
        throw new Error(
          'Facebook solicitou verificação de segurança (checkpoint). Varredura interrompida por segurança.'
        );
      }
      if (sessionMeta.loginRequired) {
        throw new Error(
          'Sessão do Facebook não detectada neste Chrome. Faça login em facebook.com e tente novamente.'
        );
      }

      const groupPosts = [];
      const seenPostKeys = new Set();
      let usedGraphqlSuccessfully = false;

      // 2. PRIMARY ENGINE (v2.0): Direct GraphQL pagination via GroupsCometFeedRegularStoriesPaginationQuery
      if (sessionMeta.groupId && sessionMeta.fbDtsg) {
        const docIdsToTry = Array.from(
          new Set([sessionMeta.liveDocId, DEFAULT_GROUP_FEED_DOC_ID].filter(Boolean))
        );

        for (const docId of docIdsToTry) {
          if (isStopped()) {
            wasCancelled = true;
            break;
          }

          let cursor = null;
          let pageNum = 1;
          let emptyPages = 0;
          const maxPages = Math.min(45, Math.max(8, Math.ceil(targetLimit / 2)));

          while (groupPosts.length < targetLimit && pageNum <= maxPages) {
            if (isStopped()) {
              wasCancelled = true;
              break;
            }

            let pageRes = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              const execRes = await withTimeout(
                chrome.scripting.executeScript({
                  target: { tabId: readerTabId },
                  func: fetchGraphqlGroupPageInPage,
                  args: [
                    {
                      groupId: sessionMeta.groupId,
                      groupUrl: group.url,
                      userId: sessionMeta.userId,
                      fbDtsg: sessionMeta.fbDtsg,
                      lsd: sessionMeta.lsd,
                      docId,
                      cursor,
                    },
                  ],
                }),
                22000,
                'Tempo limite na consulta GraphQL de "' + group.name + '".'
              );
              pageRes = execRes?.[0]?.result || null;

              if (pageRes?.checkpointDetected) {
                throw new Error(
                  'Facebook solicitou verificação de segurança (checkpoint). Varredura interrompida por segurança.'
                );
              }
              if (pageRes?.loginRequired) {
                throw new Error(
                  'Sessão do Facebook expirou neste Chrome. Faça login em facebook.com e tente novamente.'
                );
              }
              if (pageRes?.rateLimited) {
                if (options.onProgress) {
                  options.onProgress(
                    'Grupo ' + stepLabel + ' ("' + group.name + '"): pausa preventiva (limite temporário do Facebook)...'
                  );
                }
                await sleep(3500 * (attempt + 1));
                continue;
              }
              if (pageRes?.ok || (Array.isArray(pageRes?.posts) && pageRes.posts.length > 0)) {
                break;
              }
              await sleep(1600);
            }

            if (!pageRes || (!pageRes.ok && (!pageRes.posts || pageRes.posts.length === 0))) {
              break;
            }

            let addedOnPage = 0;
            for (const post of pageRes.posts || []) {
              if (groupPosts.length >= targetLimit) break;
              const dedupeKey = post.post_id
                ? 'id:' + post.post_id
                : 'txt:' + String(post.raw_text || '').toLowerCase().slice(0, 140);
              if (seenPostKeys.has(dedupeKey)) continue;
              seenPostKeys.add(dedupeKey);
              groupPosts.push({
                author_name: post.author_name,
                author_url: post.author_url,
                post_url: post.post_url,
                raw_text: post.raw_text,
                created_at: post.created_at ?? null,
                published_at: post.published_at ?? null,
              });
              addedOnPage += 1;
            }

            if (addedOnPage > 0 || Number(pageRes.storiesCount || 0) > 0) {
              usedGraphqlSuccessfully = true;
              emptyPages = 0;
            } else {
              emptyPages += 1;
            }

            if (options.onProgress) {
              options.onProgress(
                'Grupo ' +
                  stepLabel +
                  ' ("' +
                  group.name +
                  '"): ' +
                  groupPosts.length +
                  '/' +
                  targetLimit +
                  ' posts via GraphQL (página ' +
                  pageNum +
                  ')...'
              );
            }

            if (!pageRes.nextCursor || groupPosts.length >= targetLimit || emptyPages >= 3) {
              break;
            }

            cursor = pageRes.nextCursor;
            pageNum += 1;
            // Safe human-like pacing between GraphQL pages
            await sleep(1400);
          }

          if (usedGraphqlSuccessfully || wasCancelled) {
            break;
          }
        }
      }

      // 3. FALLBACK ENGINE (v1.6 DOM Comet): automatically runs if GraphQL returned 0 posts
      if (!wasCancelled && !usedGraphqlSuccessfully) {
        if (options.onProgress) {
          options.onProgress(
            'Grupo ' + stepLabel + ' ("' + group.name + '"): usando modo alternativo de leitura direta da página...'
          );
        }

        const maxSteps = Math.min(60, Math.max(10, Math.ceil(targetLimit / 2)));
        let stagnantSteps = 0;

        for (let step = 0; step < maxSteps; step++) {
          if (isStopped()) {
            wasCancelled = true;
            break;
          }

          const execResults = await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId: readerTabId },
              world: 'MAIN',
              func: harvestOneScrollStepInPage,
              args: [targetLimit, step === 0],
            }),
            20000,
            'Tempo limite atingido ao ler "' + group.name + '".'
          );

          const payload = execResults?.[0]?.result || { newPosts: [], totalCount: groupPosts.length };

          if (payload.checkpointDetected) {
            throw new Error(
              'Facebook solicitou verificação de segurança (checkpoint). Varredura interrompida por segurança.'
            );
          }
          if (payload.loginRequired) {
            throw new Error(
              'Sessão do Facebook não detectada neste Chrome. Faça login em facebook.com e tente novamente.'
            );
          }

          const delta = Array.isArray(payload.newPosts) ? payload.newPosts : [];
          let added = 0;
          for (const p of delta) {
            const key = 'txt:' + String(p.raw_text || '').toLowerCase().slice(0, 140);
            if (seenPostKeys.has(key)) continue;
            seenPostKeys.add(key);
            groupPosts.push(p);
            added += 1;
          }

          if (added > 0) {
            stagnantSteps = 0;
          } else {
            stagnantSteps += 1;
          }

          if (options.onProgress) {
            options.onProgress(
              'Grupo ' +
                stepLabel +
                ' ("' +
                group.name +
                '"): ' +
                groupPosts.length +
                '/' +
                targetLimit +
                ' posts coletados (scroll ' +
                Number(payload.scrollY || 0) +
                'px)...'
            );
          }

          if (groupPosts.length >= targetLimit || stagnantSteps >= 5) {
            break;
          }

          await sleep(stagnantSteps >= 2 ? 2200 : 1500);
        }
      }

      totalPostsCollected += groupPosts.length;
      groupsScanned += 1;

      if (groupPosts.length > 0) {
        const batch = {
          group_name: group.name,
          group_url: group.url,
          posts: groupPosts,
        };
        extractedBatches.push(batch);
        if (options.onGroupBatch) {
          options.onGroupBatch(batch, {
            groupIndex: i + 1,
            totalGroups: activeGroups.length,
          });
        }
      } else if (options.onProgress && !wasCancelled) {
        options.onProgress(
          'Grupo ' + stepLabel + ' ("' + group.name + '"): 0 posts legíveis encontrados no feed.'
        );
      }

      if (wasCancelled) {
        break;
      }

      if (i < activeGroups.length - 1) {
        await sleep(1400);
      }
    }

    if (options.deliverDirectly === false) {
      const msg = wasCancelled
        ? 'Varredura cancelada após ' +
          groupsScanned +
          ' grupo(s) e ' +
          totalPostsCollected +
          ' post(s) extraído(s).'
        : groupsScanned +
          ' grupo(s) lido(s) e ' +
          totalPostsCollected +
          ' post(s) extraído(s) do Facebook.';
      await chrome.storage.local.set({
        lastSyncAt: new Date().toISOString(),
        lastMessage: msg,
        lastError: null,
        lastGroupsCount: groupsScanned,
      });
      return {
        message: msg,
        cancelled: wasCancelled,
        groupsScanned,
        postsCollected: totalPostsCollected,
        batches: extractedBatches,
      };
    }

    // Invoked from popup or scheduled alarm
    let totalLeadsCreated = 0;
    let delivered = false;

    if (extractedBatches.length === 0) {
      delivered = true;
    } else {
      const relayResult = await relayBatchesToOpenAppTab(extractedBatches);
      if (relayResult?.ok) {
        delivered = true;
        totalLeadsCreated = Number(relayResult.leadsCreated || 0);
      }
    }

    if (!delivered && cfg.appUrl && cfg.syncToken) {
      let proxyBlocked = false;
      for (const batch of extractedBatches) {
        const res = await safeFetchJson(cfg.appUrl + '/api/extension/ingest', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Radar-Token': cfg.syncToken,
          },
          body: JSON.stringify(batch),
        });
        if (res.proxyBlocked) {
          proxyBlocked = true;
          break;
        }
        if (!res.ok) {
          throw new Error(res.data?.error || 'Erro ao enviar posts ao servidor (' + res.status + ').');
        }
        totalLeadsCreated += Number(res.data?.leads_created || 0);
      }
      if (!proxyBlocked) {
        delivered = true;
      }
    }

    if (!delivered) {
      const prev = await chrome.storage.local.get(['pendingUploads']);
      const queue = Array.isArray(prev.pendingUploads) ? prev.pendingUploads : [];
      queue.push(...extractedBatches);
      await chrome.storage.local.set({ pendingUploads: queue.slice(-30) });

      const queuedMsg =
        totalPostsCollected +
        ' post(s) extraído(s) dos ' +
        groupsScanned +
        ' grupo(s)! Abra ou recarregue a aba do Radar Imobiliário para concluir o filtro no Gemini.';
      await chrome.storage.local.set({
        lastSyncAt: new Date().toISOString(),
        lastMessage: queuedMsg,
        lastError: null,
        lastGroupsCount: groupsScanned,
      });
      return {
        message: queuedMsg,
        groupsScanned,
        postsCollected: totalPostsCollected,
        leadsCreated: 0,
        queued: true,
      };
    }

    const summaryMessage =
      'Concluído: ' +
      groupsScanned +
      ' grupo(s) lido(s), ' +
      totalPostsCollected +
      ' post(s) extraído(s) e ' +
      totalLeadsCreated +
      ' novo(s) lead(s) qualificado(s) pelo Gemini.';

    await chrome.storage.local.set({
      lastSyncAt: new Date().toISOString(),
      lastMessage: summaryMessage,
      lastError: null,
      lastGroupsCount: groupsScanned,
      lastLeadsCreated: totalLeadsCreated,
    });

    return {
      message: summaryMessage,
      groupsScanned,
      postsCollected: totalPostsCollected,
      leadsCreated: totalLeadsCreated,
    };
  } catch (err) {
    const errMsg = err?.message || String(err);
    await chrome.storage.local.set({
      lastSyncAt: new Date().toISOString(),
      lastError: errMsg,
    });
    throw err;
  } finally {
    if (readerWindowId !== null) {
      try {
        await chrome.windows.remove(readerWindowId);
      } catch {
        // window already closed
      }
    }
    await chrome.storage.local.set({ syncStartedAt: 0 });
  }
}
`;

  const bridgeJs = `(() => {
  if (window.__radarBridgeLoaded) return;
  window.__radarBridgeLoaded = true;

  document.documentElement.dataset.radarExtensionReady = '1';
  document.documentElement.dataset.radarExtensionVersion = '2.2.0';
  window.dispatchEvent(new CustomEvent('radar-extension-ready'));

  const pendingRelayResolvers = new Map();
  let activeSyncPort = null;
  let activeSyncRequestId = null;

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== 'radar-web') return;

    if (data.type === 'RADAR_PING') {
      window.postMessage(
        { source: 'radar-extension', type: 'RADAR_PONG', version: '2.2.0' },
        window.location.origin
      );
      return;
    }

    if (data.type === 'RADAR_CANCEL_SYNC') {
      if (activeSyncPort) {
        try {
          activeSyncPort.postMessage({
            type: 'CANCEL_STREAM_SYNC',
            requestId: activeSyncRequestId,
          });
        } catch {
          chrome.runtime.sendMessage({ type: 'CANCEL_SYNC' });
        }
      } else {
        chrome.runtime.sendMessage({ type: 'CANCEL_SYNC' });
      }
      return;
    }

    if (data.type === 'RADAR_SET_INTERVAL') {
      chrome.runtime.sendMessage(
        {
          type: 'GET_STATUS',
        },
        (statusRes) => {
          if (chrome.runtime.lastError || !statusRes?.ok) return;
          const currentCfg = statusRes.config || {};
          chrome.runtime.sendMessage({
            type: 'UPDATE_CONFIG',
            appUrl: currentCfg.appUrl || window.location.origin,
            syncToken: currentCfg.syncToken || data.syncToken || '',
            autoIntervalMinutes: Number(data.intervalMinutes ?? 0),
          });
        }
      );
      return;
    }

    if (data.type === 'RADAR_SYNC_GROUPS') {
      chrome.runtime.sendMessage(
        {
          type: 'SYNC_GROUPS_FROM_APP',
          groups: data.groups,
          appUrl: window.location.origin,
          syncToken: data.syncToken,
        },
        (res) => {
          if (chrome.runtime.lastError) return;
          if (Array.isArray(res?.pendingUploads) && res.pendingUploads.length > 0) {
            const relayId = 'flush_' + Date.now();
            window.postMessage(
              {
                source: 'radar-extension',
                type: 'RADAR_INGEST_BATCHES',
                relayId,
                batches: res.pendingUploads,
              },
              window.location.origin
            );
            pendingRelayResolvers.set(relayId, (result) => {
              if (result?.ok) {
                chrome.runtime.sendMessage({ type: 'CLEAR_PENDING_UPLOADS' });
              }
            });
          }
        }
      );
      return;
    }

    if (data.type === 'RADAR_INGEST_RESULT' && data.relayId) {
      const resolver = pendingRelayResolvers.get(data.relayId);
      if (resolver) {
        pendingRelayResolvers.delete(data.relayId);
        resolver(data);
      }
      return;
    }

    // Use long-lived Port so MV3 Service Worker never goes idle and streams live progress!
    if (data.type === 'RADAR_TRIGGER_SYNC') {
      const requestId = data.requestId;
      let finished = false;
      let port = null;

      try {
        port = chrome.runtime.connect({ name: 'radar-sync' });
        activeSyncPort = port;
        activeSyncRequestId = requestId;
      } catch (err) {
        window.postMessage(
          {
            source: 'radar-extension',
            type: 'RADAR_SYNC_RESULT',
            requestId,
            ok: false,
            error: 'Recarregue esta página após atualizar a extensão no Chrome (' + (err?.message || 'contexto invalidado') + ').',
          },
          window.location.origin
        );
        return;
      }

      port.onMessage.addListener((msg) => {
        if (msg.requestId && msg.requestId !== requestId) return;

        if (msg.type === 'HEARTBEAT') {
          window.postMessage(
            {
              source: 'radar-extension',
              type: 'RADAR_SYNC_HEARTBEAT',
              requestId,
            },
            window.location.origin
          );
          return;
        }

        if (msg.type === 'PROGRESS') {
          window.postMessage(
            {
              source: 'radar-extension',
              type: 'RADAR_SYNC_PROGRESS',
              requestId,
              text: msg.text,
            },
            window.location.origin
          );
          return;
        }

        if (msg.type === 'GROUP_BATCH' && msg.batch) {
          window.postMessage(
            {
              source: 'radar-extension',
              type: 'RADAR_SYNC_BATCH',
              requestId,
              batch: msg.batch,
              groupIndex: msg.groupIndex,
              totalGroups: msg.totalGroups,
            },
            window.location.origin
          );
          return;
        }

        if (msg.type === 'DONE') {
          finished = true;
          if (activeSyncPort === port) {
            activeSyncPort = null;
            activeSyncRequestId = null;
          }
          try {
            port.disconnect();
          } catch {
            // ignore
          }
          window.postMessage(
            {
              source: 'radar-extension',
              type: 'RADAR_SYNC_RESULT',
              requestId,
              ok: Boolean(msg.ok),
              cancelled: Boolean(msg.cancelled),
              groupsScanned: Number(msg.groupsScanned || 0),
              postsCollected: Number(msg.postsCollected || 0),
              message: msg.message || null,
              error: msg.error || null,
            },
            window.location.origin
          );
        }
      });

      port.onDisconnect.addListener(() => {
        if (activeSyncPort === port) {
          activeSyncPort = null;
          activeSyncRequestId = null;
        }
        if (finished) return;
        finished = true;
        const disconnectErr =
          chrome.runtime.lastError?.message ||
          'A conexão com a extensão foi interrompida pelo Chrome. Tente novamente.';
        window.postMessage(
          {
            source: 'radar-extension',
            type: 'RADAR_SYNC_RESULT',
            requestId,
            ok: false,
            error: disconnectErr,
          },
          window.location.origin
        );
      });

      port.postMessage({
        type: 'START_STREAM_SYNC',
        requestId,
        groups: Array.isArray(data.groups) ? data.groups : undefined,
      });
    }
  });

  // Receive relay ingest requests initiated from the extension popup or background alarm
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'RADAR_RELAY_INGEST' || !Array.isArray(message.batches)) {
      return;
    }
    const relayId = 'relay_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const timer = setTimeout(() => {
      pendingRelayResolvers.delete(relayId);
      sendResponse({ ok: false, error: 'Tempo esgotado ao enviar para a aba do Radar.' });
    }, 90000);

    pendingRelayResolvers.set(relayId, (result) => {
      clearTimeout(timer);
      sendResponse({
        ok: Boolean(result?.ok),
        leadsCreated: Number(result?.leadsCreated || 0),
        message: result?.message || null,
        error: result?.error || null,
      });
    });

    window.postMessage(
      {
        source: 'radar-extension',
        type: 'RADAR_INGEST_BATCHES',
        relayId,
        batches: message.batches,
      },
      window.location.origin
    );
    return true;
  });
})();
`;

  const popupHtml = `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MatchScraper</title>
    <link rel="stylesheet" href="popup.css" />
  </head>
  <body>
    <header class="header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.9"
            stroke-linecap="round"
            stroke-linejoin="round"
            width="18"
            height="18"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="M12 12 18 6" />
            <path d="M12 3a9 9 0 0 0-6.36 2.64" />
            <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <h1>MatchScraper</h1>
      </div>
      <span class="badge">v2.2</span>
    </header>

    <main class="content">
      <p class="subtitle" id="groups-summary">
        Carregando seus grupos configurados...
      </p>

      <button id="sync-btn" type="button" class="primary-btn">
        Varrer Meus Grupos Agora
      </button>

      <div id="status-box" class="status-box" role="status" aria-live="polite">
        Pronto para varrer seus grupos do Facebook usando sua sessão aberta neste Chrome.
      </div>

      <section class="field-group">
        <label for="interval-select">Varredura automática em segundo plano</label>
        <select id="interval-select">
          <option value="0">Desativada (apenas ao clicar)</option>
          <option value="10">A cada 10 minutos</option>
          <option value="30">A cada 30 minutos</option>
          <option value="60">A cada 1 hora (Padrão)</option>
          <option value="120">A cada 2 horas</option>
          <option value="300">A cada 5 horas</option>
          <option value="1440">A cada 24 horas</option>
        </select>
      </section>

      <details class="advanced">
        <summary>Conexão com o MatchScraper (pré-configurada)</summary>
        <div class="advanced-body">
          <div class="field-group">
            <label for="app-url">URL do MatchScraper</label>
            <input id="app-url" type="url" />
          </div>
          <div class="field-group">
            <label for="sync-token">Token de Sincronização</label>
            <input id="sync-token" type="password" />
          </div>
          <button id="save-btn" type="button" class="secondary-btn">Salvar Conexão</button>
        </div>
      </details>

      <footer class="footer">
        <a id="open-dashboard" href="#" target="_blank" rel="noopener noreferrer">
          Abrir painel MatchScraper &rarr;
        </a>
      </footer>
    </main>

    <script src="popup.js"></script>
  </body>
</html>
`;

  const popupCss = `:root {
  --canvas: #f7f8fa;
  --surface: #ffffff;
  --surface-subtle: #eef0f3;
  --surface-hover: #f3f4f6;
  --border: #e5e7eb;
  --border-strong: #d0d5dd;
  --text-primary: #111827;
  --text-secondary: #667085;
  --text-muted: #98a2b3;
  --ink: #111827;
  --ink-hover: #273244;
  --ink-active: #0b111d;
  --success: #16a34a;
  --success-text: #15803d;
  --success-soft: #eaf8ef;
  --success-border: #bbf7d0;
  --danger: #b91c1c;
  --danger-soft: #fef2f2;
  --danger-border: #fecaca;
  --ease-tactile: cubic-bezier(0.2, 0.8, 0.2, 1);
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  width: 356px;
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  background: var(--canvas);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

button:focus-visible,
a:focus-visible,
input:focus-visible,
select:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}

.header {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.brand-mark {
  width: 24px;
  height: 24px;
  color: var(--text-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.header h1 {
  font-size: 14.5px;
  font-weight: 700;
  letter-spacing: -0.025em;
  color: var(--text-primary);
  white-space: nowrap;
}

.badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--surface-subtle);
  border: 1px solid var(--border);
  padding: 2px 8px;
  border-radius: 9999px;
  flex-shrink: 0;
}

.content {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.subtitle {
  font-size: 12.5px;
  color: var(--text-secondary);
  line-height: 1.45;
}

.primary-btn {
  width: 100%;
  min-height: 40px;
  padding: 0 14px;
  border: none;
  border-radius: 9px;
  background: var(--ink);
  color: #ffffff;
  font-weight: 600;
  font-size: 13px;
  cursor: pointer;
  transition: background-color 150ms var(--ease-tactile), transform 120ms var(--ease-tactile);
}

.primary-btn:hover:not(:disabled) {
  background: var(--ink-hover);
}

.primary-btn:active:not(:disabled) {
  background: var(--ink-active);
  transform: scale(0.99);
}

.primary-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.secondary-btn {
  width: 100%;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: var(--surface);
  color: var(--text-primary);
  font-weight: 600;
  font-size: 12px;
  cursor: pointer;
  margin-top: 8px;
  transition: background-color 150ms var(--ease-tactile), border-color 150ms var(--ease-tactile);
}

.secondary-btn:hover {
  background: var(--surface-hover);
  border-color: var(--text-muted);
}

.status-box {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.45;
  word-break: break-word;
  box-shadow: 0 2px 8px rgba(16, 24, 40, 0.04);
}

.status-box.error {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}

.status-box.ok {
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success-text);
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-group label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}

.field-group input,
.field-group select {
  width: 100%;
  height: 40px;
  padding: 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: var(--surface);
  color: var(--text-primary);
  font-size: 12.5px;
  transition: border-color 150ms var(--ease-tactile);
}

.field-group input {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
}

.field-group input:hover,
.field-group select:hover {
  border-color: var(--text-muted);
}

.advanced {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}

.advanced summary {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  padding: 2px 0;
  transition: color 150ms ease;
}

.advanced summary:hover {
  color: var(--text-primary);
}

.advanced-body {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.footer {
  border-top: 1px solid var(--border);
  padding-top: 12px;
  display: flex;
  justify-content: flex-end;
}

.footer a {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  text-decoration: none;
  transition: color 150ms ease;
}

.footer a:hover {
  color: var(--text-secondary);
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition-duration: 0.01ms !important;
  }
}
`;

  const popupJs = `const syncBtn = document.getElementById('sync-btn');
const statusBox = document.getElementById('status-box');
const groupsSummary = document.getElementById('groups-summary');
const intervalSelect = document.getElementById('interval-select');
const appUrlInput = document.getElementById('app-url');
const syncTokenInput = document.getElementById('sync-token');
const saveBtn = document.getElementById('save-btn');
const openDashboardLink = document.getElementById('open-dashboard');

function setStatus(text, tone = '') {
  statusBox.textContent = text;
  statusBox.className = 'status-box' + (tone ? ' ' + tone : '');
}

async function refreshStatus() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
  if (!res?.ok) return;

  const { config, state } = res;
  const activeCount = Array.isArray(config.groups)
    ? config.groups.filter((g) => g && g.active !== false).length
    : 0;
  groupsSummary.textContent =
    activeCount > 0
      ? activeCount + ' grupo(s) do Facebook pronto(s) para varredura automática neste Chrome.'
      : 'Nenhum grupo ativo encontrado. Cadastre os links na aba Grupos do Radar.';

  appUrlInput.value = config.appUrl || '';
  syncTokenInput.value = config.syncToken || '';
  intervalSelect.value = String(config.autoIntervalMinutes ?? 60);
  openDashboardLink.href = config.appUrl || 'http://localhost:3000';

  if (state.isSyncing) {
    syncBtn.disabled = true;
    syncBtn.textContent = 'Varrendo grupos em segundo plano...';
    setStatus('Acessando seus grupos do Facebook em abas silenciosas...');
  } else {
    syncBtn.disabled = false;
    syncBtn.textContent = 'Varrer Meus Grupos Agora';
    if (state.lastError) {
      setStatus(state.lastError, 'error');
    } else if (state.lastMessage) {
      setStatus(state.lastMessage, 'ok');
    }
  }
}

async function persistSettings() {
  const res = await chrome.runtime.sendMessage({
    type: 'UPDATE_CONFIG',
    appUrl: appUrlInput.value,
    syncToken: syncTokenInput.value,
    autoIntervalMinutes: Number(intervalSelect.value),
  });
  if (res?.ok) {
    openDashboardLink.href = res.config.appUrl;
    setStatus('Configuração salva na extensão.', 'ok');
  } else {
    setStatus(res?.error || 'Erro ao salvar configuração.', 'error');
  }
}

intervalSelect.addEventListener('change', persistSettings);
saveBtn.addEventListener('click', persistSettings);

syncBtn.addEventListener('click', async () => {
  syncBtn.disabled = true;
  syncBtn.textContent = 'Varrendo grupos em segundo plano...';
  setStatus('Abrindo seus grupos do Facebook em segundo plano e enviando ao Gemini...');

  const res = await chrome.runtime.sendMessage({ type: 'RUN_SYNC_NOW' });
  syncBtn.disabled = false;
  syncBtn.textContent = 'Varrer Meus Grupos Agora';

  if (res?.ok) {
    setStatus(res.summary?.message || 'Varredura concluída!', 'ok');
  } else {
    setStatus(res?.error || 'Não foi possível concluir a varredura.', 'error');
  }
});

refreshStatus();
`;

  const readmeTxt = `RADAR IMOBILIARIO — EXTENSAO DO CHROME v2.0 (MOTOR GRAPHQL DIRETO)
==================================================================

Novidades da v2.0:
- Motor GraphQL direto (GroupsCometFeedRegularStoriesPaginationQuery) usando sua
  sessao ja logada no Chrome, sem precisar rolar a tela nem colar cookies.
- Resolucao automatica de ID numerico de grupos com link personalizado (slug).
- Descarte automatico de Reels/Videos sem texto util e paginacao limpa ate 100 posts.
- Fallback automatico para leitura de pagina (DOM) caso o Facebook altere o GraphQL.
- Cancelamento seguro em tempo real sem perder os grupos ja processados.

ATUALIZACAO (15 SEGUNDOS):
1. Extraia este ZIP substituindo os arquivos da pasta anterior.
2. Abra chrome://extensions e clique no icone de atualizar da extensao.
3. Recarregue a aba do Radar Imobiliario e clique em "Rodar Varredura Agora".
`;

  return [
    { path: 'manifest.json', content: JSON.stringify(manifest, null, 2) },
    { path: 'config.json', content: JSON.stringify(defaultConfig, null, 2) },
    { path: 'background.js', content: backgroundJs },
    { path: 'bridge.js', content: bridgeJs },
    { path: 'popup.html', content: popupHtml },
    { path: 'popup.css', content: popupCss },
    { path: 'popup.js', content: popupJs },
    { path: 'LEIA-ME.txt', content: readmeTxt },
  ];
}

export async function buildChromeExtensionZip(params: {
  appUrl: string;
  syncToken: string;
  groups: MonitoredGroup[];
}): Promise<Buffer> {
  const zip = new JSZip();
  const root = zip.folder('radar-imobiliario-extensao');
  if (!root) {
    throw new Error('Falha ao inicializar pacote ZIP da extensão.');
  }

  const now = new Date();
  const files = buildChromeExtensionFiles(params);
  for (const file of files) {
    root.file(file.path, file.content, {
      date: now,
      compression: 'DEFLATE',
    });
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'DOS',
  });
}
