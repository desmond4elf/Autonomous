import { join, sortBy, split, take, trim } from 'lodash-es';
import { create } from 'zustand';
import { normalizePermission, type PermissionLevel, type ToolCallRecord, type ToolCallStatus, type UsageInfo } from '../../electron/shared';

export type { PermissionLevel };
export { normalizePermission };

export type { ToolCallRecord, ToolCallStatus, UsageInfo };

export interface MessageReply {
  /** Id of the quoted message. */
  messageId: string;
  role: 'user' | 'assistant';
  /** Snapshot of the quoted text at the time of replying. */
  quote: string;
}

/** A message waiting to be sent after the current run finishes. */
export interface QueuedMessage {
  id: string;
  content: string;
  reply?: MessageReply;
}

/** Longest quote kept for a reply. */
export const MAX_QUOTE_CHARS = 1500;

export function makeQuote(text: string): string {
  const t = trim(text);
  return t.length > MAX_QUOTE_CHARS ? t.slice(0, MAX_QUOTE_CHARS).trimEnd() + '…' : t;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  isStreaming?: boolean;
  /** Reasoning / thinking text returned by the model, if any. */
  reasoning?: string;
  /** How long the model spent thinking, in milliseconds. */
  reasoningMs?: number;
  /** True while reasoning is still streaming in. */
  reasoningLive?: boolean;
  /** Display only: the latest step of this reply is executing or has finished tools. */
  inToolPhase?: boolean;
  /** Display only: reasoning of the latest step, used for the one-line summary. */
  currentThought?: string;
  /** Display only: whether the latest step is writing answer text. */
  writingContent?: boolean;
  /** Display only: separate markdown segments for each model step. */
  contentParts?: { id: string; text: string }[];
  /** How long this reply step took, in milliseconds. */
  durationMs?: number;
  /** Tool calls the model made in this step (work mode). */
  toolCalls?: ToolCallRecord[];
  /** Token usage reported by the API for this step. */
  usage?: UsageInfo;
  /** Error notices shown in the chat; never sent back to the model. */
  isError?: boolean;
  /** Stuck-detection stop: show the localized paused message and a Continue button. */
  stuck?: boolean;
  /** Message this one replies to (quote shown in the bubble and sent to the model). */
  reply?: MessageReply;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  /** Folder chosen for this chat (work mode working directory). */
  workingDirectory?: string;
  workMode?: boolean;
  /** Skip approval for write/edit/run tools in this chat. */
  alwaysAllow?: boolean;
  /** Approval level for work-mode tools in this chat. Default 'ask'. */
  permissionLevel?: PermissionLevel;
  /** Messages queued while a run is in progress (kept in memory only). */
  queue?: QueuedMessage[];
}

export interface ActiveRun {
  requestId: string;
  sessionId: string;
  startedAt?: number;
}

interface ChatStore {
  sessions: ChatSession[];
  activeSessionId: string | null;
  hydrated: boolean;
  loadError: string;
  isGenerating: boolean;
  activeRun: ActiveRun | null;
  /** A steer was sent and the next model reply has not started yet. */
  applyingSteer: boolean;
  /** Retry attempt while the model request is being retried; 0 when not retrying. */
  retryAttempt: number;
  /** Reply targets per chat (composer state). */
  replyTargets: Record<string, MessageReply>;
  /** Queued item currently being edited inline; auto-send waits for it. */
  editingQueuedId: string | null;

