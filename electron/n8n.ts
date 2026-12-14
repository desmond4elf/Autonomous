// n8n integration (main process only). The renderer never sees the API key and never calls n8n itself.
import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ToolOutput } from './shared';

const REQUEST_TIMEOUT_MS = 20000;
const MAX_TOOL_CHARS = 50000;
const SETTINGS_KEYS = [
  'saveExecutionProgress',
  'saveManualExecutions',
  'saveDataErrorExecution',
  'saveDataSuccessExecution',
  'executionTimeout',
  'errorWorkflow',
  'timezone',
  'executionOrder',
  'callerPolicy',
  'callerIds',
  'timeSavedPerExecution',
  'availableInMCP',
];

// ---------------------------------------------------------------------------
// Configuration: base URL in userData/n8n.json, API key encrypted with safeStorage.
// ---------------------------------------------------------------------------

interface StoredConfig {
  baseUrl: string;
  keyEnc?: string;
}

/** Used only when the OS can't encrypt (for example Linux without a keyring): never written to disk. */
let sessionKey = '';

function configFile(): string {
  return path.join(app.getPath('userData'), 'n8n.json');
}

function readStored(): StoredConfig {
  try {
    const data = JSON.parse(readFileSync(configFile(), 'utf8')) as Partial<StoredConfig>;
    return { baseUrl: typeof data.baseUrl === 'string' ? data.baseUrl : '', keyEnc: typeof data.keyEnc === 'string' ? data.keyEnc : undefined };
  } catch {
    return { baseUrl: '' };
  }
}

function writeStored(config: StoredConfig): void {
  mkdirSync(path.dirname(configFile()), { recursive: true });
  writeFileSync(configFile(), JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
}

function storedKey(): string {
  if (sessionKey) return sessionKey;
  const { keyEnc } = readStored();
  if (!keyEnc || !safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(keyEnc, 'base64'));
  } catch {
    return '';
  }
}

export function normalizeBaseUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Enter a full address such as https://n8n.example.com');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The address must start with http:// or https://');
  const pathname = url.pathname.replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
  return `${url.origin}${pathname}`;
}

export interface N8nPublicConfig {
  baseUrl: string;
  hasKey: boolean;
  /** True when the key is stored encrypted on disk; false when it only lives in memory. */
  secure: boolean;
}

export function getN8nConfig(): N8nPublicConfig {
  return { baseUrl: readStored().baseUrl, hasKey: Boolean(storedKey()), secure: safeStorage.isEncryptionAvailable() };
}

export function isN8nConfigured(): boolean {
  return Boolean(readStored().baseUrl && storedKey());
}

