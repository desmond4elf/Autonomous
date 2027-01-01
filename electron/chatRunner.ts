import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import {
  buildSystemPrompt,
  chatToolDefinitions,
  isComputerMutating,
  isComputerTool,
  PUBLIC_COMPUTER_TOOL_NAMES,
} from './agentPrompt';
import { announceComputerAction, computerUseSupported, isComputerUseActive } from './computerUse';
import { executeTool, needsApproval } from './agentTools';
import { isMcpToolName, mcpToolDefinitions, mcpToolIsReadOnly } from './mcpClient';
import { batchIsPassive } from './computerTools';
import { takeComputerScreenshot } from './unifiedComputer';
import { apiKeyRequired, effectiveApiKey, normalizePermission, type PermissionLevel } from './shared';
import { setInputMode } from './computerUse';
import { trimOldImages, computerErrorHint } from './snapshotLogic';
import { createVirtualCursorRun } from './virtualCursor';
import { isDesktopAction } from './computerGuard';

/** Screen images kept in the conversation sent to the model; older ones become a short placeholder. */
const MAX_SCREEN_IMAGES = 2;
import { chatEndpoint, withoutKey } from './chatCompletion';
import { apiAuthHeaders } from './apiRequest';
import { DEFAULT_CONTEXT_SIZE, estimateTokens, planTrim } from './contextMath';
import type {
  ApiMessage,
  ApiToolCall,
  ApprovalDecision,
  ChatRunEventBody,
  ChatRunRequest,
  StartResult,
  ToolCallRecord,
  UsageInfo,
} from './shared';

const MAX_STEPS = 25;
const CAPTURE_FAILED = 'Automatic desktop capture failed. Use computer action screenshot to see the current screen.';
// Computer use has no fixed step cap: stuck detection (below) stops a run that stops making progress.
/** Same tool call (name + arguments) this many times in a row triggers a hidden check-in. */
const REPEAT_CHECK_AT = 8;
/** Periodic hidden check-in, every this many computer-use steps. */
const PERIODIC_CHECK_EVERY = 200;
/** If the same repetition is still going after this many check-ins, stop without asking again. */
const MAX_REPEAT_CHECKINS = 3;
/** Marker stored as the content of the stop message; the UI shows localized text and a Continue button. */
export const STUCK_MARKER = '__autonomous_stuck__';

function callSignature(name: string, args: string): string {
  let normalized = (args || '').trim();
  try {
    const parsed: unknown = JSON.parse(normalized || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      normalized = JSON.stringify(Object.keys(obj).sort().map((k) => [k, obj[k]]));
    }
  } catch {
    // compare raw text
  }
  return name + ' ' + normalized;
}

const CHECKIN_PROMPT =
  'Hidden progress check. Do not call any tool and do not describe your actions. ' +
  'Review the task and your recent steps, then answer with exactly one line in this format: ' +
  '"CONTINUE: <short reason>" if you are making real progress toward the task, or ' +
  '"STUCK: <short reason>" if you are repeating yourself or cannot make progress.';
const UI_RESULT_LIMIT = 20000;

interface Run {
  controller: AbortController;
  approvals: Map<string, (decision: ApprovalDecision) => void>;
  permission: PermissionLevel;
  /** Tool name of each call waiting for approval. */
  pendingTools: Map<string, string>;
  /** The user approved computer control for this turn (one approval covers every action). */
  computerApproved: boolean;
  /** The user rejected computer control for this turn. */
  computerRejected: boolean;
  /** Computer tools were offered to the model in this run; Stop on the overlay aborts it. */
  usesComputer: boolean;
  /** The API refused images, so screenshots are only shown to the user. */
  noVision: boolean;
  /** The API refused tool definitions in a non-work chat; continue without tools. */
  noTools: boolean;
  /** User messages steered into this run, added before the next model call. */
  steers: string[];
  /** Aborts only the model request in flight, so a steer can be applied right away. */
  steerAbort: AbortController | null;
  modelInFlight: boolean;
  /** The loop has returned; steers are no longer read. */
  finished: boolean;
  /** Deep thinking is on for this run (default). */
  deepThinking: boolean;
  /** Windows: whether computer_read_screen ran, and whether it was unhelpful. */
  screenRead: { attempted: boolean; unhelpful: boolean };
}

const runs = new Map<string, Run>();

/** A computer call that acts on the desktop; a computer_actions batch of only moves, paths, waits and screenshots is passive. */
function computerMutates(name: string, args?: string): boolean {
  if (!isComputerMutating(name)) return false;
  if (name === 'computer' || name === 'window') {
    try {
      const action = (JSON.parse(args || '{}') as { action?: unknown }).action;
      if (name === 'computer' && ['screenshot', 'move', 'wait'].includes(String(action))) return false;
      if (name === 'window' && (action === 'list' || action === undefined)) return false;
    } catch {
      // Invalid calls are treated as mutating.
    }
    return true;
  }
  if (name === 'computer_actions' && args !== undefined && batchIsPassive(args)) return false;
  return true;
}

/** Whether a tool call needs the user's approval under the chat's permission level. */
export function requiresApproval(name: string, level: PermissionLevel, run?: Pick<Run, 'computerApproved'>, args?: string): boolean {
  // Computer control: Full access never asks. Otherwise the first mouse/keyboard/open action of a turn asks
  // once and that approval covers the rest of the turn (a card per click would make the feature unusable).
  // Screenshots, waiting and moving the pointer are passive and never ask.
  if (computerMutates(name, args)) return level !== 'full' && !run?.computerApproved;
  // MCP tools: read-only (readOnlyHint) tools never ask; other MCP tools follow the permission level.
  if (isMcpToolName(name)) return !mcpToolIsReadOnly(name) && level !== 'full';
  if (!needsApproval(name)) return false;
  if (level === 'full') return false;
  if (level === 'auto-edit' && (name === 'write_file' || name === 'edit_file')) return false;
  return true;
}

