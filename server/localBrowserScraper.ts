import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { isValidFacebookGroupUrl, normalizePublishedAt } from '../src/lib/radarRules';
import type { MonitoredGroup } from '../src/types/radar';

export interface LocalScrapedPost {
  post_id?: string;
  author_name: string;
  author_url: string | null;
  post_url: string;
  raw_text: string;
  published_at?: string | null;
}

export interface LocalBrowserBinary {
  name: string;
  executablePath: string;
}

export interface LocalBrowserStatusSnapshot {
  is_local_desktop: boolean;
  browser_detected: string | null;
  session_connected: boolean;
  login_window_open: boolean;
  profile_dir_exists: boolean;
  last_verified_at: string | null;
  account_hint: string | null;
}

export const LOCAL_PROFILE_DIR = path.resolve(
  process.cwd(),
  'radar-imobiliario',
  'data',
  'fb-chrome-profile'
);

const DEFAULT_CDP_PORT = 9333;

export function isCloudHostedEnvironment(): boolean {
  if (process.env.FORCE_LOCAL_DESKTOP === '1') return false;
  return Boolean(
    process.env.K_SERVICE ||
      process.env.CLOUD_RUN_JOB ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.AI_STUDIO_SANDBOX
  );
}

export function getCandidateBrowserPaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): Array<{ name: string; path: string }> {
  if (platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:\\Program Files';
    const pfx86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localApp = env.LOCALAPPDATA || '';
    const list: Array<{ name: string; path: string }> = [
      { name: 'Google Chrome', path: path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'Google Chrome', path: path.win32.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { name: 'Microsoft Edge', path: path.win32.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'Microsoft Edge', path: path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { name: 'Brave Browser', path: path.win32.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
    ];
    if (localApp) {
      list.splice(
        2,
        0,
        { name: 'Google Chrome', path: path.win32.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { name: 'Brave Browser', path: path.win32.join(localApp, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') }
      );
    }
    return list;
  }

  if (platform === 'darwin') {
    return [
      { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'Microsoft Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { name: 'Brave Browser', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
      { name: 'Chromium', path: '/Applications/Chromium.app/Contents/MacOS/Chromium' },
    ];
  }

  return [
    { name: 'Google Chrome', path: '/usr/bin/google-chrome' },
    { name: 'Google Chrome', path: '/usr/bin/google-chrome-stable' },
    { name: 'Chromium', path: '/usr/bin/chromium' },
    { name: 'Chromium', path: '/usr/bin/chromium-browser' },
    { name: 'Microsoft Edge', path: '/usr/bin/microsoft-edge' },
  ];
}

export function detectLocalDesktopBrowser(): LocalBrowserBinary | null {
  if (isCloudHostedEnvironment()) {
    return null;
  }
  const candidates = getCandidateBrowserPaths();
  for (const item of candidates) {
    try {
      if (item.path && fs.existsSync(item.path)) {
        return { name: item.name, executablePath: item.path };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function isLoginOrCheckpointUrl(rawUrl: string): {
  needsLogin: boolean;
  isCheckpoint: boolean;
} {
  const lower = String(rawUrl || '').toLowerCase();
  const isCheckpoint =
    lower.includes('/checkpoint') ||
    lower.includes('/two_step_verification') ||
    lower.includes('/recover/initiate');
  const needsLogin =
    isCheckpoint ||
    lower.includes('/login') ||
    lower.includes('facebook.com/?next=') ||
    lower.includes('login.php');
  return { needsLogin, isCheckpoint };
}

export interface ExtractedDomPostCandidate {
  post_id?: string;
  author_name?: string;
  author_url?: string | null;
  post_url?: string;
  raw_text?: string;
  published_at?: string | null;
  has_video_or_reel?: boolean;
}

export function normalizeDomExtractedPosts(
  candidates: ExtractedDomPostCandidate[],
  groupUrl: string,
  maxPosts: number
): LocalScrapedPost[] {
  const seen = new Set<string>();
  const out: LocalScrapedPost[] = [];
  const cap = Math.max(1, Math.min(150, maxPosts));

  for (const item of candidates) {
    if (out.length >= cap) break;
    const rawText = String(item.raw_text ?? '')
      .replace(/\r\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (rawText.length < 20) continue;
    if (item.has_video_or_reel && rawText.length < 40) continue;

    const postUrl =
      typeof item.post_url === 'string' && item.post_url.startsWith('https://')
        ? item.post_url.trim().slice(0, 400)
        : groupUrl;

    const authorUrl =
      typeof item.author_url === 'string' && item.author_url.startsWith('https://')
        ? item.author_url.trim().slice(0, 400)
        : null;

    const authorName =
      String(item.author_name ?? 'Membro do grupo')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || 'Membro do grupo';

    const postId = String(item.post_id ?? '').trim().slice(0, 120);
    const dedupeKey = postId || rawText.slice(0, 90).toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    out.push({
      post_id: postId || undefined,
      author_name: authorName,
      author_url: authorUrl,
      post_url: postUrl,
      raw_text: rawText.slice(0, 3500),
      published_at: normalizePublishedAt(item.published_at),
    });
  }

  return out;
}

// =============================================================================
// Minimal Loopback-Only Chrome DevTools Protocol (CDP) Client (Zero extra deps)
// =============================================================================
class LoopbackCdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          id?: number;
          result?: Record<string, unknown>;
          error?: { message?: string };
        };
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || 'Erro CDP'));
          } else {
            entry.resolve(msg.result ?? {});
          }
        }
      } catch {
        // Ignore non-JSON CDP events
      }
    });
    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error('Conexão com o navegador local foi encerrada.'));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<LoopbackCdpClient> {
    const parsed = new URL(wsUrl);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      throw new Error('Conexão CDP permitida apenas em loopback (127.0.0.1).');
    }

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error('Tempo esgotado ao conectar ao navegador local.'));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new LoopbackCdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('Falha ao conectar ao navegador local via CDP.'));
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout no comando ${method} do navegador local.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(600);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function fetchCdpTargets(port: number): Promise<Array<{ id: string; type: string; url: string; webSocketDebuggerUrl?: string }>> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { cache: 'no-store' });
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

