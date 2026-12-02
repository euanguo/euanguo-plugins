/**
 * Composable macro sidebar section layout (`top` / `before` / `after` /
 * `bottom` / `hidden`) with polymorphic block variants and sparse KV storage.
 *
 * Mirrors `thread-row-layout.ts` at the sidebar-shell level: every visible
 * region outside the protected main project/workspace/focus list can be
 * reordered across fixed chrome docks (`top`, `bottom`), scrollable list flow
 * (`before`, `after`), or disabled completely (`hidden`).
 */

import {
  SIDEBAR_SECTION_IDS,
  SIDEBAR_SECTION_ZONES,
  type SidebarSectionForm,
  type SidebarSectionId,
  type SidebarSectionZone,
  type StoredSidebarSectionLayout,
} from "../schemas/sidebar-section-layout.ts";

export {
  SIDEBAR_SECTION_IDS,
  SIDEBAR_SECTION_ZONES,
  type SidebarSectionForm,
  type SidebarSectionId,
  type SidebarSectionZone,
  type StoredSidebarSectionLayout,
};

export interface SidebarSectionDefinition {
  readonly id: SidebarSectionId;
  readonly label: string;
  readonly shortLabel: string;
  readonly scopeTag: string | null;
  readonly description: string;
}

export const SIDEBAR_SECTIONS: readonly SidebarSectionDefinition[] = [
  {
    id: "featuresSwitch",
    label: "Features module",
    shortLabel: "Features",
    scopeTag: null,
    description:
      "Top Features | Projects switcher and Feature cockpit surface; hiding also suppresses In-Feature cross-links.",
  },
  {
    id: "pinned",
    label: "Pinned threads",
    shortLabel: "Pinned",
    scopeTag: "Tree & Focus",
    description:
      "Dedicated Pinned section positioned above headers, in scroll flow, or filtered by active group tab.",
  },
  {
    id: "groupTabs",
    label: "Group tabs bar",
    shortLabel: "Group tabs",
    scopeTag: "Projects view",
    description:
      "Horizontal All / Group scope filter tabs with optional toolbar controls.",
  },
  {
    id: "working",
    label: "Active strip",
    shortLabel: "Active",
    scopeTag: "Tree mode",
    description:
      "Live working and needs-you threads collected into a quick strip.",
  },
  {
    id: "snoozed",
    label: "Snoozed shelf",
    shortLabel: "Snoozed",
    scopeTag: null,
    description: "Collapsible shelf for threads waiting on wake timers.",
  },
  {
    id: "settled",
    label: "Settled shelf",
    shortLabel: "Settled",
    scopeTag: null,
    description: "Collapsible shelf for completed and settled threads.",
  },
  {
    id: "modeSwitcher",
    label: "Mode switcher",
    shortLabel: "Mode bar",
    scopeTag: "In View menu too",
    description:
      "Tree | Workspaces | Focus bar; always stays reachable inside View options when hidden.",
  },
] as const;

const SIDEBAR_SECTION_FORMS_MAP: Readonly<
  Partial<Record<SidebarSectionId, readonly SidebarSectionForm[]>>
> = {
  featuresSwitch: ["always", "auto"],
  pinned: ["all-groups", "active-group"],
  groupTabs: ["always", "with-groups"],
  modeSwitcher: ["full", "compact"],
};

const FORM_LABELS_BY_ID: Readonly<
  Partial<Record<SidebarSectionId, Partial<Record<SidebarSectionForm, string>>>>
> = {
  featuresSwitch: {
    always: "Always show switcher",
    auto: "Auto (when Features exist)",
  },
  pinned: {
    "all-groups": "All groups (global shortcuts)",
    "active-group": "Current group tab only",
  },
  groupTabs: {
    always: "Always show strip",
    "with-groups": "Only when groups exist",
  },
  modeSwitcher: {
    full: "Standard bar",
    compact: "Compact bar",
  },
};

export function sidebarSectionFormLabel(
  id: SidebarSectionId,
  form: SidebarSectionForm,
): string {
  return FORM_LABELS_BY_ID[id]?.[form] ?? form;
}

export function sidebarSectionForms(
  id: SidebarSectionId,
): readonly SidebarSectionForm[] {
  return SIDEBAR_SECTION_FORMS_MAP[id] ?? [];
}

const FALLBACK_SECTION_DEFINITION: SidebarSectionDefinition = {
  id: "featuresSwitch",
  label: "Features module",
  shortLabel: "Features",
  scopeTag: null,
  description: "Top Features | Projects switcher and Feature cockpit surface.",
};

export function sidebarSectionMeta(
  id: SidebarSectionId,
): SidebarSectionDefinition {
  return (
    SIDEBAR_SECTIONS.find((section) => section.id === id) ??
    FALLBACK_SECTION_DEFINITION
  );
}

export interface SidebarSectionToken {
  readonly id: SidebarSectionId;
  readonly form: SidebarSectionForm | null;
}

export type SidebarSectionLayout = Readonly<
  Record<SidebarSectionZone, readonly SidebarSectionToken[]>
>;