class UserFacingError extends Error {}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  return error instanceof Error && (error.name === 'AbortError' || error.message === 'Aborted');
}

/** Coalesces streaming deltas so the renderer isn't flooded with one IPC message per token. */
class Emitter {
  private pending: { type: 'content' | 'reasoning'; messageId: string; text: string } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly sender: WebContents,
    private readonly requestId: string,
  ) {}

  private send(body: ChatRunEventBody): void {
    if (this.sender.isDestroyed()) return;
    this.sender.send('chat:event', { requestId: this.requestId, ...body });
  }

  delta(type: 'content' | 'reasoning', messageId: string, text: string): void {
    if (!text) return;
    if (this.pending && (this.pending.type !== type || this.pending.messageId !== messageId)) this.flush();
    if (this.pending) this.pending.text += text;
    else this.pending = { type, messageId, text };
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 40);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    this.send(pending);
  }

  emit(body: ChatRunEventBody): void {
    this.flush();
    this.send(body);
  }
}

/** Splits <think>…</think> sections out of streamed text, even when tags are split across chunks. */
class ThinkSplitter {
  private inThink = false;
  private pending = '';

  constructor(
    private readonly onText: (text: string) => void,
    private readonly onThink: (text: string) => void,
  ) {}

  push(text: string): void {
    this.pending += text;
    this.drain(false);
  }

  end(): void {
    this.drain(true);
  }

  private out(text: string): void {
    if (!text) return;
    if (this.inThink) this.onThink(text);
    else this.onText(text);
  }

  private drain(final: boolean): void {
    for (;;) {
      const tag = this.inThink ? '</think>' : '<think>';
      const index = this.pending.indexOf(tag);
      if (index >= 0) {
        this.out(this.pending.slice(0, index));
        this.pending = this.pending.slice(index + tag.length);
        this.inThink = !this.inThink;
        continue;
      }
      let keep = 0;
      if (!final) {
        for (let k = Math.min(tag.length - 1, this.pending.length); k > 0; k -= 1) {
          if (tag.startsWith(this.pending.slice(-k))) {
            keep = k;
            break;
          }
        }
      }
      this.out(this.pending.slice(0, this.pending.length - keep));
      this.pending = this.pending.slice(this.pending.length - keep);
      return;
    }
  }
}

interface StepResult {
  content: string;
  toolCalls: ApiToolCall[];
  usage: UsageInfo | null;
}

interface StepOptions {
  endpoint: string;
  apiKey: string;
  model: string;
  messages: ApiMessage[];
  tools: readonly object[] | null;
  signal: AbortSignal;
  onContent: (text: string) => void;
  onReasoning: (text: string) => void;
  onReasoningDone: (ms: number) => void;
  deepThinking: boolean;
  baseUrl: string;
}

async function readError(response: Response, apiKey: string): Promise<string> {
  const text = await response.text().catch(() => '');
  let detail = '';
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof body.error === 'string') detail = body.error;
    else if (body.error && typeof body.error.message === 'string') detail = body.error.message;
    else if (typeof body.message === 'string') detail = body.message;
  } catch {
    detail = text.slice(0, 300);
  }
  return withoutKey(detail.trim(), apiKey);
}

function parseUsage(raw: unknown): UsageInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const u = raw as Record<string, unknown>;
  const prompt = Number(u.prompt_tokens ?? u.input_tokens);
  const completion = Number(u.completion_tokens ?? u.output_tokens);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return null;
  const p = Number.isFinite(prompt) ? prompt : 0;
  const c = Number.isFinite(completion) ? completion : 0;
  const total = Number(u.total_tokens);
  return { promptTokens: p, completionTokens: c, totalTokens: Number.isFinite(total) ? total : p + c };
}

function reasoningText(source: Record<string, unknown>): string {
  for (const key of ['reasoning_content', 'reasoning', 'thinking']) {
    const value = source[key];
    if (typeof value === 'string' && value) return value;
  }
  const details = source.reasoning_details;
  if (Array.isArray(details)) {
    return details
      .map((d) => (d && typeof d === 'object' && typeof (d as { text?: unknown }).text === 'string' ? (d as { text: string }).text : ''))
      .join('');
  }
  return '';
}

/** Reads Qwen-style <tool_call>{"name":...,"arguments":{...}}</tool_call> blocks from reply text. */
function parseTextToolCalls(text: string): { calls: { id: string; name: string; args: string }[]; rest: string } {
  const calls: { id: string; name: string; args: string }[] = [];
  const rest = text.replace(/<tool_call>([\s\S]*?)<\/tool_call>/g, (whole, inner: string) => {
    try {
      const parsed = JSON.parse(inner.trim()) as { name?: unknown; arguments?: unknown };
      if (typeof parsed.name !== 'string' || !parsed.name) return whole;
      const args = typeof parsed.arguments === 'string' ? parsed.arguments : JSON.stringify(parsed.arguments ?? {});
      calls.push({ id: '', name: parsed.name, args });
      return '';
    } catch {
      return whole;
    }
  });
  return { calls, rest: rest.trim() };
}

/** Endpoints whose server rejected the deep-thinking-off parameters. */
const thinkingUnsupported = new Set<string>();

