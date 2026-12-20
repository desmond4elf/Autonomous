import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import type { ToolOutput } from './shared';

/**
 * Minimal Model Context Protocol client (JSON-RPC 2.0) with stdio and Streamable HTTP/SSE transports.
 * Server configs live in userData/mcp.json. No native dependencies.
 */

export type McpStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface McpServerConfig {
  id: string;
  name: string;
  type: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; [key: string]: unknown };
}

export interface McpServerView extends McpServerConfig {
  status: McpStatus;
  error: string;
  tools: McpToolInfo[];
  serverInfo: string;
}

interface Runtime {
  status: McpStatus;
  error: string;
  tools: McpToolInfo[];
  serverInfo: string;
  conn: McpConnection | null;
  token: number;
}

const PROTOCOL_VERSION = '2025-03-26';
const CONNECT_TIMEOUT_MS = 30000;
const CALL_TIMEOUT_MS = 120000;
const MAX_RESULT_CHARS = 40000;

let configPath = '';
let configs: McpServerConfig[] = [];
const runtimes = new Map<string, Runtime>();
let hostWindow: BrowserWindow | null = null;
let shuttingDown = false;

// ---------------------------------------------------------------------------
// Config persistence
// ---------------------------------------------------------------------------

export function initMcp(userDataDir: string): void {
  configPath = path.join(userDataDir, 'mcp.json');
  configs = readConfigs();
  for (const config of configs) ensureRuntime(config.id);
}

function readConfigs(): McpServerConfig[] {
  try {
    const data = JSON.parse(readFileSync(configPath, 'utf8')) as { servers?: unknown };
    const list = Array.isArray(data?.servers) ? data.servers : [];
    return list.map((item) => normalizeConfig(item)).filter((c): c is McpServerConfig => c !== null);
  } catch {
    return [];
  }
}

function writeConfigs(): void {
  if (!configPath) return;
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ servers: configs }, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function strRecord(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') out[k] = String(val);
  }
  return out;
}

function slugId(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'server';
  let id = base;
  let n = 2;
  while (configs.some((c) => c.id === id)) id = base + '-' + n++;
  return id;
}

function normalizeConfig(raw: unknown, fallbackId?: string): McpServerConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name) || str(r.id);
  if (!name) return null;
  const url = str(r.url);
  const type: 'stdio' | 'http' = r.type === 'http' || r.type === 'sse' || r.type === 'streamable-http' || (!r.command && url) ? 'http' : 'stdio';
  const config: McpServerConfig = {
    id: str(r.id) || fallbackId || slugId(name),
    name,
    type,
    enabled: r.enabled !== false && r.disabled !== true,
  };
  if (type === 'stdio') {
    config.command = str(r.command);
    config.args = Array.isArray(r.args) ? r.args.map((a) => String(a)) : [];
    config.env = strRecord(r.env);
    if (str(r.cwd)) config.cwd = str(r.cwd);
    if (!config.command) return null;
  } else {
    config.url = url;
    config.headers = strRecord(r.headers);
    if (!/^https?:\/\//i.test(url)) return null;
  }
  return config;
}

function ensureRuntime(id: string): Runtime {
  let rt = runtimes.get(id);
  if (!rt) {
    rt = { status: 'disconnected', error: '', tools: [], serverInfo: '', conn: null, token: 0 };
    runtimes.set(id, rt);
  }
  return rt;
}

// ---------------------------------------------------------------------------
// JSON-RPC connections
// ---------------------------------------------------------------------------

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface McpConnection {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params?: unknown): Promise<void>;
  close(): void;
  onClose?: (reason: string) => void;
}

class Pending {
  map = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  next = 1;

  add(timeoutMs: number): { id: number; promise: Promise<unknown> } {
    const id = this.next++;
    const promise = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.map.delete(id);
        reject(new Error('MCP request timed out.'));
      }, timeoutMs);
      this.map.set(id, { resolve, reject, timer });
    });
    return { id, promise };
  }

  settle(msg: JsonRpcMessage): boolean {
    if (msg.id === undefined || msg.id === null || msg.method) return false;
    const entry = this.map.get(Number(msg.id));
    if (!entry) return false;
    this.map.delete(Number(msg.id));
    clearTimeout(entry.timer);
    if (msg.error) entry.reject(new Error(msg.error.message || 'MCP error ' + String(msg.error.code ?? '')));
    else entry.resolve(msg.result);
    return true;
  }

  rejectAll(reason: string): void {
    for (const entry of this.map.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.map.clear();
  }
}

