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

function ListChecksGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="m3 17 2 2 4-4" />
      <path d="m3 7 2 2 4-4" />
      <path d="M13 6h8" />
      <path d="M13 12h8" />
      <path d="M13 18h8" />
    </LucideFrame>
  );
}

function BarChart3Glyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M3 3v18h18" />
      <path d="M18 17V9" />
      <path d="M13 17V5" />
      <path d="M8 17v-3" />
    </LucideFrame>
  );
}

function CalendarGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M8 2v4" />
      <path d="M16 2v4" />
      <rect width="18" height="18" x="3" y="4" rx="2" />
      <path d="M3 10h18" />
    </LucideFrame>
  );
}

function HashGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <line x1="4" x2="20" y1="9" y2="9" />
      <line x1="4" x2="20" y1="15" y2="15" />
      <line x1="10" x2="8" y1="3" y2="21" />
      <line x1="16" x2="14" y1="3" y2="21" />
    </LucideFrame>
  );
}

function SparklesGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
      <path d="M20 3v4" />
      <path d="M22 5h-4" />
      <path d="M4 17v2" />
      <path d="M5 18H3" />
    </LucideFrame>
  );
}

function ShuffleGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="m18 14 4 4-4 4" />
      <path d="m18 2 4 4-4 4" />
      <path d="M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22" />
      <path d="M2 6h1.972a4 4 0 0 1 3.6 2.2" />
      <path d="M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45" />
    </LucideFrame>
  );
}

function UploadGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" x2="12" y1="3" y2="15" />
    </LucideFrame>
  );
}

function Columns2Glyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M12 3v18" />
    </LucideFrame>
  );
}

function BookOpenGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M12 7v14" />
      <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
    </LucideFrame>
  );
}

function PlayGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <polygon points="6 3 20 12 6 21 6 3" />
    </LucideFrame>
  );
}

function SquareGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <rect width="14" height="14" x="5" y="5" rx="2" />
    </LucideFrame>
  );
}

function SlidersGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <line x1="21" x2="14" y1="4" y2="4" />
      <line x1="10" x2="3" y1="4" y2="4" />
      <line x1="21" x2="12" y1="12" y2="12" />
      <line x1="8" x2="3" y1="12" y2="12" />
      <line x1="21" x2="16" y1="20" y2="20" />
      <line x1="12" x2="3" y1="20" y2="20" />
      <line x1="14" x2="14" y1="2" y2="6" />
      <line x1="8" x2="8" y1="10" y2="14" />
      <line x1="16" x2="16" y1="18" y2="22" />
    </LucideFrame>
  );
}

function UsersGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </LucideFrame>
  );
}

function ActivityGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
    </LucideFrame>
  );
}

function PanelRightGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </LucideFrame>
  );
}

function ServerGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
      <rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
      <line x1="6" x2="6.01" y1="6" y2="6" />
      <line x1="6" x2="6.01" y1="18" y2="18" />
    </LucideFrame>
  );
}

function CpuGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <rect width="16" height="16" x="4" y="4" rx="2" />
      <rect width="6" height="6" x="9" y="9" rx="1" />
      <path d="M15 2v2" />
      <path d="M15 20v2" />
      <path d="M2 15h2" />
      <path d="M2 9h2" />
      <path d="M20 15h2" />
      <path d="M20 9h2" />
      <path d="M9 2v2" />
      <path d="M9 20v2" />
    </LucideFrame>
  );
}

function FileTextGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </LucideFrame>
  );
}

function LayersGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
      <path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65" />
      <path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65" />
    </LucideFrame>
  );
}

function ScaleGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="M7 21h10" />
      <path d="M12 3v18" />
      <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
    </LucideFrame>
  );
}

function WifiGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M12 20h.01" />
      <path d="M2 8.82a15 15 0 0 1 20 0" />
      <path d="M5 12.859a10 10 0 0 1 14 0" />
      <path d="M8.5 16.429a5 5 0 0 1 7 0" />
    </LucideFrame>
  );
}

function WifiOffGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M12 20h.01" />
      <path d="M8.5 16.429a5 5 0 0 1 7 0" />
      <path d="M5 12.859a10 10 0 0 1 5.17-2.69" />
      <path d="M19 12.859a10 10 0 0 0-2.007-1.523" />
      <path d="M2 8.82a15 15 0 0 1 4.177-2.643" />
      <path d="M22 8.82a15 15 0 0 0-11.288-3.764" />
      <path d="m2 2 20 20" />
    </LucideFrame>
  );
}

function Share2Glyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <line x1="8.59" x2="15.42" y1="13.51" y2="17.49" />
      <line x1="15.41" x2="8.59" y1="6.51" y2="10.49" />
    </LucideFrame>
  );
}

function BellOffGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5" />
      <path d="M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
      <path d="m2 2 20 20" />
    </LucideFrame>
  );
}

function CheckGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <path d="M20 6 9 17l-5-5" />
    </LucideFrame>
  );
}

function InboxGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </LucideFrame>
  );
}

function SlidersHorizontalGlyph({ className }: { className?: string }) {
  return (
    <LucideFrame className={className}>
      <line x1="21" x2="14" y1="4" y2="4" />
      <line x1="10" x2="3" y1="4" y2="4" />
      <line x1="21" x2="12" y1="12" y2="12" />
      <line x1="8" x2="3" y1="12" y2="12" />
      <line x1="21" x2="16" y1="20" y2="20" />
      <line x1="12" x2="3" y1="20" y2="20" />
      <line x1="14" x2="14" y1="2" y2="6" />
      <line x1="8" x2="8" y1="10" y2="14" />
      <line x1="16" x2="16" y1="18" y2="22" />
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
  { name: "ListChecks", component: ListChecksGlyph },
  { name: "BarChart3", component: BarChart3Glyph },
  { name: "Calendar", component: CalendarGlyph },
  { name: "Hash", component: HashGlyph },
  { name: "Sparkles", component: SparklesGlyph },
  { name: "Shuffle", component: ShuffleGlyph },
  { name: "Upload", component: UploadGlyph },
  { name: "Columns2", component: Columns2Glyph },
  { name: "BookOpen", component: BookOpenGlyph },
  { name: "Play", component: PlayGlyph },
  { name: "Square", component: SquareGlyph },
  { name: "Sliders", component: SlidersGlyph },
  { name: "Users", component: UsersGlyph },
  { name: "Activity", component: ActivityGlyph },
  { name: "PanelRight", component: PanelRightGlyph },
  { name: "Server", component: ServerGlyph },
  { name: "Cpu", component: CpuGlyph },
  { name: "FileText", component: FileTextGlyph },
  { name: "Layers", component: LayersGlyph },
  { name: "Scale", component: ScaleGlyph },
  { name: "Wifi", component: WifiGlyph },
  { name: "WifiOff", component: WifiOffGlyph },
  { name: "Share2", component: Share2Glyph },
  { name: "BellOff", component: BellOffGlyph },
  { name: "Check", component: CheckGlyph },
  { name: "Inbox", component: InboxGlyph },
  { name: "SlidersHorizontal", component: SlidersHorizontalGlyph },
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
