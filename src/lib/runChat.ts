import { trim } from 'lodash-es';
import type { ApiMessage, ApprovalDecision, ChatRunEvent } from '../../electron/shared';
import { newId, useChat, type Message, type MessageReply } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';
import { settleModelContext } from '@/lib/modelContext';

/** Converts stored chat messages into OpenAI-compatible API messages (tool results included). */
export function toApiMessages(messages: Message[]): ApiMessage[] {
  const out: ApiMessage[] = [];
  for (const message of messages) {
    if (message.isError) continue;
    if (message.role === 'user') {
      if (trim(message.content)) out.push({ role: 'user', content: withQuote(message) });
      continue;
    }
    const calls = (message.toolCalls ?? []).filter((call) => call.name);
    const content = trim(message.content);
    if (!content && !calls.length) continue;
    if (!calls.length) {
      out.push({ role: 'assistant', content });
      continue;
    }
    out.push({
      role: 'assistant',
      content: content || null,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments || '{}' },
      })),
    });
    for (const call of calls) {
      const result =
        call.status === 'rejected'
          ? call.result || 'The user rejected this tool call.'
          : call.result ?? 'The tool call did not finish.';
      out.push({ role: 'tool', tool_call_id: call.id, content: result });
    }
  }
  return out;
}

/** Prefixes a user message with the quoted text it replies to, as markdown quote lines. */
export function withQuote(message: Message): string {
  const quote = trim(message.reply?.quote ?? '');
  if (!quote) return message.content;
  const quoted = quote
    .split('\n')
    .map((line) => (line.trim() ? '> ' + line : '>'))
    .join('\n');
  return 'Replying to ' + (message.reply?.role === 'user' ? 'the user' : 'the assistant') + ':\n' + quoted + '\n\n' + message.content;
}

export function pickFolderAvailable(): boolean {
  return typeof window.electronAPI?.pickFolder === 'function';
}

export const PICKER_MISSING =
  'The folder picker is not available in this window. Restart the app (close it and run it again) so the updated main process loads.';

/** Opens the native folder picker for a chat. Throws with a readable message if it can't. */
export async function chooseFolder(sessionId: string, current?: string): Promise<string | null> {
  if (!pickFolderAvailable()) throw new Error(PICKER_MISSING);
  const picked = await window.electronAPI!.pickFolder(current || undefined);
  if (picked) {
    useChat.getState().setWorkingDirectory(sessionId, picked);
    // Messages that waited for a folder can go now.
    resumeQueue();
  }
  return picked;
}

/**
 * Sends a user message, or queues it when a run is in progress.
 * Queued messages are sent one at a time after each run finishes.
 */
/** Work mode without a folder: messages must not be sent or queued until a folder is picked. */
export function needsWorkFolder(sessionId: string): boolean {
  const session = useChat.getState().sessions.find((s) => s.id === sessionId);
  return Boolean(session?.workMode && !session.workingDirectory);
}

export async function sendMessage(sessionId: string, content: string, reply?: MessageReply): Promise<void> {
  if (needsWorkFolder(sessionId)) return;
  const store = useChat.getState();
  if (store.activeRun || draining) {
    store.enqueue(sessionId, content, reply);
    return;
  }
  await runMessage(sessionId, content, reply);
  await drainQueues();
}

let draining = false;

/**
 * Sends queued messages one at a time. Prefers the chat whose run just finished,
 * then other chats in sidebar order. Pauses while a queued item is being edited.
 */
async function drainQueues(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    for (;;) {
      const state = useChat.getState();
      if (state.activeRun) return;
      // Skip chats in Work mode that still have no folder; their queued messages wait for one.
      const withQueue = state.sessions.filter((s) => (s.queue ?? []).length > 0 && !needsWorkFolder(s.id));
      if (!withQueue.length) return;
      const preferred = withQueue.find((s) => s.id === lastRunSessionId);
      const session = preferred ?? withQueue[withQueue.length - 1];
      const head = (session.queue ?? [])[0];
      if (state.editingQueuedId === head.id) return;
      const item = useChat.getState().shiftQueue(session.id);
      if (!item) continue;
      await runMessage(session.id, item.content, item.reply);
    }
  } finally {
    draining = false;
  }
}

/** Called when inline editing of a queued item ends, so waiting items can be sent. */
export function resumeQueue(): void {
  if (!useChat.getState().activeRun) void drainQueues();
}

let lastRunSessionId: string | null = null;

