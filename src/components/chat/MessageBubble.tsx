import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { isEmpty, trim } from 'lodash-es';
import { Bot, Check, ChevronRight, Copy, Reply, RotateCw, TriangleAlert, User } from 'lucide-react';
import { makeQuote, useChat } from '@/store/chatStore';
import { retryAfterError, sendMessage } from '@/lib/runChat';
import ToolCallRow from '@/components/chat/ToolCallRow';
import { useTranslation } from 'react-i18next';
import type { Message, MessageReply, ToolCallRecord } from '@/store/chatStore';

export function Avatar({ role }: { role: 'user' | 'assistant' }) {
  const { t } = useTranslation();
  const isUser = role === 'user';
  return (
    <div
      aria-label={isUser ? t('chat.you') : t('chat.assistant')}
      title={isUser ? t('chat.you') : t('chat.assistant')}
      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border shadow-md ${
        isUser
          ? 'border-accent-blue/40 bg-gradient-to-br from-accent-blue/60 to-accent-purple/40 text-white'
          : 'border-white/10 bg-gradient-to-br from-accent-purple/50 to-white/5 text-white'
      }`}
    >
      {isUser ? <User size={16} strokeWidth={1.8} aria-hidden /> : <Bot size={16} strokeWidth={1.8} aria-hidden />}
    </div>
  );
}

export function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 1) return '<1s';
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

/** Wait briefly before changing a live status and keep each status visible long enough to avoid flicker. */
function useStableText(value: string, live: boolean): string {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const shownAt = useRef(Date.now());

  useEffect(() => {
    const apply = () => {
      shownRef.current = value;
      shownAt.current = Date.now();
      setShown(value);
    };
    if (!live) {
      if (shownRef.current !== value) apply();
      return;
    }
    if (value === shownRef.current) return;
    // Restart the short debounce whenever the phase changes again; ignore states that last only a moment.
    const delay = Math.max(300, 1200 - (Date.now() - shownAt.current));
    const timer = window.setTimeout(apply, delay);
    return () => window.clearTimeout(timer);
  }, [value, live]);

  return live ? shown : value;
}

function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return seconds + 's';
  return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}

function ThinkingSection({ message, live }: { message: Message; live: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const retry = useChat((state) => state.retryAttempt);
  const applyingSteer = useChat((state) => state.applyingSteer);
  const activeRun = useChat((state) => state.activeRun);
  const startedAt = useRef(Math.min(Date.now(), (live ? activeRun?.startedAt : undefined) ?? message.timestamp));
  const [now, setNow] = useState(() => Date.now());
  const detailsId = useId();

  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [live]);

  const reasoning = message.reasoning ?? '';
  const calls = message.toolCalls ?? [];
  const liveElapsed = Math.max(0, now - startedAt.current);
  let text: string;
  if (live) {
    if (retry > 0) text = t('chat.retrying', { n: retry });
    else if (applyingSteer) text = t('chat.applyingSteer');
    else if (calls.some((call) => call.status === 'pending_approval')) text = t('chat.waitingApproval');
    else if (calls.some((call) => call.status === 'running')) text = t('chat.working');
    else if (message.inToolPhase) text = t('chat.working');
    else if (message.writingContent ?? Boolean(message.content.trim())) text = t('chat.writing');
    else if (calls.length && !message.currentThought) text = t('chat.working');
    else text = t('chat.thinking');
  } else {
    const time = message.durationMs ?? message.reasoningMs;
    if (time !== undefined) {
      const seconds = Math.max(1, Math.round(time / 1000));
      text = t(reasoning ? 'chat.thoughtFor' : 'chat.completedIn', { time: elapsedText(seconds * 1000) });
    } else text = t(reasoning ? 'chat.thoughts' : 'chat.completed');
  }

  const label = useStableText(text, live);
  const expandable = Boolean(reasoning);
  return (
    <div className={'chat-thinking w-full min-w-0 text-xs leading-5 text-text-muted' + (live || message.content.trim() || message.reply ? ' mb-2' : '')}>
      <button
        type="button"
        onClick={() => { if (expandable) setOpen((current) => !current); }}
        aria-expanded={expandable ? open : undefined}
        aria-controls={expandable ? detailsId : undefined}
        aria-disabled={!expandable}
        className={'chat-thinking-toggle inline-flex h-5 max-w-full min-w-0 items-center gap-1.5 p-0 text-start ' + (expandable ? 'is-expandable cursor-pointer' : 'cursor-default')}
      >
        <span className={'min-w-0 truncate tabular-nums ' + (live ? 'chat-thinking-live' : 'chat-thinking-done')}>
          <span dir="auto">{label}</span>
          {live ? <span dir="ltr">{' ' + elapsedText(liveElapsed)}</span> : null}
        </span>
        <ChevronRight
          size={13}
          strokeWidth={1.8}
          aria-hidden
          className={'chat-thinking-chevron shrink-0 rtl:-scale-x-100 ' + (open && expandable ? 'is-open ' : '') + (expandable ? '' : 'invisible')}
        />
      </button>
      <div id={detailsId} className={'chat-thinking-details' + (open && expandable ? ' is-open' : '')} aria-hidden={!open || !expandable} inert={!open || !expandable}>
        <div className="min-h-0 overflow-hidden">
          <div dir="auto" className="chat-thinking-body bidi-plaintext max-h-64 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-text-muted">
            {reasoning}
          </div>
        </div>
      </div>
    </div>
  );
}

function nodeText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (typeof node === 'object' && 'props' in node) return nodeText((node as { props: { children?: React.ReactNode } }).props.children);
  return '';
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ getText, inline = false }: { getText: () => string; inline?: boolean }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const label = state === 'copied' ? t('copy.copied') : state === 'failed' ? t('copy.failed') : t('copy.copy');
  return (
    <button
      type="button"
      className={inline ? "copy-inline-btn" : "copy-section-btn"}
      aria-label={label}
      title={label}
      onClick={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const ok = await writeClipboard(getText());
        setState(ok ? 'copied' : 'failed');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 1400);
      }}
    >
      {state === 'copied' ? <Check size={12} strokeWidth={2} aria-hidden /> : <Copy size={12} strokeWidth={1.8} aria-hidden />}
      {state !== 'idle' ? <span className="copy-section-label">{label}</span> : null}
    </button>
  );
}

function tableTsv(table: HTMLTableElement | null): string {
  if (!table) return '';
  return Array.from(table.rows)
    .map((row) =>
      Array.from(row.cells)
        .map((cell) => (cell.innerText ?? cell.textContent ?? '').replace(/\s+/g, ' ').trim())
        .join('\t'),
    )
    .join('\n');
}

// Markdown blocks get per-block automatic direction so Persian/Arabic render RTL
// while English stays LTR. Code is always LTR.
const markdownComponents: Components = {
  p: ({ node: _node, children, ...props }) => (
    <p dir="auto" {...props}>
      {children}
    </p>
  ),
  li: ({ node: _node, children, ...props }) => (
    <li dir="auto" {...props}>
      {children}
    </li>
  ),
  h1: ({ node: _node, children, ...props }) => (
    <h1 dir="auto" {...props}>
      {children}
    </h1>
  ),
  h2: ({ node: _node, children, ...props }) => (
    <h2 dir="auto" {...props}>
      {children}
    </h2>
  ),
  h3: ({ node: _node, children, ...props }) => (
    <h3 dir="auto" {...props}>
      {children}
    </h3>
  ),
  h4: ({ node: _node, children, ...props }) => (
    <h4 dir="auto" {...props}>
      {children}
    </h4>
  ),
  h5: ({ node: _node, children, ...props }) => (
    <h5 dir="auto" {...props}>
      {children}
    </h5>
  ),
  h6: ({ node: _node, children, ...props }) => (
    <h6 dir="auto" {...props}>
      {children}
    </h6>
  ),
  blockquote: ({ node: _node, children, ...props }) => (
    <blockquote dir="auto" {...props} className={`${props.className ?? ''} copy-section`}>
      <CopyButton getText={() => nodeText(children).trim()} />
      {children}
    </blockquote>
  ),
  td: ({ node: _node, children, ...props }) => (
    <td dir="auto" {...props}>
      {children}
    </td>
  ),
  th: ({ node: _node, children, ...props }) => (
    <th dir="auto" {...props}>
      {children}
    </th>
  ),
  table: ({ node: _node, children, ...props }) => {
    const ref = useRef<HTMLTableElement>(null);
    return (
      <div className="markdown-table copy-section">
        <CopyButton getText={() => tableTsv(ref.current)} />
        <table ref={ref} {...props}>
          {children}
        </table>
      </div>
    );
  },
  pre: ({ node: _node, children, ...props }) => (
    <div className="copy-section copy-section-code">
      <CopyButton getText={() => nodeText(children).replace(/\n$/, '')} />
      <pre dir="ltr" {...props}>
        {children}
      </pre>
    </div>
  ),
  code: ({ node: _node, children, ...props }) => (
    <code dir="ltr" {...props}>
      {children}
    </code>
  ),
};


function MessageCopy({ text }: { text: string }) {
  return <CopyButton getText={() => text} inline />;
}

function QuotedReply({ reply, isUser, sessionId }: { reply: MessageReply; isUser: boolean; sessionId?: string }) {
  const { t } = useTranslation();
  const available = useChat((state) => {
    const session = state.sessions.find((item) => item.id === (sessionId ?? state.activeSessionId));
    return Boolean(reply.messageId && session?.messages.some((item) => item.id === reply.messageId));
  });
  const jump = () => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>('[data-message-ids]'));
    const target = elements.find((el) => (el.dataset.messageIds ?? '').split(' ').includes(reply.messageId));
    if (!target) return;
    target.dispatchEvent(new Event('chat:jump-to-quoted-message', { bubbles: true }));
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
    target.classList.remove('reply-target');
    void target.offsetWidth;
    target.classList.add('reply-target');
    window.setTimeout(() => target.classList.remove('reply-target'), 1800);
  };
  return (
    <button
      type="button"
      onClick={jump}
      disabled={!available}
      title={t(available ? 'reply.goToOriginal' : 'reply.originalMissing')}
      className={
        'mb-2 block w-full rounded-lg border-s-2 px-2.5 py-1.5 text-start text-xs leading-5 transition enabled:cursor-pointer enabled:hover:bg-white/10 ' +
        (isUser ? 'border-white/50 bg-black/15' : 'border-accent-purple/60 bg-black/20')
      }
    >
      <span className={'block text-[10px] font-medium ' + (isUser ? 'text-white/70' : 'text-text-muted')}>
        {t('reply.repliedTo', { who: reply.role === 'user' ? t('chat.you') : t('chat.assistant') })}
      </span>
      <span dir="auto" className={'bidi-plaintext line-clamp-3 whitespace-pre-wrap break-words ' + (isUser ? 'text-white/80' : 'text-text-muted')}>
        {reply.quote}
      </span>
    </button>
  );
}

export default function MessageBubble({
  message,
  showAvatar,
  canApprove,
  sessionId,
  active = false,
}: {
  message: Message;
  showAvatar: boolean;
  canApprove: boolean;
  sessionId?: string;
  active?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const activeRun = useChat((state) => state.activeRun);
  const isUser = message.role === 'user';
  const time = new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const reasoning = message.reasoning ?? '';
  const toolCalls = message.toolCalls ?? [];
  const approvals = isUser ? toolCalls : toolCalls.filter((call) => call.status === 'pending_approval');
  const hasContent = !isEmpty(trim(message.content));

  const groupedIds = useChat((state) => {
    if (!sessionId || message.role !== 'assistant') return message.id;
    const session = state.sessions.find((item) => item.id === sessionId);
    if (!session) return message.id;
    const index = session.messages.findIndex((item) => item.id === message.id);
    if (index < 0) return message.id;
    let end = index + 1;
    while (end < session.messages.length && session.messages[end].role === 'assistant' && !session.messages[end].isError) end += 1;
    const group = session.messages.slice(index, end);
    return group.map((item) => item.id).join(' ');
  });

  if (message.isError && (message.stuck || message.content === '__autonomous_stuck__')) {
    return (
      <article data-message-ids={groupedIds} className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-300/30 bg-amber-400/15 text-amber-200">
          <TriangleAlert size={15} strokeWidth={1.8} aria-hidden />
        </div>
        <div className="flex max-w-[80%] flex-col items-start gap-2 rounded-2xl border border-amber-300/25 bg-amber-400/10 px-4 py-2.5">
          <p dir="auto" className="bidi-plaintext whitespace-pre-wrap text-sm leading-relaxed text-amber-50">
            {t('chat.stuckMessage')}
          </p>
          {sessionId ? (
            <button
              type="button"
              disabled={Boolean(activeRun)}
              onClick={() => void sendMessage(sessionId, t('chat.continueButton'))}
              className="rounded-lg bg-gradient-to-r from-accent-purple to-accent-blue px-3 py-1 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
            >
              {t('chat.continueButton')}
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  if (message.isError) {
    return (
      <article data-message-ids={groupedIds} className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-300/30 bg-amber-400/15 text-amber-200">
          <TriangleAlert size={15} strokeWidth={1.8} aria-hidden />
        </div>
        <div className="relative max-w-[80%] rounded-2xl border border-amber-300/25 bg-amber-400/10 py-2.5 ps-4 pe-10">
          {sessionId ? (
            <button
              type="button"
              disabled={Boolean(activeRun)}
              onClick={() => void retryAfterError(sessionId, message.id)}
              aria-label={t('chat.retry')}
              title={t('chat.retry')}
              className="absolute end-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md text-amber-100/80 transition hover:bg-white/10 hover:text-amber-50 disabled:opacity-40"
            >
              <RotateCw size={13} strokeWidth={2} aria-hidden />
            </button>
          ) : null}
          <p dir="auto" className="bidi-plaintext whitespace-pre-wrap text-sm leading-relaxed text-amber-50">
            {message.content}
          </p>
        </div>
      </article>
    );
  }

  const fallbackQuote = message.reply?.quote || reasoning || toolCalls.map((call) => call.name).join(', ');
  const live = !isUser && (active || Boolean(message.isStreaming));
  const canReply = Boolean(sessionId) && !live && !message.isStreaming && (hasContent || Boolean(makeQuote(fallbackQuote)));
  const onReply = () => {
    if (!sessionId) return;
    const quote = makeQuote(message.content.trim() ? message.content : fallbackQuote);
    if (!quote) return;
    useChat.getState().setReplyTarget(sessionId, { messageId: message.id, role: message.role, quote });
    document.querySelector<HTMLTextAreaElement>('[data-composer-input]')?.focus();
  };

  const footer = (
    <div className={'mt-2 flex h-5 items-center gap-2 text-[11px] text-text-muted ' + (isUser ? 'flex-row-reverse' : '')}>
      <p>{time}</p>
      {hasContent && !live && !message.isStreaming ? <MessageCopy text={message.content} /> : null}
      {canReply ? (
        <button
          type="button"
          onClick={onReply}
          aria-label={t('reply.reply')}
          title={t('reply.reply')}
          className="flex h-5 w-5 items-center justify-center rounded-md opacity-0 transition hover:bg-white/10 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Reply size={12} strokeWidth={1.8} aria-hidden className="rtl:-scale-x-100" />
        </button>
      ) : null}
    </div>
  );

  if (isUser) {
    return (
      <article data-message-ids={groupedIds} className={'chat-message group flex w-full min-w-0 items-start gap-2.5 flex-row-reverse ' + (showAvatar ? '' : '-mt-2')}>
        {showAvatar ? <Avatar role="user" /> : <div className="w-8 shrink-0" aria-hidden />}
        <div className="chat-bubble min-w-0 max-w-[80%] rounded-2xl px-4 py-3 glass-bubble-user">
          {message.reply ? <QuotedReply reply={message.reply} isUser sessionId={sessionId} /> : null}
          <p dir="auto" className="bidi-plaintext whitespace-pre-wrap text-sm leading-relaxed">{message.content}</p>
          {approvals.length ? (
            <div className={'flex flex-col gap-1.5 ' + (hasContent ? 'mt-2' : '')}>
              {approvals.map((call) => <ToolCallRow key={call.id} call={call} canApprove={canApprove} />)}
            </div>
          ) : null}
          {footer}
        </div>
      </article>
    );
  }

  const showBubble = hasContent || Boolean(message.reply);
  return (
    <article data-message-ids={groupedIds} className={'chat-message group flex w-full min-w-0 items-start gap-2.5 flex-row ' + (showAvatar ? '' : '-mt-2')}>
      {showAvatar ? <Avatar role="assistant" /> : <div className="w-8 shrink-0" aria-hidden />}
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <ThinkingSection message={message} live={live} />
        {showBubble ? (
          <div className="chat-bubble chat-answer min-w-0 max-w-[80%] rounded-2xl px-4 py-3 glass-bubble-assistant">
            {message.reply ? <QuotedReply reply={message.reply} isUser={false} sessionId={sessionId} /> : null}
            {hasContent ? (
              <div className="markdown text-sm leading-relaxed">
                {message.contentParts?.length ? message.contentParts.map((part, index) => (
                  <div key={part.id} className={index ? 'mt-2' : undefined}>
                    <ReactMarkdown components={markdownComponents}>{part.text}</ReactMarkdown>
                  </div>
                )) : <ReactMarkdown components={markdownComponents}>{message.content}</ReactMarkdown>}
              </div>
            ) : null}
            {footer}
          </div>
        ) : null}
        {approvals.length ? (
          <div className={'flex w-full max-w-[80%] flex-col gap-1.5 ' + (showBubble ? 'mt-2' : '')}>
            {approvals.map((call) => (
              <ToolCallRow key={call.id} call={call} canApprove={canApprove} />
            ))}
          </div>
        ) : null}
      </div>
    </article>
  );
}