/** True when this endpoint/model rejected the thinking-off parameters earlier. */
export function thinkingOffRejected(baseUrl: unknown, model: unknown): boolean {
  if (typeof baseUrl !== 'string' || typeof model !== 'string') return false;
  return thinkingUnsupported.has(chatEndpoint(baseUrl) + '|' + model.trim()) || thinkingUnsupported.has(baseUrl + '|' + model.trim());
}

type ThinkMode = 'on' | 'none' | 'openai' | 'anthropic' | 'local' | 'xai';

function thinkingOffMode(baseUrl: string, model: string): ThinkMode {
  const url = baseUrl.toLowerCase();
  if (/anthropic\.com/.test(url) || /^claude/i.test(model)) return 'anthropic';
  if (/api\.openai\.com/.test(url)) return /^(o\d|gpt-5)/i.test(model) ? 'openai' : 'none';
  if (/api\.x\.ai/.test(url) || /^grok/i.test(model)) return /grok-3-mini/i.test(model) ? 'xai' : 'none';
  return 'local';
}

function thinkingOffParams(mode: ThinkMode, model: string): Record<string, unknown> {
  if (mode === 'openai') return { reasoning_effort: /^(o1|o3-mini)/i.test(model) ? 'low' : 'minimal' };
  if (mode === 'xai') return { reasoning_effort: 'low' };
  // Anthropic: the thinking block is simply not sent. Local servers (Ollama, vLLM, SGLang, llama.cpp).
  // reasoning_effort: 'none' is what Ollama's OpenAI-compatible endpoint honours (think: false is ignored there).
  if (mode === 'local') return { think: false, reasoning_effort: 'none', chat_template_kwargs: { enable_thinking: false } };
  return {};
}

/** Qwen3 soft switch: append /no_think to the latest user message (a copy; history is not changed). */
function withNoThink(messages: ApiMessage[]): ApiMessage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const out = messages.slice();
    if (typeof m.content === 'string') {
      if (/\/no_think\s*$/.test(m.content)) return messages;
      out[i] = { ...m, content: m.content + ' /no_think' };
    } else if (Array.isArray(m.content)) {
      out[i] = { ...m, content: [...m.content, { type: 'text' as const, text: '/no_think' }] };
    }
    return out;
  }
  return messages;
}

/**
 * A model request that sends nothing for this long is treated as hung. Without this a stalled
 * stream left the run waiting forever, and later user messages got no reply.
 */
const MODEL_IDLE_MS = 180000;

async function withIdleTimeout<T>(promise: Promise<T>, onIdle: () => void, idleState: { timedOut: boolean }): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  // The losing promise may reject later (aborted request); don't leave that unhandled.
  promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          idleState.timedOut = true;
          onIdle();
          reject(new UserFacingError('The model stopped responding (no data for 3 minutes). The task was not finished; send a message to continue.'));
        }, MODEL_IDLE_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A request that has not answered with headers within this time is treated as stuck and retried. */
const FIRST_BYTE_MS = 45000;

async function withFirstByteTimeout<T>(promise: Promise<T>, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          onTimeout();
          reject(new Error('The model did not start responding (timed out waiting for the first byte).'));
        }, FIRST_BYTE_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runStep(options: StepOptions): Promise<StepResult> {
  const idleState = { timedOut: false };
  try {
    return await runStepInner(options, idleState);
  } catch (error) {
    // The idle timeout aborts the request; report that clearly instead of looking like a user Stop.
    if (idleState.timedOut && !options.signal.aborted) {
      throw new UserFacingError('The model stopped responding (no data for 3 minutes). The task was not finished; send a message to continue.');
    }
    throw error;
  }
}