type MutableSectionLayout = Record<SidebarSectionZone, SidebarSectionToken[]>;
type DefaultStoredSectionLayout = Readonly<
  Record<SidebarSectionZone, readonly string[]>
>;

export const DEFAULT_STORED_SECTION_LAYOUT: DefaultStoredSectionLayout = {
  top: ["featuresSwitch:always", "pinned:all-groups", "groupTabs:always"],
  before: [],
  after: ["snoozed", "settled"],
  bottom: ["modeSwitcher:full"],
  hidden: ["working"],
};

const VALID_SECTION_IDS = new Set<string>(SIDEBAR_SECTION_IDS);

function parseSectionToken(raw: string): SidebarSectionToken | null {
  const [rawId, rawForm] = raw.split(":", 2);
  if (rawId === undefined || !VALID_SECTION_IDS.has(rawId)) return null;
  const id = rawId as SidebarSectionId;
  const allowed = SIDEBAR_SECTION_FORMS_MAP[id];
  if (allowed === undefined) {
    return { id, form: null };
  }
  const matched =
    rawForm !== undefined
      ? allowed.find((candidate) => candidate === rawForm)
      : undefined;
  return {
    id,
    form: matched ?? allowed[0] ?? null,
  };
}

function serializeSectionToken(token: SidebarSectionToken): string {
  return token.form !== null ? `${token.id}:${token.form}` : token.id;
}

/**
 * Resolves a stored sparse macro sidebar layout against defaults without duplicating
 * sections or losing newly added section definitions in future updates.
 */
export function resolveSidebarSectionLayout(
  stored: StoredSidebarSectionLayout | undefined | null,
  defaults: DefaultStoredSectionLayout = DEFAULT_STORED_SECTION_LAYOUT,
): SidebarSectionLayout {
  const source = stored ?? {};
  const placed = new Set<SidebarSectionId>();
  const layout: MutableSectionLayout = {
    top: [],
    before: [],
    after: [],
    bottom: [],
    hidden: [],
  };

  const place = (zone: SidebarSectionZone, token: SidebarSectionToken) => {
    if (placed.has(token.id)) return;
    placed.add(token.id);
    layout[zone].push(token);
  };

  const hasStoredZones = SIDEBAR_SECTION_ZONES.some(
    (zone) => Array.isArray(source[zone]) && (source[zone]?.length ?? 0) > 0,
  );

  for (const zone of SIDEBAR_SECTION_ZONES) {
    const entries = hasStoredZones ? (source[zone] ?? []) : defaults[zone];
    for (const raw of entries) {
      if (typeof raw !== "string") continue;
      const token = parseSectionToken(raw);
      if (token !== null) place(zone, token);
    }
  }

  // Forward compatibility: any omitted section inherits its default zone cleanly.
  for (const zone of SIDEBAR_SECTION_ZONES) {
    for (const raw of defaults[zone]) {
      const token = parseSectionToken(raw);
      if (token !== null) place(zone, token);
    }
  }

  return layout;
}

export const DEFAULT_SIDEBAR_SECTION_LAYOUT: SidebarSectionLayout =
  resolveSidebarSectionLayout({});

function toStoredZones(layout: SidebarSectionLayout): StoredSidebarSectionLayout {
  return {
    top: layout.top.map(serializeSectionToken),
    before: layout.before.map(serializeSectionToken),
    after: layout.after.map(serializeSectionToken),
    bottom: layout.bottom.map(serializeSectionToken),
    hidden: layout.hidden.map(serializeSectionToken),
  };
}

export function isDefaultSidebarSectionLayout(
  layout: SidebarSectionLayout,
  defaults: DefaultStoredSectionLayout = DEFAULT_STORED_SECTION_LAYOUT,
): boolean {
  const actual = toStoredZones(layout);
  const expected = toStoredZones(resolveSidebarSectionLayout({}, defaults));
  return SIDEBAR_SECTION_ZONES.every(
    (zone) => (actual[zone] ?? []).join() === (expected[zone] ?? []).join(),
  );
}

/** Stores default layouts sparsely as `{}`. */
export function storedSidebarSectionLayout(
  layout: SidebarSectionLayout,
  defaults: DefaultStoredSectionLayout = DEFAULT_STORED_SECTION_LAYOUT,
): StoredSidebarSectionLayout {
  return isDefaultSidebarSectionLayout(layout, defaults)
    ? {}
    : toStoredZones(layout);
}

/** Validates and normalizes untrusted stored macro section layout objects. */
export function normalizeStoredSidebarSectionLayout(
  raw: unknown,
): StoredSidebarSectionLayout | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  for (const zone of SIDEBAR_SECTION_ZONES) {
    const value = candidate[zone];
    if (value !== undefined) {
      if (!Array.isArray(value)) return null;
      for (const entry of value) {
        if (typeof entry !== "string") return null;
      }
    }
  }
  return storedSidebarSectionLayout(
    resolveSidebarSectionLayout(candidate as StoredSidebarSectionLayout),
  );
}

