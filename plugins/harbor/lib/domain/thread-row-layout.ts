/**
 * Composable lane-based sidebar thread row layout (`top` / `middle` / `bottom` /
 * `hidden`) with polymorphic item forms, repeatable spacers, and sparse
 * forward-compatible persistence.
 *
 * Kept pure (no React or SDK runtime) so both backend KV validation/presets
 * and frontend row rendering + Studio editor share exact layout rules.
 */

import {
  SIDEBAR_ROW_COLLAPSIBLE_LINES,
  SIDEBAR_ROW_LINES,
} from "./constants.ts";
import type {
  SidebarRowCollapsibleLine,
  SidebarRowItemForm,
  SidebarRowItemId,
  SidebarRowLine,
  StoredSidebarRowLayout,
} from "../schemas/thread-row-layout.ts";

export {
  SIDEBAR_ROW_COLLAPSIBLE_LINES,
  SIDEBAR_ROW_LINES,
  type SidebarRowCollapsibleLine,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLine,
  type StoredSidebarRowLayout,
};

export interface SidebarRowItemDefinition {
  readonly id: SidebarRowItemId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

/** Stable stored item ids — never rename keys once saved in client KV. */
export const SIDEBAR_ROW_ITEMS: readonly SidebarRowItemDefinition[] = [
  {
    id: "status",
    label: "Status indicator",
    shortLabel: "Status",
    description: "Colored dot or state glyph showing active/waiting/unread.",
  },
  {
    id: "pin",
    label: "Pin badge",
    shortLabel: "Pin",
    description: "Pin marker and hover quick-pin button.",
  },
  {
    id: "title",
    label: "Thread title",
    shortLabel: "Title",
    description: "Conversation title (required; stays on one line or wraps).",
  },
  {
    id: "time",
    label: "Time & status",
    shortLabel: "Time",
    description: "Elapsed duration, relative timestamp, or text status badge.",
  },
  {
    id: "project",
    label: "Project badge",
    shortLabel: "Project",
    description: "Compact project pill in cross-project views or every row.",
  },
  {
    id: "branch",
    label: "Branch & worktree",
    shortLabel: "Branch",
    description: "Git branch pill or compact worktree glyph.",
  },
  {
    id: "conflict",
    label: "Conflict warning",
    shortLabel: "Conflict",
    description: "Shared-workspace concurrency warning glyph.",
  },
  {
    id: "host",
    label: "Machine / host",
    shortLabel: "Host",
    description: "Device badge for remote machines or every environment.",
  },
  {
    id: "diff",
    label: "Diff counts",
    shortLabel: "Diff",
    description: "Uncommitted insertions and deletions (+N -M).",
  },
  {
    id: "pullRequest",
    label: "Pull request",
    shortLabel: "PR",
    description: "Linked pull request number and check state glyph.",
  },
  {
    id: "subagents",
    label: "Running subagents",
    shortLabel: "Subagents",
    description: "Active background helper counter inside a turn.",
  },
  {
    id: "children",
    label: "Child threads",
    shortLabel: "Children",
    description: "Child thread disclosure chip or compact count badge.",
  },
  {
    id: "provider",
    label: "AI provider",
    shortLabel: "Provider",
    description: "Coding agent harness icon.",
  },
  {
    id: "spacer",
    label: "Spacer",
    shortLabel: "Spacer",
    description: "Flexible whitespace pushing neighboring items apart.",
  },
] as const;

const SIDEBAR_ROW_ITEM_FORMS: Readonly<
  Partial<Record<SidebarRowItemId, readonly SidebarRowItemForm[]>>
> = {
  status: ["dot", "icon"],
  title: ["truncate", "wrap"],
  project: ["cross-project", "always"],
  branch: ["wide", "compact"],
  host: ["remote-icon", "remote", "icon", "always"],
  children: ["tree", "chip"],
  time: ["smart", "always", "time-only"],
};

export const SIDEBAR_ROW_FORM_LABELS: Readonly<
  Record<SidebarRowItemForm, string>
> = {
  dot: "Colored dot",
  icon: "Icon only",
  truncate: "One line",
  wrap: "Wrap two lines",
  "cross-project": "Cross-project only",
  always: "Always show",
  wide: "Icon and name",
  compact: "Compact",
  "remote-icon": "Remote · icon only",
  remote: "Remote · icon & name",
  tree: "Expandable tree",
  chip: "Count pill only",
  smart: "Smart (hide redundant)",
  "time-only": "Time / duration only",
};

/** Contextual form labels when `"icon"` means slightly different things. */
export function sidebarRowFormLabel(
  itemId: SidebarRowItemId,
  form: SidebarRowItemForm,
): string {
  if (itemId === "status" && form === "icon") return "Status glyph";
  if (itemId === "host" && form === "icon") return "All machines · icon only";
  if (itemId === "host" && form === "always") return "All machines · icon & name";
  if (itemId === "branch" && form === "compact") return "Icon only";
  if (itemId === "time" && form === "always") return "Always show text";
  return SIDEBAR_ROW_FORM_LABELS[form];
}

export function sidebarRowItemForms(
  id: SidebarRowItemId,
): readonly SidebarRowItemForm[] {
  return SIDEBAR_ROW_ITEM_FORMS[id] ?? [];
}

const FALLBACK_ITEM_DEFINITION: SidebarRowItemDefinition = {
  id: "title",
  label: "Title",
  shortLabel: "Title",
  description: "Thread title.",
};

export function sidebarRowItemMeta(
  id: SidebarRowItemId,
): SidebarRowItemDefinition {
  return (
    SIDEBAR_ROW_ITEMS.find((item) => item.id === id) ??
    FALLBACK_ITEM_DEFINITION
  );
}

export interface SidebarRowToken {
  readonly id: SidebarRowItemId;
  readonly form: SidebarRowItemForm | null;
  /** Unique within a layout so multiple spacers can be dragged independently. */
  readonly key: string;
}

export type SidebarRowLayout = Readonly<
  Record<SidebarRowLine, readonly SidebarRowToken[]>
> & {
  readonly keepLines: readonly SidebarRowCollapsibleLine[];
};

type MutableLayout = Record<SidebarRowLine, SidebarRowToken[]> & {
  keepLines: SidebarRowCollapsibleLine[];
};

type DefaultStoredLayout = Readonly<
  Record<SidebarRowLine, readonly string[]>
> & {
  readonly keep?: readonly SidebarRowCollapsibleLine[];
};

/**
 * Harbor default 2-line detailed thread card layout:
 * - Top: `[status] [pin] [title] <spacer> [time]`
 * - Middle: empty (collapses unless user drags items or switches to 3-line)
 * - Bottom: `[project] [branch] [conflict] [host] <spacer> [diff] [pullRequest] [subagents] [children] [provider]`
 */
export const DEFAULT_STORED_ROW_LAYOUT: DefaultStoredLayout = {
  top: ["status:dot", "pin", "title:truncate", "spacer", "time:smart"],
  middle: [],
  bottom: [
    "project:cross-project",
    "branch:wide",
    "conflict",
    "host:remote-icon",
    "spacer",
    "diff",
    "pullRequest",
    "subagents",
    "children:tree",
    "provider",
  ],
  hidden: [],
  keep: [],
};

const VALID_ITEM_IDS = new Set<string>(
  SIDEBAR_ROW_ITEMS.map((item) => item.id),
);
const FORM_BY_ITEM = SIDEBAR_ROW_ITEM_FORMS;

function parseToken(raw: string): Omit<SidebarRowToken, "key"> | null {
  const [rawId, rawForm] = raw.split(":", 2);
  if (rawId === undefined || !VALID_ITEM_IDS.has(rawId)) return null;
  const id = rawId as SidebarRowItemId;
  const allowedForms = FORM_BY_ITEM[id];
  if (allowedForms === undefined) {
    return { id, form: null };
  }
  const matchedForm =
    rawForm !== undefined
      ? allowedForms.find((candidate) => candidate === rawForm)
      : undefined;
  return {
    id,
    form: matchedForm ?? allowedForms[0] ?? null,
  };
}

function serializeToken(token: SidebarRowToken): string {
  return token.form !== null ? `${token.id}:${token.form}` : token.id;
}

/**
 * Resolves a stored sparse layout against defaults so corrupt data cannot duplicate
 * items, hide the required title, or lose newly added item types in upgrades.
 */
export function resolveSidebarRowLayout(
  stored: StoredSidebarRowLayout | undefined | null,
  defaults: DefaultStoredLayout = DEFAULT_STORED_ROW_LAYOUT,
): SidebarRowLayout {
  const source = stored ?? {};
  const placed = new Set<SidebarRowItemId>();
  let spacerIndex = 0;

  const layout: MutableLayout = {
    top: [],
    middle: [],
    bottom: [],
    hidden: [],
    keepLines: [],
  };

  const place = (
    line: SidebarRowLine,
    token: Omit<SidebarRowToken, "key">,
  ) => {
    if (token.id === "spacer") {
      if (line !== "hidden") {
        layout[line].push({ ...token, key: `spacer-${spacerIndex++}` });
      }
      return;
    }
    if (placed.has(token.id)) return;
    placed.add(token.id);
    const targetLine: SidebarRowLine =
      token.id === "title" && line === "hidden" ? "middle" : line;
    layout[targetLine].push({
      ...token,
      key: token.id,
    });
  };

  const hasStoredLines = SIDEBAR_ROW_LINES.some(
    (line) => Array.isArray(source[line]) && (source[line]?.length ?? 0) > 0,
  );
  const keepSource = hasStoredLines ? source.keep : defaults.keep;
  layout.keepLines = keepSource?.some(
    (line) => line === "middle" || line === "bottom",
  )
    ? ["middle", "bottom"]
    : [];

  for (const line of SIDEBAR_ROW_LINES) {
    const entries = hasStoredLines ? (source[line] ?? []) : defaults[line];
    for (const raw of entries) {
      if (typeof raw !== "string") continue;
      const token = parseToken(raw);
      if (token !== null) place(line, token);
    }
  }

  // Forward compatibility: any unmentioned item takes its default line cleanly.
  for (const line of SIDEBAR_ROW_LINES) {
    for (const raw of defaults[line]) {
      const token = parseToken(raw);
      if (token !== null && token.id !== "spacer") {
        place(line, token);
      }
    }
  }

  return layout;
}

export const DEFAULT_SIDEBAR_ROW_LAYOUT: SidebarRowLayout =
  resolveSidebarRowLayout({});

function toStoredLines(layout: SidebarRowLayout): StoredSidebarRowLayout {
  return {
    top: layout.top.map(serializeToken),
    middle: layout.middle.map(serializeToken),
    bottom: layout.bottom.map(serializeToken),
    hidden: layout.hidden.map(serializeToken),
    keep: [...layout.keepLines],
  };
}

export function isDefaultSidebarRowLayout(
  layout: SidebarRowLayout,
  defaults: DefaultStoredLayout = DEFAULT_STORED_ROW_LAYOUT,
): boolean {
  const actual = toStoredLines(layout);
  const expected = toStoredLines(resolveSidebarRowLayout({}, defaults));
  if ((actual.keep ?? []).join() !== (expected.keep ?? []).join()) {
    return false;
  }
  return SIDEBAR_ROW_LINES.every(
    (line) => (actual[line] ?? []).join() === (expected[line] ?? []).join(),
  );
}

/** Stores equal-to-default layouts sparsely as `{}` for clean future upgrades. */
export function storedSidebarRowLayout(
  layout: SidebarRowLayout,
  defaults: DefaultStoredLayout = DEFAULT_STORED_ROW_LAYOUT,
): StoredSidebarRowLayout {
  return isDefaultSidebarRowLayout(layout, defaults)
    ? {}
    : toStoredLines(layout);
}

/** Validates and normalizes untrusted stored row layout objects (for KV storage). */
export function normalizeStoredSidebarRowLayout(
  raw: unknown,
): StoredSidebarRowLayout | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  for (const line of SIDEBAR_ROW_LINES) {
    const value = candidate[line];
    if (value !== undefined) {
      if (!Array.isArray(value)) return null;
      for (const entry of value) {
        if (typeof entry !== "string") return null;
      }
    }
  }
  if (candidate.keep !== undefined) {
    if (!Array.isArray(candidate.keep)) return null;
    for (const entry of candidate.keep) {
      if (entry !== "middle" && entry !== "bottom") return null;
    }
  }
  return storedSidebarRowLayout(
    resolveSidebarRowLayout(candidate as StoredSidebarRowLayout),
  );
}