/** Resolves Windows command shims (npx -> npx.cmd) and detects .cmd/.bat launchers. */
function resolveWindowsCommand(command: string): { file: string; shim: boolean } {
  if (process.platform !== 'win32') return { file: command, shim: false };
  let file = command;
  if (!/[\\/]/.test(command) && !/\.(exe|cmd|bat|com)$/i.test(command)) {
    try {
      const found = spawnSync('where', [command], { windowsHide: true, encoding: 'utf8' });
      const lines = String(found.stdout || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      file = lines.find((l) => /\.exe$/i.test(l)) ?? lines.find((l) => /\.(cmd|bat)$/i.test(l)) ?? lines[0] ?? command;
      if (file === command && existsSync(command + '.cmd')) file = command + '.cmd';
    } catch {
      // keep original
    }
  }
  return { file, shim: /\.(cmd|bat)$/i.test(file) };
}

class StdioConnection implements McpConnection {
  private proc: ChildProcess;
  private pending = new Pending();
  private buffer = '';
  private stderr = '';
  private closed = false;
  onClose?: (reason: string) => void;

  constructor(config: McpServerConfig) {
    const env = { ...process.env, ...(config.env ?? {}) };
    const { file, shim } = resolveWindowsCommand(config.command ?? '');
    const args = config.args ?? [];
    const cwd = config.cwd && existsSync(config.cwd) ? config.cwd : undefined;
    if (shim) {
      // .cmd/.bat files must run through cmd.exe on Windows.
      const quote = (s: string) => '"' + s.replace(/"/g, '\\"') + '"';
      this.proc = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + [file, ...args].map(quote).join(' ') + '"'], {
        env,
        cwd,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      this.proc = spawn(file, args, { env, cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    }
    this.proc.stdout?.setEncoding('utf8');
    this.proc.stderr?.setEncoding('utf8');
    this.proc.stdout?.on('data', (chunk: string) => this.onData(chunk));
    this.proc.stderr?.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.proc.stdin?.on('error', () => undefined);
    this.proc.on('error', (error) => this.fail('Could not start "' + (config.command ?? '') + '": ' + error.message));
    this.proc.on('exit', (code, signal) => {
      const tail = this.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      this.fail('MCP server exited' + (code !== null ? ' (code ' + code + ')' : signal ? ' (' + signal + ')' : '') + (tail ? ': ' + tail : ''));
    });
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.pending.rejectAll(reason);
    this.onClose?.(reason);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as JsonRpcMessage;
        this.pending.settle(msg);
      } catch {
        // Ignore non-JSON stdout noise.
      }
    }
  }

  private send(msg: unknown): void {
    if (this.closed || !this.proc.stdin || this.proc.stdin.destroyed) throw new Error('MCP server is not running.');
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  request(method: string, params?: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    const { id, promise } = this.pending.add(timeoutMs);
    try {
      this.send({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    } catch (error) {
      this.pending.settle({ id, error: { message: error instanceof Error ? error.message : String(error) } });
    }
    return promise;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
  }

  close(): void {
    if (this.closed && this.proc.exitCode !== null) return;
    this.closed = true;
    this.pending.rejectAll('MCP server disconnected.');
    const proc = this.proc;
    if (proc.exitCode !== null || proc.pid === undefined) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
    } else {
      try {
        proc.kill('SIGTERM');
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL');
        }, 1500).unref();
      } catch {
        // ignore
      }
    }
  }
}

/** Parses SSE text into data payloads (events separated by blank lines). */
function parseSse(text: string): { event: string; data: string }[] {
  const events: { event: string; data: string }[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length) events.push({ event, data: data.join('\n') });
  }
  return events;
}

class HttpConnection implements McpConnection {
  private pending = new Pending();
  private sessionId = '';
  private protocol = PROTOCOL_VERSION;
  private closed = false;
  private endpoint: string;
  /** Legacy HTTP+SSE transport: POST endpoint announced by the server's "endpoint" event. */
  private legacyPostUrl: string | null = null;
  private legacyAbort: AbortController | null = null;
  onClose?: (reason: string) => void;

  private config: McpServerConfig;

  constructor(config: McpServerConfig) {
    this.config = config;
    this.endpoint = config.url ?? '';
  }

  setProtocol(version: string): void {
    this.protocol = version;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...(this.config.headers ?? {}),
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.sessionId ? { 'MCP-Protocol-Version': this.protocol } : {}),
      ...extra,
    };
  }

  private async readResponse(res: Response, id: number): Promise<JsonRpcMessage | null> {
    const type = res.headers.get('content-type') || '';
    if (type.includes('text/event-stream')) {
      const text = await res.text();
      for (const ev of parseSse(text)) {
        try {
          const msg = JSON.parse(ev.data) as JsonRpcMessage;
          if (Number(msg.id) === id && !msg.method) return msg;
        } catch {
          // ignore
        }
      }
      return null;
    }
    const text = await res.text();
    if (!text.trim()) return null;
    const parsed = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
    if (Array.isArray(parsed)) return parsed.find((m) => Number(m.id) === id) ?? null;
    return parsed;
  }

  /** Legacy SSE transport (2024-11-05): GET the stream, read the endpoint event, receive replies on the stream. */
  private async openLegacySse(): Promise<void> {
    const controller = new AbortController();
    this.legacyAbort = controller;
    const res = await fetch(this.endpoint, {
      headers: { ...(this.config.headers ?? {}), Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!res.ok || !res.body) throw new Error('SSE connection failed: HTTP ' + res.status);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let resolveEndpoint: (url: string) => void = () => undefined;
    const endpointPromise = new Promise<string>((resolve) => (resolveEndpoint = resolve));
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split(/\r?\n\r?\n/);
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            for (const ev of parseSse(part + '\n\n')) {
              if (ev.event === 'endpoint') resolveEndpoint(new URL(ev.data.trim(), this.endpoint).toString());
              else {
                try {
                  this.pending.settle(JSON.parse(ev.data) as JsonRpcMessage);
                } catch {
                  // ignore
                }
              }
            }
          }
        }
      } catch {
        // stream closed
      }
      if (!this.closed) this.onClose?.('MCP SSE stream closed.');
    })();
    const url = await Promise.race([
      endpointPromise,
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('SSE endpoint event timed out.')), CONNECT_TIMEOUT_MS)),
    ]);
    this.legacyPostUrl = url;
  }

  async request(method: string, params?: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.closed) throw new Error('MCP server disconnected.');
    const { id, promise } = this.pending.add(timeoutMs);
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) });
    void (async () => {
      try {
        if (this.legacyPostUrl) {
          const res = await fetch(this.legacyPostUrl, { method: 'POST', headers: this.headers(), body });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return; // reply arrives on the SSE stream
        }
        const res = await fetch(this.endpoint, { method: 'POST', headers: this.headers(), body });
        const sid = res.headers.get('mcp-session-id');
        if (sid) this.sessionId = sid;
        if ((res.status === 404 || res.status === 405) && method === 'initialize') {
          // Maybe a legacy SSE-only server.
          await this.openLegacySse();
          const retry = await fetch(this.legacyPostUrl!, { method: 'POST', headers: this.headers(), body });
          if (!retry.ok) throw new Error('HTTP ' + retry.status);
          return;
        }
        if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + res.statusText);
        const msg = await this.readResponse(res, id);
        if (!msg) throw new Error('Empty MCP response.');
        this.pending.settle(msg);
      } catch (error) {
        this.pending.settle({ id, error: { message: error instanceof Error ? error.message : String(error) } });
      }
    })();
    return promise;
  }

  async notify(method: string, params?: unknown): Promise<void> {
    const body = JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) });
    const res = await fetch(this.legacyPostUrl ?? this.endpoint, { method: 'POST', headers: this.headers(), body });
    if (!res.ok && res.status !== 202) throw new Error('HTTP ' + res.status);
  }

  close(): void {
    this.closed = true;
    this.pending.rejectAll('MCP server disconnected.');
    this.legacyAbort?.abort();
    if (this.sessionId && !this.legacyPostUrl) {
      void fetch(this.endpoint, { method: 'DELETE', headers: this.headers() }).catch(() => undefined);
    }
  }
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

