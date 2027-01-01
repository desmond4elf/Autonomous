import type { PersistedChat, PersistedMessage } from '../../electron/shared';
import { normalizePermission, useChat, type ChatSession, type Message } from '@/store/chatStore';

let started = false;
let lastSaved = new Map<string, ChatSession>();
let timer: number | undefined;

function fromPersisted(chat: PersistedChat): ChatSession {
  const messages: Message[] = chat.messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const message: Message = {
        id: m.id,
        role: m.role as 'user' | 'assistant',
        content: m.content,
        timestamp: m.createdAt,
      };
      if (m.reasoning) message.reasoning = m.reasoning;
      if (m.reasoningMs !== null) message.reasoningMs = m.reasoningMs;
      if (m.durationMs !== null) message.durationMs = m.durationMs;
      if (m.usage) message.usage = m.usage;
      if (m.isError) message.isError = true;
      if (m.replyQuote) {
        message.reply = {
          messageId: m.replyToId ?? '',
          role: m.replyRole === 'user' ? 'user' : 'assistant',
          quote: m.replyQuote,
        };
      }
      if (m.toolCalls && m.toolCalls.length) {
        // A run can't survive an app restart: mark unfinished calls as interrupted.
        message.toolCalls = m.toolCalls.map((call) =>
          call.status === 'pending_approval' || call.status === 'running'
            ? { ...call, status: 'error' as const, result: call.result || 'Interrupted (the app was closed).' }
            : call,
        );
      }
      return message;
    });
  return {
    id: chat.id,
    title: chat.title,
    messages,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    workingDirectory: chat.workingDirectory ?? undefined,
    workMode: chat.workMode,
    alwaysAllow: chat.alwaysAllow,
    permissionLevel: normalizePermission(chat.permissionLevel, chat.alwaysAllow),
  };
}

function toPersisted(session: ChatSession): PersistedChat {
  return {
    id: session.id,
    title: session.title,
    workingDirectory: session.workingDirectory ?? null,
    workMode: Boolean(session.workMode),
    alwaysAllow: Boolean(session.alwaysAllow),
    permissionLevel: normalizePermission(session.permissionLevel, Boolean(session.alwaysAllow)),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messages: session.messages.map(
      (m, index): PersistedMessage => ({
        id: m.id,
        chatId: session.id,
        role: m.role,
        content: m.content,
        reasoning: m.reasoning ?? null,
        reasoningMs: m.reasoningMs ?? null,
        durationMs: m.durationMs ?? null,
        toolCalls: m.toolCalls ?? null,
        toolCallId: null,
        usage: m.usage ?? null,
        isError: Boolean(m.isError),
        replyToId: m.reply?.messageId || null,
        replyQuote: m.reply?.quote || null,
        replyRole: m.reply?.role ?? null,
        createdAt: m.timestamp,
        sortOrder: index,
      }),
    ),
  };
}

function flush(): void {
  if (timer !== undefined) {
    window.clearTimeout(timer);
    timer = undefined;
  }
  const api = window.electronAPI?.db;
  if (!api) return;
  const sessions = useChat.getState().sessions;
  const current = new Map(sessions.map((s) => [s.id, s]));
  for (const [id, session] of current) {
    if (lastSaved.get(id) !== session) {
      void api.saveChat(toPersisted(session)).catch((error: unknown) => console.error('[db] save failed', error));
    }
  }
  for (const id of lastSaved.keys()) {
    if (!current.has(id)) void api.deleteChat(id).catch((error: unknown) => console.error('[db] delete failed', error));
  }
  lastSaved = current;
}

function schedule(): void {
  if (timer !== undefined) window.clearTimeout(timer);
  timer = window.setTimeout(flush, 500);
}

/** Loads chats from the SQLite database (main process) and keeps it in sync with debounced writes. */
export async function initPersistence(): Promise<void> {
  if (started) return;
  started = true;
  const api = window.electronAPI?.db;
  if (!api) {
    useChat.getState().hydrate([], 'Chat storage is unavailable. Restart the app to enable saving chats.');
    return;
  }
  try {
    const rows = await api.loadChats();
    useChat.getState().hydrate(rows.map(fromPersisted));
  } catch (error) {
    console.error('[db] load failed', error);
    const message = error instanceof Error ? error.message : String(error);
    const stale = /No handler registered/i.test(message);
    useChat
      .getState()
      .hydrate(
        [],
        stale
          ? 'Chats cannot be saved yet: the app window was updated but its main process is old. Fully close the app and run it again (yarn start).'
          : `Could not load saved chats: ${message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`,
      );
  }
  lastSaved = new Map(useChat.getState().sessions.map((s) => [s.id, s]));
  useChat.subscribe((state, prev) => {
    if (state.sessions !== prev.sessions) schedule();
  });
  window.addEventListener('beforeunload', flush);
}