/** Saves the base URL and, when apiKey is a string, the key ('' removes it). undefined keeps the stored key. */
export function saveN8nConfig(baseUrl: unknown, apiKey: unknown): { ok: boolean; error?: string; config?: N8nPublicConfig; warning?: string } {
  try {
    const url = normalizeBaseUrl(baseUrl);
    const current = readStored();
    let keyEnc = current.keyEnc;
    let warning: string | undefined;
    if (typeof apiKey === 'string') {
      const key = apiKey.trim();
      if (!key) {
        keyEnc = undefined;
        sessionKey = '';
      } else if (safeStorage.isEncryptionAvailable()) {
        keyEnc = safeStorage.encryptString(key).toString('base64');
        sessionKey = '';
      } else {
        keyEnc = undefined;
        sessionKey = key;
        warning = 'Secure storage is not available on this system, so the key is kept in memory only until you quit the app.';
      }
    }
    writeStored({ baseUrl: url, keyEnc });
    return { ok: true, config: getN8nConfig(), warning };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Could not save the n8n settings.' };
  }
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

interface Connection {
  baseUrl: string;
  apiKey: string;
}

class N8nError extends Error {}

function connection(override?: { baseUrl?: unknown; apiKey?: unknown }): Connection {
  const baseUrl = override?.baseUrl !== undefined && override.baseUrl !== '' ? normalizeBaseUrl(override.baseUrl) : readStored().baseUrl;
  const apiKey = typeof override?.apiKey === 'string' && override.apiKey.trim() ? override.apiKey.trim() : storedKey();
  if (!baseUrl || !apiKey) throw new N8nError('n8n is not configured. Add the base URL and API key in Settings > n8n.');
  return { baseUrl, apiKey };
}

function scrub(text: string, key: string): string {
  return key ? text.split(key).join('') : text;
}

async function request(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  apiPath: string,
  body?: unknown,
  options: { signal?: AbortSignal; override?: { baseUrl?: unknown; apiKey?: unknown } } = {},
): Promise<unknown> {
  const { baseUrl, apiKey } = connection(options.override);
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/v1${apiPath}`, {
      method,
      headers: {
        Accept: 'application/json',
        'X-N8N-API-KEY': apiKey,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      // A redirect could send the key to another host; treat it as a configuration problem instead.
      redirect: 'manual',
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw new Error('Aborted');
    if (error instanceof Error && (error.name === 'TimeoutError' || /timeout/i.test(error.message))) {
      throw new N8nError('n8n did not answer in time.');
    }
    let host = baseUrl;
    try {
      host = new URL(baseUrl).host;
    } catch {
      // keep the raw value
    }
    throw new N8nError(`Could not reach n8n at ${host}.`);
  }
  if (response.status >= 300 && response.status < 400) {
    throw new N8nError('n8n redirected the request. Check the base URL (http vs https, no extra path).');
  }
  const text = await response.text().catch(() => '');
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new N8nError(`n8n rejected the API key (${response.status}).`);
    const message =
      data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
        ? (data as { message: string }).message
        : response.status === 404
          ? 'Not found. Check the base URL and that the public API is enabled.'
          : '';
    throw new N8nError(scrub(`${message || 'The request failed'} (${response.status})`, apiKey));
  }
  return data;
}

// ---------------------------------------------------------------------------
// Workflow shape
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface WorkflowInput {
  name?: unknown;
  nodes?: unknown;
  connections?: unknown;
  settings?: unknown;
  [key: string]: unknown;
}

/**
 * Validates a workflow and returns the body the n8n API accepts: only name, nodes, connections and
 * settings. Read-only fields (id, active, tags, createdAt, updatedAt, ...) are dropped because n8n rejects them.
 */
export function buildWorkflowBody(input: WorkflowInput, defaults: { settings?: Json } = {}): { body: Json; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) problems.push('name must be a non-empty string');

  const nodes: Json[] = [];
  if (!Array.isArray(input.nodes) || input.nodes.length === 0) {
    problems.push('nodes must be a non-empty array');
  } else {
    const seen = new Set<string>();
    input.nodes.forEach((raw, index) => {
      if (!isObject(raw)) {
        problems.push(`nodes[${index}] must be an object`);
        return;
      }
      const label = typeof raw.name === 'string' && raw.name ? `node "${raw.name}"` : `nodes[${index}]`;
      if (typeof raw.name !== 'string' || !raw.name.trim()) problems.push(`${label}: name is required`);
      else if (seen.has(raw.name)) problems.push(`${label}: duplicate node name`);
      else seen.add(raw.name);
      if (typeof raw.type !== 'string' || !raw.type.trim()) problems.push(`${label}: type is required (for example "n8n-nodes-base.manualTrigger")`);
      if (typeof raw.typeVersion !== 'number' || !Number.isFinite(raw.typeVersion)) problems.push(`${label}: typeVersion must be a number`);
      if (raw.parameters !== undefined && !isObject(raw.parameters)) problems.push(`${label}: parameters must be an object`);
      const position =
        Array.isArray(raw.position) && raw.position.length === 2 && raw.position.every((n) => typeof n === 'number' && Number.isFinite(n))
          ? raw.position
          : [250 + index * 220, 300];
      if (raw.position === undefined) notes.push(`${label}: added a default position`);
      else if (position !== raw.position) problems.push(`${label}: position must be [x, y] numbers`);
      const node: Json = { ...raw, position, parameters: isObject(raw.parameters) ? raw.parameters : {} };
      delete node.createdAt;
      delete node.updatedAt;
      nodes.push(node);
    });
  }

  const names = new Set(nodes.map((n) => String(n.name)));
  const connections: Json = {};
  if (input.connections !== undefined && !isObject(input.connections)) {
    problems.push('connections must be an object keyed by source node name');
  } else if (isObject(input.connections)) {
    for (const [source, outputs] of Object.entries(input.connections)) {
      if (!names.has(source)) {
        problems.push(`connections: unknown source node "${source}"`);
        continue;
      }
      if (!isObject(outputs)) {
        problems.push(`connections["${source}"] must be an object like {"main": [[{"node": "...", "type": "main", "index": 0}]]}`);
        continue;
      }
      const fixed: Json = {};
      for (const [type, branches] of Object.entries(outputs)) {
        if (!Array.isArray(branches) || !branches.every(Array.isArray)) {
          problems.push(`connections["${source}"].${type} must be an array of arrays of {node, type, index}`);
          continue;
        }
        fixed[type] = (branches as unknown[][]).map((branch) =>
          branch.map((target) => {
            const t = isObject(target) ? target : {};
            if (typeof t.node !== 'string' || !names.has(t.node)) {
              problems.push(`connections: "${source}" points to unknown node "${String(t.node)}"`);
            }
            return { node: t.node, type: typeof t.type === 'string' ? t.type : type, index: typeof t.index === 'number' ? t.index : 0 };
          }),
        );
      }
      connections[source] = fixed;
    }
  }

  let settings: Json = defaults.settings ?? { executionOrder: 'v1' };
  if (input.settings !== undefined) {
    if (!isObject(input.settings)) problems.push('settings must be an object');
    else {
      settings = {};
      const dropped: string[] = [];
      for (const [key, value] of Object.entries(input.settings)) {
        if (SETTINGS_KEYS.includes(key)) settings[key] = value;
        else dropped.push(key);
      }
      if (dropped.length) notes.push(`Removed unsupported settings: ${dropped.join(', ')}`);
    }
  }

  if (problems.length) throw new N8nError(`Invalid workflow: ${problems.slice(0, 8).join('; ')}${problems.length > 8 ? `; +${problems.length - 8} more` : ''}`);
  const removed = Object.keys(input).filter((k) => !['name', 'nodes', 'connections', 'settings'].includes(k));
  if (removed.length) notes.push(`Ignored read-only fields: ${removed.join(', ')}`);
  return { body: { name, nodes, connections, settings }, notes };
}

export interface WorkflowSummary {
  id: string;
  name: string;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  tags: string[];
  nodeCount: number;
}

function summarize(raw: unknown): WorkflowSummary | null {
  if (!isObject(raw) || (typeof raw.id !== 'string' && typeof raw.id !== 'number')) return null;
  return {
    id: String(raw.id),
    name: typeof raw.name === 'string' ? raw.name : String(raw.id),
    active: raw.active === true,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => (isObject(t) && typeof t.name === 'string' ? t.name : '')).filter(Boolean) : [],
    nodeCount: Array.isArray(raw.nodes) ? raw.nodes.length : 0,
  };
}

function idOf(value: unknown): string {
  const id = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new N8nError('A valid workflow/execution id is required.');
  return id;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

async function listWorkflows(signal?: AbortSignal): Promise<WorkflowSummary[]> {
  const out: WorkflowSummary[] = [];
  let cursor = '';
  for (let page = 0; page < 10; page += 1) {
    const data = await request('GET', `/workflows?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, undefined, { signal });
    const body = isObject(data) ? data : {};
    for (const item of Array.isArray(body.data) ? body.data : []) {
      const summary = summarize(item);
      if (summary) out.push(summary);
    }
    cursor = typeof body.nextCursor === 'string' ? body.nextCursor : '';
    if (!cursor) break;
  }
  out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  return out;
}