async function waitForCdpReady(port: number, maxWaitMs = 12_000): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, { cache: 'no-store' });
      if (res.ok) return true;
    } catch {
      // keep waiting
    }
    await sleep(350);
  }
  return false;
}

// =============================================================================
// Persistent Local Chrome/Edge Session Manager
// =============================================================================
let activeBrowserProcess: ChildProcess | null = null;
let activeCdpPort = DEFAULT_CDP_PORT;
let sessionConnectedState = false;
let lastVerifiedAt: string | null = null;
let accountHintState: string | null = null;

function hasSavedProfileFiles(): boolean {
  try {
    return (
      fs.existsSync(LOCAL_PROFILE_DIR) &&
      (fs.existsSync(path.join(LOCAL_PROFILE_DIR, 'Default', 'Network', 'Cookies')) ||
        fs.existsSync(path.join(LOCAL_PROFILE_DIR, 'Default', 'Cookies')) ||
        fs.readdirSync(LOCAL_PROFILE_DIR).length > 0)
    );
  } catch {
    return false;
  }
}

export function getLocalBrowserStatus(): LocalBrowserStatusSnapshot {
  const browser = detectLocalDesktopBrowser();
  const profileExists = hasSavedProfileFiles();
  return {
    is_local_desktop: !isCloudHostedEnvironment() && browser !== null,
    browser_detected: browser ? browser.name : null,
    session_connected: sessionConnectedState || profileExists,
    login_window_open: Boolean(activeBrowserProcess && activeBrowserProcess.exitCode === null),
    profile_dir_exists: profileExists,
    last_verified_at: lastVerifiedAt,
    account_hint: accountHintState || (profileExists ? 'Sessão local salva neste computador' : null),
  };
}

