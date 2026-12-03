export function EvolveMarkGlyph({ className }: { readonly className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="12" cy="5.5" r="2.25" />
      <circle cx="6" cy="17.5" r="2.25" />
      <circle cx="18" cy="17.5" r="2.25" />
      <path d="M10.7 7.4L7.2 15.5" />
      <path d="M13.3 7.4L16.8 15.5" />
      <path d="M8.25 17.5H15.75" />
      <path d="M12 10.5V14.2" />
    </svg>
  );
}