async function getWorkflow(id: unknown, signal?: AbortSignal): Promise<Json> {
  const data = await request('GET', `/workflows/${idOf(id)}`, undefined, { signal });
  if (!isObject(data)) throw new N8nError('n8n returned an unexpected reply.');
  return data;
}

async function updateWorkflow(id: unknown, patch: WorkflowInput, signal?: AbortSignal): Promise<{ workflow: Json; notes: string[] }> {
  const existing = await getWorkflow(id, signal);
  const merged: WorkflowInput = {
    name: patch.name !== undefined ? patch.name : existing.name,
    nodes: patch.nodes !== undefined ? patch.nodes : existing.nodes,
    connections: patch.connections !== undefined ? patch.connections : existing.connections,
    settings: patch.settings !== undefined ? patch.settings : existing.settings,
  };
  // Settings of an existing workflow are kept as they are, minus fields the API doesn't accept.
  const { body, notes } = buildWorkflowBody(merged, { settings: {} });
  const data = await request('PUT', `/workflows/${idOf(id)}`, body, { signal });
  return { workflow: isObject(data) ? data : {}, notes };
}

async function setActive(id: unknown, active: boolean, signal?: AbortSignal): Promise<void> {
  await request('POST', `/workflows/${idOf(id)}/${active ? 'activate' : 'deactivate'}`, undefined, { signal });
}

