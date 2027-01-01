// Pure helpers (no Node/Electron imports) shared by main and renderer.
import type { ApiMessage } from './shared';

export const DEFAULT_CONTEXT_SIZE = 260000;
/** Tokens kept free for the model's answer. */
export const RESERVED_OUTPUT_TOKENS = 4096;

/**
 * Rough token estimate. ASCII text is ~4 characters per token; Persian/Arabic and
 * other non-Latin scripts tokenize much denser, so they are weighted higher.
 */
export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let ascii = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4 + other / 1.6);
}

export function toolCallTokens(message: ApiMessage): number {
  let total = 0;
  for (const call of message.tool_calls ?? []) {
    total += estimateTokens(call.function.name) + estimateTokens(call.function.arguments) + 8;
  }
  return total;
}

/** Rough cost of one image part (a downscaled screenshot). */
export const IMAGE_TOKENS = 1500;

export function contentTokens(content: ApiMessage['content']): number {
  if (!content) return 0;
  if (typeof content === 'string') return estimateTokens(content);
  let total = 0;
  for (const part of content) total += part.type === 'text' ? estimateTokens(part.text) : IMAGE_TOKENS;
  return total;
}

export function messageTokens(message: ApiMessage): number {
  return 4 + contentTokens(message.content) + toolCallTokens(message);
}

export function reservedFor(contextSize: number): number {
  return Math.min(RESERVED_OUTPUT_TOKENS, Math.floor(contextSize / 4));
}

export interface TrimPlan {
  kept: ApiMessage[];
  /** Number of non-system messages that would be dropped (oldest first). */
  dropped: number;
  /** Estimated tokens of the kept messages (plus extraTokens). */
  total: number;
  /** Estimated tokens of all messages before trimming (plus extraTokens). */
  untrimmedTotal: number;
  budget: number;
}

/**
 * Drops the oldest turns until the conversation fits the context window.
 * A leading system message is always kept, and trimming only cuts at user
 * messages so tool calls and their results are never separated. The newest
 * turn is always kept.
 */
export function planTrim(messages: ApiMessage[], contextSize: number, extraTokens = 0): TrimPlan {
  const hasSystem = messages[0]?.role === 'system';
  const head = hasSystem ? [messages[0]] : [];
  const body = hasSystem ? messages.slice(1) : messages.slice();
  const sizes = body.map(messageTokens);
  const headTokens = head.reduce((sum, m) => sum + messageTokens(m), 0);
  const budget = Math.max(256, contextSize - reservedFor(contextSize) - extraTokens);
  const untrimmed = headTokens + sizes.reduce((a, b) => a + b, 0);
  let total = untrimmed;
  let start = 0;
  while (total > budget) {
    let next = -1;
    for (let i = start + 1; i < body.length; i += 1) {
      if (body[i].role === 'user') {
        next = i;
        break;
      }
    }
    if (next < 0) break;
    for (let i = start; i < next; i += 1) total -= sizes[i];
    start = next;
  }
  return {
    kept: [...head, ...body.slice(start)],
    dropped: start,
    total: total + extraTokens,
    untrimmedTotal: untrimmed + extraTokens,
    budget,
  };
}
