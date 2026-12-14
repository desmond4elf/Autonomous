import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { trim } from 'lodash-es';
import { ArrowUp, CornerDownRight, Cpu, Square, X } from 'lucide-react';
import QueuedMessages from '@/components/input/QueuedMessages';
import ComposerToolbar from '@/components/input/ComposerToolbar';
import ContextMeter from '@/components/chat/ContextMeter';
import { chooseFolder, sendMessage, stopActiveRun } from '@/lib/runChat';
import { useTranslation } from 'react-i18next';
import { useChat } from '@/store/chatStore';
import { useSettings } from '@/store/settingsStore';

const MAX_TEXTAREA_PX = 8 * 22 + 12; // about 8 lines, then scroll

export default function ChatInput() {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeSessionId = useChat((state) => state.activeSessionId);
  const isGenerating = useChat((state) => state.isGenerating);
  const createSession = useChat((state) => state.createSession);
  const sessions = useChat((state) => state.sessions);
  const showChat = useSettings((state) => state.showChat);
  const showSettings = useSettings((state) => state.showSettings);
  const model = useSettings((state) => state.model);
  const canSend = trim(draft).length > 0;
  const replyTarget = useChat((state) => (activeSessionId ? state.replyTargets[activeSessionId] : undefined));
  const session = sessions.find((item) => item.id === activeSessionId) ?? null;

  // Auto-grow: 1 line up to ~8 lines, then scroll.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, MAX_TEXTAREA_PX) + 'px';
    el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_PX ? 'auto' : 'hidden';
  }, [draft]);

  const send = async () => {
    const content = trim(draft);
    if (!content) return;
    setNotice('');

    let sessionId = activeSessionId;
    if (!sessionId) sessionId = createSession();
    showChat();

    const current = useChat.getState().sessions.find((s) => s.id === sessionId);
    if (current?.workMode && !current.workingDirectory) {
      try {
        const picked = await chooseFolder(sessionId);
        if (!picked) {
          setNotice(t('input.needsFolder'));
          return;
        }
      } catch (error) {
        setNotice(error instanceof Error ? error.message : t('input.pickerFailed'));
        return;
      }
    }

    setDraft('');
    const reply = useChat.getState().replyTargets[sessionId];
    if (reply) useChat.getState().setReplyTarget(sessionId, null);
    // While a run is in progress this queues the message instead of interrupting.
    await sendMessage(sessionId, content, reply);
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape' && replyTarget && activeSessionId) {
      useChat.getState().setReplyTarget(activeSessionId, null);
      return;
    }
    onKeyDown(event);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const modelName = trim(model);

  return (
    <div className="px-6 pb-5 pt-2">
      {session ? <QueuedMessages sessionId={session.id} /> : null}
      {notice ? (
        <p className="mx-auto mb-2 max-w-3xl text-xs text-amber-200" role="alert">
          {notice}
        </p>
      ) : null}
      <div className="composer-card mx-auto flex max-w-3xl flex-col rounded-3xl px-3 pb-2 pt-2.5">
        {replyTarget ? (
          <div className="mx-1 mb-1.5 flex items-start gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2.5 py-1.5">
            <CornerDownRight size={13} strokeWidth={1.8} aria-hidden className="mt-0.5 shrink-0 text-accent-purple rtl:-scale-x-100" />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-medium text-text-muted">
                {t('reply.replyingTo', { who: replyTarget.role === 'user' ? t('chat.you') : t('chat.assistant') })}
              </p>
              <p dir="auto" className="bidi-plaintext line-clamp-2 whitespace-pre-wrap break-words text-xs leading-5 text-text-primary/80">
                {replyTarget.quote}
              </p>
            </div>
            <button
              type="button"
              onClick={() => activeSessionId && useChat.getState().setReplyTarget(activeSessionId, null)}
              aria-label={t('reply.cancel')}
              title={t('reply.cancel')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary"
            >
              <X size={13} strokeWidth={2} aria-hidden />
            </button>
          </div>
        ) : null}
        <textarea
          data-composer-input
          ref={textareaRef}
          dir="auto"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onComposerKeyDown}
          rows={1}
          placeholder={isGenerating ? t('input.placeholderBusy') : t('input.placeholder')}
          className="bidi-plaintext block w-full resize-none bg-transparent px-2 py-1.5 text-sm leading-[22px] text-text-primary outline-none placeholder:text-text-muted"
        />
        <div className="mt-1 flex min-w-0 items-center gap-2">
          <ComposerToolbar />
          <div className="ms-auto flex shrink-0 items-center gap-2">
            {session ? <ContextMeter session={session} /> : null}
            <button
              type="button"
              onClick={showSettings}
              title={modelName || t('chat.noModelSelected')}
              className="flex h-7 max-w-[150px] items-center gap-1.5 rounded-full px-2 text-[11px] text-text-muted transition hover:bg-white/[0.06] hover:text-text-primary"
            >
              <Cpu size={13} strokeWidth={1.8} aria-hidden className="shrink-0" />
              <span className="truncate" dir="ltr">
                {modelName || t('chat.noModel')}
              </span>
            </button>
            {isGenerating ? (
              <button
                type="button"
                onClick={stopActiveRun}
                aria-label={t('input.stop')}
                title={t('input.stop')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-text-primary text-[#0b0b12] shadow-md transition hover:opacity-90"
              >
                <Square size={12} strokeWidth={2} fill="currentColor" aria-hidden />
              </button>
            ) : null}
            {!isGenerating || canSend ? (
              <button
                type="button"
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={isGenerating ? t('queue.add') : t('input.send')}
                title={isGenerating ? t('queue.addHint') : t('input.sendHint')}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-accent-purple to-accent-blue text-white shadow-md shadow-accent-purple/25 transition enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:bg-none disabled:bg-white/10 disabled:text-text-muted disabled:shadow-none"
              >
                <ArrowUp size={17} strokeWidth={2.2} aria-hidden />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
