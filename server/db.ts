import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeSchedulerInterval } from '../src/lib/apifyFacebookParser';
import { buildPostHashSeed } from '../src/lib/radarRules';
import type { DashboardStats, Lead, LeadIntent, LeadStatus, ScanRun } from '../src/types/radar';

const VALID_STATUSES = new Set<LeadStatus>(['NOVO', 'CONTATADO', 'DESCARTADO']);
const VALID_INTENTS = new Set<LeadIntent>(['COMPRA', 'ALUGUEL', 'PERMUTA_OU_OUTRO']);

const DATA_DIR = path.resolve(process.cwd(), 'radar-imobiliario', 'data');
const DB_PATH = path.join(DATA_DIR, 'leads.db');

export function computePostHash(
  groupUrl: string,
  rawText: string,
  postUrl?: string | null
): string {
  const seed = buildPostHashSeed(groupUrl, rawText, postUrl);
  return crypto.createHash('sha256').update(seed, 'utf8').digest('hex');
}

function utcNowSql(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

let dbInstance: DatabaseSync | null = null;

function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);

  db.exec(`
    CREATE TABLE IF NOT EXISTS raw_posts_seen (
      post_hash TEXT PRIMARY KEY,
      seen_at DATETIME NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_hash TEXT UNIQUE NOT NULL,
      group_name TEXT NOT NULL,
      author_name TEXT NOT NULL,
      author_url TEXT NULL,
      post_url TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      intent_type TEXT NOT NULL,
      confidence_score INTEGER NOT NULL,
      property_type TEXT NOT NULL,
      location_mentioned TEXT NOT NULL,
      budget_mentioned TEXT NOT NULL,
      contact_in_text TEXT NULL,
      summary TEXT NOT NULL,
      suggested_opener TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'NOVO',
      published_at TEXT NULL,
      captured_at DATETIME NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scan_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      started_at DATETIME NOT NULL,
      finished_at DATETIME NULL,
      status TEXT NOT NULL,
      posts_collected INTEGER NOT NULL DEFAULT 0,
      posts_new INTEGER NOT NULL DEFAULT 0,
      leads_created INTEGER NOT NULL DEFAULT 0,
      checkpoint_alert INTEGER NOT NULL DEFAULT 0,
      message TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS radar_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cloud_sync_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_hash TEXT UNIQUE NOT NULL,
      is_lead INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      synced_to_cloud INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status);
    CREATE INDEX IF NOT EXISTS idx_leads_intent ON leads (intent_type);
    CREATE INDEX IF NOT EXISTS idx_leads_captured_at ON leads (captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cloud_inbox_synced ON cloud_sync_inbox (synced_to_cloud);
  `);

  // Safe migration for existing SQLite databases created before published_at
  const leadCols = db.prepare('PRAGMA table_info(leads)').all() as Array<{ name: string }>;
  if (!leadCols.some((c) => c.name === 'published_at')) {
    db.exec('ALTER TABLE leads ADD COLUMN published_at TEXT NULL');
  }

  dbInstance = db;
  return db;
}

