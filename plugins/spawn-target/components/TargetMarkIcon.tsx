export function TargetMarkIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="6" cy="18" r="2.5" />
      <circle cx="17.5" cy="12" r="3" />
      <circle cx="17.5" cy="12" r="0.8" fill="currentColor" stroke="none" />
      <path d="M6 8.5v7" />
      <path d="M8.5 6.5c3.5 0 3.5 5.5 6 5.5" />
    </svg>
  );
}
