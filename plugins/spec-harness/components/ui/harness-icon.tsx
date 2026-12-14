import type { SVGProps } from "react";

export function SpecHarnessMarkGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M12 2.75 4.25 6.25v5.65c0 4.85 3.3 9.25 7.75 10.35 4.45-1.1 7.75-5.5 7.75-10.35V6.25L12 2.75Z" />
      <path d="m8.85 12.15 2.15 2.15 4.35-4.65" />
    </svg>
  );
}
