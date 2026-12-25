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

export function setPendingPanelDeepLink(link: PendingStewardPanelDeepLink): void {
  pendingDeepLink = { ...link };
}

export function clearPendingPanelDeepLink(): void {
  pendingDeepLink = null;
}

export function peekPendingPanelDeepLink(): PendingStewardPanelDeepLink | null {
  return pendingDeepLink;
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
  return consumed;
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