async function deleteWorkflow(id: unknown): Promise<void> {
  await request('DELETE', `/workflows/${idOf(id)}`);
}

export interface ExecutionSummary {
  id: string;
  workflowId?: string;
  status: string;
  mode?: string;
  startedAt?: string;
  stoppedAt?: string;
}

function summarizeExecution(raw: unknown): ExecutionSummary | null {
  if (!isObject(raw) || (typeof raw.id !== 'string' && typeof raw.id !== 'number')) return null;
  const status = typeof raw.status === 'string' ? raw.status : raw.finished === true ? 'success' : 'unknown';
  return {
    id: String(raw.id),
    workflowId: raw.workflowId !== undefined && raw.workflowId !== null ? String(raw.workflowId) : undefined,
    status,
    mode: typeof raw.mode === 'string' ? raw.mode : undefined,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : undefined,
    stoppedAt: typeof raw.stoppedAt === 'string' ? raw.stoppedAt : undefined,
  };
}

async function listExecutions(args: { workflowId?: unknown; status?: unknown; limit?: unknown }, signal?: AbortSignal): Promise<ExecutionSummary[]> {
  const limit = Math.min(50, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 10));
  const query = [`limit=${limit}`, 'includeData=false'];
  if (args.workflowId !== undefined && args.workflowId !== '') query.push(`workflowId=${idOf(args.workflowId)}`);
  if (typeof args.status === 'string' && /^[a-z]+$/.test(args.status)) query.push(`status=${args.status}`);
  const data = await request('GET', `/executions?${query.join('&')}`, undefined, { signal });
  const rows = isObject(data) && Array.isArray(data.data) ? data.data : [];
  return rows.map(summarizeExecution).filter((e): e is ExecutionSummary => e !== null);
}

async function getExecution(id: unknown, includeData: boolean, signal?: AbortSignal): Promise<Json> {
  const data = await request('GET', `/executions/${idOf(id)}?includeData=${includeData ? 'true' : 'false'}`, undefined, { signal });
  if (!isObject(data)) throw new N8nError('n8n returned an unexpected reply.');
  return data;
}

// ---------------------------------------------------------------------------
// IPC entry point (used by the Workflows view and Settings)
// ---------------------------------------------------------------------------

export type N8nResult = { ok: true; data: unknown; notes?: string[] } | { ok: false; error: string };

