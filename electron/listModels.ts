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
import { apiKeyRequired, authorizationHeader, effectiveApiKey } from './shared';

export interface ModelListResult {
  ok: boolean;
  models?: string[];
  /** Context window reported by the provider for each model, when it reports one. */
  contexts?: Record<string, number>;
  error?: string;
}

function modelsEndpoint(baseUrl: string): string | null {
  const base = trimEnd(trim(baseUrl), '/');
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (endsWith(base, '/models')) return base;
  if (endsWith(base, '/v1')) return returnV1(base);
  return base + '/v1/models';
}

function returnV1(base: string): string {
  return base + '/models';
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

/** Looks for a context window in an OpenAI-compatible / Anthropic model entry. */
export function contextFromModelEntry(item: unknown): number | null {
  if (!isPlainObject(item)) return null;
  const obj = item as Record<string, unknown>;
  for (const key of CONTEXT_KEYS) {
    const n = positiveInt(obj[key]);
    if (n) return n;
  }
  for (const nestedKey of ['top_provider', 'meta', 'details', 'limits']) {
    const nested = obj[nestedKey];
    if (!isPlainObject(nested)) continue;
    for (const key of [...CONTEXT_KEYS, 'max_input_tokens']) {
      const n = positiveInt((nested as Record<string, unknown>)[key]);
      if (n) return n;
    }
  }
  return positiveInt(obj.max_input_tokens);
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
          const id = (item as Record<string, unknown>).id;
          if (!isString(id) || !trim(id)) return '';
          const ctx = contextFromModelEntry(item);
          if (ctx) contexts[trim(id)] = ctx;
          return trim(id);
        }),
      ),
    ),
  );
  return { ids, contexts };
}

function authHeaders(endpoint: string, key: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json', ...authorizationHeader(key) };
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
    if (!parsed.ids.length) return { ok: false, error: 'The server returned no models.' };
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
  // A num_ctx set in the Modelfile parameters is the context Ollama actually uses.
  if (isString(obj.parameters)) {
    const m = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(obj.parameters);
    const n = m ? positiveInt(m[1]) : null;
    if (n) return n;
  }
  const info = obj.model_info;
  if (isPlainObject(info)) {
    for (const [key, value] of Object.entries(info as Record<string, unknown>)) {
      if (key === 'context_length' || key.endsWith('.context_length')) {
        const n = positiveInt(value);
        if (n) return n;
      }
    }
  }
  return null;
}

/**
 * Context window of one model, or null when the provider doesn't report it.
 * Checks the OpenAI-compatible /models entry, then Ollama's native POST /api/show,
 * then GET /models/{id} (Anthropic and others). Never throws.
 */
export async function modelContext(baseUrl: unknown, apiKey: unknown, model: unknown, useApiKey: unknown = true): Promise<{ context: number | null }> {
  if (!isString(baseUrl) || !isString(apiKey) || !isString(model) || !trim(model)) return { context: null };
  const key = trim(effectiveApiKey(apiKey, useApiKey !== false));
  const name = trim(model);
  const endpoint = modelsEndpoint(baseUrl);
  if (!endpoint || (!key && apiKeyRequired(baseUrl, useApiKey !== false))) return { context: null };
  const headers = authHeaders(endpoint, key);

  try {
    const response = await fetch(endpoint, { method: 'GET', headers, signal: AbortSignal.timeout(15000) });
    const body: unknown = await response.json().catch(() => null);
    if (response.ok && isPlainObject(body) && isArray((body as Record<string, unknown>).data)) {
      const entry = ((body as Record<string, unknown>).data as unknown[]).find(
        (item) => isPlainObject(item) && (item as Record<string, unknown>).id === name,
      );
      const ctx = contextFromModelEntry(entry);
      if (ctx) return { context: ctx };
    }
  } catch {
    // ignore and try the next source
  }

  const root = ollamaRoot(baseUrl);
  if (root) {
    try {
      const response = await fetch(root + '/api/show', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) {
        const ctx = contextFromOllamaShow(await response.json().catch(() => null));
        if (ctx) return { context: ctx };
      }
    } catch {
      // ignore
    }
  }

  try {
    const response = await fetch(endpoint + '/' + encodeURIComponent(name), { method: 'GET', headers, signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      const ctx = contextFromModelEntry(await response.json().catch(() => null));
      if (ctx) return { context: ctx };
    }
  } catch {
    // ignore
  }
  return { context: null };
}
