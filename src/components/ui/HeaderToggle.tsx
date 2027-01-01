import type { ReactNode } from 'react';

interface HeaderToggleProps {
  /** Tooltip and accessible label. */
  label: string;
  expanded: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** Sidebar collapse/expand button in the top window header. */
export default function HeaderToggle({ label, expanded, onClick, children }: HeaderToggleProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      className="titlebar-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition hover:bg-white/10 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-purple/60"
    >
      {children}
    </button>
  );
}
