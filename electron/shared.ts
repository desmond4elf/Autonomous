// Types and small helpers shared by the main process and the renderer.

/** Default OpenAI-compatible base URL for a local Ollama install. */
export const OLLAMA_BASE_URL = 'http://localhost:11434/v1';

function parseHttpUrl(baseUrl: string): URL | null {
  try {
    const parsed = new URL(baseUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function hostnameOf(parsed: URL): string {
  return parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** True when the URL points at a local Ollama OpenAI-compatible endpoint. */
export function isOllamaBaseUrl(baseUrl: string): boolean {
  const parsed = parseHttpUrl(baseUrl);
  if (!parsed) return false;
  return parsed.port === '11434' || (isLoopbackHost(hostnameOf(parsed)) && /:11434(?:\/|$)/.test(baseUrl.trim()));
}

/**
 * OpenAI and Anthropic need a key. Local servers (Ollama, LM Studio, and other
 * loopback endpoints) can run without one. Remote custom URLs still require a key
 * unless the user turns the API key off.
 */
export function apiKeyRequired(baseUrl: string, useApiKey = true): boolean {
  if (useApiKey === false) return false;
  const parsed = parseHttpUrl(baseUrl);
  if (!parsed) return true;
  const host = hostnameOf(parsed);
  if (host === 'api.openai.com' || host.endsWith('.openai.com')) return true;
  if (host === 'api.anthropic.com' || host.endsWith('.anthropic.com')) return true;
  if (isLoopbackHost(host) || parsed.port === '11434') return false;
  return true;
}

/** Key sent to the provider. Empty when the user turned the API key off. */
export function effectiveApiKey(apiKey: string, useApiKey = true): string {
  return useApiKey === false ? '' : apiKey;
}

/** Authorization header, omitted when the key is empty so local servers are not sent "Bearer ". */
export function authorizationHeader(apiKey: string): Record<string, string> {
  const key = apiKey.trim();
  return key ? { Authorization: 'Bearer ' + key } : {};
}

export type PermissionLevel = 'ask' | 'auto-edit' | 'full';

export const PERMISSION_LEVELS: readonly PermissionLevel[] = ['ask', 'auto-edit', 'full'];

export function normalizePermission(value: unknown, alwaysAllow = false): PermissionLevel {
  if (value === 'ask' || value === 'auto-edit' || value === 'full') return value;
  return alwaysAllow ? 'full' : 'ask';
}

export type ToolCallStatus = 'pending_approval' | 'running' | 'done' | 'error' | 'rejected';

export interface ToolCallRecord {
  id: string;
  name: string;
  /** Raw JSON arguments string as sent by the model. */
  arguments: string;
  status: ToolCallStatus;
  result?: string;
  /** Small JPEG data URL shown in the tool row (computer-use screenshots). */
  image?: string;
}

export interface UsageInfo {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ApiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ApiContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface ApiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ApiContentPart[] | null;
  tool_calls?: ApiToolCall[];
  tool_call_id?: string;
}

export interface PersistedMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  reasoning: string | null;
  reasoningMs: number | null;
  durationMs: number | null;
  toolCalls: ToolCallRecord[] | null;
  toolCallId: string | null;
  usage: UsageInfo | null;
  isError: boolean;
  /** Reply: id of the quoted message, the quoted text and its role. */
  replyToId?: string | null;
  replyQuote?: string | null;
  replyRole?: 'user' | 'assistant' | null;
  createdAt: number;
  sortOrder: number;
}

export interface PersistedChat {
  id: string;
  title: string;
  workingDirectory: string | null;
  workMode: boolean;
  alwaysAllow: boolean;
  permissionLevel: PermissionLevel;
  createdAt: number;
  updatedAt: number;
  messages: PersistedMessage[];
}

export interface ChatRunRequest {
  requestId: string;
  baseUrl: string;
  apiKey: string;
  /** When false, the request is sent without an API key. Default true. */
  useApiKey?: boolean;
  model: string;
  contextSize: number;
  messages: ApiMessage[];
  workMode: boolean;
  workingDirectory: string | null;
  alwaysAllow: boolean;
  permissionLevel?: PermissionLevel;
  /** Deep thinking. Default true; false asks the provider to skip reasoning. */
  deepThinking?: boolean;
  /** auto | background | real. Default auto. */
  inputMode?: string;
}

export type ApprovalDecision = 'approve' | 'reject' | 'always';

export type ChatRunEventBody =
  | { type: 'step-start'; messageId: string }
  | { type: 'content'; messageId: string; text: string }
  | { type: 'reasoning'; messageId: string; text: string }
  | { type: 'reasoning-done'; messageId: string; ms: number }
  | { type: 'tool-call'; messageId: string; call: ToolCallRecord }
  | { type: 'tool-update'; messageId: string; callId: string; status: ToolCallStatus; result?: string; image?: string }
  | { type: 'step-end'; messageId: string; usage: UsageInfo | null }
  | { type: 'status'; phase: 'retrying'; attempt: number }
  | { type: 'always-allow' }
  | { type: 'permission'; level: PermissionLevel }
  | { type: 'done' }
  | { type: 'error'; error: string }
  | { type: 'aborted' };

export type ChatRunEvent = ChatRunEventBody & { requestId: string };

export interface StartResult {
  ok: boolean;
  error?: string;
}

/** What a tool returns to the run loop. Screenshots carry a model image and a small UI thumbnail. */
export interface ToolOutput {
  ok: boolean;
  output: string;
  /** Small JPEG data URL for the tool row. */
  thumb?: string;
  /** Full screenshot sent to the model as an image. */
  modelImage?: { url: string; width: number; height: number };
}

export type UpdateMode = 'dev' | 'inno' | 'squirrel' | 'manual';

export type UpdatePhase = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error';

/** Auto-update status sent from the main process. */
export interface UpdateState {
  phase: UpdatePhase;
  /** dev: not packaged. inno / squirrel: installs itself. manual: macOS and Linux, opens the download in the browser. */
  mode: UpdateMode;
  currentVersion: string;
  latestVersion: string | null;
  /** 0-100 while downloading; null when unknown. */
  progress: number | null;
  error: string | null;
  autoCheck: boolean;
}

/** Whether turning Deep thinking off can actually change this provider/model. */
export function thinkingOffSupported(baseUrl: string, model: string): boolean {
  const url = (baseUrl || '').toLowerCase();
  const name = (model || '').toLowerCase();
  if (/api\.x\.ai/.test(url) || /^grok/.test(name)) {
    // grok-3-mini accepts reasoning_effort; grok-4 models always reason.
    return /grok-3-mini/.test(name);
  }
  return true;
}
