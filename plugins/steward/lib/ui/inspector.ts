import type {
  PendingStewardInspectorIntent,
  StewardInspectorIntentKind,
} from "./panel-tabs.ts";

export const STEWARD_INSPECTOR_DOCK_MIN_PX = 900;
export const STEWARD_INSPECTOR_DOCKED_STORAGE_KEY =
  "steward.inspectorDockedOpen";

export type StewardInspectorTab = "items" | "threads" | "memory" | "config";
export type StewardInspectorPresentation = "docked" | "drawer";

export interface ResolvedStewardInspectorIntent {
  readonly tab: StewardInspectorTab;
  readonly itemUid: string | null;
  readonly kind: StewardInspectorIntentKind | null;
}

/**
 * Container-width driven adaptive inspector presentation. Uses the measured
 * workspace container (not just `window.innerWidth`) so split-screen wide
 * monitors dock the inspector while narrow panes fall back to a drawer.
 */
export function resolveInspectorPresentation(
  containerWidth: number,
  isCompact = false,
): StewardInspectorPresentation {
  if (isCompact) return "drawer";
  return containerWidth >= STEWARD_INSPECTOR_DOCK_MIN_PX ? "docked" : "drawer";
}

/**
 * Map a queued inspector intent (message cards, channel handoff cards,
 * deep-links) onto one of the four fixed inspector tabs. Legacy `itemUid` /
 * `openSettings` fields stay fully supported.
 */
export function resolveInspectorIntent(
  intent: PendingStewardInspectorIntent | null | undefined,
): ResolvedStewardInspectorIntent | null {
  if (!intent) return null;
  const kind = intent.intent ?? null;
  if (kind === "open-threads") {
    return { tab: "threads", itemUid: null, kind };
  }
  if (kind === "open-memory" || intent.openSettings === "soul-memory") {
    return { tab: "memory", itemUid: null, kind: kind ?? "open-memory" };
  }
  if (
    kind === "open-settings" ||
    (intent.openSettings !== undefined && intent.openSettings !== null)
  ) {
    return { tab: "config", itemUid: null, kind: kind ?? "open-settings" };
  }
  if (kind === "open-item" || intent.itemUid?.trim()) {
    return {
      tab: "items",
      itemUid: intent.itemUid?.trim() || null,
      kind: kind ?? "open-item",
    };
  }
  return null;
}

function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function readInspectorDockedOpen(storage?: Storage | null): boolean {
  const target = resolveStorage(storage);
  if (!target) return true;
  try {
    const raw = target.getItem(STEWARD_INSPECTOR_DOCKED_STORAGE_KEY);
    if (raw === "0" || raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

export function writeInspectorDockedOpen(
  open: boolean,
  storage?: Storage | null,
): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(STEWARD_INSPECTOR_DOCKED_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage quota/privacy errors; docking preference is a convenience.
  }
}
