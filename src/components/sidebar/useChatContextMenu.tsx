import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { useChat, type ChatSession } from '@/store/chatStore';
import {
  ChatContextMenu,
  DeleteChatDialog,
  findChat,
  focusChat,
  placeFloating,
  type ChatMenuTarget,
} from '@/components/sidebar/ChatContextMenu';
import RenameInput from '@/components/sidebar/RenameInput';

export function useChatContextMenu(collapsed: boolean) {
  const { t } = useTranslation();
  const sessions = useChat((state) => state.sessions);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ChatMenuTarget | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const keyboardMenuAt = useRef(0);

  useEffect(() => {
    setMenu(null);
    setEditingId(null);
  }, [collapsed]);

  const restoreFocus = (id: string | null) => {
    requestAnimationFrame(() => focusChat(id));
  };

  const chatMenuProps = (session: ChatSession) => ({
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      // Some platforms also emit a contextmenu event after the keyboard shortcut.
      if (Date.now() - keyboardMenuAt.current < 500) return;
      const fromKeyboard = event.clientX === 0 && event.clientY === 0;
      const rect = (findChat(session.id) ?? event.currentTarget).getBoundingClientRect();
      setMenu({
        id: session.id,
        x: fromKeyboard ? rect.left + Math.min(rect.width, 24) : event.clientX,
        y: fromKeyboard ? rect.bottom : event.clientY,
      });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const shortcut =
        (event.key === 'ContextMenu' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) ||
        (event.key === 'F10' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey);
      if (!shortcut) return;
      event.preventDefault();
      event.stopPropagation();
      keyboardMenuAt.current = Date.now();
      const anchor = event.target instanceof HTMLElement ? event.target : event.currentTarget;
      const rect = anchor.getBoundingClientRect();
      setMenu({ id: session.id, x: rect.left + Math.min(rect.width, 24), y: rect.bottom });
    },
    onKeyUp: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'ContextMenu') event.preventDefault();
    },
    onPointerDown: () => {
      keyboardMenuAt.current = 0;
    },
  });

  const finishRename = (id: string, title: string | null, keyboard: boolean) => {
    if (title !== null) useChat.getState().renameSession(id, title);
    setEditingId((current) => (current === id ? null : current));
    if (keyboard) restoreFocus(id);
  };

  const titleOf = (session: ChatSession) => (session.title === 'New Chat' ? t('chat.newChat') : session.title);
  const menuSession = menu ? sessions.find((session) => session.id === menu.id) : undefined;
  const deletingSession = deletingId ? sessions.find((session) => session.id === deletingId) : undefined;
  const editingSession = editingId ? sessions.find((session) => session.id === editingId) : undefined;

  const withOverlays = (sidebar: ReactNode) => (
    <>
      {sidebar}
      {menu && menuSession ? (
        <ChatContextMenu
          target={menu}
          onClose={(restore) => {
            setMenu(null);
            if (restore) focusChat(menu.id);
          }}
          onRename={() => {
            setMenu(null);
            setEditingId(menu.id);
          }}
          onDelete={() => {
            setMenu(null);
            setDeletingId(menu.id);
          }}
        />
      ) : null}
      {collapsed && editingSession
        ? createPortal(
            <CollapsedRename id={editingSession.id}>
              <RenameInput
                initial={editingSession.title}
                onSave={(title, keyboard) => finishRename(editingSession.id, title, keyboard)}
                onCancel={(keyboard) => finishRename(editingSession.id, null, keyboard)}
              />
            </CollapsedRename>,
            document.body,
          )
        : null}
      {deletingSession ? (
        <DeleteChatDialog
          title={titleOf(deletingSession)}
          onCancel={() => {
            setDeletingId(null);
            restoreFocus(deletingSession.id);
          }}
          onConfirm={() => {
            const before = useChat.getState();
            setDeletingId(null);
            // Stop the chat's running task so a deleted chat cannot keep working.
            if (before.activeRun?.sessionId === deletingSession.id) {
              void window.electronAPI?.chat.abort(before.activeRun.requestId);
            }
            before.deleteSession(deletingSession.id);
            restoreFocus(useChat.getState().activeSessionId);
          }}
        />
      ) : null}
    </>
  );

  return { editingId, setEditingId, chatMenuProps, finishRename, withOverlays };
}

/** The collapsed rail is too narrow for an input, so the editor opens in place over the chat icon. */
function CollapsedRename({ id, children }: { id: string; children: ReactNode }) {
  const [position] = useState(() => {
    const rect = findChat(id)?.getBoundingClientRect();
    return placeFloating(rect?.left ?? 8, rect?.top ?? 8, 220, 36, window.innerWidth, window.innerHeight);
  });
  return (
    <div
      dir="ltr"
      className="model-dropdown fixed z-[105] flex h-9 w-[220px] max-w-[calc(100vw-16px)] items-center rounded-xl border border-white/10 p-1 shadow-2xl shadow-black/50"
      style={position}
    >
      {children}
    </div>
  );
}
