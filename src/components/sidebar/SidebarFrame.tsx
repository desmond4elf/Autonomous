import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import ChatSidebar from '@/components/sidebar/ChatSidebar';
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_RAIL_WIDTH, useSettings } from '@/store/settingsStore';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import BorderToggle from '@/components/ui/BorderToggle';



/** Sidebar container: collapse/expand animation, drag-to-resize edge, Ctrl/Cmd+B shortcut. */
export default function SidebarFrame() {
  const { t } = useTranslation();
  const collapsed = useSettings((state) => state.sidebarCollapsed);
  const width = useSettings((state) => state.sidebarWidth);
  const toggleSidebar = useSettings((state) => state.toggleSidebar);
  const shortcut = window.electronAPI?.platform === 'darwin' ? '⌘B' : 'Ctrl+B';
  const setSidebarWidth = useSettings((state) => state.setSidebarWidth);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number; rtl: boolean } | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = navigator.platform.toLowerCase().includes('mac') ? event.metaKey : event.ctrlKey;
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startWidth: width, rtl: document.documentElement.dir === 'rtl' };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const delta = event.clientX - drag.current.startX;
    setSidebarWidth(drag.current.startWidth + (drag.current.rtl ? -delta : delta));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className={`relative h-full shrink-0 ${dragging ? '' : 'transition-[width] duration-300 ease-in-out'}`}
      style={{ width: collapsed ? SIDEBAR_RAIL_WIDTH : width }}
    >
      <div className="h-full w-full overflow-hidden">
        <ChatSidebar collapsed={collapsed} width={width} />
      </div>
      <BorderToggle
        label={collapsed ? t('sidebar.expandHint', { shortcut }) : t('sidebar.collapseHint', { shortcut })}
        expanded={!collapsed}
        onClick={toggleSidebar}
        className="left-full ml-1.5"
      >
        {collapsed ? <ChevronRight size={14} strokeWidth={2} aria-hidden /> : <ChevronLeft size={14} strokeWidth={2} aria-hidden />}
      </BorderToggle>
      {collapsed ? null : (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidebar.resize')}
          title={t('sidebar.resizeHint')}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
          className={`group absolute inset-y-0 -end-1 z-20 w-2 cursor-col-resize touch-none ${dragging ? 'bg-accent-purple/30' : ''}`}
        >
          <div className={`mx-auto h-full w-px transition ${dragging ? 'bg-accent-purple/70' : 'bg-transparent group-hover:bg-accent-purple/50'}`} />
        </div>
      )}
    </div>
  );
}