export function sameStoredSidebarRowLayout(
  left: StoredSidebarRowLayout,
  right: StoredSidebarRowLayout,
): boolean {
  const a = toStoredLines(resolveSidebarRowLayout(left));
  const b = toStoredLines(resolveSidebarRowLayout(right));
  if ((a.keep ?? []).join() !== (b.keep ?? []).join()) return false;
  return SIDEBAR_ROW_LINES.every(
    (line) => (a[line] ?? []).join() === (b[line] ?? []).join(),
  );
}

export function findSidebarRowToken(
  layout: SidebarRowLayout,
  key: string,
): {
  readonly line: SidebarRowLine;
  readonly index: number;
  readonly token: SidebarRowToken;
} | null {
  for (const line of SIDEBAR_ROW_LINES) {
    const index = layout[line].findIndex((token) => token.key === key);
    const token = layout[line][index];
    if (token !== undefined) return { line, index, token };
  }
  return null;
}

function cloneMutable(layout: SidebarRowLayout): MutableLayout {
  return {
    top: [...layout.top],
    middle: [...layout.middle],
    bottom: [...layout.bottom],
    hidden: [...layout.hidden],
    keepLines: [...layout.keepLines],
  };
}

function withoutToken(
  layout: SidebarRowLayout,
  key: string,
): MutableLayout {
  const next = cloneMutable(layout);
  for (const line of SIDEBAR_ROW_LINES) {
    next[line] = next[line].filter((token) => token.key !== key);
  }
  return next;
}