async function ensureBrowserLaunched(initialUrl: string): Promise<{ port: number; launchedNow: boolean }> {
  const browser = detectLocalDesktopBrowser();
  if (!browser) {
    throw new Error(
      'Nenhum navegador local (Google Chrome ou Microsoft Edge) foi detectado neste ambiente. Baixe o Radar Local e execute Iniciar_Radar_Local.bat no seu computador.'
    );
  }

  // Reuse already-running CDP browser instance if alive
  if (await isPortOpen(activeCdpPort)) {
    const ready = await waitForCdpReady(activeCdpPort, 2500);
    if (ready) {
      return { port: activeCdpPort, launchedNow: false };
    }
  }

  fs.mkdirSync(LOCAL_PROFILE_DIR, { recursive: true });
  activeCdpPort = DEFAULT_CDP_PORT;

  const args = [
    `--user-data-dir=${LOCAL_PROFILE_DIR}`,
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${activeCdpPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--window-size=1280,860',
    initialUrl,
  ];

  const child = spawn(browser.executablePath, args, {
    shell: false,
    stdio: 'ignore',
    detached: false,
  });

  activeBrowserProcess = child;
  child.on('exit', () => {
    if (activeBrowserProcess === child) {
      activeBrowserProcess = null;
    }
  });

  const ready = await waitForCdpReady(activeCdpPort, 14_000);
  if (!ready) {
    throw new Error(
      `O ${browser.name} abriu, mas a porta local de comunicação (${activeCdpPort}) não respondeu. Feche outras janelas do perfil do Radar e tente novamente.`
    );
  }

  return { port: activeCdpPort, launchedNow: true };
}

export async function openFacebookLoginBrowser(): Promise<LocalBrowserStatusSnapshot> {
  const { port, launchedNow } = await ensureBrowserLaunched('https://www.facebook.com/');
  if (!launchedNow) {
    const targets = await fetchCdpTargets(port);
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (pageTarget?.webSocketDebuggerUrl) {
      const cdp = await LoopbackCdpClient.connect(pageTarget.webSocketDebuggerUrl);
      try {
        await cdp.send('Page.bringToFront');
        await cdp.send('Page.navigate', { url: 'https://www.facebook.com/' });
      } finally {
        cdp.close();
      }
    }
  }
  return getLocalBrowserStatus();
}

export async function verifyFacebookLoginSession(): Promise<{
  connected: boolean;
  message: string;
  status: LocalBrowserStatusSnapshot;
}> {
  const { port } = await ensureBrowserLaunched('https://www.facebook.com/');
  const targets = await fetchCdpTargets(port);
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Nenhuma aba do navegador local foi encontrada. Clique em "Conectar Conta do Facebook".');
  }

  const cdp = await LoopbackCdpClient.connect(pageTarget.webSocketDebuggerUrl);
  try {
    await cdp.send('Network.enable');
    const cookieRes = await cdp.send('Network.getCookies', {
      urls: ['https://www.facebook.com/', 'https://m.facebook.com/'],
    });
    const cookies = Array.isArray(cookieRes.cookies)
      ? (cookieRes.cookies as Array<{ name?: string; value?: string }>)
      : [];
    const cUser = cookies.find((c) => c.name === 'c_user' && typeof c.value === 'string' && /^\d+$/.test(c.value));
    const xs = cookies.find((c) => c.name === 'xs' && typeof c.value === 'string' && c.value.length > 5);

    if (cUser && xs) {
      sessionConnectedState = true;
      lastVerifiedAt = new Date().toISOString();
      accountHintState = `Conta Facebook #${String(cUser.value).slice(-4)} conectada`;
      return {
        connected: true,
        message: 'Login do Facebook verificado com sucesso! Sua sessão ficou salva localmente neste computador.',
        status: getLocalBrowserStatus(),
      };
    }

    sessionConnectedState = false;
    return {
      connected: false,
      message:
        'Ainda não detectamos seu login na janela do Facebook. Entre com sua conta na janela aberta do navegador e clique em "Verificar Login" novamente.',
      status: getLocalBrowserStatus(),
    };
  } finally {
    cdp.close();
  }
}