async function runStepInner(options: StepOptions, idleState: { timedOut: boolean }): Promise<StepResult> {
  const startedAt = Date.now();
  let reasoningStart = 0;
  let reasoningDone = false;
  let content = '';
  const finishReasoning = () => {
    if (reasoningStart && !reasoningDone) {
      reasoningDone = true;
      options.onReasoningDone(Date.now() - reasoningStart);
    }
  };
  const onReasoning = (text: string) => {
    if (!text) return;
    if (!reasoningStart) reasoningStart = Date.now();
    options.onReasoning(text);
  };
  const splitter = new ThinkSplitter(
    (text) => {
      if (!content && !text.trim()) return;
      if (text.trim()) finishReasoning();
      content += text;
      options.onContent(text);
    },
    onReasoning,
  );
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let usage: UsageInfo | null = null;

  // Deep thinking off: ask the provider to skip reasoning, in the way that provider understands.
  const thinkMode = options.deepThinking ? 'on' : thinkingOffMode(options.baseUrl, options.model);
  const thinkKey = options.endpoint + '|' + options.model;
  const idle = new AbortController();
  const onAbort = () => idle.abort();
  options.signal.addEventListener('abort', onAbort, { once: true });
  const send = (stream: boolean) => {
    const extra = thinkingOffParams(thinkingUnsupported.has(thinkKey) ? 'none' : thinkMode, options.model);
    const messages =
      thinkMode === 'local' && !options.deepThinking && /qwen3/i.test(options.model) && thinkingUnsupported.has(thinkKey)
        ? withNoThink(options.messages)
        : options.messages;
    return fetch(options.endpoint, {
      method: 'POST',
      headers: {
        Accept: stream ? 'text/event-stream' : 'application/json',
        'Content-Type': 'application/json',
        ...apiAuthHeaders(options.apiKey),
      },
      body: JSON.stringify({
        model: options.model,
        messages,
        stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
        ...(options.tools ? { tools: options.tools, tool_choice: 'auto' } : {}),
        ...extra,
      }),
      signal: idle.signal,
    });
  };

  let response = await withFirstByteTimeout(withIdleTimeout(send(true), () => idle.abort(), idleState), () => idle.abort());
  if (!response.ok && thinkMode !== 'on' && thinkMode !== 'none' && !thinkingUnsupported.has(thinkKey) && response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status)) {
    // The server did not accept the no-thinking parameters: remember that and retry without them.
    thinkingUnsupported.add(thinkKey);
    response = await withIdleTimeout(send(true), () => idle.abort(), idleState);
  }
  if (!response.ok) {
    const message = await readError(response, options.apiKey);
    const clientError = response.status >= 400 && response.status < 500 && ![401, 403, 429].includes(response.status);
    if (clientError && hasImages(options.messages) && /image|vision|multimodal|modalit/i.test(message)) {
      throw new VisionError(message);
    }
    if (clientError && options.tools && /tool|function/i.test(message)) {
      throw new ToolsUnsupportedError(message || String(response.status));
    }
    if (clientError && /stream/i.test(message)) {
      response = await withIdleTimeout(send(false), () => idle.abort(), idleState);
      if (!response.ok) {
        const retryMessage = await readError(response, options.apiKey);
        throw new UserFacingError(retryMessage ? `${retryMessage} (${response.status})` : `The chat request failed (${response.status}).`);
      }
    } else {
      throw new UserFacingError(message ? `${message} (${response.status})` : `The chat request failed (${response.status}).`);
    }
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream') && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const handle = (data: string) => {
      if (!data || data === '[DONE]') return;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      if (json.error) {
        const err = json.error as { message?: unknown };
        throw new UserFacingError(withoutKey(typeof err.message === 'string' ? err.message : 'The model returned an error.', options.apiKey));
      }
      const u = parseUsage(json.usage);
      if (u) usage = u;
      const choices = Array.isArray(json.choices) ? json.choices : [];
      const choice = choices[0] as Record<string, unknown> | undefined;
      const delta = (choice?.delta ?? choice?.message) as Record<string, unknown> | undefined;
      if (!delta) return;
      onReasoning(reasoningText(delta));
      if (typeof delta.content === 'string') splitter.push(delta.content);
      if (Array.isArray(delta.tool_calls)) {
        finishReasoning();
        for (const raw of delta.tool_calls as Record<string, unknown>[]) {
          const index = typeof raw.index === 'number' ? raw.index : calls.size;
          const entry = calls.get(index) ?? { id: '', name: '', args: '' };
          if (typeof raw.id === 'string' && raw.id) entry.id = raw.id;
          const fn = raw.function as Record<string, unknown> | undefined;
          if (fn && typeof fn.name === 'string' && fn.name) {
            // Some servers repeat the full name in every chunk; don't glue it twice.
            if (!entry.name) entry.name = fn.name;
            else if (fn.name !== entry.name) entry.name += fn.name;
          }
          if (fn && typeof fn.arguments === 'string') entry.args += fn.arguments;
          else if (fn && fn.arguments && typeof fn.arguments === 'object') entry.args = JSON.stringify(fn.arguments);
          calls.set(index, entry);
        }
      }
    };
    for (;;) {
      const { done, value } = await withIdleTimeout(reader.read(), () => {
        idle.abort();
        void reader.cancel().catch(() => undefined);
      }, idleState);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('data:')) handle(line.slice(5).trim());
        newline = buffer.indexOf('\n');
      }
    }
    if (buffer.startsWith('data:')) handle(buffer.slice(5).trim());
  } else {
    // Non-streaming response (provider ignored or rejected stream: true).
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) throw new UserFacingError('The server returned an unreadable reply.');
    usage = parseUsage(body.usage);
    const choice = (Array.isArray(body.choices) ? body.choices[0] : null) as Record<string, unknown> | null;
    const message = (choice?.message ?? {}) as Record<string, unknown>;
    const reasoning = reasoningText(message);
    if (reasoning) {
      reasoningStart = startedAt;
      options.onReasoning(reasoning);
    }
    if (typeof message.content === 'string') splitter.push(message.content);
    if (Array.isArray(message.tool_calls)) {
      (message.tool_calls as Record<string, unknown>[]).forEach((raw, index) => {
        const fn = (raw.function ?? {}) as Record<string, unknown>;
        calls.set(index, {
          id: typeof raw.id === 'string' ? raw.id : '',
          name: typeof fn.name === 'string' ? fn.name : '',
          args: typeof fn.arguments === 'string' ? fn.arguments : fn.arguments && typeof fn.arguments === 'object' ? JSON.stringify(fn.arguments) : '',
        });
      });
    }
  }
  splitter.end();
  finishReasoning();

  // Some OpenAI-compatible servers (certain Ollama/Qwen setups) leave tool calls as
  // <tool_call>{...}</tool_call> text instead of structured tool_calls. Recover them.
  if (options.tools && !calls.size && content.includes('<tool_call>')) {
    const recovered = parseTextToolCalls(content);
    // Only treat the text as tool calls when nothing but the <tool_call> blocks is there, and it is
    // not a quoted or fenced example inside an answer.
    const onlyCalls = !recovered.rest && !content.includes('```');
    if (recovered.calls.length && onlyCalls) {
      recovered.calls.forEach((call, index) => calls.set(index, call));
      content = recovered.rest;
    }
  }

  const toolCalls: ApiToolCall[] = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => ({
      id: call.id || `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
      type: 'function' as const,
      function: { name: call.name, arguments: call.args || '{}' },
    }))
    .filter((call) => call.function.name);
  return { content: content.trim(), toolCalls, usage };
}

function waitForApproval(run: Run, callId: string): Promise<ApprovalDecision> {
  return new Promise((resolve, reject) => {
    if (run.controller.signal.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const onAbort = () => {
      run.approvals.delete(callId);
      reject(new Error('Aborted'));
    };
    run.controller.signal.addEventListener('abort', onAbort, { once: true });
    run.approvals.set(callId, (decision) => {
      run.controller.signal.removeEventListener('abort', onAbort);
      run.approvals.delete(callId);
      resolve(decision);
    });
  });
}

class VisionError extends Error {}

/** The API rejected the tool definitions (the model can't call tools). */
class ToolsUnsupportedError extends UserFacingError {
  constructor(detail: string) {
    super("The selected model doesn't support tool calling, which work mode and computer use need. Pick a model that supports tools, or turn those features off. (" + detail + ')');
  }
}

function hasImages(messages: ApiMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
}

/** Replaces image parts with a short text note (used when the API can't take images). */
function stripImages(messages: ApiMessage[]): ApiMessage[] {
  return messages.map((m) => {
    if (!Array.isArray(m.content)) return m;
    const text = m.content.map((p) => (p.type === 'text' ? p.text : '[screenshot omitted: this model cannot view images]')).join('\n');
    return { ...m, content: text };
  });
}


function needsInitialScreen(name: string, raw: string): boolean {
  if (name !== 'computer') return false;
  try {
    const args = JSON.parse(raw || '{}') as Record<string, unknown>;
    return ['click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'batch'].includes(String(args.action)) ||
      (args.action === 'type' && (args.x !== undefined || args.y !== undefined));
  } catch {
    return false;
  }
}

async function runLoop(run: Run, req: ChatRunRequest, emitter: Emitter): Promise<void> {
  const signal = run.controller.signal;
  const endpoint = chatEndpoint(req.baseUrl);
  setInputMode(req.inputMode);
  if (!endpoint) throw new UserFacingError('Use an http:// or https:// API base URL in Settings.');
  const workMode = req.workMode && Boolean(req.workingDirectory);
  const computerOn = () => computerUseSupported() && isComputerUseActive();
  const contextSize = Number.isInteger(req.contextSize) && req.contextSize > 0 ? req.contextSize : DEFAULT_CONTEXT_SIZE;
  const history: ApiMessage[] = [...req.messages];
  let initialScreenTaken = false;
  let desktopActionTaken = false;
  let handbackCorrections = 0;
  const maxSteps = MAX_STEPS;
  let plainSteps = 0;
  let computerSteps = 0;
  let lastSignature = '';
  let repeatCount = 0;
  let repeatCheckins = 0;
  let pendingRepeatCheck = false;
  // Repeat count at which the next repetition check-in happens (8, then every 8 more).
  let nextRepeatCheckAt = REPEAT_CHECK_AT;

  const checkIn = async (system: ApiMessage): Promise<'CONTINUE' | 'STUCK'> => {
    try {
      const prepared = trimOldImages(run.noVision ? stripImages(history) : history, MAX_SCREEN_IMAGES).messages;
      const ask: ApiMessage = { role: 'user', content: CHECKIN_PROMPT };
      const plan = planTrim([system, ...prepared, ask], contextSize, 0);
      const answer = await runStep({
        endpoint,
        apiKey: effectiveApiKey(typeof req.apiKey === 'string' ? req.apiKey : '', req.useApiKey !== false).trim(),
        model: req.model.trim(),
        messages: plan.kept,
        tools: null,
        signal,
        onContent: () => undefined,
        onReasoning: () => undefined,
        onReasoningDone: () => undefined,
        deepThinking: false,
        baseUrl: req.baseUrl,
      });
      const text = (answer.content || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      return /(^|\W)STUCK\b/i.test(text.slice(0, 200)) && !/^\W*CONTINUE\b/i.test(text) ? 'STUCK' : 'CONTINUE';
    } catch (error) {
      if (signal.aborted) throw error;
      // A failed check-in must not stop the task.
      return 'CONTINUE';
    }
  };

  for (let step = 0; ; step += 1) {
    if (signal.aborted) throw new Error('Aborted');
    if (!computerOn()) {
      if (plainSteps >= maxSteps) break;
      plainSteps += 1;
    }
    if (signal.aborted) throw new Error('Aborted');
    const computer = computerOn();
    if (computer) run.usesComputer = true;
    // Steered messages join the conversation first so their screenshot follows them.
    const steered = run.steers.length > 0;
    if (steered) {
      for (const text of run.steers.splice(0)) history.push({ role: 'user', content: text });
      desktopActionTaken = false;
      handbackCorrections = 0;
    }
    // Give the model the current screen before its first response, avoiding a separate screenshot round.
    const attachCurrentScreen = async (): Promise<void> => {
      try {
        const shot = await takeComputerScreenshot({ noVision: run.noVision, screenRead: run.screenRead }, signal);
        if (shot.ok && shot.modelImage) {
          history.push({
            role: 'user',
            content: [
              { type: 'text', text: 'Current desktop. ' + shot.output + ' Use these image pixel coordinates to perform the requested task yourself.' },
              { type: 'image_url', image_url: { url: shot.modelImage.url } },
            ],
          });
          initialScreenTaken = true;
          return;
        }
      } catch {
        if (signal.aborted) throw new Error('Aborted');
      }
      initialScreenTaken = false;
      if (!history.some((m) => m.role === 'user' && m.content === CAPTURE_FAILED) ) {
        history.push({ role: 'user', content: CAPTURE_FAILED });
      }
    };
    if (computer && (steered || !initialScreenTaken) && !run.noVision) {
      await attachCurrentScreen();
    }
    const toolList = chatToolDefinitions(workMode, computer, mcpToolDefinitions());
    let tools: typeof toolList | null = toolList.length && !run.noTools ? toolList : null;
    const system: ApiMessage = {
      role: 'system',
      content: buildSystemPrompt(workMode ? req.workingDirectory : null, process.platform, { computer, mcp: mcpToolDefinitions().length > 0 }),
    };
    const toolTokens = tools ? estimateTokens(JSON.stringify(tools)) : 0;

    if (computer && computerSteps > 0) {
      const periodic = computerSteps % PERIODIC_CHECK_EVERY === 0;
      if (pendingRepeatCheck || periodic) {
        pendingRepeatCheck = false;
        const verdict = await checkIn(system);
        if (signal.aborted) throw new Error('Aborted');
        if (repeatCount >= REPEAT_CHECK_AT) repeatCheckins += 1;
        if (verdict === 'STUCK' || repeatCheckins >= MAX_REPEAT_CHECKINS) {
          run.finished = true;
          throw new UserFacingError(STUCK_MARKER);
        }
      }
    }
    if (computer) computerSteps += 1;
    const messageId = randomUUID();
    emitter.emit({ type: 'step-start', messageId });
    if (computer) announceComputerAction('thinking');

    let result: StepResult | null = null;
    let stepReasoning = '';
    let modelRetries = 0;
    let streamed = false;
    let stepContent = '';
    let steeredAway = false;
    while (!result) {

      const steerAbort = new AbortController();
      run.steerAbort = steerAbort;
      run.modelInFlight = true;
      // A steer that arrived after this step collected steers is applied now, not after the reply.
      if (run.steers.length) steerAbort.abort();
      const stepSignal = AbortSignal.any([signal, steerAbort.signal]);
      // Keep every earlier message byte-identical between requests so provider prefix/KV caches stay valid.
      const prepared = trimOldImages(run.noVision ? stripImages(history) : history, MAX_SCREEN_IMAGES).messages;
      const requestSystem: ApiMessage = computer && run.noVision
        ? { ...system, content: String(system.content ?? '') + '\nThis model cannot view images because the provider rejected screenshots. Complete what you can with accessible controls and keyboard shortcuts. If the task requires seeing the screen, clearly tell the user to switch to a vision-capable model; do not ask them to perform the task or to provide visible information.' }
        : system;
      const plan = planTrim([requestSystem, ...prepared], contextSize, toolTokens);
      try {
        result = await runStep({
          endpoint,
          apiKey: effectiveApiKey(typeof req.apiKey === 'string' ? req.apiKey : '', req.useApiKey !== false).trim(),
          model: req.model.trim(),
          messages: plan.kept,
          tools,
          signal: stepSignal,
          onContent: (text) => { streamed = true; stepContent += text; emitter.delta('content', messageId, text); },
          onReasoning: (text) => { stepReasoning += text; emitter.delta('reasoning', messageId, text); },
          onReasoningDone: (ms) => emitter.emit({ type: 'reasoning-done', messageId, ms }),
          deepThinking: run.deepThinking,
          baseUrl: req.baseUrl,
        });
      } catch (error) {
        run.modelInFlight = false;
        run.steerAbort = null;
        if (steerAbort.signal.aborted && !signal.aborted) {
          steeredAway = true;
          break;
        }
        const transientMessage = error instanceof Error ? error.message : String(error);
        const transient = /timed? ?out|stopped responding|fetch failed|ECONNRESET|socket hang up|terminated|network/i.test(transientMessage);
        const retryableStatus = /\((5\d\d|429)\)|\b(5\d\d|429)\b/.test(transientMessage);
        if ((transient || retryableStatus) && !signal.aborted && !streamed && modelRetries < 3) {
          modelRetries += 1;
          emitter.emit({ type: 'status', phase: 'retrying', attempt: modelRetries });
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (modelRetries - 1)));
          if (signal.aborted) throw new Error('Aborted');
          continue;
        }
        // The API refused the screenshot: continue without images and tell the model it is blind.
        if (error instanceof VisionError && !run.noVision) {
          run.noVision = true;
          continue;
        }
        if (error instanceof VisionError) throw new UserFacingError(error.message);
        // Computer use needs its tools: report the problem instead of silently answering without them.
        if (error instanceof ToolsUnsupportedError && !workMode && !computer && tools && !run.noTools) {
          run.noTools = true;
          tools = null;
          continue;
        }
        throw error;
      }
      run.modelInFlight = false;
      run.steerAbort = null;
    }
    if (steeredAway) {
      emitter.emit({ type: 'step-end', messageId, usage: null });
      if (stepContent.trim()) history.push({ role: 'assistant', content: stepContent });
      continue;
    }
    if (!result) continue;

    if (!result.toolCalls.length) {
      emitter.emit({ type: 'step-end', messageId, usage: result.usage });
      // A steered message arrived while the final answer streamed: keep going with it.
      if (run.steers.length && !signal.aborted) {
        if (result.content.trim()) history.push({ role: 'assistant', content: result.content });
        continue;
      }
      if (computerOn() && !signal.aborted && !run.computerRejected &&
          !desktopActionTaken && handbackCorrections < 1) {
        handbackCorrections += 1;
        history.push({ role: 'assistant', content: result.content });
        history.push({
          role: 'user',
          content: 'Correction: you have not performed any desktop actions since the latest user message. If the user asked for desktop work, do it yourself now using the computer tool. If no desktop action is needed or a genuine blocker prevents it, give your final answer without repeating previous text.',
        });
        await attachCurrentScreen();
        continue;
      }
      run.finished = true;
      return;
    }

    history.push({ role: 'assistant', content: result.content || null, tool_calls: result.toolCalls });
    if (computer) {
      for (const call of result.toolCalls) {
        const signature = callSignature(call.function.name, call.function.arguments);
        if (signature === lastSignature) repeatCount += 1;
        else {
          lastSignature = signature;
          repeatCount = 1;
          repeatCheckins = 0;
          nextRepeatCheckAt = REPEAT_CHECK_AT;
        }
      }
      if (repeatCount >= nextRepeatCheckAt) {
        pendingRepeatCheck = true;
        nextRepeatCheckAt = repeatCount + REPEAT_CHECK_AT;
      }
    }
    const shots: { text: string; url: string }[] = [];
    for (const call of result.toolCalls) {
      const toolName = call.function.name;
      const record: ToolCallRecord = {
        id: call.id,
        name: toolName,
        arguments: call.function.arguments,
        status: requiresApproval(toolName, run.permission, run, call.function.arguments) ? 'pending_approval' : 'running',
      };
      // The user already declined computer control this turn: don't ask again.
      if (computerMutates(toolName, call.function.arguments) && run.computerRejected && run.permission !== 'full') {
        const output = 'The user declined computer control for this turn. Do not try again; ask the user what they want to do instead.';
        emitter.emit({ type: 'tool-call', messageId, call: { ...record, status: 'rejected', result: output } });
        history.push({ role: 'tool', tool_call_id: call.id, content: output });
        continue;
      }
      if (signal.aborted) throw new Error('Aborted');
      emitter.emit({ type: 'tool-call', messageId, call: record });
      if (record.status === 'pending_approval') {
        run.pendingTools.set(call.id, toolName);
        const decision = await waitForApproval(run, call.id);
        run.pendingTools.delete(call.id);
        if (decision === 'always') {
          // changes -> Full access, file writes/edits -> Auto-edit (never lowers Full access).
          const next: PermissionLevel =
            toolName === 'run_command' || isComputerTool(toolName) || isMcpToolName(toolName) || run.permission === 'full' ? 'full' : 'auto-edit';
          run.permission = next;
          emitter.emit({ type: 'permission', level: next });
        }
        if (decision === 'reject') {
          if (isComputerTool(toolName)) run.computerRejected = true;
          const output = 'The user rejected this tool call.';
          emitter.emit({ type: 'tool-update', messageId, callId: call.id, status: 'rejected', result: output });
          history.push({ role: 'tool', tool_call_id: call.id, content: output });
          continue;
        }
        // One approval covers computer control for the rest of this turn (see requiresApproval).
        if (isComputerTool(toolName)) run.computerApproved = true;
        emitter.emit({ type: 'tool-update', messageId, callId: call.id, status: 'running' });
      }
      let output: Awaited<ReturnType<typeof executeTool>>;
      try {
        if (isComputerTool(toolName) && !computerOn()) {
          output = { ok: false, output: 'Computer use is off.' };
        } else if (isComputerTool(toolName) && !(PUBLIC_COMPUTER_TOOL_NAMES as readonly string[]).includes(toolName)) {
          output = { ok: false, output: 'This tool is no longer available. Use computer, window or read_ui.' };
        } else if (!run.noVision && !initialScreenTaken && needsInitialScreen(toolName, call.function.arguments)) {
          const shot = await takeComputerScreenshot({ noVision: run.noVision, screenRead: run.screenRead }, signal);
          initialScreenTaken = Boolean(shot.ok && shot.modelImage);
          output = shot.ok
            ? { ...shot, ok: false, output: 'Not done: the screen had not been observed yet. Choose coordinates from this screenshot. ' + shot.output }
            : shot;
        } else {
          output = await executeTool(toolName, call.function.arguments, req.workingDirectory ?? '', signal, { noVision: run.noVision, screenRead: run.screenRead, workMode });
        }
        if (output.modelImage) initialScreenTaken = true;
        if (isDesktopAction(toolName, call.function.arguments) &&
            (output.ok || output.output.startsWith('No visible change'))) {
          desktopActionTaken = true;
        }
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.message === 'Aborted') || !isComputerTool(toolName)) throw error;
        output = { ok: false, output: computerErrorHint(error instanceof Error ? error.message : String(error)) };
      }
      if (signal.aborted) {
        emitter.emit({ type: 'tool-update', messageId, callId: call.id, status: 'error', result: 'Stopped.' });
        throw new Error('Aborted');
      }
      emitter.emit({
        type: 'tool-update',
        messageId,
        callId: call.id,
        status: output.ok ? 'done' : 'error',
        result: output.output.slice(0, UI_RESULT_LIMIT),
        ...(output.thumb ? { image: output.thumb } : {}),
      });
      history.push({ role: 'tool', tool_call_id: call.id, content: output.output });
      if (output.modelImage && !run.noVision) {
        shots.push({ text: 'Screenshot ' + output.modelImage.width + 'x' + output.modelImage.height + ' px.', url: output.modelImage.url });
      }
    }
    // Images can't live inside tool results in the chat-completions format (OpenAI and Anthropic's
    // compatible endpoint alike), so they follow all tool results as one user message.
    if (shots.length) {
      history.push({
        role: 'user',
        content: shots.flatMap((s) => [
          { type: 'text' as const, text: s.text },
          { type: 'image_url' as const, image_url: { url: s.url } },
        ]),
      });
    }
    emitter.emit({ type: 'step-end', messageId, usage: result.usage });
  }
  run.finished = true;
  throw new UserFacingError(`Stopped after ${maxSteps} tool steps. Send a message to let it continue.`);
}

export function startChatRun(sender: WebContents, payload: unknown): StartResult {
  const req = payload as ChatRunRequest;
  if (!req || typeof req.requestId !== 'string' || !Array.isArray(req.messages)) {
    return { ok: false, error: 'The chat request was incomplete.' };
  }
  const apiKey = effectiveApiKey(typeof req.apiKey === 'string' ? req.apiKey : '', req.useApiKey !== false).trim();
  if (!apiKey && apiKeyRequired(typeof req.baseUrl === 'string' ? req.baseUrl : '', req.useApiKey !== false)) {
    return { ok: false, error: 'Save an API key in Settings, then send again.' };
  }
  if (!req.model || !req.model.trim()) return { ok: false, error: 'Choose a model in Settings, then send again.' };
  if (req.workMode && !req.workingDirectory) return { ok: false, error: 'Choose a folder for work mode first.' };
  if (runs.has(req.requestId)) return { ok: false, error: 'That request is already running.' };

  const run: Run = {
    controller: new AbortController(),
    approvals: new Map(),
    pendingTools: new Map(),
    computerApproved: false,
    computerRejected: false,
    usesComputer: false,
    noVision: false,
    noTools: false,
    steers: [],
    steerAbort: null,
    modelInFlight: false,
    finished: false,
    deepThinking: req.deepThinking !== false,
    screenRead: { attempted: false, unhelpful: false },
    // Work mode off: the run gets full access, so no tool asks for approval.
    // Both Chat mode and Work mode respect the chat's selected permission level (default: ask).
    permission: normalizePermission(req.permissionLevel, Boolean(req.alwaysAllow)),
  };
  runs.set(req.requestId, run);
  notifyRunActivity();
  if (computerUseSupported() && isComputerUseActive()) announceComputerAction('thinking');
  const emitter = new Emitter(sender, req.requestId);
  const cursorRun = createVirtualCursorRun(run.controller.signal);
  void cursorRun.use(() => runLoop(run, req, emitter))
    .then(() => {
      run.finished = true;
      emitter.emit({ type: 'done' });
    })
    .catch((error: unknown) => {
      if (isAbort(error, run.controller.signal)) {
        emitter.emit({ type: 'aborted' });
        return;
      }
      let message = error instanceof Error ? error.message : String(error);
      if (!(error instanceof UserFacingError)) {
        message = /fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(message) ? 'Could not reach the API.' : message;
      }
      emitter.emit({ type: 'error', error: withoutKey(message, typeof req.apiKey === 'string' ? req.apiKey : '') });
    })
    .finally(() => {
      cursorRun.end();
      run.finished = true;
      runs.delete(req.requestId);
      notifyRunActivity();
    });
  return { ok: true };
}

/** Adds a user message to a running request; it is sent with the next model call of that run. */
export function steerChatRun(requestId: unknown, content: unknown): { ok: boolean } {
  if (typeof requestId !== 'string' || typeof content !== 'string' || !content.trim()) return { ok: false };
  const run = runs.get(requestId);
  if (!run || run.controller.signal.aborted || run.finished) return { ok: false };
  run.steers.push(content);
  // A model request that is still streaming is cancelled so the steer is sent now.
  // A running tool is left to finish; the steer joins the next model call.
  if (run.modelInFlight && run.steerAbort) run.steerAbort.abort();
  return { ok: true };
}

export function abortChatRun(requestId: unknown): { ok: boolean } {
  if (typeof requestId !== 'string') return { ok: false };
  const run = runs.get(requestId);
  if (!run) return { ok: false };
  run.controller.abort();
  return { ok: true };
}

export function resolveToolApproval(requestId: unknown, callId: unknown, decision: unknown): { ok: boolean } {
  if (typeof requestId !== 'string' || typeof callId !== 'string') return { ok: false };
  const run = runs.get(requestId);
  const resolve = run?.approvals.get(callId);
  if (!resolve) return { ok: false };
  resolve(decision === 'approve' || decision === 'always' ? decision : 'reject');
  return { ok: true };
}

/** True while any chat run is in progress. */
export function hasActiveRuns(): boolean {
  return runs.size > 0;
}

let runActivityListener: ((active: boolean) => void) | null = null;

/** Called with true when the first run starts and false when the last run ends. */
export function setRunActivityListener(listener: (active: boolean) => void): void {
  runActivityListener = listener;
}

function notifyRunActivity(): void {
  try {
    runActivityListener?.(runs.size > 0);
  } catch {
    // listener errors must not break runs
  }
}

export function abortAllRuns(): void {
  for (const run of runs.values()) run.controller.abort();
}

/** Changes the permission level of a running request; pending approvals that the new level allows are approved. */
export function setRunPermission(requestId: unknown, level: unknown): { ok: boolean } {
  if (typeof requestId !== 'string') return { ok: false };
  const run = runs.get(requestId);
  if (!run) return { ok: false };
  run.permission = normalizePermission(level);
  for (const [callId, tool] of [...run.pendingTools]) {
    if (!requiresApproval(tool, run.permission, run)) run.approvals.get(callId)?.('approve');
  }
  return { ok: true };
}

/** Stops every run that was driving the computer (the overlay's Stop button). */
export function abortComputerRuns(): void {
  for (const run of runs.values()) if (run.usesComputer) run.controller.abort();
}