function reindexSpacers(layout: MutableLayout): SidebarRowLayout {
  let spacerIndex = 0;
  for (const line of ["top", "middle", "bottom"] as const) {
    layout[line] = layout[line].map((token) =>
      token.id === "spacer"
        ? { ...token, key: `spacer-${spacerIndex++}` }
        : token,
    );
  }
  return layout;
}

/**
 * Moves a token to `index` inside `line`; dropping a `spacer` in `hidden` removes it,
 * and dropping `title` into `hidden` is a guarded no-op.
 */
export function moveSidebarRowToken(
  layout: SidebarRowLayout,
  key: string,
  line: SidebarRowLine,
  index: number,
): SidebarRowLayout {
  const found = findSidebarRowToken(layout, key);
  if (!found || (found.token.id === "title" && line === "hidden")) {
    return layout;
  }
  const next = withoutToken(layout, key);
  if (found.token.id === "spacer" && line === "hidden") {
    return reindexSpacers(next);
  }
  const clampedIndex = Math.max(0, Math.min(index, next[line].length));
  next[line].splice(clampedIndex, 0, found.token);
  return reindexSpacers(next);
}

/** Inserts a new unique flexible spacer on `"top" | "middle" | "bottom"`. */
export function insertSidebarRowSpacer(
  layout: SidebarRowLayout,
  line: Exclude<SidebarRowLine, "hidden">,
  index: number,
): { readonly layout: SidebarRowLayout; readonly key: string } {
  const existingSpacers =
    layout.top.filter((t) => t.id === "spacer").length +
    layout.middle.filter((t) => t.id === "spacer").length +
    layout.bottom.filter((t) => t.id === "spacer").length;
  const tempKey = `spacer-new-${existingSpacers}`;
  const next = cloneMutable(layout);
  const clamped = Math.max(0, Math.min(index, next[line].length));
  next[line].splice(clamped, 0, { id: "spacer", form: null, key: tempKey });
  const normalized = reindexSpacers(next);
  const inserted = normalized[line][clamped]?.key ?? `spacer-${clamped}`;
  return { layout: normalized, key: inserted };
}

