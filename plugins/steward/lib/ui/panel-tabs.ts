import type {
  ExperimentalPluginFixedTabReference,
  ExperimentalTabReference,
  JsonValue,
} from "@get-bb/plugin-sdk/app";

export type StewardSettingsSubpage = "soul-memory" | "runtime" | "danger";

export type StewardHomeTabTarget = {
  focusSection: "needs-you" | null;
  itemUid: string | null;
  openSettings: StewardSettingsSubpage | null;
} & { [key: string]: JsonValue };

export interface PendingStewardPanelDeepLink {
  readonly stewardId?: string;
  readonly stewardSlug?: string;
  readonly focusSection?: "needs-you" | null;
  readonly itemUid?: string | null;
  readonly openSettings?: StewardSettingsSubpage | null;
}

let pendingDeepLink: PendingStewardPanelDeepLink | null = null;
const pendingDeepLinkListeners = new Set<() => void>();

function notifyPendingDeepLink(): void {
  for (const listener of Array.from(pendingDeepLinkListeners)) {
    listener();
  }
}

export function setPendingPanelDeepLink(link: PendingStewardPanelDeepLink): void {
  pendingDeepLink = { ...link };
  notifyPendingDeepLink();
}

export function clearPendingPanelDeepLink(): void {
  if (pendingDeepLink === null) return;
  pendingDeepLink = null;
  notifyPendingDeepLink();
}

export function peekPendingPanelDeepLink(): PendingStewardPanelDeepLink | null {
  return pendingDeepLink;
}

export function subscribePendingPanelDeepLink(listener: () => void): () => void {
  pendingDeepLinkListeners.add(listener);
  return () => {
    pendingDeepLinkListeners.delete(listener);
  };
}

/**
 * Consume a queued deep link only when it targets this steward (or has no
 * explicit steward filter). Leaving mismatched links queued prevents lost
 * cross-route/startTransition navigations between stewards.
 */
export function consumePendingPanelDeepLinkForSteward(steward: {
  readonly id: string;
  readonly slug: string;
}): PendingStewardPanelDeepLink | null {
  if (!pendingDeepLink) return null;
  const matchesId = !pendingDeepLink.stewardId || pendingDeepLink.stewardId === steward.id;
  const matchesSlug = !pendingDeepLink.stewardSlug || pendingDeepLink.stewardSlug === steward.slug;
  if (!matchesId || !matchesSlug) return null;
  const consumed = pendingDeepLink;
  pendingDeepLink = null;
  notifyPendingDeepLink();
  return consumed;
}

/**
 * Dedicated steward-workspace inspector/item intent queue (used by message
 * cards and consumed by the steward workspace overlay today, and by Wave D's
 * embedded StewardInspectorPane). Kept separate from InboxView's inbox filter
 * deep link so card targets can never leak into the Inbox steward filter.
 */
export interface PendingStewardInspectorIntent {
  readonly stewardId?: string;
  readonly stewardSlug?: string;
  readonly itemUid?: string | null;
  readonly openSettings?: StewardSettingsSubpage | null;
}

let pendingInspectorIntent: PendingStewardInspectorIntent | null = null;
const inspectorIntentListeners = new Set<
  (intent: PendingStewardInspectorIntent | null) => void
>();

function notifyInspectorIntent(): void {
  for (const listener of Array.from(inspectorIntentListeners)) {
    listener(pendingInspectorIntent);
  }
}

export function setPendingInspectorIntent(
  intent: PendingStewardInspectorIntent,
): void {
  pendingInspectorIntent = { ...intent };
  notifyInspectorIntent();
}

export function peekPendingInspectorIntent(): PendingStewardInspectorIntent | null {
  return pendingInspectorIntent;
}

export function clearPendingInspectorIntent(): void {
  if (pendingInspectorIntent === null) return;
  pendingInspectorIntent = null;
  notifyInspectorIntent();
}

export function subscribePendingInspectorIntent(
  listener: (intent: PendingStewardInspectorIntent | null) => void,
): () => void {
  inspectorIntentListeners.add(listener);
  return () => {
    inspectorIntentListeners.delete(listener);
  };
}

export function consumePendingInspectorIntentForSteward(steward: {
  readonly id: string;
  readonly slug: string;
}): PendingStewardInspectorIntent | null {
  if (!pendingInspectorIntent) return null;
  const matchesId =
    !pendingInspectorIntent.stewardId ||
    pendingInspectorIntent.stewardId === steward.id;
  const matchesSlug =
    !pendingInspectorIntent.stewardSlug ||
    pendingInspectorIntent.stewardSlug === steward.slug;
  if (!matchesId || !matchesSlug) return null;
  const consumed = pendingInspectorIntent;
  pendingInspectorIntent = null;
  notifyInspectorIntent();
  return consumed;
}

export function resetPendingDeepLinksForTests(): void {
  pendingDeepLink = null;
  pendingInspectorIntent = null;
  pendingDeepLinkListeners.clear();
  inspectorIntentListeners.clear();
}

export function isStewardSettingsSubpage(value: unknown): value is StewardSettingsSubpage {
  return value === "soul-memory" || value === "runtime" || value === "danger";
}

export function isStewardHomeTabTarget(value: JsonValue): value is StewardHomeTabTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const focusOk =
    obj.focusSection === null ||
    obj.focusSection === undefined ||
    obj.focusSection === "needs-you";
  const itemOk =
    obj.itemUid === null ||
    obj.itemUid === undefined ||
    (typeof obj.itemUid === "string" && obj.itemUid.trim().length > 0);
  const settingsOk =
    obj.openSettings === null ||
    obj.openSettings === undefined ||
    isStewardSettingsSubpage(obj.openSettings);
  return focusOk && itemOk && settingsOk;
}

export const HOME_TAB_REF: ExperimentalPluginFixedTabReference<StewardHomeTabTarget> = {
  panelId: "steward",
  id: "home",
  experimental_target: {
    validate: isStewardHomeTabTarget,
  },
};

export const HOME_OPEN_TAB_REF: ExperimentalTabReference & { availability: "fixed" } = {
  id: "home",
  context: { kind: "nav-panel", panelId: "steward" },
  availability: "fixed",
};

export const CHATS_TAB_REF: ExperimentalPluginFixedTabReference = {
  panelId: "steward",
  id: "chats",
};

export function createNeedsYouTarget(): StewardHomeTabTarget {
  return {
    focusSection: "needs-you",
    itemUid: null,
    openSettings: null,
  };
}

export function createItemTarget(itemUid: string): StewardHomeTabTarget {
  return {
    focusSection: null,
    itemUid,
    openSettings: null,
  };
}

export function createSettingsTarget(
  subpage: StewardSettingsSubpage | null = null,
): StewardHomeTabTarget {
  return {
    focusSection: null,
    itemUid: null,
    openSettings: subpage,
  };
}
