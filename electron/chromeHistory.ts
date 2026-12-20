import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import Database from 'better-sqlite3';

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: string;
  visitMs: number;
  source: 'chrome' | 'agent';
}

export interface HistorySearchResult {
  entries: HistoryEntry[];
  chromeFound: boolean;
  note?: string;
}

const MAX_AGENT_HISTORY = 1000;
/** Milliseconds between 1601-01-01 (WebKit epoch) and 1970-01-01 (Unix epoch). */
const WEBKIT_EPOCH_OFFSET_MS = 11644473600000;

function agentHistoryFile(): string {
  return path.join(app.getPath('userData'), 'agent-browser-history.json');
}

function readAgentHistory(): HistoryEntry[] {
  try {
    const file = agentHistoryFile();
    if (!existsSync(file)) return [];
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HistoryEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as HistoryEntry).url === 'string' &&
        typeof (item as HistoryEntry).visitMs === 'number',
    );
  } catch {
    return [];
  }
}

function writeAgentHistory(entries: HistoryEntry[]): void {
  try {
    const file = agentHistoryFile();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(entries.slice(0, MAX_AGENT_HISTORY)), 'utf8');
  } catch {
    // Non-fatal: history persistence is best-effort.
  }
}

/** Records a page visit from the built-in Agent Browser. */
export function recordAgentVisit(url: string, title = ''): void {
  const cleanUrl = url.trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return;
  const now = Date.now();
  const entries = readAgentHistory();
  const existing = entries.findIndex((item) => item.url === cleanUrl);
  const cleanTitle = title.trim() || (existing >= 0 ? entries[existing].title : '');
  const next: HistoryEntry = {
    url: cleanUrl,
    title: cleanTitle,
    visitedAt: new Date(now).toISOString(),
    visitMs: now,
    source: 'agent',
  };
  if (existing >= 0) entries.splice(existing, 1);
  entries.unshift(next);
  writeAgentHistory(entries);
}

/** Returns candidate Chrome / Chromium profile History files for the current OS. */
export function findChromeHistoryFiles(): string[] {
  const home = os.homedir();
  const roots: string[] = [];
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    roots.push(path.join(localAppData, 'Google', 'Chrome', 'User Data'));
  } else if (process.platform === 'darwin') {
    roots.push(path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'));
  } else if (process.platform === 'linux') {
    roots.push(path.join(home, '.config', 'google-chrome'), path.join(home, '.config', 'chromium'));
  }

  const files: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const def = path.join(root, 'Default', 'History');
    if (existsSync(def)) files.push(def);
    try {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^Profile\s+\d+$/i.test(entry.name)) continue;
        const candidate = path.join(root, entry.name, 'History');
        if (existsSync(candidate)) files.push(candidate);
      }
    } catch {
      // Ignore unreadable directories.
    }
  }
  return files;
}

function webkitToMs(webkitMicros: number): number {
  if (!Number.isFinite(webkitMicros) || webkitMicros <= 0) return 0;
  return Math.floor(webkitMicros / 1000) - WEBKIT_EPOCH_OFFSET_MS;
}

function safeUnlink(file: string): void {
  try {
    if (existsSync(file)) unlinkSync(file);
  } catch {
    // Ignore cleanup errors.
  }
}

interface ChromeRow {
  url: string;
  title: string | null;
  last_visit_time: number;
}

/**
 * Copies one Chrome History SQLite file to a temp path (alongside -wal/-shm if present),
 * reads matching URLs read-only, closes the DB, and deletes the temp copy.
 */
function readOneChromeHistory(sourceFile: string, query: string, domain: string, limit: number): HistoryEntry[] {
  const tmp = path.join(os.tmpdir(), 'autonomous-chrome-history-' + randomUUID() + '.sqlite');
  let db: Database.Database | null = null;
  try {
    copyFileSync(sourceFile, tmp);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(sourceFile + suffix)) {
        try {
          copyFileSync(sourceFile + suffix, tmp + suffix);
        } catch {
          // Best-effort WAL copy; main DB copy is still readable.
        }
      }
    }
    db = new Database(tmp, { readonly: true, fileMustExist: true });
    const conditions = ['last_visit_time > 0'];
    const params: unknown[] = [];
    if (query) {
      conditions.push('(url LIKE ? OR title LIKE ?)');
      const like = '%' + query + '%';
      params.push(like, like);
    }
    if (domain) {
      conditions.push('url LIKE ?');
      params.push('%' + domain + '%');
    }
    const sql =
      'SELECT url, title, last_visit_time FROM urls WHERE ' +
      conditions.join(' AND ') +
      ' ORDER BY last_visit_time DESC LIMIT ?';
    params.push(Math.max(limit * 2, 50));
    const rows = db.prepare(sql).all(...params) as ChromeRow[];
    const out: HistoryEntry[] = [];
    for (const row of rows) {
      if (!row.url || !/^https?:\/\//i.test(row.url)) continue;
      const visitMs = webkitToMs(Number(row.last_visit_time));
      if (visitMs <= 0) continue;
      out.push({
        url: row.url,
        title: (row.title ?? '').trim(),
        visitedAt: new Date(visitMs).toISOString(),
        visitMs,
        source: 'chrome',
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
    safeUnlink(tmp);
    safeUnlink(tmp + '-wal');
    safeUnlink(tmp + '-shm');
  }
}

function matchesDomain(url: string, domain: string): boolean {
  if (!domain) return true;
  const want = domain.toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === want || host.endsWith('.' + want);
  } catch {
    return url.toLowerCase().includes(want);
  }
}

/**
 * Searches merged Chrome + Agent Browser history, newest-first and deduplicated by URL.
 * Never throws; returns agent history plus a note if Chrome history is unavailable.
 */
export function searchBrowserHistory(options: { query?: string; domain?: string; limit?: number } = {}): HistorySearchResult {
  const query = (options.query ?? '').trim();
  const domain = (options.domain ?? '').trim();
  const limit = Math.min(100, Math.max(1, Math.round(options.limit ?? 30)));
  const lowerQuery = query.toLowerCase();

  const agentEntries = readAgentHistory().filter((item) => {
    if (lowerQuery && !item.url.toLowerCase().includes(lowerQuery) && !item.title.toLowerCase().includes(lowerQuery)) return false;
    return matchesDomain(item.url, domain);
  });

  const chromeFiles = findChromeHistoryFiles();
  const chromeEntries: HistoryEntry[] = [];
  for (const file of chromeFiles) {
    const rows = readOneChromeHistory(file, query, domain, limit);
    for (const row of rows) {
      if (matchesDomain(row.url, domain)) chromeEntries.push(row);
    }
  }

  const byUrl = new Map<string, HistoryEntry>();
  for (const item of [...agentEntries, ...chromeEntries]) {
    const existing = byUrl.get(item.url);
    if (!existing || item.visitMs > existing.visitMs) {
      byUrl.set(item.url, item);
    }
  }

  const merged = Array.from(byUrl.values())
    .sort((a, b) => b.visitMs - a.visitMs)
    .slice(0, limit);

  const chromeFound = chromeFiles.length > 0;
  return {
    entries: merged,
    chromeFound,
    ...(chromeFound ? {} : { note: 'Chrome history was not found on this computer; showing Agent Browser history only.' }),
  };
}
