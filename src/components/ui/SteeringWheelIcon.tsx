/** Small car steering-wheel icon for the steer action. Stroke matches the lucide icons beside it. */
export default function SteeringWheelIcon({ size = 12, strokeWidth = 1.8, className }: { size?: number; strokeWidth?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="2.2" />
      <path d="M3.2 10.5c2.8 1 5.7 1.5 8.8 1.5s6-.5 8.8-1.5" />
      <path d="M12 14.2V21" />
    </svg>
  );
}