export function setSidebarRowTokenForm(
  layout: SidebarRowLayout,
  key: string,
  form: SidebarRowItemForm,
): SidebarRowLayout {
  const found = findSidebarRowToken(layout, key);
  if (!found) return layout;
  const allowed = sidebarRowItemForms(found.token.id);
  if (!allowed.includes(form)) return layout;
  const next = cloneMutable(layout);
  next[found.line][found.index] = { ...found.token, form };
  return next;
}

export function setSidebarRowLineKept(
  layout: SidebarRowLayout,
  line: SidebarRowCollapsibleLine,
  kept: boolean,
): SidebarRowLayout {
  const has = layout.keepLines.includes(line);
  if (has === kept) return layout;
  const next = cloneMutable(layout);
  next.keepLines = kept
    ? [...next.keepLines, line].sort()
    : next.keepLines.filter((entry) => entry !== line);
  return next;
}

/** Query helpers for sidebar rows & workspace/tree models. */
export function findSidebarRowItemPlacement(
  layout: SidebarRowLayout,
  id: Exclude<SidebarRowItemId, "spacer">,
): {
  readonly line: SidebarRowLine;
  readonly visible: boolean;
  readonly form: SidebarRowItemForm | null;
} {
  for (const line of SIDEBAR_ROW_LINES) {
    const token = layout[line].find((entry) => entry.id === id);
    if (token !== undefined) {
      return { line, visible: line !== "hidden", form: token.form };
    }
  }
  return { line: "hidden", visible: false, form: null };
}