export function sameStoredSidebarSectionLayout(
  left: StoredSidebarSectionLayout,
  right: StoredSidebarSectionLayout,
): boolean {
  const a = toStoredZones(resolveSidebarSectionLayout(left));
  const b = toStoredZones(resolveSidebarSectionLayout(right));
  return SIDEBAR_SECTION_ZONES.every(
    (zone) => (a[zone] ?? []).join() === (b[zone] ?? []).join(),
  );
}

export function findSidebarSectionPlacement(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
): {
  readonly zone: SidebarSectionZone;
  readonly index: number;
  readonly token: SidebarSectionToken;
} {
  for (const zone of SIDEBAR_SECTION_ZONES) {
    const index = layout[zone].findIndex((token) => token.id === id);
    const token = layout[zone][index];
    if (token !== undefined) return { zone, index, token };
  }
  const fallback = layout.hidden.find((t) => t.id === id) ?? {
    id,
    form: sidebarSectionForms(id)[0] ?? null,
  };
  return { zone: "hidden", index: 0, token: fallback };
}

export function isSidebarSectionVisible(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
): boolean {
  return findSidebarSectionPlacement(layout, id).zone !== "hidden";
}

export function sidebarSectionForm(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
): SidebarSectionForm | null {
  return findSidebarSectionPlacement(layout, id).token.form;
}

export function moveSidebarSection(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
  zone: SidebarSectionZone,
  index: number,
): SidebarSectionLayout {
  const current = findSidebarSectionPlacement(layout, id);
  const next: MutableSectionLayout = {
    top: layout.top.filter((token) => token.id !== id),
    before: layout.before.filter((token) => token.id !== id),
    after: layout.after.filter((token) => token.id !== id),
    bottom: layout.bottom.filter((token) => token.id !== id),
    hidden: layout.hidden.filter((token) => token.id !== id),
  };
  const target = next[zone];
  const clamped = Math.max(0, Math.min(index, target.length));
  target.splice(clamped, 0, current.token);
  return next;
}

export function setSidebarSectionForm(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
  form: SidebarSectionForm,
): SidebarSectionLayout {
  const allowed = SIDEBAR_SECTION_FORMS_MAP[id];
  if (allowed === undefined || !allowed.includes(form)) return layout;
  const current = findSidebarSectionPlacement(layout, id);
  if (current.token.form === form) return layout;
  const updated: SidebarSectionToken = { id, form };
  return {
    top: layout.top.map((t) => (t.id === id ? updated : t)),
    before: layout.before.map((t) => (t.id === id ? updated : t)),
    after: layout.after.map((t) => (t.id === id ? updated : t)),
    bottom: layout.bottom.map((t) => (t.id === id ? updated : t)),
    hidden: layout.hidden.map((t) => (t.id === id ? updated : t)),
  };
}

/** Toggle visibility of a macro section block, preserving/restoring its default zone when re-enabled. */
export function setSidebarSectionVisible(
  layout: SidebarSectionLayout,
  id: SidebarSectionId,
  visible: boolean,
): SidebarSectionLayout {
  const current = findSidebarSectionPlacement(layout, id);
  if (visible && current.zone !== "hidden") return layout;
  if (!visible && current.zone === "hidden") return layout;
  if (!visible) {
    return moveSidebarSection(layout, id, "hidden", layout.hidden.length);
  }
  const def = findSidebarSectionPlacement(DEFAULT_SIDEBAR_SECTION_LAYOUT, id);
  const restoreZone: SidebarSectionZone =
    def.zone !== "hidden" ? def.zone : "before";
  const restoreIndex =
    def.zone !== "hidden"
      ? Math.min(def.index, layout[restoreZone].length)
      : layout[restoreZone].length;
  return moveSidebarSection(layout, id, restoreZone, restoreIndex);
}

export type PinnedSectionScope = "off" | "all-groups" | "active-group";

export function featuresSurfaceModeFromLayout(
  layout: SidebarSectionLayout,
): "always" | "auto" | "off" {
  const placement = findSidebarSectionPlacement(layout, "featuresSwitch");
  if (placement.zone === "hidden") return "off";
  return placement.token.form === "auto" ? "auto" : "always";
}

export function pinnedScopeFromLayout(
  layout: SidebarSectionLayout,
): PinnedSectionScope {
  const placement = findSidebarSectionPlacement(layout, "pinned");
  if (placement.zone === "hidden") return "off";
  return placement.token.form === "active-group"
    ? "active-group"
    : "all-groups";
}

export function groupTabsVisibilityFromLayout(
  layout: SidebarSectionLayout,
): "off" | "always" | "with-groups" {
  const placement = findSidebarSectionPlacement(layout, "groupTabs");
  if (placement.zone === "hidden") return "off";
  return placement.token.form === "with-groups" ? "with-groups" : "always";
}

export function modeSwitcherStyleFromLayout(
  layout: SidebarSectionLayout,
): "off" | "full" | "compact" {
  const placement = findSidebarSectionPlacement(layout, "modeSwitcher");
  if (placement.zone === "hidden") return "off";
  return placement.token.form === "compact" ? "compact" : "full";
}