  hydrate: (sessions: ChatSession[], loadError?: string) => void;
  createSession: () => string;
  deleteSession: (id: string) => void;
  renameSession: (id: string, title: string) => void;
  setWorkingDirectory: (id: string, directory: string) => void;
  setWorkMode: (id: string, on: boolean) => void;
  setAlwaysAllow: (id: string, on: boolean) => void;
  setPermissionLevel: (id: string, level: PermissionLevel) => void;
  setActiveSession: (id: string) => void;
  addMessage: (sessionId: string, role: 'user' | 'assistant', content: string, reply?: MessageReply) => Message | undefined;
  addErrorMessage: (sessionId: string, content: string) => void;
  startAssistantMessage: (sessionId: string, messageId: string) => void;
  patchMessage: (sessionId: string, messageId: string, patch: (message: Message) => Message) => void;
  removeMessage: (sessionId: string, messageId: string) => void;
  setRun: (run: ActiveRun | null) => void;
  setApplyingSteer: (on: boolean) => void;
  setRetryAttempt: (attempt: number) => void;
  enqueue: (sessionId: string, content: string, reply?: MessageReply) => void;
  updateQueued: (sessionId: string, queuedId: string, content: string) => void;
  removeQueued: (sessionId: string, queuedId: string) => void;
  shiftQueue: (sessionId: string) => QueuedMessage | undefined;
  setEditingQueued: (queuedId: string | null) => void;
  setReplyTarget: (sessionId: string, reply: MessageReply | null) => void;
}

export function newId(): string {
  return crypto.randomUUID();
}

function createEmptySession(): ChatSession {
  return {
    id: newId(),
    title: 'New Chat',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    // Every new chat starts in normal mode; it never copies another chat's Work mode or folder.
    workMode: false,
    workingDirectory: undefined,
  };
}

function mapSession(sessions: ChatSession[], id: string, fn: (s: ChatSession) => ChatSession): ChatSession[] {
  return sessions.map((s) => (s.id === id ? fn(s) : s));
}