/** Sends a user message and streams the reply (and work-mode tool loop) into the store. */
async function runMessage(sessionId: string, content: string, reply?: MessageReply, alreadyShown = false): Promise<void> {
  const store = useChat.getState();
  lastRunSessionId = sessionId;
  if (!alreadyShown) store.addMessage(sessionId, 'user', content, reply);

  const api = window.electronAPI?.chat;
  if (!api) {
    store.addErrorMessage(sessionId, 'Streaming chat is not available in this window. Restart the app.');
    return;
  }

  const session = useChat.getState().sessions.find((s) => s.id === sessionId);
  if (!session) return;
  const settings = useSettings.getState();
  const requestId = newId();
  const runStartedAt = Date.now();
  const stepStarts = new Map<string, number>();
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const patch = (messageId: string, fn: (m: Message) => Message) => useChat.getState().patchMessage(sessionId, messageId, fn);

  const unsubscribe = api.onEvent((event: ChatRunEvent) => {
    if (event.requestId !== requestId) return;
    const s = useChat.getState();
    switch (event.type) {
      case 'status':
        useChat.getState().setRetryAttempt(event.attempt);
        break;
      case 'step-start':
        useChat.getState().setRetryAttempt(0);
        useChat.getState().setApplyingSteer(false);
        stepStarts.set(event.messageId, Date.now());
        s.startAssistantMessage(sessionId, event.messageId);
        break;
      case 'content':
        useChat.getState().setRetryAttempt(0);
        patch(event.messageId, (m) => ({ ...m, content: m.content + event.text }));
        break;
      case 'reasoning':
        patch(event.messageId, (m) => ({ ...m, reasoning: (m.reasoning ?? '') + event.text, reasoningLive: true }));
        break;
      case 'reasoning-done':
        patch(event.messageId, (m) => ({ ...m, reasoningMs: event.ms, reasoningLive: false }));
        break;
      case 'tool-call':
        patch(event.messageId, (m) => ({ ...m, toolCalls: [...(m.toolCalls ?? []), event.call] }));
        break;
      case 'tool-update':
        patch(event.messageId, (m) => ({
          ...m,
          toolCalls: (m.toolCalls ?? []).map((call) =>
            call.id === event.callId
              ? {
                  ...call,
                  status: event.status,
                  result: event.result !== undefined ? event.result : call.result,
                  image: event.image ?? call.image,
                }
              : call,
          ),
        }));
        break;
      case 'step-end': {
        const started = stepStarts.get(event.messageId);
        patch(event.messageId, (m) => ({
          ...m,
          content: trim(m.content),
          isStreaming: false,
          reasoningLive: false,
          usage: event.usage ?? m.usage,
          durationMs: started ? Date.now() - started : m.durationMs,
        }));
        break;
      }
      case 'always-allow':
        s.setPermissionLevel(sessionId, 'full');
        break;
      case 'permission':
        s.setPermissionLevel(sessionId, event.level);
        break;
      case 'error':
        s.addErrorMessage(sessionId, event.error);
        finish();
        break;
      case 'done':
      case 'aborted':
        finish();
        break;
      default:
        break;
    }
  });

  useChat.getState().setRun({ requestId, sessionId, startedAt: runStartedAt });
  try {
    await settleModelContext();
    const latest = useSettings.getState();
    // Use the access level selected now, including a change made while the run was starting.
    const permissionSession = useChat.getState().sessions.find((s) => s.id === sessionId) ?? session;
    const sameModel = latest.model === settings.model && latest.apiBaseUrl === settings.apiBaseUrl;
    const result = await api.start({
      requestId,
      baseUrl: settings.apiBaseUrl,
      apiKey: settings.useApiKey === false ? '' : settings.apiKey,
      useApiKey: settings.useApiKey !== false,
      model: settings.model,
      contextSize: sameModel ? latest.contextSize : settings.contextSize,
      messages: toApiMessages(session.messages),
      workMode: Boolean(session.workMode),
      workingDirectory: session.workMode ? session.workingDirectory ?? null : null,
      alwaysAllow: Boolean(permissionSession.alwaysAllow),
      permissionLevel: permissionSession.permissionLevel ?? (permissionSession.alwaysAllow ? 'full' : 'ask'),
      deepThinking: settings.deepThinking !== false,
      inputMode: latest.inputMode ?? 'auto',
    });
    if (!result.ok) {
      useChat.getState().addErrorMessage(sessionId, result.error || 'The chat request failed.');
      finish();
    }
    await finished;
  } catch (error) {
    useChat.getState().addErrorMessage(sessionId, error instanceof Error ? error.message : 'The chat request failed.');
  } finally {
    unsubscribe();
    // Tidy up: finish streaming flags, drop empty assistant shells, close unanswered approvals.
    const current = useChat.getState().sessions.find((s) => s.id === sessionId);
    for (const message of current?.messages ?? []) {
      if (!stepStarts.has(message.id)) continue;
      const empty = !trim(message.content) && !trim(message.reasoning ?? '') && !(message.toolCalls ?? []).length;
      if (empty) {
        useChat.getState().removeMessage(sessionId, message.id);
        continue;
      }
      if (message.isStreaming || message.reasoningLive || (message.toolCalls ?? []).some((c) => c.status === 'pending_approval' || c.status === 'running')) {
        const started = stepStarts.get(message.id);
        patch(message.id, (m) => ({
          ...m,
          isStreaming: false,
          reasoningLive: false,
          durationMs: m.durationMs ?? (started ? Date.now() - started : undefined),
          toolCalls: m.toolCalls?.map((call) =>
            call.status === 'pending_approval'
              ? { ...call, status: 'rejected' as const, result: 'Stopped before approval.' }
              : call.status === 'running'
                ? { ...call, status: 'error' as const, result: call.result || 'Stopped.' }
                : call,
          ),
        }));
      }
    }
    // Store the whole run's elapsed time on its final reply, matching the live timer.
    const ended = useChat.getState().sessions.find((s) => s.id === sessionId);
    const messages = ended?.messages ?? [];
    let end = messages.length - 1;
    while (end >= 0 && messages[end].isError) end -= 1;
    if (end >= 0 && messages[end].role === 'assistant' && stepStarts.has(messages[end].id)) {
      let start = end;
      while (start > 0 && messages[start - 1].role === 'assistant' && !messages[start - 1].isError && stepStarts.has(messages[start - 1].id)) start -= 1;
      const group = messages.slice(start, end + 1);
      const other = group.slice(0, -1).reduce((sum, m) => sum + (m.durationMs ?? 0), 0);
      const elapsed = Date.now() - runStartedAt;
      patch(messages[end].id, (m) => ({ ...m, durationMs: Math.max(m.durationMs ?? 0, elapsed - other) }));
    }
    useChat.getState().setRun(null);
  }
}

