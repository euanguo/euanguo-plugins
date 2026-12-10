/**
 * How the scope strip above the tree names its scopes.
 *
 * Every scope is a coloured badge, so there is one layout, not two. This is
 * the standing choice over how much of a name that badge has to show: fit the
 * width and let the badges shorten to a prefix, or keep every name whole and
 * let the strip scroll sideways. Stored with the view preferences for the same
 * reason the sort modes are: it is a lens over the tree, and the frontend
 * cannot write `bb.settings`.
 */
import {
  SCOPE_STRIP_MODES,
} from "./constants.ts";
import type {
  ScopeStripMode,
} from "../schemas/settings.ts";

export { SCOPE_STRIP_MODES, type ScopeStripMode };

export const DEFAULT_SCOPE_STRIP_MODE: ScopeStripMode = "auto";

export const SCOPE_STRIP_LABELS: Readonly<
  Record<ScopeStripMode, string>
> = {
  auto: "Fit the width",
  labels: "Always show names",
};

export function validScopeStripMode(value: unknown): value is ScopeStripMode {
  return (
    typeof value === "string" &&
    (SCOPE_STRIP_MODES as readonly string[]).includes(value)
  );
}
