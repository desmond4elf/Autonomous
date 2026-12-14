import { useLayoutEffect, useRef, useState, type KeyboardEvent, type WheelEvent } from 'react';
import { isEmpty, isNil, trim } from 'lodash-es';
import { ArrowDown, Cpu } from 'lucide-react';
import logo from '@/assets/logo.png';
import ChatInput from '@/components/input/ChatInput';
import MessageBubble, { Avatar } from '@/components/chat/MessageBubble';
import { useTranslation } from 'react-i18next';
import { useChat } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';
import { buildChatRows } from '@/lib/chatDisplay';

const NEAR_BOTTOM = 64;

export default function ChatArea() {
  const { t } = useTranslation();
  const sessions = useChat((state) => state.sessions);
  const activeSessionId = useChat((state) => state.activeSessionId);
  const activeRun = useChat((state) => state.activeRun);
  const loadError = useChat((state) => state.loadError);
  const session = sessions.find((item) => item.id === activeSessionId) ?? null;
  const model = useSettings((state) => state.model);
  const modelName = trim(model);
  const runningHere = activeRun !== null && activeRun.sessionId === session?.id;
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Auto-scroll follows new content only while the user stays near the bottom.
  const stickRef = useRef(true);
  const lastTopRef = useRef(0);
  const [showJump, setShowJump] = useState(false);
  const last = session?.messages[session.messages.length - 1];
  const lastLength = (last?.content.length ?? 0) + (last?.reasoning?.length ?? 0) + (last?.toolCalls?.length ?? 0);
  const messageCount = session?.messages.length ?? 0;
  const lastRole = last?.role;

  const setStick = (stick: boolean) => {
    stickRef.current = stick;
    setShowJump(!stick);
  };
  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastTopRef.current = el.scrollTop;
  };

  // Switching chats starts at the latest message.
  useLayoutEffect(() => {
    setStick(true);
    scrollToBottom();
  }, [session?.id]);

  const prevCountRef = useRef(messageCount);
  useLayoutEffect(() => {
    const grew = messageCount > prevCountRef.current;
    prevCountRef.current = messageCount;
    // Sending a message jumps back to the bottom.
    if (grew && lastRole === 'user') setStick(true);
    if (stickRef.current) scrollToBottom();
    else setShowJump(true);
  }, [messageCount, lastRole]);

  // Streaming growth: keep pinned only while stuck to the bottom.
  useLayoutEffect(() => {
    if (stickRef.current) scrollToBottom();
  }, [lastLength, runningHere]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const movedUp = top < lastTopRef.current - 1;
    lastTopRef.current = top;
    const distance = el.scrollHeight - top - el.clientHeight;
    if (distance <= NEAR_BOTTOM) {
      if (!stickRef.current) setStick(true);
    } else if (movedUp && stickRef.current) {
      // Content growth never moves scrollTop up, so an upward move is the user scrolling.
      setStick(false);
    }
  };

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (event.deltaY < 0 && stickRef.current && el && el.scrollHeight > el.clientHeight) setStick(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) && stickRef.current) setStick(false);
  };

  const jumpToLatest = () => {
    setStick(true);
    scrollToBottom();
  };

  const showComputerSteps = useSettings((state) => state.showComputerSteps === true);
  const rows = session ? buildChatRows(session.messages, showComputerSteps) : [];
  const waitingForFirstToken = runningHere && last?.role === 'user';

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-6 py-2 text-xs text-text-muted">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {session ? (
            <span dir="auto" className="truncate text-sm font-medium text-text-primary">
              {session.title === 'New Chat' ? t('chat.newChat') : session.title}
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex max-w-[160px] shrink-0 items-center gap-1.5" title={modelName || t('chat.noModelSelected')}>
            <Cpu size={13} strokeWidth={1.8} aria-hidden className="shrink-0" />
            <span className="truncate">{isEmpty(modelName) ? t('chat.noModel') : modelName}</span>
          </span>
        </div>
      </div>
      {loadError ? (
        <p className="border-b border-amber-300/20 bg-amber-300/10 px-6 py-1.5 text-xs text-amber-100" role="alert">
          {loadError}
        </p>
      ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onWheel={onWheel}
        onKeyDown={onKeyDown}
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-6 outline-none"
      >
        {isNil(session) ? (
          <EmptyState title={t('chat.startTitle')} body={t('chat.startBody')} />
        ) : isEmpty(session.messages) && !runningHere ? (
          <EmptyState
            title={session.title === 'New Chat' ? t('chat.newChat') : session.title}
            body={
              session.workMode
                ? t('chat.emptyWorkBody')
                : t('chat.emptyBody')
            }
          />
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
            {rows.map(({ message, showAvatar }) => (
              <MessageBubble key={message.id} message={message} showAvatar={showAvatar} canApprove={runningHere} sessionId={session.id} />
            ))}
            {waitingForFirstToken ? <LoadingReply /> : null}
            <div ref={bottomRef} />
          </div>
        )}
      </div>
      {showJump ? (
        <button
          type="button"
          onClick={jumpToLatest}
          aria-label={t('chat.jumpToLatest')}
          title={t('chat.jumpToLatest')}
          className="absolute bottom-3 left-1/2 z-10 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-white/15 bg-[#1a1622]/95 text-text-primary shadow-lg transition hover:bg-[#241e30]"
        >
          <ArrowDown size={16} strokeWidth={2} aria-hidden />
        </button>
      ) : null}
      </div>
      <ChatInput />
    </section>
  );
}

function LoadingReply() {
  const { t } = useTranslation();
  return (
    <article className="flex items-start justify-start gap-2.5" aria-live="polite">
      <Avatar role="assistant" />
      <div className="glass-bubble-assistant flex items-center gap-3 rounded-2xl px-4 py-3">
        <span className="typing-dots" aria-hidden>
          <span />
          <span />
          <span />
        </span>
        <p className="text-sm font-medium text-text-muted">{t('chat.waiting')}</p>
      </div>
    </article>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center text-center">
      <img src={logo} alt="" className="mb-4 h-20 w-20 bg-transparent object-contain" />
      <h2 dir="auto" className="text-lg font-semibold text-text-primary">
        {title}
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-text-muted">{body}</p>
    </div>
  );
}
