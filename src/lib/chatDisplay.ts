import type { Message } from '@/store/chatStore';

export function isComputerCall(name: string): boolean {
  return name.startsWith('computer_');
}

function hasComputerCall(message: Message): boolean {
  return (message.toolCalls ?? []).some((call) => isComputerCall(call.name));
}

/** A call that waits for the user must stay visible even when steps are hidden. */
function needsUser(call: { status: string }): boolean {
  return call.status === 'pending_approval';
}

/**
 * Chat rows to render. Consecutive assistant steps of one computer-use run become a single
 * bubble: one collapsed Thought row, the file-tool rows, and only the final text when
 * computer-use steps are hidden. Other messages pass through unchanged.
 */
export function buildChatRows(messages: Message[], showSteps: boolean): { message: Message; showAvatar: boolean }[] {
  const rows: { message: Message; showAvatar: boolean }[] = [];
  let index = 0;
  while (index < messages.length) {
    const first = messages[index];
    if (first.role !== 'assistant' || first.isError) {
      rows.push({ message: first, showAvatar: true });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < messages.length && messages[end].role === 'assistant' && !messages[end].isError) end += 1;
    const group = messages.slice(index, end);
    if (!group.some(hasComputerCall)) {
      group.forEach((message, offset) => rows.push({ message, showAvatar: offset === 0 }));
      index = end;
      continue;
    }
    const merged = mergeRun(group, showSteps);
    if (merged) rows.push({ message: merged, showAvatar: true });
    index = end;
  }
  return rows;
}

function mergeRun(group: Message[], showSteps: boolean): Message | null {
  const last = group[group.length - 1];
  const reasoning = group
    .map((message) => (message.reasoning ?? '').trim())
    .filter(Boolean)
    .join('\n\n');
  const reasoningMs = group.reduce<number | undefined>(
    (sum, message) => (message.reasoningMs === undefined ? sum : (sum ?? 0) + message.reasoningMs),
    undefined,
  );
  const reasoningLive = group.some((message) => message.reasoningLive);
  const toolCalls = group.flatMap((message) => message.toolCalls ?? []).filter((call) => showSteps || !isComputerCall(call.name) || needsUser(call));

  let content = '';
  if (showSteps) {
    content = group
      .map((message) => message.content.trim())
      .filter(Boolean)
      .join('\n\n');
  } else {
    // Hide text written between tool calls; keep only text after the last step that used a tool.
    let lastToolStep = -1;
    group.forEach((message, i) => {
      if ((message.toolCalls ?? []).length) lastToolStep = i;
    });
    content = group
      .slice(lastToolStep + 1)
      .map((message) => message.content.trim())
      .filter(Boolean)
      .join('\n\n');
  }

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
    content,
    reasoning: reasoning || undefined,
    reasoningMs,
    reasoningLive,
    toolCalls,
    isStreaming,
    durationMs: isStreaming ? undefined : durationMs,
    reply: group.find((message) => message.reply)?.reply,
  };
}
