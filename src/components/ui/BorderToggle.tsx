import type { ReactNode } from 'react';

interface BorderToggleProps {
  /** Tooltip and accessible label. */
  label: string;
  expanded: boolean;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}

/**
 * Small round collapse/expand button that sits on a vertical divider between a sidebar and the main area.
 * The parent must be `relative` and must not clip overflow; pass the horizontal position via className
 * (physical left/right so it stays on the correct edge in both LTR and RTL).
 */
export default function BorderToggle({ label, expanded, onClick, children, className = '' }: BorderToggleProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      className={`absolute top-1/2 z-30 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#16161f] text-text-muted shadow-[0_2px_8px_rgba(0,0,0,0.45)] transition hover:border-accent-purple/60 hover:bg-[#1e1b2e] hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-purple/60 ${className}`}
    >
      {children}
    </button>
  );
}
