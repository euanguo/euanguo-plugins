import type { ReactNode } from "react";
import { BELAY_ICON_NAMES } from "../../lib/icon-names.ts";

export {
  BELAY_GATE_ICON,
  BELAY_MARK_ICON,
  BELAY_NODE_ICON,
  BELAY_PLAY_ICON,
  BELAY_RETRY_ICON,
  BELAY_SAVE_ICON,
  BELAY_SHIELD_ICON,
  BELAY_SPARKLES_ICON,
  BELAY_STOP_ICON,
  type BelayIconName,
} from "../../lib/icon-names.ts";

/** Belay's custom SVG icon vocabulary registered with BB's icon registry. */

interface GlyphProps {
  readonly className?: string;
}

function Glyph({ className, children }: GlyphProps & { readonly children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {children}
    </svg>
  );
}

/** Matches assets/icon.svg anchor mark. */
function MarkGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <circle cx="12" cy="5.5" r="2.25" />
      <path d="M12 7.75v12.75" />
      <path d="M5.5 13.5a6.5 6.5 0 0 0 13 0" />
      <path d="M8.5 11.25h7" />
    </Glyph>
  );
}

function NodeGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="4.25" y="7.25" width="15.5" height="9.5" rx="2.2" />
      <path d="M8 11.25h4" />
      <path d="M8 13.75h6" />
      <path d="M16.5 11.5v1.75" />
    </Glyph>
  );
}

function PlayGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M8 5.5 18.5 12 8 18.5V5.5Z" />
    </Glyph>
  );
}

function StopGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="6" y="6" width="12" height="12" rx="1.6" />
    </Glyph>
  );
}

function SparklesGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3.5l1.8 4.7 4.7 1.8-4.7 1.8L12 16.5l-1.8-4.7L5.5 10l4.7-1.8L12 3.5Z" />
      <path d="M18 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" />
    </Glyph>
  );
}

function GateGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3.25 5 6v5.4c0 4.2 2.9 7.9 7 8.9 4.1-1 7-4.7 7-8.9V6l-7-2.75Z" />
      <path d="M9.5 12l1.9 1.9 3.4-3.6" />
    </Glyph>
  );
}

function ShieldGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M12 3.25 5 6v5.4c0 4.2 2.9 7.9 7 8.9 4.1-1 7-4.7 7-8.9V6l-7-2.75Z" />
      <path d="M12 8.5v4.25" />
      <circle cx="12" cy="15.5" r="0.6" fill="currentColor" stroke="none" />
    </Glyph>
  );
}

function RetryGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M4.75 12a7.25 7.25 0 1 1 2.4 5.4" />
      <path d="M4.5 18.5v-4h4" />
    </Glyph>
  );
}

function SaveGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M5.5 4.75h9.2L19.5 9.6v9.65H5.5V4.75Z" />
      <path d="M8.75 4.75v4.5h5.5v-4.5" />
      <path d="M8.75 19.25v-5.5h6.5v5.5" />
    </Glyph>
  );
}

export const BELAY_ICONS = {
  [BELAY_ICON_NAMES.mark]: MarkGlyph,
  [BELAY_ICON_NAMES.node]: NodeGlyph,
  [BELAY_ICON_NAMES.play]: PlayGlyph,
  [BELAY_ICON_NAMES.stop]: StopGlyph,
  [BELAY_ICON_NAMES.sparkles]: SparklesGlyph,
  [BELAY_ICON_NAMES.gate]: GateGlyph,
  [BELAY_ICON_NAMES.shield]: ShieldGlyph,
  [BELAY_ICON_NAMES.retry]: RetryGlyph,
  [BELAY_ICON_NAMES.save]: SaveGlyph,
} as const;