export function listLeads(filters: {
  status?: string;
  intent?: string;
  search?: string;
  sort?: 'newest' | 'oldest';
}): Lead[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.status && filters.status !== 'TODOS') {
    if (!VALID_STATUSES.has(filters.status as LeadStatus)) {
      throw new Error(`Status inválido: ${filters.status}`);
    }
    clauses.push('status = ?');
    params.push(filters.status);
  }

  if (filters.intent && filters.intent !== 'TODOS') {
    if (!VALID_INTENTS.has(filters.intent as LeadIntent)) {
      throw new Error(`Intenção inválida: ${filters.intent}`);
    }
    clauses.push('intent_type = ?');
    params.push(filters.intent);
  }

  if (filters.search && filters.search.trim()) {
    const like = `%${filters.search.trim()}%`;
    clauses.push(
      '(author_name LIKE ? OR group_name LIKE ? OR summary LIKE ? OR location_mentioned LIKE ? OR property_type LIKE ? OR raw_text LIKE ?)'
    );
    params.push(like, like, like, like, like, like);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const direction = filters.sort === 'oldest' ? 'ASC' : 'DESC';
  const sql = `SELECT * FROM leads ${whereSql} ORDER BY COALESCE(datetime(published_at), datetime(captured_at)) ${direction}, confidence_score DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    ...(row as unknown as Lead),
    id: String(row.id),
    published_at: typeof row.published_at === 'string' && row.published_at ? row.published_at : null,
  }));
}

export function updateLeadStatus(leadId: number, status: LeadStatus): boolean {
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`Status inválido: ${status}`);
  }
  const db = getDb();
  const result = db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(status, leadId);
  return Number(result.changes) > 0;
}

export function deleteLead(leadId: number): boolean {
  const db = getDb();
  const result = db.prepare('DELETE FROM leads WHERE id = ?').run(leadId);
  return Number(result.changes) > 0;
}

export function deleteLeadsByIds(leadIds: number[]): number {
  const validIds = Array.from(
    new Set(leadIds.filter((id) => Number.isInteger(id) && id > 0))
  );
  if (validIds.length === 0) return 0;
  const db = getDb();
  const placeholders = validIds.map(() => '?').join(',');
  const result = db.prepare(`DELETE FROM leads WHERE id IN (${placeholders})`).run(...validIds);
  return Number(result.changes);
}

export function deleteAllDiscardedLeads(): number {
  const db = getDb();
  const result = db.prepare("DELETE FROM leads WHERE status = 'DESCARTADO'").run();
  return Number(result.changes);
}

export function backfillLeadPublishedAt(
  entries: Array<{ post_hash: string; published_at?: string | null }>
): number {
  if (entries.length === 0) return 0;
  const db = getDb();
  const stmt = db.prepare(
    "UPDATE leads SET published_at = ? WHERE post_hash = ? AND (published_at IS NULL OR published_at = '')"
  );
  let updated = 0;
  for (const entry of entries) {
    const pub =
      typeof entry.published_at === 'string' && entry.published_at.trim()
        ? entry.published_at.trim().slice(0, 40)
        : null;
    if (!pub || !entry.post_hash) continue;
    const res = stmt.run(pub, entry.post_hash);
    updated += Number(res.changes);
  }
  return updated;
}

export function filterUnseenHashes(hashes: string[]): Set<string> {
  if (hashes.length === 0) return new Set();
  const db = getDb();
  const unique = Array.from(new Set(hashes));
  const placeholders = unique.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT post_hash FROM raw_posts_seen WHERE post_hash IN (${placeholders})`)
    .all(...unique) as Array<{ post_hash: string }>;
  const seen = new Set(rows.map((r) => r.post_hash));
  return new Set(unique.filter((h) => !seen.has(h)));
}

export function markPostsSeen(hashes: string[]): void {
  if (hashes.length === 0) return;
  const db = getDb();
  const now = utcNowSql();
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO raw_posts_seen (post_hash, seen_at) VALUES (?, ?)'
  );
  for (const hash of hashes) {
    stmt.run(hash, now);
  }
}

