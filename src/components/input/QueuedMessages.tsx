import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { trim } from 'lodash-es';
import { Check, Clock, CornerDownRight, Pencil, Trash2, X } from 'lucide-react';
import SteeringWheelIcon from '@/components/ui/SteeringWheelIcon';
import { useTranslation } from 'react-i18next';
import { resumeQueue, steerQueued } from '@/lib/runChat';
import { useChat, type QueuedMessage } from '@/store/chatStore';

/** Compact list of messages queued while the model is working, with inline edit and delete. */
export default function QueuedMessages({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const queue = useChat((state) => state.sessions.find((s) => s.id === sessionId)?.queue);
  const activeRun = useChat((state) => state.activeRun);
  const canSteer = activeRun !== null && activeRun.sessionId === sessionId;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const editRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editingId) editRef.current?.focus();
  }, [editingId]);

  // If the chat changes or this list unmounts, drop any open edit so the queue is not held.
  useEffect(() => {
    setEditingId(null);
    return () => {
      if (useChat.getState().editingQueuedId) {
        useChat.getState().setEditingQueued(null);
        resumeQueue();
      }
    };
  }, [sessionId]);

  // The edited item may have been deleted or sent.
  useEffect(() => {
    if (editingId && !(queue ?? []).some((q) => q.id === editingId)) {
      setEditingId(null);
      if (useChat.getState().editingQueuedId === editingId) {
        useChat.getState().setEditingQueued(null);
        resumeQueue();
      }
    }
  }, [queue, editingId]);

  if (!queue || !queue.length) return null;

  const startEdit = (item: QueuedMessage) => {
    setEditingId(item.id);
    setEditText(item.content);
    useChat.getState().setEditingQueued(item.id);
  };

  const endEdit = () => {
    setEditingId(null);
    useChat.getState().setEditingQueued(null);
    resumeQueue();
  };

  const saveEdit = () => {
    if (!editingId) return;
    const next = trim(editText);
    if (next) useChat.getState().updateQueued(sessionId, editingId, next);
    endEdit();
  };

  const onEditKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      saveEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      endEdit();
    }
  };

  return (
    <div className="mx-auto mb-1.5 max-w-3xl px-3">
      <div className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-text-muted">
        <Clock size={12} strokeWidth={1.8} aria-hidden />
        <span>{t('queue.title', { count: queue.length })}</span>
      </div>
      <ul className="flex max-h-44 flex-col gap-1 overflow-y-auto">
        {queue.map((item) => {
          const editing = editingId === item.id;
          return (
            <li
              key={item.id}
              className="group flex items-start gap-2 rounded-xl border border-white/[0.08] bg-white/[0.035] px-2.5 py-1.5"
            >
              <CornerDownRight size={13} strokeWidth={1.8} aria-hidden className="mt-1 shrink-0 text-text-muted rtl:-scale-x-100" />
              {editing ? (
                <textarea
                  ref={editRef}
                  dir="auto"
                  rows={Math.min(6, Math.max(1, editText.split('\n').length))}
                  value={editText}
                  onChange={(event) => setEditText(event.target.value)}
                  onKeyDown={onEditKey}
                  aria-label={t('queue.edit')}
                  className="bidi-plaintext min-w-0 flex-1 resize-none rounded-lg border border-white/10 bg-black/25 px-2 py-1 text-xs leading-5 text-text-primary outline-none focus:border-accent-purple/60"
                />
              ) : (
                <div className="min-w-0 flex-1">
                  {item.reply ? (
                    <p dir="auto" className="bidi-plaintext truncate border-s-2 border-accent-purple/50 ps-1.5 text-[11px] text-text-muted">
                      {item.reply.quote}
                    </p>
                  ) : null}
                  <p dir="auto" className="bidi-plaintext line-clamp-2 whitespace-pre-wrap break-words text-xs leading-5 text-text-primary/90">
                    {item.content}
                  </p>
                </div>
              )}
              <div className="flex shrink-0 items-center gap-0.5">
                {editing ? (
                  <>
                    <button
                      type="button"
                      onClick={saveEdit}
                      disabled={!trim(editText)}
                      aria-label={t('queue.save')}
                      title={t('queue.save')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary disabled:opacity-40"
                    >
                      <Check size={13} strokeWidth={2} aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={endEdit}
                      aria-label={t('queue.cancel')}
                      title={t('queue.cancel')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary"
                    >
                      <X size={13} strokeWidth={2} aria-hidden />
                    </button>
                  </>
                ) : (
                  <>
                    {canSteer ? (
                      <button
                        type="button"
                        onClick={() => void steerQueued(sessionId, item.id)}
                        aria-label={t('queue.steer')}
                        title={t('queue.steerHint')}
                        className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-accent-purple transition hover:bg-accent-purple/15"
                      >
                        <SteeringWheelIcon size={12} strokeWidth={1.8} />
                        <span>{t('queue.steer')}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => startEdit(item)}
                      aria-label={t('queue.edit')}
                      title={t('queue.edit')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary"
                    >
                      <Pencil size={12} strokeWidth={1.8} aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        useChat.getState().removeQueued(sessionId, item.id);
                        resumeQueue();
                      }}
                      aria-label={t('queue.delete')}
                      title={t('queue.delete')}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-text-muted transition hover:bg-red-500/20 hover:text-red-300"
                    >
                      <Trash2 size={12} strokeWidth={1.8} aria-hidden />
                    </button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