function broadcast(): void {
  if (!hostWindow || hostWindow.isDestroyed() || hostWindow.webContents.isDestroyed()) return;
  hostWindow.webContents.send('mcp:state', listMcpServers());
}

export function setMcpHost(win: BrowserWindow): void {
  hostWindow = win;
}

async function listAllTools(conn: McpConnection): Promise<McpToolInfo[]> {
  const tools: McpToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = (await conn.request('tools/list', cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS)) as {
      tools?: unknown[];
      nextCursor?: string;
    };
    for (const raw of Array.isArray(result?.tools) ? result.tools : []) {
      const t = raw as Record<string, unknown>;
      if (typeof t.name !== 'string' || !t.name) continue;
      tools.push({
        name: t.name,
        description: typeof t.description === 'string' ? t.description : '',
        inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? (t.inputSchema as Record<string, unknown>) : {},
        annotations: t.annotations && typeof t.annotations === 'object' ? (t.annotations as McpToolInfo['annotations']) : undefined,
      });
    }
    cursor = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

function disconnectRuntime(rt: Runtime): void {
  rt.token += 1;
  const conn = rt.conn;
  rt.conn = null;
  if (conn) {
    conn.onClose = undefined;
    try {
      conn.close();
    } catch {
      // ignore
    }
  }
  rt.tools = [];
}

export async function connectMcpServer(id: string): Promise<void> {
  const config = configs.find((c) => c.id === id);
  if (!config || shuttingDown) return;
  const rt = ensureRuntime(id);
  disconnectRuntime(rt);
  if (!config.enabled) {
    rt.status = 'disconnected';
    rt.error = '';
    broadcast();
    return;
  }
  const token = rt.token;
  rt.status = 'connecting';
  rt.error = '';
  broadcast();
  const conn: McpConnection = config.type === 'stdio' ? new StdioConnection(config) : new HttpConnection(config);
  rt.conn = conn;
  conn.onClose = (reason) => {
    if (rt.token !== token) return;
    rt.conn = null;
    rt.status = 'error';
    rt.error = reason;
    rt.tools = [];
    broadcast();
  };
  try {
    let init: unknown;
    try {
      init = await conn.request(
        'initialize',
        { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Autonomous', version: '1.0' } },
        CONNECT_TIMEOUT_MS,
      );
    } catch (error) {
      // Some older servers only accept 2024-11-05 and may reject or drop the connection; retry once for HTTP.
      if (config.type !== 'http') throw error;
      init = await conn.request(
        'initialize',
        { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'Autonomous', version: '1.0' } },
        CONNECT_TIMEOUT_MS,
      );
    }
    const info = init as { protocolVersion?: string; serverInfo?: { name?: string; version?: string } } | undefined;
    if (conn instanceof HttpConnection && typeof info?.protocolVersion === 'string') conn.setProtocol(info.protocolVersion);
    await conn.notify('notifications/initialized');
    let tools: McpToolInfo[] = [];
    try {
      tools = await listAllTools(conn);
    } catch (error) {
      // Servers without tools support still count as connected.
      if (!(error instanceof Error && /-32601|not found|not supported/i.test(error.message))) throw error;
    }
    if (rt.token !== token) {
      conn.close();
      return;
    }
    rt.tools = tools;
    rt.serverInfo = [info?.serverInfo?.name, info?.serverInfo?.version].filter(Boolean).join(' ');
    rt.status = 'connected';
    rt.error = '';
  } catch (error) {
    if (rt.token !== token) return;
    rt.status = 'error';
    rt.error = error instanceof Error ? error.message : String(error);
    rt.tools = [];
    conn.onClose = undefined;
    try {
      conn.close();
    } catch {
      // ignore
    }
    rt.conn = null;
  }
  broadcast();
}

/** Connects all enabled servers in the background; never blocks app startup. */
export function connectEnabledMcpServers(): void {
  for (const config of configs) {
    if (config.enabled) void connectMcpServer(config.id).catch(() => undefined);
  }
}

export function shutdownMcp(): void {
  shuttingDown = true;
  for (const rt of runtimes.values()) {
    disconnectRuntime(rt);
    rt.status = 'disconnected';
  }
}

export function listMcpServers(): McpServerView[] {
  return configs.map((config) => {
    const rt = ensureRuntime(config.id);
    return { ...config, status: config.enabled ? rt.status : 'disconnected', error: rt.error, tools: rt.tools, serverInfo: rt.serverInfo };
  });
}

export async function saveMcpServer(raw: unknown): Promise<McpServerView[]> {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const existingId = str(input.id);
  const existing = existingId ? configs.find((c) => c.id === existingId) : undefined;
  const config = normalizeConfig({ ...input, id: existing ? existing.id : undefined });
  if (!config) throw new Error('Invalid MCP server: a name and a command or http(s) URL are required.');
  if (existing) configs = configs.map((c) => (c.id === existing.id ? config : c));
  else {
    if (configs.some((c) => c.name.toLowerCase() === config.name.toLowerCase())) throw new Error('An MCP server with this name already exists.');
    configs.push(config);
  }
  writeConfigs();
  ensureRuntime(config.id);
  await connectMcpServer(config.id);
  return listMcpServers();
}

export function deleteMcpServer(id: unknown): McpServerView[] {
  const key = str(id);
  const rt = runtimes.get(key);
  if (rt) disconnectRuntime(rt);
  runtimes.delete(key);
  configs = configs.filter((c) => c.id !== key);
  writeConfigs();
  broadcast();
  return listMcpServers();
}

export async function toggleMcpServer(id: unknown, enabled: unknown): Promise<McpServerView[]> {
  const key = str(id);
  configs = configs.map((c) => (c.id === key ? { ...c, enabled: enabled === true } : c));
  writeConfigs();
  await connectMcpServer(key);
  return listMcpServers();
}

export async function reconnectMcpServer(id: unknown): Promise<McpServerView[]> {
  await connectMcpServer(str(id));
  return listMcpServers();
}

/** Imports Claude Desktop / Cursor style JSON: { "mcpServers": { name: {...} } } (or a bare name map). */
export async function importMcpJson(text: unknown): Promise<{ servers: McpServerView[]; imported: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typeof text === 'string' ? text : '');
  } catch {
    throw new Error('The pasted text is not valid JSON.');
  }
  const root = parsed as Record<string, unknown>;
  const map = (root?.mcpServers ?? root?.servers ?? root) as unknown;
  const items: Record<string, unknown>[] = [];
  if (Array.isArray(map)) {
    for (const item of map) if (item && typeof item === 'object') items.push(item as Record<string, unknown>);
  } else if (map && typeof map === 'object') {
    for (const [name, value] of Object.entries(map as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) items.push({ ...(value as Record<string, unknown>), name });
    }
  }
  let imported = 0;
  const touched: string[] = [];
  for (const item of items) {
    const name = str(item.name);
    if (!name) continue;
    const existing = configs.find((c) => c.name.toLowerCase() === name.toLowerCase());
    const config = normalizeConfig({ ...item, id: existing?.id }, existing?.id);
    if (!config) continue;
    if (existing) configs = configs.map((c) => (c.id === existing.id ? { ...config, enabled: existing.enabled } : c));
    else configs.push(config);
    touched.push(config.id);
    imported += 1;
  }
  if (!imported) throw new Error('No MCP servers found. Expected { "mcpServers": { "name": { "command": ... } } }.');
  writeConfigs();
  for (const id of touched) void connectMcpServer(id).catch(() => undefined);
  broadcast();
  return { servers: listMcpServers(), imported };
}