export async function disconnectFacebookSession(): Promise<LocalBrowserStatusSnapshot> {
  if (activeBrowserProcess && activeBrowserProcess.exitCode === null) {
    try {
      activeBrowserProcess.kill();
    } catch {
      // ignore
    }
    activeBrowserProcess = null;
    await sleep(600);
  }

  sessionConnectedState = false;
  lastVerifiedAt = null;
  accountHintState = null;

  try {
    if (fs.existsSync(LOCAL_PROFILE_DIR)) {
      fs.rmSync(LOCAL_PROFILE_DIR, { recursive: true, force: true });
    }
  } catch {
    // Ignore locked file on Windows; user can close browser window and retry
  }

  return getLocalBrowserStatus();
}

const EXTRACT_DOM_POSTS_SCRIPT = `(() => {
  // Expand "Ver mais" / "See more" buttons inside visible posts
  document.querySelectorAll('div[role="button"]').forEach((btn) => {
    const label = (btn.textContent || '').trim().toLowerCase();
    if (label === 'ver mais' || label === 'see more') {
      try { btn.click(); } catch {}
    }
  });

  const articles = Array.from(document.querySelectorAll('div[role="article"], div[data-pagelet^="FeedUnit"]'));
  const results = [];

  const parseEpoch = (v) => {
    if (typeof v === 'number' && Number.isFinite(v) && v > 1000000000 && v < 4102444800000) return v;
    if (typeof v === 'string' && /^\\d{10,13}$/.test(v.trim())) {
      const n = Number(v.trim());
      if (n > 1000000000 && n < 4102444800000) return n;
    }
    return null;
  };
  const scanPropsForDate = (obj, depth, seen) => {
    if (!obj || typeof obj !== 'object' || depth > 6 || seen.has(obj)) return null;
    seen.add(obj);
    if (Array.isArray(obj)) {
      for (let i = 0; i < Math.min(obj.length, 10); i++) {
        const hit = scanPropsForDate(obj[i], depth + 1, seen);
        if (hit) return hit;
      }
      return null;
    }
    for (const k of ['creation_time', 'creationTime', 'publish_time', 'publishTime', 'timestamp']) {
      const ep = parseEpoch(obj[k]);
      if (ep) return new Date(ep > 1e12 ? ep : ep * 1000).toISOString();
    }
    for (const k of Object.keys(obj)) {
      if (k.startsWith('_') || k === 'children' || k === 'return' || k === 'sibling' || k === 'child' || k === 'alternate' || k === 'stateNode' || k === 'attachments' || k === 'feedback' || k === 'comments') continue;
      let val;
      try { val = obj[k]; } catch { continue; }
      if (val && typeof val === 'object' && !(val instanceof Node) && val !== window) {
        const hit = scanPropsForDate(val, depth + 1, seen);
        if (hit) return hit;
      }
    }
    return null;
  };
  const readFiberDate = (node) => {
    if (!node) return null;
    const keys = Object.keys(node);
    const pk = keys.find((k) => k.startsWith('__reactProps$'));
    if (pk) {
      const hit = scanPropsForDate(node[pk], 0, new Set());
      if (hit) return hit;
    }
    const fk = keys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
    if (!fk) return null;
    let f = node[fk];
    for (let i = 0; i < 18 && f; i++) {
      const hit = scanPropsForDate(f.memoizedProps, 0, new Set());
      if (hit) return hit;
      f = f.return;
    }
    return null;
  };
  const readVisibleText = (rootEl) => {
    try {
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      const parts = [];
      let cur;
      while ((cur = walker.nextNode())) {
        const raw = String(cur.nodeValue || '').replace(/[\\u034f\\u200b\\u200c\\u200d\\ufeff]/g, '');
        if (!raw.trim()) continue;
        const p = cur.parentElement;
        if (!p) continue;
        const st = window.getComputedStyle(p);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || parseFloat(st.fontSize || '12') <= 1) continue;
        const range = document.createRange();
        range.selectNodeContents(cur);
        const rect = range.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1 || rect.left < -50 || rect.top < -50) continue;
        parts.push({ text: raw, top: Math.round(rect.top / 4), left: rect.left });
      }
      parts.sort((a, b) => (a.top !== b.top ? a.top - b.top : a.left - b.left));
      return parts.map((p) => p.text).join('').replace(/\\s+/g, ' ').trim();
    } catch {
      return (rootEl.innerText || '').replace(/[\\u034f\\u200b\\u200c\\u200d\\ufeff]/g, '').replace(/\\s+/g, ' ').trim();
    }
  };

  for (const art of articles) {
    if (art.closest('div[role="article"]') !== art) continue;

    // Collect post message text
    const textBlocks = [];
    art.querySelectorAll('div[dir="auto"], span[dir="auto"]').forEach((el) => {
      if (el.closest('form') || el.closest('[role="textbox"]')) return;
      const t = (el.innerText || el.textContent || '').trim();
      if (t.length >= 15 && !textBlocks.includes(t)) {
        textBlocks.push(t);
      }
    });

    const rawText = textBlocks.join('\\n').trim();
    if (rawText.length < 20) continue;

    // Author
    let authorName = 'Membro do grupo';
    let authorUrl = null;
    const authorLink = art.querySelector('h2 a[href], h3 a[href], h4 a[href], strong a[href]');
    if (authorLink) {
      const name = (authorLink.textContent || '').trim();
      if (name && name.length <= 120) authorName = name;
      const href = authorLink.getAttribute('href') || '';
      if (href.startsWith('http')) authorUrl = href.split('?')[0];
      else if (href.startsWith('/')) authorUrl = 'https://www.facebook.com' + href.split('?')[0];
    }

    // Permalink, post_id & published_at
    let postUrl = window.location.href;
    let postId = '';
    let publishedAtRaw = null;
    let permalinkAnchor = null;
    const links = Array.from(art.querySelectorAll('a[href]'));
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\\/(?:posts|permalink)\\/(\\d+)/) || href.match(/story_fbid=(\\d+)/) || href.match(/multi_permalinks=(\\d+)/);
      if (m) {
        postId = m[1];
        postUrl = href.startsWith('http') ? href.split('?')[0] : 'https://www.facebook.com' + href.split('?')[0];
        permalinkAnchor = a;
        break;
      }
    }
    if (permalinkAnchor) publishedAtRaw = readFiberDate(permalinkAnchor);
    if (!publishedAtRaw) publishedAtRaw = readFiberDate(art);
    if (!publishedAtRaw) {
      const utimeEl = art.querySelector('abbr[data-utime], [data-utime]');
      const utimeVal = utimeEl ? Number(utimeEl.getAttribute('data-utime')) : NaN;
      if (Number.isFinite(utimeVal) && utimeVal > 1000000000) {
        publishedAtRaw = new Date(utimeVal * 1000).toISOString();
      }
    }
    if (!publishedAtRaw) {
      const timeEl = art.querySelector('time[datetime]');
      const dt = timeEl ? (timeEl.getAttribute('datetime') || '').trim() : '';
      if (dt) publishedAtRaw = dt;
    }
    if (!publishedAtRaw && permalinkAnchor) {
      const aria = (permalinkAnchor.getAttribute('aria-label') || '').trim();
      const title = (permalinkAnchor.getAttribute('title') || '').trim();
      const vis = readVisibleText(permalinkAnchor);
      const candidate =
        aria.length >= 2 && aria.length <= 80
          ? aria
          : title.length >= 2 && title.length <= 80
            ? title
            : vis.length >= 2 && vis.length <= 60
              ? vis
              : '';
      if (candidate) publishedAtRaw = candidate;
    }

    const hasVideoOrReel = Boolean(
      art.querySelector('video') ||
      art.querySelector('a[href*="/reel/"]') ||
      art.querySelector('a[href*="/videos/"]')
    );

    results.push({
      post_id: postId,
      author_name: authorName,
      author_url: authorUrl,
      post_url: postUrl,
      raw_text: rawText,
      published_at: publishedAtRaw,
      has_video_or_reel: hasVideoOrReel,
    });
  }

  return {
    url: window.location.href,
    count: results.length,
    posts: results,
  };
})()`;

