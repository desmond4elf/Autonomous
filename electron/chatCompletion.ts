import {
  compact,
  endsWith,
  isArray,
  isPlainObject,
  isString,
  join,
  map,
  split,
  trim,
  trimEnd,
} from 'lodash-es';
import { apiKeyRequired, authorizationHeader, effectiveApiKey } from './shared';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatCompletionResult {
  ok: boolean;
  reply?: string;
  reasoning?: string;
  error?: string;
}

const DEFAULT_CONTEXT_SIZE = 260000;
// Tokens kept free for the model's answer.
const RESERVED_OUTPUT_TOKENS = 4096;

function estimateTokens(text: string): number {
  // Rough estimate: ~4 characters per token, plus per-message overhead.
  return Math.ceil(text.length / 4) + 4;
}

function readContextSize(value: unknown): number {
  const n = typeof value === 'string' ? Number(value.trim()) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return DEFAULT_CONTEXT_SIZE;
  return n;
}

/** Drops the oldest turns until the conversation fits the context window. The newest turn is always kept. */
function fitToContext(turns: ChatTurn[], contextSize: number): ChatTurn[] {
  const budget = Math.max(256, contextSize - Math.min(RESERVED_OUTPUT_TOKENS, Math.floor(contextSize / 4)));
  let total = turns.reduce((sum, turn) => sum + estimateTokens(turn.content), 0);
  let start = 0;
  while (total > budget && start < turns.length - 1) {
    total -= estimateTokens(turns[start].content);
    start += 1;
  }
  return turns.slice(start);
}

function readReasoning(body: unknown): string {
  if (!isPlainObject(body)) return '';
  const choices = (body as Record<string, unknown>).choices;
  if (!isArray(choices) || !isPlainObject(choices[0])) return '';
  const message = (choices[0] as Record<string, unknown>).message;
  if (!isPlainObject(message)) return '';
  const record = message as Record<string, unknown>;
  for (const key of ['reasoning_content', 'reasoning', 'thinking']) {
    const value = record[key];
    if (isString(value) && trim(value)) return trim(value);
  }
  return '';
}

/** Splits <think>...</think> blocks (used by some models) out of the answer text. */
function splitThinkTags(content: string): { reply: string; reasoning: string } {
  const thoughts: string[] = [];
  let reply = content.replace(/<think>([\s\S]*?)<\/think>/gi, (_match, inner: string) => {
    if (trim(inner)) thoughts.push(trim(inner));
    return '';
  });
  // Unclosed <think> block: everything after it is thinking.
  const open = reply.search(/<think>/i);
  if (open >= 0) {
    const inner = reply.slice(open).replace(/<think>/i, '');
    if (trim(inner)) thoughts.push(trim(inner));
    reply = reply.slice(0, open);
  }
  return { reply: trim(reply), reasoning: thoughts.join('\n\n') };
}

export function chatEndpoint(baseUrl: string): string | null {
  const base = trimEnd(trim(baseUrl), '/');
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (endsWith(base, '/chat/completions')) return base;
  if (endsWith(base, '/v1')) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

export function withoutKey(message: string, apiKey: string): string {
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
  const message = detail ? `${detail} (${status})` : `The chat request failed (${status}).`;
  return withoutKey(message, apiKey);
}

function readReply(body: unknown): string {
  if (!isPlainObject(body)) return '';
  const choices = (body as Record<string, unknown>).choices;
  if (!isArray(choices)) return '';
  const first = choices[0];
  if (!isPlainObject(first)) return '';
  const message = (first as Record<string, unknown>).message;
  if (!isPlainObject(message)) return '';
  const content = (message as Record<string, unknown>).content;
  return isString(content) ? trim(content) : '';
}

export async function completeChat(payload: unknown): Promise<ChatCompletionResult> {
  if (!isPlainObject(payload)) return { ok: false, error: 'The chat request was incomplete.' };
  const record = payload as Record<string, unknown>;
  const baseUrl = record.baseUrl;
  const apiKey = record.apiKey;
  const model = record.model;
  const messages = record.messages;
  if (!isString(baseUrl) || !isString(apiKey) || !isString(model) || !isArray(messages)) {
    return { ok: false, error: 'Choose a model in Settings, then send again.' };
  }
  const key = trim(effectiveApiKey(apiKey, record.useApiKey !== false));
  const chosen = trim(model);
  const endpoint = chatEndpoint(baseUrl);
  if (!endpoint) return { ok: false, error: 'Use an http:// or https:// API base URL.' };
  if (!key && apiKeyRequired(baseUrl, record.useApiKey !== false)) return { ok: false, error: 'Save an API key in Settings, then send again.' };
  if (!chosen) return { ok: false, error: 'Choose a model in Settings, then send again.' };

  const contextSize = readContextSize(record.contextSize);
  const allTurns = compact(
    map(messages, (item: unknown) => {
      if (!isPlainObject(item)) return null;
      const role = (item as Record<string, unknown>).role;
      const content = (item as Record<string, unknown>).content;
      if ((role !== 'user' && role !== 'assistant') || !isString(content) || !trim(content)) return null;
      return { role, content: trim(content) };
    }),
  );
  const typedTurns = allTurns as ChatTurn[];
  if (!allTurns.length) return { ok: false, error: 'There is no message to send.' };
  const turns = fitToContext(typedTurns, contextSize);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...authorizationHeader(key),
      },
      body: JSON.stringify({ model: chosen, messages: turns }),
      signal: AbortSignal.timeout(60000),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, error: failureMessage(body, response.status, key) };
    const split = splitThinkTags(readReply(body));
    const reasoning = split.reasoning || readReasoning(body);
    const reply = split.reply;
    if (!reply && !reasoning) return { ok: false, error: 'The server returned an empty reply.' };
    return reasoning ? { ok: true, reply, reasoning } : { ok: true, reply };
  } catch (error) {
    const raw = error instanceof Error ? error.message : '';
    if (raw.includes('Timeout') || raw.includes('timeout') || raw.includes('aborted')) {
      return { ok: false, error: 'The chat request timed out.' };
    }
    return { ok: false, error: 'Could not reach the API.' };
  }
}