export async function n8nCall(op: unknown, args: unknown): Promise<N8nResult> {
  const a: Json = isObject(args) ? args : {};
  try {
    switch (op) {
      case 'test': {
        const override = { baseUrl: a.baseUrl, apiKey: a.apiKey };
        const data = await request('GET', '/workflows?limit=1', undefined, { override });
        const count = isObject(data) && Array.isArray(data.data) ? data.data.length : 0;
        return { ok: true, data: { reachable: true, sample: count } };
      }
      case 'list':
        return { ok: true, data: await listWorkflows() };
      case 'get':
        return { ok: true, data: await getWorkflow(a.id) };
      case 'update': {
        const { id, ...patch } = a;
        const { workflow, notes } = await updateWorkflow(id, patch);
        return { ok: true, data: summarize(workflow), notes };
      }
      case 'delete':
        await deleteWorkflow(a.id);
        return { ok: true, data: null };
      case 'activate':
        await setActive(a.id, a.active === true);
        return { ok: true, data: null };
      case 'executions':
        return { ok: true, data: await listExecutions({ workflowId: a.workflowId, limit: a.limit ?? 15 }) };
      case 'execution':
        return { ok: true, data: await getExecution(a.id, false) };
      default:
        return { ok: false, error: 'Unknown n8n action.' };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The n8n request failed.' };
  }
}

// ---------------------------------------------------------------------------
// LLM tools
// ---------------------------------------------------------------------------

function clip(text: string, max = MAX_TOOL_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [${text.length - max} characters truncated]`;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export async function executeN8nTool(name: string, args: Json, signal: AbortSignal): Promise<ToolOutput> {
  if (!isN8nConfigured()) return { ok: false, output: 'n8n is not configured. Ask the user to add the base URL and API key in Settings > n8n.' };
  try {
    switch (name) {
      case 'list_workflows': {
        let items = await listWorkflows(signal);
        const search = str(args.search)?.trim().toLowerCase();
        if (search) items = items.filter((w) => w.name.toLowerCase().includes(search));
        if (typeof args.active === 'boolean') items = items.filter((w) => w.active === args.active);
        if (!items.length) return { ok: true, output: 'No workflows found.' };
        const lines = items.slice(0, 200).map((w) => `${w.id} | ${w.name} | ${w.active ? 'active' : 'inactive'} | ${w.nodeCount} nodes | updated ${w.updatedAt ?? '?'}${w.tags.length ? ` | tags: ${w.tags.join(', ')}` : ''}`);
        return { ok: true, output: clip(`${items.length} workflow(s):\n${lines.join('\n')}`) };
      }
      case 'get_workflow': {
        const w = await getWorkflow(args.id, signal);
        const view = { id: w.id, name: w.name, active: w.active, tags: summarize(w)?.tags ?? [], nodes: w.nodes, connections: w.connections, settings: w.settings };
        return { ok: true, output: clip(JSON.stringify(view)) };
      }
      case 'update_workflow': {
        const { id, ...patch } = args;
        const { workflow, notes } = await updateWorkflow(id, patch, signal);
        const s = summarize(workflow);
        return { ok: true, output: `Updated workflow "${s?.name ?? ''}" (id ${s?.id ?? String(id)}).${notes.length ? `\nNotes: ${notes.join('; ')}` : ''}` };
      }
      case 'activate_workflow':
      case 'deactivate_workflow': {
        const on = name === 'activate_workflow';
        await setActive(args.id, on, signal);
        return { ok: true, output: `Workflow ${String(args.id)} is now ${on ? 'active' : 'inactive'}.` };
      }
      case 'list_executions': {
        const rows = await listExecutions({ workflowId: args.workflow_id, status: args.status, limit: args.limit }, signal);
        if (!rows.length) return { ok: true, output: 'No executions found.' };
        return {
          ok: true,
          output: rows.map((e) => `${e.id} | workflow ${e.workflowId ?? '?'} | ${e.status} | ${e.mode ?? ''} | started ${e.startedAt ?? '?'} | stopped ${e.stoppedAt ?? '-'}`).join('\n'),
        };
      }
      case 'get_execution': {
        const includeData = args.include_data === true;
        const e = await getExecution(args.id, includeData, signal);
        const view: Json = { id: e.id, workflowId: e.workflowId, status: e.status, mode: e.mode, finished: e.finished, startedAt: e.startedAt, stoppedAt: e.stoppedAt };
        if (includeData) view.data = e.data;
        return { ok: true, output: clip(JSON.stringify(view), 30000) };
      }
      default:
        return { ok: false, output: `Unknown tool: ${name}` };
    }
  } catch (error) {
    if (signal.aborted) throw new Error('Aborted');
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