export async function scrapeGroupInLocalBrowser(params: {
  group: MonitoredGroup;
  shouldCancel: () => boolean;
  onProgress: (text: string) => void;
}): Promise<{ posts: LocalScrapedPost[]; error?: string; checkpoint?: boolean }> {
  const { group, shouldCancel, onProgress } = params;
  if (!isValidFacebookGroupUrl(group.url)) {
    return { posts: [], error: `URL inválida de grupo do Facebook: ${group.url}` };
  }

  const maxPosts = Math.max(5, Math.min(150, Number(group.max_posts) || 100));
  const { port } = await ensureBrowserLaunched(group.url);
  const targets = await fetchCdpTargets(port);
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!pageTarget?.webSocketDebuggerUrl) {
    return {
      posts: [],
      error: 'Não foi possível localizar uma aba aberta no navegador local.',
    };
  }

  const cdp = await LoopbackCdpClient.connect(pageTarget.webSocketDebuggerUrl);
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    onProgress(`Abrindo "${group.name}" no seu navegador local...`);
    await cdp.send('Page.navigate', { url: group.url });
    await sleep(4200);

    const collected = new Map<string, ExtractedDomPostCandidate>();
    const maxScrolls = Math.min(35, Math.max(8, Math.ceil(maxPosts / 3)));
    let stagnantRounds = 0;

    for (let step = 1; step <= maxScrolls; step++) {
      if (shouldCancel()) break;

      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: EXTRACT_DOM_POSTS_SCRIPT,
        returnByValue: true,
      });

      const val = (evalRes.result as { value?: { url?: string; posts?: ExtractedDomPostCandidate[] } })?.value;
      const currentUrl = val?.url || group.url;
      const loginCheck = isLoginOrCheckpointUrl(currentUrl);
      if (loginCheck.needsLogin) {
        sessionConnectedState = false;
        return {
          posts: [],
          checkpoint: loginCheck.isCheckpoint,
          error: loginCheck.isCheckpoint
            ? 'O Facebook pediu uma verificação de segurança (checkpoint) na janela do navegador. Resolva na janela aberta e tente novamente.'
            : 'Sua sessão do Facebook não está logada no navegador local. Vá em Configurações e clique em "Conectar Conta do Facebook".',
        };
      }

      const prevSize = collected.size;
      for (const candidate of val?.posts ?? []) {
        const key =
          candidate.post_id ||
          String(candidate.raw_text ?? '')
            .trim()
            .slice(0, 90)
            .toLowerCase();
        if (key && !collected.has(key)) {
          collected.set(key, candidate);
        }
      }

      onProgress(`"${group.name}": ${collected.size}/${maxPosts} posts lidos (rolagem ${step}/${maxScrolls})...`);

      if (collected.size >= maxPosts) break;
      if (collected.size === prevSize) {
        stagnantRounds += 1;
        if (stagnantRounds >= 4) break;
      } else {
        stagnantRounds = 0;
      }

      // Smooth human-like scroll cadence
      const scrollPx = 1100 + Math.floor(Math.random() * 550);
      await cdp.send('Runtime.evaluate', {
        expression: `window.scrollBy({ top: ${scrollPx}, behavior: 'smooth' });`,
      });
      await sleep(1650 + Math.floor(Math.random() * 900));
    }

    const normalized = normalizeDomExtractedPosts(Array.from(collected.values()), group.url, maxPosts);
    sessionConnectedState = true;
    lastVerifiedAt = new Date().toISOString();

    if (normalized.length === 0) {
      return {
        posts: [],
        error: `Nenhum post legível encontrado em "${group.name}". Verifique se você já é membro deste grupo na janela do Facebook.`,
      };
    }

    return { posts: normalized };
  } finally {
    cdp.close();
  }
}