export function isSidebarRowItemVisible(
  layout: SidebarRowLayout,
  id: Exclude<SidebarRowItemId, "spacer">,
): boolean {
  return findSidebarRowItemPlacement(layout, id).visible;
}

export function getSidebarRowItemForm(
  layout: SidebarRowLayout,
  id: Exclude<SidebarRowItemId, "spacer">,
): SidebarRowItemForm | null {
  return findSidebarRowItemPlacement(layout, id).form;
}

export function isSidebarRowCompact(layout: SidebarRowLayout): boolean {
  const nonSpacerCount = (line: readonly SidebarRowToken[]) =>
    line.some((token) => token.id !== "spacer");
  return (
    !nonSpacerCount(layout.middle) &&
    !nonSpacerCount(layout.bottom) &&
    layout.keepLines.length === 0
  );
}

/** Helper used by Quick Composer to toggle an item cleanly in/out of Hidden. */
export function toggleSidebarRowItemVisibility(
  layout: SidebarRowLayout,
  id: Exclude<SidebarRowItemId, "spacer">,
  visible: boolean,
  preferredLine: Exclude<SidebarRowLine, "hidden"> = "bottom",
): SidebarRowLayout {
  if (id === "title") return layout;
  const placement = findSidebarRowItemPlacement(layout, id);
  if (placement.visible === visible) return layout;
  if (!visible) {
    return moveSidebarRowToken(layout, id, "hidden", Number.POSITIVE_INFINITY);
  }
  // Place before trailing time token if dropping on top, otherwise before spacer/end.
  const targetTokens = layout[preferredLine];
  if (preferredLine === "top") {
    const timeIndex = targetTokens.findIndex((t) => t.id === "time");
    return moveSidebarRowToken(
      layout,
      id,
      "top",
      timeIndex >= 0 ? timeIndex : targetTokens.length,
    );
  }
  return moveSidebarRowToken(
    layout,
    id,
    preferredLine,
    Number.POSITIVE_INFINITY,
  );
}
