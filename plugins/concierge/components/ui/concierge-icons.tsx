import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import type { SVGProps } from "react";

type SvgIconProps = { className?: string } & SVGProps<SVGSVGElement>;

function LucideFrame({
  className = "size-4",
  children,
}: {
  className?: string;
  children: SvgIconProps["children"];
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function SunGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </LucideFrame>
  );
}

function NewspaperGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" />
      <path d="M18 14h-8" />
      <path d="M15 18h-5" />
      <path d="M10 6h8v4h-8V6Z" />
    </LucideFrame>
  );
}

function ShieldAlertGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </LucideFrame>
  );
}

function CheckCircle2Glyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <circle cx="12" cy="12" r="10" />
      <path d="m9 12 2 2 4-4" />
    </LucideFrame>
  );
}

function SendGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </LucideFrame>
  );
}

function MessagesSquareGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z" />
      <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
    </LucideFrame>
  );
}

function BellGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </LucideFrame>
  );
}

const CONCIERGE_SUPPLEMENTAL_ICONS = [
  { name: "Sun", component: SunGlyph },
  { name: "Newspaper", component: NewspaperGlyph },
  { name: "ShieldAlert", component: ShieldAlertGlyph },
  { name: "CheckCircle2", component: CheckCircle2Glyph },
  { name: "Send", component: SendGlyph },
  { name: "MessagesSquare", component: MessagesSquareGlyph },
  { name: "Bell", component: BellGlyph },
] as const;

/**
 * Registers Lucide icons that BB host's built-in icon registry omits,
 * preventing `<Icon>` from falling back to the generic `Zap` glyph.
 */
export function registerConciergeIcons(app: PluginAppBuilder): void {
  for (const entry of CONCIERGE_SUPPLEMENTAL_ICONS) {
    app.experimental_icons.register({
      name: entry.name,
      component: entry.component,
    });
  }
}