export function insertLead(
  lead: Omit<Lead, 'id' | 'captured_at'> & { captured_at?: string; published_at?: string | null }
): number | null {
  const db = getDb();
  const intent: LeadIntent = VALID_INTENTS.has(lead.intent_type)
    ? lead.intent_type
    : 'PERMUTA_OU_OUTRO';
  const status: LeadStatus = VALID_STATUSES.has(lead.status) ? lead.status : 'NOVO';
  const score = Math.max(0, Math.min(100, Math.round(lead.confidence_score)));
  const capturedAt = lead.captured_at ?? utcNowSql();
  const publishedAt =
    typeof lead.published_at === 'string' && lead.published_at.trim()
      ? lead.published_at.trim().slice(0, 40)
      : null;

  const res = db
    .prepare(`
      INSERT OR IGNORE INTO leads (
        post_hash, group_name, author_name, author_url, post_url,
        raw_text, intent_type, confidence_score, property_type,
        location_mentioned, budget_mentioned, contact_in_text,
        summary, suggested_opener, status, published_at, captured_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      lead.post_hash,
      lead.group_name,
      lead.author_name,
      lead.author_url,
      lead.post_url,
      lead.raw_text,
      intent,
      score,
      lead.property_type || 'Não especificado',
      lead.location_mentioned || 'Não informado',
      lead.budget_mentioned || 'Não informado',
      lead.contact_in_text,
      lead.summary,
      lead.suggested_opener,
      status,
      publishedAt,
      capturedAt
    );

  return Number(res.changes) > 0 ? Number(res.lastInsertRowid) : null;
}

export function getStats(activeGroupsCount: number): DashboardStats {
  const db = getDb();
  const todayPrefix = `${new Date().toISOString().slice(0, 10)}%`;

  const novosHoje = (
    db
      .prepare("SELECT COUNT(*) AS c FROM leads WHERE status = 'NOVO' AND captured_at LIKE ?")
      .get(todayPrefix) as { c: number }
  ).c;
  const totalNovos = (
    db.prepare("SELECT COUNT(*) AS c FROM leads WHERE status = 'NOVO'").get() as { c: number }
  ).c;
  const totalContatados = (
    db.prepare("SELECT COUNT(*) AS c FROM leads WHERE status = 'CONTATADO'").get() as { c: number }
  ).c;
  const totalDescartados = (
    db.prepare("SELECT COUNT(*) AS c FROM leads WHERE status = 'DESCARTADO'").get() as { c: number }
  ).c;
  const totalVistos = (
    db.prepare('SELECT COUNT(*) AS c FROM raw_posts_seen').get() as { c: number }
  ).c;

  return {
    novos_hoje: Number(novosHoje),
    total_novos: Number(totalNovos),
    total_contatados: Number(totalContatados),
    total_descartados: Number(totalDescartados),
    total_leads: Number(totalNovos) + Number(totalContatados) + Number(totalDescartados),
    total_posts_vistos: Number(totalVistos),
    active_groups: activeGroupsCount,
  };
}

export function startScanRun(): number {
  const db = getDb();
  const res = db
    .prepare("INSERT INTO scan_runs (started_at, status, message) VALUES (?, 'RUNNING', ?)")
    .run(utcNowSql(), 'Varredura e classificação Gemini em andamento...');
  return Number(res.lastInsertRowid);
}

export function finishScanRun(params: {
  runId: number;
  status: ScanRun['status'];
  postsCollected?: number;
  postsNew?: number;
  leadsCreated?: number;
  checkpointAlert?: boolean;
  message: string;
}): void {
  const db = getDb();
  db.prepare(`
    UPDATE scan_runs
    SET finished_at = ?, status = ?, posts_collected = ?,
        posts_new = ?, leads_created = ?, checkpoint_alert = ?, message = ?
    WHERE id = ?
  `).run(
    utcNowSql(),
    params.status,
    params.postsCollected ?? 0,
    params.postsNew ?? 0,
    params.leadsCreated ?? 0,
    params.checkpointAlert ? 1 : 0,
    params.message,
    params.runId
  );
}

export function getLastScanRun(): ScanRun | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    ...(row as unknown as ScanRun),
    id: String(row.id),
  };
}

export function getConfigValue(key: string): string | null {
  const db = getDb();
  const row = db
    .prepare('SELECT value FROM radar_config WHERE key = ?')
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setConfigValue(key: string, value: string): void {
  const db = getDb();
  db.prepare(
    'INSERT INTO radar_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

export function getOrCreateExtensionToken(): string {
  const existing = getConfigValue('extension_sync_token');
  if (existing && existing.length >= 32) {
    return existing;
  }
  const fresh = crypto.randomBytes(24).toString('hex');
  setConfigValue('extension_sync_token', fresh);
  return fresh;
}

export function rotateExtensionToken(): string {
  const fresh = crypto.randomBytes(24).toString('hex');
  setConfigValue('extension_sync_token', fresh);
  return fresh;
}

export function verifyExtensionToken(candidate: string | undefined | null): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const expected = getOrCreateExtensionToken();
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function recordExtensionSyncEvent(params: {
  postsReceived: number;
  leadsCreated: number;
  message: string;
}): void {
  const prevTotal = Number(getConfigValue('extension_total_posts') ?? 0) || 0;
  setConfigValue('extension_total_posts', String(prevTotal + params.postsReceived));
  setConfigValue('extension_last_sync_at', new Date().toISOString());
  setConfigValue('extension_last_message', params.message.slice(0, 400));
}

export function getExtensionSyncMetadata(): {
  token: string;
  lastSyncAt: string | null;
  lastMessage: string | null;
  totalPostsReceived: number;
} {
  return {
    token: getOrCreateExtensionToken(),
    lastSyncAt: getConfigValue('extension_last_sync_at'),
    lastMessage: getConfigValue('extension_last_message'),
    totalPostsReceived: Number(getConfigValue('extension_total_posts') ?? 0) || 0,
  };
}

export function enqueueCloudSyncItem(params: {
  postHash: string;
  isLead: boolean;
  payload: Record<string, unknown>;
}): void {
  const db = getDb();
  db.prepare(`
    INSERT OR IGNORE INTO cloud_sync_inbox (
      post_hash, is_lead, payload_json, synced_to_cloud, created_at
    ) VALUES (?, ?, ?, 0, ?)
  `).run(
    params.postHash,
    params.isLead ? 1 : 0,
    JSON.stringify(params.payload),
    utcNowSql()
  );
}

export function listPendingCloudSyncItems(): Array<{
  id: number;
  postHash: string;
  isLead: boolean;
  payload: Record<string, unknown>;
}> {
  const db = getDb();
  const rows = db
    .prepare(
      'SELECT id, post_hash, is_lead, payload_json FROM cloud_sync_inbox WHERE synced_to_cloud = 0 ORDER BY id ASC LIMIT 50'
    )
    .all() as Array<{
    id: number;
    post_hash: string;
    is_lead: number;
    payload_json: string;
  }>;

  return rows.map((row) => ({
    id: Number(row.id),
    postHash: row.post_hash,
    isLead: row.is_lead === 1,
    payload: JSON.parse(row.payload_json) as Record<string, unknown>,
  }));
}

export function ackCloudSyncItems(ids: number[]): void {
  if (ids.length === 0) return;
  const db = getDb();
  const valid = ids.filter((id) => Number.isInteger(id) && id > 0);
  if (valid.length === 0) return;
  const placeholders = valid.map(() => '?').join(',');
  db.prepare(`UPDATE cloud_sync_inbox SET synced_to_cloud = 1 WHERE id IN (${placeholders})`).run(
    ...valid
  );
}

export interface CloudSchedulerConfig {
  enabled: boolean;
  intervalMinutes: number;
  lastAutoRunAt: string | null;
  nextRunAt: string | null;
}

export function getCloudSchedulerConfig(): CloudSchedulerConfig {
  const enabled = getConfigValue('cloud_scheduler_enabled') === '1';
  const rawInterval = Number(getConfigValue('cloud_scheduler_interval_min') ?? 60);
  const intervalMinutes = normalizeSchedulerInterval(rawInterval);
  return {
    enabled,
    intervalMinutes,
    lastAutoRunAt: getConfigValue('cloud_scheduler_last_run_at'),
    nextRunAt: getConfigValue('cloud_scheduler_next_run_at'),
  };
}

export function setCloudSchedulerConfig(next: {
  enabled?: boolean;
  intervalMinutes?: number;
  lastAutoRunAt?: string | null;
  nextRunAt?: string | null;
}): CloudSchedulerConfig {
  if (typeof next.enabled === 'boolean') {
    setConfigValue('cloud_scheduler_enabled', next.enabled ? '1' : '0');
  }
  if (typeof next.intervalMinutes === 'number') {
    const safe = normalizeSchedulerInterval(next.intervalMinutes);
    setConfigValue('cloud_scheduler_interval_min', String(safe));
  }
  if (next.lastAutoRunAt !== undefined) {
    setConfigValue('cloud_scheduler_last_run_at', next.lastAutoRunAt ?? '');
  }
  if (next.nextRunAt !== undefined) {
    setConfigValue('cloud_scheduler_next_run_at', next.nextRunAt ?? '');
  }
  return getCloudSchedulerConfig();
}