// ---------------------------------------------------------------------------
// Agent tools
// ---------------------------------------------------------------------------

interface ExposedTool {
  exposedName: string;
  serverId: string;
  serverName: string;
  tool: McpToolInfo;
}

function slugPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_') || 'x';
}

/** Tools of all connected, enabled servers with collision-safe exposed names. */
export function collectMcpTools(): ExposedTool[] {
  const out: ExposedTool[] = [];
  const used = new Set<string>();
  for (const config of configs) {
    const rt = runtimes.get(config.id);
    if (!config.enabled || !rt || rt.status !== 'connected' || !rt.conn) continue;
    for (const tool of rt.tools) {
      const base = ('mcp__' + slugPart(config.name) + '__' + slugPart(tool.name)).slice(0, 64);
      let name = base;
      let n = 2;
      while (used.has(name)) {
        const suffix = '_' + n++;
        name = base.slice(0, 64 - suffix.length) + suffix;
      }
      used.add(name);
      out.push({ exposedName: name, serverId: config.id, serverName: config.name, tool });
    }
  }
  return out;
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith('mcp__');
}

export function mcpToolIsReadOnly(name: string): boolean {
  return collectMcpTools().find((t) => t.exposedName === name)?.tool.annotations?.readOnlyHint === true;
}