export const useChat = create<ChatStore>((set, get) => ({
  sessions: [],
  activeSessionId: null,
  hydrated: false,
  loadError: '',
  isGenerating: false,
  activeRun: null,
  applyingSteer: false,
  retryAttempt: 0,
  replyTargets: {},
  editingQueuedId: null,

  hydrate: (sessions, loadError = '') => {
    set({ sessions, hydrated: true, loadError, activeSessionId: sessions[0]?.id ?? null });
  },

  createSession: () => {
    const session = createEmptySession();
    set((state) => ({
      sessions: [session, ...state.sessions],
      activeSessionId: session.id,
    }));
    return session.id;
  },

  deleteSession: (id: string) => {
    set((state) => {
      const remaining = state.sessions.filter((s) => s.id !== id);
      const replyTargets = { ...state.replyTargets };
      delete replyTargets[id];
      let activeSessionId = state.activeSessionId;
      let sessions = remaining;
      if (activeSessionId === id) {
        // Follow the sidebar order: the next chat, or the previous one if the last was deleted.
        const ordered = sortBy(state.sessions, (session) => -(session.updatedAt || session.createdAt || 0));
        const index = ordered.findIndex((session) => session.id === id);
        const next = ordered[index + 1] ?? ordered[index - 1];
        if (next) {
          activeSessionId = next.id;
        } else {
          const session = createEmptySession();
          sessions = [...remaining, session];
          activeSessionId = session.id;
        }
      }
      return { sessions, replyTargets, activeSessionId };
    });
  },

  renameSession: (id: string, title: string) => {
    const next = trim(title);
    if (!next) return;
    set((state) => ({ sessions: mapSession(state.sessions, id, (s) => ({ ...s, title: next })) }));
  },

  setWorkingDirectory: (id: string, directory: string) => {
    set((state) => ({
      sessions: mapSession(state.sessions, id, (s) =>
        // After the first message in a Work chat, its folder is fixed.
        s.workMode && s.messages.length > 0 && s.workingDirectory ? s : { ...s, workingDirectory: trim(directory) || undefined },
      ),
    }));
  },

  setWorkMode: (id: string, on: boolean) => {
    set((state) => ({
      sessions: mapSession(state.sessions, id, (s) =>
        // A chat that is in Work mode and already has messages cannot go back to normal mode.
        !on && s.workMode && s.messages.length > 0 ? s : { ...s, workMode: on },
      ),
    }));
  },

  setAlwaysAllow: (id: string, on: boolean) => {
    set((state) => ({
      sessions: mapSession(state.sessions, id, (s) => ({ ...s, alwaysAllow: on, permissionLevel: on ? 'full' : 'ask' })),
    }));
  },

  setPermissionLevel: (id: string, level: PermissionLevel) => {
    set((state) => ({
      sessions: mapSession(state.sessions, id, (s) => ({ ...s, permissionLevel: level, alwaysAllow: level === 'full' })),
    }));
    // Apply immediately to a run in progress in this chat.
    const run = useChat.getState().activeRun;
    if (run && run.sessionId === id) void window.electronAPI?.chat.setPermission?.(run.requestId, level);
  },

  setActiveSession: (id: string) => {
    set({ activeSessionId: id });
  },

  addMessage: (sessionId: string, role: 'user' | 'assistant', content: string, reply?: MessageReply) => {
    const message: Message = { id: newId(), role, content, timestamp: Date.now() };
    if (reply) message.reply = reply;
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        title:
          role === 'user' && s.messages.length === 0 && s.title === 'New Chat'
            ? join(take(split(trim(content), ''), 40), '') || 'New Chat'
            : s.title,
        messages: [...s.messages, message],
        updatedAt: Date.now(),
      })),
    }));
    return message;
  },

  addErrorMessage: (sessionId: string, content: string) => {
    const stuck = content === '__autonomous_stuck__';
    const message: Message = { id: newId(), role: 'assistant', content, timestamp: Date.now(), isError: true, ...(stuck ? { stuck: true } : {}) };
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, messages: [...s.messages, message], updatedAt: Date.now() })),
    }));
  },

  startAssistantMessage: (sessionId: string, messageId: string) => {
    const message: Message = { id: messageId, role: 'assistant', content: '', timestamp: Date.now(), isStreaming: true };
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, messages: [...s.messages, message], updatedAt: Date.now() })),
    }));
  },

  patchMessage: (sessionId: string, messageId: string, patch: (message: Message) => Message) => {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) => (m.id === messageId ? patch(m) : m)),
      })),
    }));
  },

  removeMessage: (sessionId: string, messageId: string) => {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, messages: s.messages.filter((m) => m.id !== messageId) })),
    }));
  },

  setApplyingSteer: (on: boolean) => {
    set({ applyingSteer: on });
  },
  setRetryAttempt: (attempt: number) => {
    set({ retryAttempt: attempt });
  },

  setRun: (run: ActiveRun | null) => {
    set({ activeRun: run, isGenerating: run !== null, applyingSteer: false, retryAttempt: 0 });
  },

  enqueue: (sessionId: string, content: string, reply?: MessageReply) => {
    const item: QueuedMessage = { id: newId(), content };
    if (reply) item.reply = reply;
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, queue: [...(s.queue ?? []), item] })),
    }));
  },

  updateQueued: (sessionId: string, queuedId: string, content: string) => {
    const next = trim(content);
    if (!next) return;
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({
        ...s,
        queue: (s.queue ?? []).map((q) => (q.id === queuedId ? { ...q, content: next } : q)),
      })),
    }));
  },

  removeQueued: (sessionId: string, queuedId: string) => {
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, queue: (s.queue ?? []).filter((q) => q.id !== queuedId) })),
      editingQueuedId: state.editingQueuedId === queuedId ? null : state.editingQueuedId,
    }));
  },

  shiftQueue: (sessionId: string) => {
    const session = get().sessions.find((s) => s.id === sessionId);
    const first = session?.queue?.[0];
    if (!first) return undefined;
    set((state) => ({
      sessions: mapSession(state.sessions, sessionId, (s) => ({ ...s, queue: (s.queue ?? []).filter((q) => q.id !== first.id) })),
    }));
    return first;
  },

  setEditingQueued: (queuedId: string | null) => {
    set({ editingQueuedId: queuedId });
  },

  setReplyTarget: (sessionId: string, reply: MessageReply | null) => {
    set((state) => {
      const replyTargets = { ...state.replyTargets };
      if (reply) replyTargets[sessionId] = reply;
      else delete replyTargets[sessionId];
      return { replyTargets };
    });
  },
}));
