import type { ReactNode } from "react";
import { WORKFLOW_ICON_NAMES } from "../../lib/icon-names.ts";

export {
  WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON,
  type WorkflowIconName,
} from "../../lib/icon-names.ts";

/**
 * The plugin's own icon vocabulary.
 *
 * BB resolves an icon name from the plugin's registrations first and falls back
 * to a built-in name, so declaring these keeps every surface on the same marks
 * instead of guessing which built-in glyph exists in this BB build.
 */

interface GlyphProps {
  readonly className?: string;
}

function Glyph({
  className,
  children }: GlyphProps & { readonly children: ReactNode }) {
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

function MarkGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <rect x="3.5" y="3.75" width="6.5" height="4.5" rx="1.2" />
      <rect x="14" y="3.75" width="6.5" height="4.5" rx="1.2" />
      <rect x="8.75" y="15.75" width="6.5" height="4.5" rx="1.2" />
      <path d="M6.75 8.25v3.5h10.5v-3.5" />
      <path d="M12 11.75v4" />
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

function PauseGlyph({ className }: GlyphProps) {
  return (
    <Glyph className={className}>
      <path d="M9 5.5v13M15 5.5v13" />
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

const GLYPHS = {
  [WORKFLOW_ICON_NAMES.mark]: MarkGlyph,
  [WORKFLOW_ICON_NAMES.node]: NodeGlyph,
  [WORKFLOW_ICON_NAMES.play]: PlayGlyph,
  [WORKFLOW_ICON_NAMES.pause]: PauseGlyph,
  [WORKFLOW_ICON_NAMES.stop]: StopGlyph,
  [WORKFLOW_ICON_NAMES.sparkles]: SparklesGlyph,
  [WORKFLOW_ICON_NAMES.gate]: GateGlyph,
  [WORKFLOW_ICON_NAMES.retry]: RetryGlyph,
  [WORKFLOW_ICON_NAMES.save]: SaveGlyph } as const;

export const WORKFLOW_ICONS = GLYPHS;

export const WORKFLOW_PLAY_ICON = WORKFLOW_ICON_NAMES.play;
export const WORKFLOW_PAUSE_ICON = WORKFLOW_ICON_NAMES.pause;
export const WORKFLOW_STOP_ICON = WORKFLOW_ICON_NAMES.stop;
export const WORKFLOW_SPARKLES_ICON = WORKFLOW_ICON_NAMES.sparkles;
export const WORKFLOW_GATE_ICON = WORKFLOW_ICON_NAMES.gate;
export const WORKFLOW_RETRY_ICON = WORKFLOW_ICON_NAMES.retry;
export const WORKFLOW_SAVE_ICON = WORKFLOW_ICON_NAMES.save;
