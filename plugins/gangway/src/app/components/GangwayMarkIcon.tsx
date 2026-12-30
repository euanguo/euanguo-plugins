import type { ReactNode } from "react";
import {
  GANGWAY_BINARY_ICON,
  GANGWAY_HOST_ICON,
  GANGWAY_ICON_NAME,
  GANGWAY_OFFLINE_ICON,
  GANGWAY_REFRESH_ICON,
  GANGWAY_SHIELD_ICON,
  GANGWAY_SWAP_ICON,
} from "../constants.ts";

interface GlyphProps {
  readonly className?: string;
}

function Glyph({
  className = "size-4",
  children,
}: GlyphProps & { readonly children: ReactNode }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function GangwayMarkIcon({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="2.5" y="13.5" width="4.5" height="5" rx="1" />
      <rect x="17" y="5.5" width="4.5" height="5" rx="1" />
      <path d="M7 15.25 17 8.75" />
      <path d="M7 18.25 17 11.75" />
      <path d="M9.75 13.45v2.9" />
      <path d="M12 12v2.9" />
      <path d="M14.25 10.55v2.9" />
    </Glyph>
  );
}

function RefreshGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M20 11a8 8 0 0 0-14.5-4.7L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.5 4.7L20 16" />
      <path d="M20 20v-4h-4" />
    </Glyph>
  );
}

function HostGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="3.5" y="4.5" width="17" height="6" rx="1.6" />
      <rect x="3.5" y="13.5" width="17" height="6" rx="1.6" />
      <circle cx="7.5" cy="7.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="7.5" cy="16.5" r="0.8" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

function OfflineGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M2.5 2.5 21.5 21.5" />
      <path d="M8.5 16.5a5 5 0 0 1 7 0" />
      <path d="M5 12.6a10 10 0 0 1 5.1-2.5" />
      <path d="M14.7 10.5a10 10 0 0 1 4.3 2.1" />
      <circle cx="12" cy="19.2" r="0.9" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

function SwapGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M7 16 3 12l4-4" />
      <path d="M3 12h18" />
      <path d="M17 8l4 4-4 4" />
    </Glyph>
  );
}

function ShieldGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3.25 5 6v5.4c0 4.2 2.9 7.9 7 8.9 4.1-1 7-4.7 7-8.9V6l-7-2.75Z" />
      <path d="M12 8.5v4.25" />
      <circle cx="12" cy="15.5" r="0.7" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

function BinaryGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="4.5" y="4.5" width="5.5" height="6.5" rx="1.2" />
      <rect x="14" y="13" width="5.5" height="6.5" rx="1.2" />
      <path d="M14.5 5h2v6" />
      <path d="M14.5 11h4" />
      <path d="M5 13.5h2v6" />
      <path d="M5 19.5h4" />
    </Glyph>
  );
}

export const GANGWAY_ICONS = {
  [GANGWAY_ICON_NAME]: GangwayMarkIcon,
  [GANGWAY_REFRESH_ICON]: RefreshGlyph,
  [GANGWAY_HOST_ICON]: HostGlyph,
  [GANGWAY_OFFLINE_ICON]: OfflineGlyph,
  [GANGWAY_SWAP_ICON]: SwapGlyph,
  [GANGWAY_SHIELD_ICON]: ShieldGlyph,
  [GANGWAY_BINARY_ICON]: BinaryGlyph,
} as const;