/**
 * Retry after an error bubble: removes that error message and re-runs the last user message
 * before it, without adding the user message again.
 */
export async function retryAfterError(sessionId: string, errorMessageId: string): Promise<void> {
  const state = useChat.getState();
  if (state.activeRun || draining) return;
  const session = state.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  const errorIndex = session.messages.findIndex((m) => m.id === errorMessageId);
  if (errorIndex < 0) return;
  let user: Message | undefined;
  for (let i = errorIndex - 1; i >= 0; i -= 1) {
    if (session.messages[i].role === 'user') {
      user = session.messages[i];
      break;
    }
  }
  if (!user) return;
  state.removeMessage(sessionId, errorMessageId);
  await runMessage(sessionId, user.content, user.reply, true);
  await drainQueues();
}

export function stopActiveRun(): void {
  const run = useChat.getState().activeRun;
  if (run) void window.electronAPI?.chat.abort(run.requestId);
}

export function answerApproval(callId: string, decision: ApprovalDecision): void {
  const run = useChat.getState().activeRun;
  if (!run) return;
  void window.electronAPI?.chat.approve(run.requestId, callId, decision);
}

/**
 * Steer: injects a queued message into the run in progress in the same chat right away.
 * The run is not stopped; the message is added before its next model call.
 * If that run already ended, the message is sent normally (or queued behind another run).
 */
export async function steerQueued(sessionId: string, queuedId: string): Promise<void> {
  const state = useChat.getState();
  const session = state.sessions.find((s) => s.id === sessionId);
  const item = (session?.queue ?? []).find((q) => q.id === queuedId);
  if (!session || !item) return;
  const run = state.activeRun;
  const steer = window.electronAPI?.chat.steer;
  if (run && run.sessionId === sessionId && steer) {
    state.removeQueued(sessionId, queuedId);
    state.addMessage(sessionId, 'user', item.content, item.reply);
    const stored = useChat.getState().sessions.find((s) => s.id === sessionId)?.messages.slice(-1)[0];
    const text = stored && stored.role === 'user' ? withQuote(stored) : item.content;
    let ok = false;
    try {
      ok = (await steer(run.requestId, text)).ok;
    } catch {
      ok = false;
    }
    if (ok) {
      useChat.getState().setApplyingSteer(true);
      return;
    }
    // The run ended before it could take the message. It is already shown in the chat;
    // continue the conversation with it once nothing else is running.
    await continueAfterSteer(sessionId);
    return;
  }
  // No run in this chat: send it now if idle, otherwise leave it queued.
  if (!run && !draining) {
    state.removeQueued(sessionId, queuedId);
    await runMessage(sessionId, item.content, item.reply);
    await drainQueues();
  }
}

async function continueAfterSteer(sessionId: string): Promise<void> {
  while (useChat.getState().activeRun || draining) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!useChat.getState().activeRun && !draining) break;
  }
  if (useChat.getState().activeRun || draining) return;
  draining = true;
  try {
    await runMessage(sessionId, '', undefined, true);
  } finally {
    draining = false;
  }
  await drainQueues();
}