export function mcpToolLabel(name: string): { server: string; tool: string } | null {
  const found = collectMcpTools().find((t) => t.exposedName === name);
  return found ? { server: found.serverName, tool: found.tool.name } : null;
}

function normalizeSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...schema, type: 'object' };
  if (!out.properties || typeof out.properties !== 'object' || Array.isArray(out.properties)) out.properties = {};
  return out;
}

export function mcpToolDefinitions(): object[] {
  return collectMcpTools().map(({ exposedName, serverName, tool }) => ({
    type: 'function',
    function: {
      name: exposedName,
      description: ('[MCP server "' + serverName + '"] ' + (tool.description || tool.name)).slice(0, 1024),
      parameters: normalizeSchema(tool.inputSchema),
    },
  }));
}

function truncate(text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return text.slice(0, MAX_RESULT_CHARS) + '\n... [' + (text.length - MAX_RESULT_CHARS) + ' characters truncated]';
}

export async function executeMcpTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutput> {
  const found = collectMcpTools().find((t) => t.exposedName === name);
  if (!found) return { ok: false, output: 'MCP tool is not available (server disconnected?): ' + name };
  const rt = runtimes.get(found.serverId);
  if (!rt?.conn) return { ok: false, output: 'MCP server "' + found.serverName + '" is not connected.' };
  try {
    const call = rt.conn.request('tools/call', { name: found.tool.name, arguments: args }, CALL_TIMEOUT_MS);
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Error('Aborted'));
      signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
    });
    const result = (await Promise.race([call, aborted])) as { content?: unknown[]; isError?: boolean; structuredContent?: unknown };
    const lines: string[] = [];
    let thumb: string | undefined;
    let modelImage: ToolOutput['modelImage'];
    for (const raw of Array.isArray(result?.content) ? result.content : []) {
      const item = raw as Record<string, unknown>;
      if (item.type === 'text' && typeof item.text === 'string') lines.push(item.text);
      else if (item.type === 'image' && typeof item.data === 'string') {
        const mime = typeof item.mimeType === 'string' ? item.mimeType : 'image/png';
        lines.push('[image: ' + mime + ']');
        if (!modelImage && /^image\/(png|jpeg|jpg|webp|gif)$/.test(mime)) {
          modelImage = { url: 'data:' + mime + ';base64,' + item.data, width: 0, height: 0 };
          thumb = modelImage.url;
        }
      } else if (item.type === 'resource') {
        const res = (item.resource ?? {}) as Record<string, unknown>;
        lines.push(typeof res.text === 'string' ? res.text : '[resource ' + String(res.uri ?? '') + ']');
      } else if (item.type === 'resource_link') {
        lines.push('[resource link ' + String(item.uri ?? '') + ']' + (typeof item.name === 'string' ? ' ' + item.name : ''));
      } else {
        lines.push(JSON.stringify(item));
      }
    }
    if (!lines.length && result?.structuredContent !== undefined) lines.push(JSON.stringify(result.structuredContent, null, 2));
    const text = lines.join('\n').trim() || '(no content)';
    return { ok: result?.isError !== true, output: truncate(text), ...(thumb ? { thumb } : {}), ...(modelImage ? { modelImage } : {}) };
  } catch (error) {
    if (error instanceof Error && error.message === 'Aborted') throw error;
    return { ok: false, output: 'MCP tool failed: ' + (error instanceof Error ? error.message : String(error)) };
  }
}
