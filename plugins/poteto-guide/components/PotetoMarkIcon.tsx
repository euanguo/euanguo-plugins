export const POTETO_GUIDE_ICON_NAME = "poteto-guide-mark" as const;

export function PotetoMarkIcon({ className }: { className?: string }) {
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
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
      <polygon points="12.5 6.5 14 9.5 17 10 14.75 12 15.25 15 12.5 13.5 9.75 15 10.25 12 8 10 11 9.5 12.5 6.5" />
    </svg>
  );
}

export function StarGlyph({
  filled = false,
  className,
}: {
  filled?: boolean;
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <polygon points="12 2.5 14.95 8.48 21.55 9.44 16.77 14.09 17.9 20.66 12 17.56 6.1 20.66 7.23 14.09 2.45 9.44 9.05 8.48 12 2.5" />
    </svg>
  );
}
