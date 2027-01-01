import type { Message } from '@/store/chatStore';

export function isComputerCall(name: string): boolean {
  return name === 'computer' || name === 'window' || name === 'read_ui' || name.startsWith('computer_');
}

export interface ChatRow {
  message: Message;
  showAvatar: boolean;
  key: string;
  active: boolean;
}

/** One row per assistant reply. Every model step between two user messages is merged, live and persisted. */
export function buildChatRows(messages: Message[], running = false): ChatRow[] {
  const rows: ChatRow[] = [];
  let index = 0;
  while (index < messages.length) {
    const first = messages[index];
    if (first.role !== 'assistant' || first.isError) {
      rows.push({ message: first, showAvatar: true, key: first.id, active: false });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < messages.length && messages[end].role === 'assistant' && !messages[end].isError) end += 1;
    const group = messages.slice(index, end);
    const active = running && end === messages.length;
    const merged = mergeRun(group);
    if (merged) {
      const key = 'assistant-after-' + (index > 0 ? messages[index - 1].id : 'start');
      rows.push({ message: merged, showAvatar: true, key, active });
    }
    index = end;
  }
  const last = messages[messages.length - 1];
  if (running && (!last || last.role === 'user')) {
    const placeholder: Message = {
      id: 'pending-after-' + (last?.id ?? 'start'),
      role: 'assistant',
      content: '',
      timestamp: last?.timestamp ?? Date.now(),
      isStreaming: true,
    };
    rows.push({ message: placeholder, showAvatar: true, key: 'assistant-after-' + (last?.id ?? 'start'), active: true });
  }
  return rows;
}

function mergeRun(group: Message[]): Message | null {
  const last = group[group.length - 1];
  const single = group.length === 1;
  const toolCalls = group.flatMap((message) => message.toolCalls ?? []);

  const reasoning = group.map((message) => (message.reasoning ?? '').trim()).filter(Boolean).join('\n\n');

  let reasoningMs: number | undefined;
  for (const message of group) {
    if (message.reasoningMs !== undefined) {
      // Interrupted reasoning keeps no recorded thinking time; count that step's duration instead.
      reasoningMs = (reasoningMs ?? 0) + message.reasoningMs;
    }
  }

  const content = single
    ? last.content
    : group
        .map((message) => message.content.trim())
        .filter(Boolean)
        .join('\n\n');

  const isStreaming = group.some((message) => message.isStreaming);
  const durationMs = group.reduce<number | undefined>(
    (sum, message) => (message.durationMs === undefined ? sum : (sum ?? 0) + message.durationMs),
    undefined,
  );
  const visible = Boolean(content || reasoning || toolCalls.length || isStreaming);
  if (!visible) return null;
  return {
    ...last,
    id: group[0].id,
    timestamp: group[0].timestamp,
    content,
    reasoning: reasoning || undefined,
    reasoningMs,
    reasoningLive: group.some((message) => message.reasoningLive),
    toolCalls,
    isStreaming,
    durationMs: isStreaming ? undefined : durationMs,
    reply: group.find((message) => message.reply)?.reply,
    inToolPhase: (last.toolCalls ?? []).length > 0,
    currentThought: (last.reasoning ?? '').trim(),
    writingContent: Boolean(last.content.trim()),
    contentParts: group.filter((message) => message.content.trim()).map((message) => ({ id: message.id, text: message.content.trim() })),
  };
}
