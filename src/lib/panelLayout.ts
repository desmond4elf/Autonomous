import { useEffect, useState } from 'react';
import { SIDEBAR_RAIL_WIDTH, useSettings } from '@/store/settingsStore';

export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return width;
}

/** Space reserved for the chat column between the two sidebars. */
export function chatMinimum(total: number): number {
  return Math.min(360, Math.max(Math.min(280, Math.floor(total * 0.4)), Math.floor(total * 0.36)));
}

export function useLeftPanelWidth(): { displayed: number; total: number } {
  const total = useWindowWidth();
  const collapsed = useSettings((s) => s.sidebarCollapsed);
  const width = useSettings((s) => s.sidebarWidth);
  if (collapsed) return { displayed: SIDEBAR_RAIL_WIDTH, total };
  const available = Math.max(0, total - chatMinimum(total));
  const limit = available;
  return { displayed: Math.max(0, Math.min(width, limit)), total };
}
