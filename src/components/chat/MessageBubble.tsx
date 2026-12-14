import { useEffect, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { isEmpty, trim } from 'lodash-es';
import { Bot, Brain, ChevronRight, Reply, RotateCw, TriangleAlert, User } from 'lucide-react';
import { makeQuote, useChat } from '@/store/chatStore';
import { retryAfterError, sendMessage } from '@/lib/runChat';
import ToolCallRow from '@/components/chat/ToolCallRow';
import { useTranslation } from 'react-i18next';
import type { Message } from '@/store/chatStore';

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

function ThinkingSection({ reasoning, reasoningMs, live }: { reasoning: string; reasoningMs?: number; live: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wasLive = useRef(live);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!live && wasLive.current) setOpen(false);
    wasLive.current = live;
  }, [live]);

  useEffect(() => {
    if (live && open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [reasoning, live, open]);

  const label = live ? t('chat.thinking') : reasoningMs !== undefined ? t('chat.thoughtFor', { time: formatSeconds(reasoningMs) }) : t('chat.thoughts');

  return (
    <div className="mb-2 rounded-xl border border-white/10 bg-black/20">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-start text-xs text-text-muted transition hover:text-text-primary"
      >
        <ChevronRight size={13} strokeWidth={1.8} aria-hidden className={`shrink-0 transition-transform ${open ? 'rotate-90' : 'rtl:rotate-180'}`} />
        <Brain size={13} strokeWidth={1.8} aria-hidden className={`shrink-0 text-accent-purple ${live ? 'animate-pulse' : ''}`} />
        <span>{label}</span>
      </button>
      {open ? (
        <div
          ref={bodyRef}
          dir="auto"
          className="bidi-plaintext max-h-64 overflow-y-auto whitespace-pre-wrap border-t border-white/10 px-3 py-2 text-xs leading-relaxed text-text-muted"
        >
          {reasoning}
        </div>
      ) : null}
    </div>
  );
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
    <blockquote dir="auto" {...props}>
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
  pre: ({ node: _node, children, ...props }) => (
    <pre dir="ltr" {...props}>
      {children}
    </pre>
  ),
  code: ({ node: _node, children, ...props }) => (
    <code dir="ltr" {...props}>
      {children}
    </code>
  ),
};

export default function MessageBubble({
  message,
  showAvatar,
  canApprove,
  sessionId,
}: {
  message: Message;
  showAvatar: boolean;
  canApprove: boolean;
  sessionId?: string;
}) {
  const { t, i18n } = useTranslation();
  const activeRun = useChat((state) => state.activeRun);
  const isUser = message.role === 'user';
  const time = new Date(message.timestamp).toLocaleTimeString(i18n.language === 'fa' ? 'fa-IR' : [], { hour: '2-digit', minute: '2-digit' });
  const reasoning = message.reasoning ?? '';
  const toolCalls = message.toolCalls ?? [];
  const hasContent = !isEmpty(trim(message.content));
  const empty = !hasContent && !reasoning && !toolCalls.length;

  if (message.isError && (message.stuck || message.content === '__autonomous_stuck__')) {
    return (
      <article className="flex items-start gap-2.5">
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
      <article className="flex items-start gap-2.5">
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

  const canReply = Boolean(sessionId) && !message.isStreaming && (hasContent || Boolean(message.reply));
  const onReply = () => {
    if (!sessionId) return;
    const quote = makeQuote(message.content || message.reply?.quote || '');
    if (!quote) return;
    useChat.getState().setReplyTarget(sessionId, { messageId: message.id, role: message.role, quote });
    document.querySelector<HTMLTextAreaElement>('[data-composer-input]')?.focus();
  };

  return (
    <article className={`group flex items-start gap-2.5 ${isUser ? 'flex-row-reverse' : 'flex-row'} ${showAvatar ? '' : '-mt-2'}`}>
      {showAvatar ? <Avatar role={isUser ? 'user' : 'assistant'} /> : <div className="w-8 shrink-0" aria-hidden />}
      <div
        className={`min-w-0 max-w-[80%] rounded-2xl px-4 py-3 ${isUser ? 'glass-bubble-user' : 'glass-bubble-assistant'} ${
          !isUser && toolCalls.length && !hasContent && !reasoning ? 'w-full' : ''
        }`}
      >
        {!isUser && reasoning ? (
          <ThinkingSection reasoning={reasoning} reasoningMs={message.reasoningMs} live={Boolean(message.reasoningLive)} />
        ) : null}
        {message.reply ? (
          <div
            className={`mb-2 rounded-lg border-s-2 px-2.5 py-1.5 text-xs leading-5 ${isUser ? 'border-white/50 bg-black/15' : 'border-accent-purple/60 bg-black/20'}`}
          >
            <p className={`text-[10px] font-medium ${isUser ? 'text-white/70' : 'text-text-muted'}`}>
              {t('reply.repliedTo', { who: message.reply.role === 'user' ? t('chat.you') : t('chat.assistant') })}
            </p>
            <p dir="auto" className={`bidi-plaintext line-clamp-3 whitespace-pre-wrap break-words ${isUser ? 'text-white/80' : 'text-text-muted'}`}>
              {message.reply.quote}
            </p>
          </div>
        ) : null}
        {isUser ? (
          <p dir="auto" className="bidi-plaintext whitespace-pre-wrap text-sm leading-relaxed">
            {message.content}
          </p>
        ) : hasContent ? (
          <div className={`markdown text-sm leading-relaxed ${message.isStreaming ? 'cursor-blink' : ''}`}>
            <ReactMarkdown components={markdownComponents}>{message.content}</ReactMarkdown>
          </div>
        ) : empty && message.isStreaming ? (
          <span className="typing-dots py-1" aria-label={t('chat.waiting')}>
            <span />
            <span />
            <span />
          </span>
        ) : null}
        {toolCalls.length ? (
          <div className={`flex flex-col gap-1.5 ${hasContent ? 'mt-2' : ''}`}>
            {toolCalls.map((call) => (
              <ToolCallRow key={call.id} call={call} canApprove={canApprove} />
            ))}
          </div>
        ) : null}
        <div className={`mt-2 flex items-center gap-2 text-[11px] text-text-muted ${isUser ? 'flex-row-reverse' : ''}`}>
        <p>
          {time}
          {!isUser && message.durationMs !== undefined && !message.isStreaming ? ` · ${formatSeconds(message.durationMs)}` : ''}
        </p>
        {canReply ? (
          <button
            type="button"
            onClick={onReply}
            aria-label={t('reply.reply')}
            title={t('reply.reply')}
            className="flex h-5 items-center gap-1 rounded-md px-1.5 opacity-0 transition hover:bg-white/10 hover:text-text-primary focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Reply size={12} strokeWidth={1.8} aria-hidden className="rtl:-scale-x-100" />
            <span>{t('reply.reply')}</span>
          </button>
        ) : null}
        </div>
      </div>
    </article>
  );
}
