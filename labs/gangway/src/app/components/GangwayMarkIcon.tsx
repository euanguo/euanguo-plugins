export function GangwayMarkIcon({ className = "size-4" }: { readonly className?: string }) {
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
      <rect x="2.5" y="13.5" width="4.5" height="5" rx="1" />
      <rect x="17" y="5.5" width="4.5" height="5" rx="1" />
      <path d="M7 15.25 17 8.75" />
      <path d="M7 18.25 17 11.75" />
      <path d="M9.75 13.45v2.9" />
      <path d="M12 12v2.9" />
      <path d="M14.25 10.55v2.9" />
    </svg>
  );
}
