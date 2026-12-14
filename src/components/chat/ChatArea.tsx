import { useEffect, useRef } from 'react';
import { isEmpty, isNil, trim } from 'lodash-es';
import { Cpu } from 'lucide-react';
import logo from '@/assets/logo.png';
import ChatInput from '@/components/input/ChatInput';
import MessageBubble, { Avatar } from '@/components/chat/MessageBubble';
import { useTranslation } from 'react-i18next';
import { useChat } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';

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
  const last = session?.messages[session.messages.length - 1];
  const lastLength = (last?.content.length ?? 0) + (last?.reasoning?.length ?? 0) + (last?.toolCalls?.length ?? 0);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [session?.id, session?.messages.length, lastLength, runningHere]);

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
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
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
            {session.messages.map((message, index) => {
              const prev = session.messages[index - 1];
              const grouped = message.role === 'assistant' && prev?.role === 'assistant' && !prev.isError && !message.isError;
              return <MessageBubble key={message.id} message={message} showAvatar={!grouped} canApprove={runningHere} sessionId={session.id} />;
            })}
            {waitingForFirstToken ? <LoadingReply /> : null}
            <div ref={bottomRef} />
          </div>
        )}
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
