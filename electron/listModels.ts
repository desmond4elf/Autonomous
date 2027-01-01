import {
  compact,
  endsWith,
  isArray,
  isPlainObject,
  isString,
  join,
  map,
  sortBy,
  split,
  trim,
  trimEnd,
  uniq,
} from 'lodash-es';
import { apiKeyRequired, effectiveApiKey } from './shared';
import { apiAuthHeaders, modelsEndpoint } from './apiRequest';

export interface ModelListResult {
  ok: boolean;
  models?: string[];
  /** Context window reported by the provider for each model, when it reports one. */
  contexts?: Record<string, number>;
  error?: string;
}

function withoutKey(message: string, apiKey: string): string {
  const secret = trim(apiKey);
  if (!secret) return message;
  return join(split(message, secret), '');
}

function failureMessage(body: unknown, status: number, apiKey: string): string {
  let detail = '';
  if (isPlainObject(body)) {
    const error = (body as Record<string, unknown>).error;
    if (isPlainObject(error)) {
      const message = (error as Record<string, unknown>).message;
      if (isString(message)) detail = trim(message);
    }
  }
  const message = detail ? detail + ' (' + status + ')' : 'Could not load models (' + status + ').';
  return withoutKey(message, apiKey);
}

function positiveInt(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

const CONTEXT_KEYS = ['context_length', 'max_model_len', 'context_window', 'max_context_length', 'max_context_window', 'context_size'];
const RUNTIME_KEYS = ['serving_context_length', 'runtime_context_length', 'effective_context_length', 'runtime_context'];

function largest(...values: (number | null | undefined)[]): number | null {
  const valid = values.filter((value): value is number => typeof value === 'number' && value > 0);
  return valid.length ? Math.max(...valid) : null;
}

/** A context window that the server explicitly says it is serving at runtime. */
function runtimeContext(item: unknown): number | null {
  if (!isPlainObject(item)) return null;
  const obj = item as Record<string, unknown>;
  for (const key of RUNTIME_KEYS) {
    const n = positiveInt(obj[key]);
    if (n) return n;
  }
  for (const nestedKey of ['top_provider', 'meta', 'details', 'limits']) {
    const nested = obj[nestedKey];
    if (!isPlainObject(nested)) continue;
    for (const key of RUNTIME_KEYS) {
      const n = positiveInt((nested as Record<string, unknown>)[key]);
      if (n) return n;
    }
  }
  return null;
}

/** Looks for a context window in an OpenAI-compatible / Anthropic model entry. */
export function contextFromModelEntry(item: unknown): number | null {
  if (!isPlainObject(item)) return null;
  const obj = item as Record<string, unknown>;
  const runtime = runtimeContext(obj);
  if (runtime) return runtime;
  let result: number | null = null;
  for (const key of CONTEXT_KEYS) result = largest(result, positiveInt(obj[key]));
  for (const nestedKey of ['top_provider', 'meta', 'details', 'limits']) {
    const nested = obj[nestedKey];
    if (!isPlainObject(nested)) continue;
    for (const key of [...CONTEXT_KEYS, 'max_input_tokens']) {
      result = largest(result, positiveInt((nested as Record<string, unknown>)[key]));
    }
  }
  // max_input_tokens is a fallback only when no context window is reported.
  return result ?? positiveInt(obj.max_input_tokens);
}

function modelIds(body: unknown): { ids: string[]; contexts: Record<string, number> } | null {
  if (!isPlainObject(body)) return null;
  const data = (body as Record<string, unknown>).data;
  if (!isArray(data)) return null;
  const contexts: Record<string, number> = {};
  const ids = sortBy(
    uniq(
      compact(
        map(data, (item: unknown) => {
          if (!isPlainObject(item)) return '';
          const raw = (item as Record<string, unknown>).id;
          if (!isString(raw) || !trim(raw)) return '';
          // Gemini lists ids as "models/gemini-..."; chat requests use the bare id.
          const id = trim(raw).replace(/^models\//, '');
          const ctx = contextFromModelEntry(item);
          if (ctx) contexts[id] = ctx;
          return id;
        }),
      ),
    ),
  );
  return { ids, contexts };
}

function authHeaders(endpoint: string, key: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...apiAuthHeaders(key) };
  // Anthropic's native /v1/models expects x-api-key + anthropic-version (same {data:[{id}]} shape).
  if (new URL(endpoint).hostname.endsWith('anthropic.com')) {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  }
  return headers;
}

export async function listModels(baseUrl: unknown, apiKey: unknown, useApiKey: unknown = true): Promise<ModelListResult> {
  if (!isString(baseUrl) || !isString(apiKey)) {
    return { ok: false, error: 'Add an API base URL and an API key, then load models.' };
  }
  const key = trim(effectiveApiKey(apiKey, useApiKey !== false));
  const endpoint = modelsEndpoint(baseUrl);
  if (!endpoint) return { ok: false, error: 'Use an http:// or https:// API base URL.' };
  if (!key && apiKeyRequired(baseUrl, useApiKey !== false)) return { ok: false, error: 'Save an API key, then load models.' };

  try {
    const isAnthropic = new URL(endpoint).hostname.endsWith('anthropic.com');
    const response = await fetch(isAnthropic ? endpoint + '?limit=1000' : endpoint, {
      method: 'GET',
      headers: authHeaders(endpoint, key),
      signal: AbortSignal.timeout(20000),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, error: failureMessage(body, response.status, key) };
    const parsed = modelIds(body);
    if (!parsed) return { ok: false, error: 'The server did not return a model list.' };
    return { ok: true, models: parsed.ids, contexts: parsed.contexts };
  } catch (error) {
    const raw = error instanceof Error ? error.message : '';
    if (raw.includes('Timeout') || raw.includes('timeout') || raw.includes('aborted')) {
      return { ok: false, error: 'The model list request timed out.' };
    }
    return { ok: false, error: 'Could not reach the API.' };
  }
}

/** Ollama native API root: the base URL without a trailing /v1 (or /v1/models). */
function ollamaRoot(baseUrl: string): string | null {
  let base = trimEnd(trim(baseUrl), '/');
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  base = base.replace(/\/v1\/models$/i, '').replace(/\/v1$/i, '');
  return base;
}

function contextFromOllamaShow(body: unknown): number | null {
  if (!isPlainObject(body)) return null;
  const obj = body as Record<string, unknown>;
  const runtime = runtimeContext(obj);
  if (runtime) return runtime;
  let result = contextFromModelEntry(obj);
  if (isString(obj.parameters)) {
    const m = /(?:^|[\r\n])\s*num_ctx\s+(\d+)/.exec(obj.parameters);
    if (m) result = largest(result, positiveInt(m[1]));
  }
  const info = obj.model_info;
  if (isPlainObject(info)) {
    for (const [key, value] of Object.entries(info as Record<string, unknown>)) {
      if (key === 'context_length' || key.endsWith('.context_length')) {
        result = largest(result, positiveInt(value));
      }
    }
  }
  return result;
}

async function readJson(url: string, headers: Record<string, string>, body?: unknown): Promise<unknown> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function sameOllamaModel(value: unknown, name: string): boolean {
  if (!isString(value)) return false;
  return value === name || (!name.includes(':') && value === name + ':latest');
}

/**
 * Context window of one model, or null when the provider doesn't report it.
 * Runtime values win; otherwise use the largest value reported for this model. Never throws.
 */
export async function modelContext(baseUrl: unknown, apiKey: unknown, model: unknown, useApiKey: unknown = true): Promise<{ context: number | null }> {
  if (!isString(baseUrl) || !isString(apiKey) || !isString(model) || !trim(model)) return { context: null };
  const key = trim(effectiveApiKey(apiKey, useApiKey !== false));
  const name = trim(model);
  const endpoint = modelsEndpoint(baseUrl);
  if (!endpoint || (!key && apiKeyRequired(baseUrl, useApiKey !== false))) return { context: null };
  const headers = authHeaders(endpoint, key);
  const host = new URL(endpoint).hostname;
  const cloud = host === 'api.openai.com' || host.endsWith('.anthropic.com') || host === 'anthropic.com' || host === 'generativelanguage.googleapis.com';
  const root = cloud ? null : ollamaRoot(baseUrl);

  const [list, show, running] = await Promise.all([
    readJson(host.endsWith('anthropic.com') ? endpoint + '?limit=1000' : endpoint, headers),
    root ? readJson(root + '/api/show', headers, { model: name }) : Promise.resolve(null),
    root ? readJson(root + '/api/ps', headers) : Promise.resolve(null),
  ]);

  const entry = isPlainObject(list) && isArray((list as Record<string, unknown>).data)
    ? ((list as Record<string, unknown>).data as unknown[]).find(
        (item) => isPlainObject(item) && isString((item as Record<string, unknown>).id) && trim((item as Record<string, unknown>).id as string).replace(/^models\//, '') === name,
      )
    : null;

  const loaded = isPlainObject(running) && isArray((running as Record<string, unknown>).models)
    ? ((running as Record<string, unknown>).models as unknown[]).find(
        (item) => isPlainObject(item) && (
          sameOllamaModel((item as Record<string, unknown>).model, name) ||
          sameOllamaModel((item as Record<string, unknown>).name, name)
        ),
      )
    : null;
  const loadedContext = isPlainObject(loaded)
    ? runtimeContext(loaded) ?? positiveInt((loaded as Record<string, unknown>).context_length)
    : null;
  const runtime = runtimeContext(show) ?? loadedContext ?? runtimeContext(entry);
  if (runtime) return { context: runtime };

  let context = largest(contextFromModelEntry(entry), contextFromOllamaShow(show));
  const detailPath = endpoint + '/' + encodeURIComponent(name);
  // Some providers report context only on the individual model's endpoint.
  let detail = await readJson(detailPath, headers);
  if (isPlainObject(detail) && isPlainObject((detail as Record<string, unknown>).data)) {
    detail = (detail as Record<string, unknown>).data;
  }
  if (isPlainObject(detail)) {
    const id = (detail as Record<string, unknown>).id;
    if (!isString(id) || trim(id) === name) {
      const detailRuntime = runtimeContext(detail);
      if (detailRuntime) return { context: detailRuntime };
      context = largest(context, contextFromModelEntry(detail));
    }
  }
  if (!context && host === 'generativelanguage.googleapis.com' && key) {
    // The OpenAI-compatible model objects carry no token limit; Gemini's native model info does.
    const bare = name.replace(/^models\//, '');
    const native = await readJson(
      'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(bare),
      { Accept: 'application/json', 'x-goog-api-key': key },
    );
    if (isPlainObject(native)) context = positiveInt((native as Record<string, unknown>).inputTokenLimit);
  }
  return { context };
}
