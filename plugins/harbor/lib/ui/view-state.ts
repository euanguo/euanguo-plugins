/**
 * The sidebar's remembered view.
 *
 * bb restores the route — which thread is open — but nothing about the shape
 * the user left the tree in. Without this, every launch drops the user back on
 * "All" with every group and project expanded, which is the one thing a
 * project-first sidebar must not do: the tree is the user's filing system, and
 * a filing system that forgets where you were is worse than no nesting at all.
 *
 * Only the user's own choices are stored, never derived state. A project with
 * no entry is expanded; a workspace with no entry is collapsed; a thread family
 * with no entry falls back to the preference default. That keeps the store
 * small, and it means a preference change still applies to everything the user
 * has not touched by hand.
 */

import {
  THREAD_FILTER_PRESETS,
  type ThreadFilterPreset,
} from "../domain/thread-management.ts";
import {
  DEFAULT_FEATURE_SORT,
  FEATURE_FILTER_PRESETS,
  FEATURE_SORT_MODES,
  type FeatureFilterPreset,
  type FeatureSortMode,
} from "../domain/feature-view.ts";
import type { GroupScope } from "../domain/groups.ts";

export const VIEW_STATE_STORAGE_KEY = "bb.harbor.view-state.v2";
export const ALL_SCOPE_KEY = "__all__";
export const UNGROUPED_SCOPE_KEY = "__ungrouped__";

/** Collapse key for a `By machine` section, kept distinct from user group ids. */
export function machineSectionCollapseKey(sectionId: string | null): string {
  return `machine:${sectionId ?? "__unknown_machine__"}`;
}

/** The Pinned section folds independently of projects and other groups. */
export function pinnedSectionCollapseKey(): string {
  return "__pinned_section__";
}

/** Collapse key for the optional Working strip in Tree mode. */
export function workingSectionCollapseKey(): string {
  return "__working_section__";
}

/** Collapse key for the collapsible Bots section in Tree & Workspaces modes. */
export function botsSectionCollapseKey(): string {
  return "__bots_section__";
}

/** Collapse key for one Focus mode lane (`attention`, `working`, `recent`). */
export function focusLaneCollapseKey(laneId: string): string {
  return `focus:${laneId}`;
}

/**
 * Which list the sidebar is showing.
 *
 * Features and projects are two things a user looks for, and neither is a
 * filter over the other: a feature is the work, a project is where the work
 * happens.
 */
export const SIDEBAR_SURFACES = ["features", "projects"] as const;
export type SidebarSurface = (typeof SIDEBAR_SURFACES)[number];

export const DEFAULT_SIDEBAR_SURFACE: SidebarSurface = "projects";

const MAX_IDS = 2_000;
const MAX_ID_LENGTH = 1024;
const MAX_RAW_LENGTH = 512_000;
const SAFE_ID = /^[^\u0000-\u001F\u007F]+$/;

export interface HarborViewState {
  /** Features or projects: the list above the tree, not a filter in it. */
  readonly surface: SidebarSurface;
  /** `groupScopeKey` of the selected scope. */
  readonly scope: string;
  readonly filter: ThreadFilterPreset;
  /** Filter preset owned exclusively by the Features surface. */
  readonly featureFilter: FeatureFilterPreset;
  /** Ordering lens owned exclusively by the Features surface. */
  readonly featureSort: FeatureSortMode;
  /** Pinned active features shown first in explicit pin order. */
  readonly pinnedFeatures: readonly string[];
  /** Group ids the user collapsed. Ungrouped uses its own sentinel key. */
  readonly collapsedGroups: readonly string[];
  readonly collapsedProjects: readonly string[];
  /** Workspace keys the user opened; collapsed is the default. */
  readonly expandedWorkspaces: readonly string[];
  /** Thread families the user expanded or collapsed against the default. */
  readonly expandedFamilies: readonly string[];
  readonly collapsedFamilies: readonly string[];
  /**
   * Projects whose archived shelf the user turned on.
   *
   * Per project rather than global, and per browser rather than on the server,
   * because it is a view choice about one project's list — the same kind of thing
   * as which of its worktrees are folded. The archive itself is bb's, and this
   * does not touch it.
   */
  readonly archivedProjects: readonly string[];
  /**
   * Features the user opened, where collapsed is the default across both views
   * so active conversations in the feature root stay compact.
   */
  readonly expandedFeatures: readonly string[];
  /** Projects whose inactive worktrees tier is expanded (default collapsed). */
  readonly expandedInactiveProjects: readonly string[];
  readonly parkedFeaturesOpen: boolean;
  readonly snoozedOpen: boolean;
  readonly settledOpen: boolean;
}

export interface ViewStateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function defaultViewState(): HarborViewState {
  return {
    surface: DEFAULT_SIDEBAR_SURFACE,
    scope: ALL_SCOPE_KEY,
    filter: "all",
    featureFilter: "all",
    featureSort: DEFAULT_FEATURE_SORT,
    pinnedFeatures: [],
    collapsedGroups: [],
    collapsedProjects: [],
    expandedWorkspaces: [],
    expandedFamilies: [],
    collapsedFamilies: [],
    archivedProjects: [],
    expandedFeatures: [],
    expandedInactiveProjects: [],
    parkedFeaturesOpen: false,
    snoozedOpen: false,
    settledOpen: false,
  };
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    SAFE_ID.test(value)
  );
}

/**
 * One stored id list, or the empty list.
 *
 * Missing is normal — a record written before a field existed simply has no
 * entry for it — and so is a list this build cannot use. Both mean the same
 * thing to the caller: nothing was remembered here, so the row's own default
 * applies. Falling back per field rather than discarding the whole record is
 * what keeps a stale file from silently resetting a view the user still has.
 */
function readIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_IDS) return [];
  if (!value.every(validId)) return [];
  return [...new Set(value)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function decodeViewState(raw: string | null): HarborViewState {
  const fallback = defaultViewState();
  if (raw === null || raw.length > MAX_RAW_LENGTH) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!isRecord(parsed) || parsed.version !== 2) return fallback;

  const collapsedFamilies = readIds(parsed.collapsedFamilies);
  const expandedFamilies = readIds(parsed.expandedFamilies).filter(
    (id) => !collapsedFamilies.includes(id),
  );

  const filter = THREAD_FILTER_PRESETS.includes(
    parsed.filter as ThreadFilterPreset,
  )
    ? (parsed.filter as ThreadFilterPreset)
    : fallback.filter;

  const featureFilter = FEATURE_FILTER_PRESETS.includes(
    parsed.featureFilter as FeatureFilterPreset,
  )
    ? (parsed.featureFilter as FeatureFilterPreset)
    : fallback.featureFilter;

  const featureSort = FEATURE_SORT_MODES.includes(
    parsed.featureSort as FeatureSortMode,
  )
    ? (parsed.featureSort as FeatureSortMode)
    : fallback.featureSort;

  return {
    surface:
      parsed.surface === "features" ? "features" : DEFAULT_SIDEBAR_SURFACE,
    scope: validId(parsed.scope) ? parsed.scope : fallback.scope,
    filter,
    featureFilter,
    featureSort,
    pinnedFeatures: readIds(parsed.pinnedFeatures),
    collapsedGroups: readIds(parsed.collapsedGroups),
    collapsedProjects: readIds(parsed.collapsedProjects),
    expandedWorkspaces: readIds(parsed.expandedWorkspaces),
    // A family the user both expanded and collapsed is contradictory; the
    // collapse wins, because hiding something by accident is recoverable and
    // showing something the user put away is the worse surprise.
    expandedFamilies,
    collapsedFamilies,
    // A project whose shelf the user turned on, and which this build no longer
    // knows, simply stops being drawn: the read is per field, like every other
    // list here.
    archivedProjects: readIds(parsed.archivedProjects),
    expandedFeatures: readIds(parsed.expandedFeatures),
    expandedInactiveProjects: readIds(parsed.expandedInactiveProjects),
    parkedFeaturesOpen: parsed.parkedFeaturesOpen === true,
    snoozedOpen: parsed.snoozedOpen === true,
    settledOpen: parsed.settledOpen === true,
  };
}

export function readViewState(
  storage: ViewStateStorage | null = browserStorage(),
): HarborViewState {
  if (storage === null) return defaultViewState();
  try {
    return decodeViewState(storage.getItem(VIEW_STATE_STORAGE_KEY));
  } catch {
    return defaultViewState();
  }
}

export function writeViewState(
  state: HarborViewState,
  storage: ViewStateStorage | null = browserStorage(),
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(
      VIEW_STATE_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        surface: state.surface,
        scope: state.scope,
        filter: state.filter,
        featureFilter: state.featureFilter,
        featureSort: state.featureSort,
        pinnedFeatures: [...state.pinnedFeatures],
        collapsedGroups: [...state.collapsedGroups],
        collapsedProjects: [...state.collapsedProjects],
        expandedWorkspaces: [...state.expandedWorkspaces],
        expandedFamilies: [...state.expandedFamilies],
        collapsedFamilies: [...state.collapsedFamilies],
        archivedProjects: [...state.archivedProjects],
        expandedFeatures: [...state.expandedFeatures],
        expandedInactiveProjects: [...state.expandedInactiveProjects],
        parkedFeaturesOpen: state.parkedFeaturesOpen,
        snoozedOpen: state.snoozedOpen,
        settledOpen: state.settledOpen,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/** Add or remove one id from a stored list, preserving the existing order. */
/**
 * Every key a worktree row has to be cleared under to be folded away.
 *
 * A row answers to its own key and to each environment id it was once known by
 * — `workspaceRefOf` reads both, because workspaces were identified by
 * environment before they were identified by path. Folding therefore has to
 * write both: clearing only the current key left a row expanded under an older
 * one expanded for good, which is a disclosure that no longer responds to being
 * clicked at all.
 */
export function workspaceExpansionKeys(ref: {
  readonly key: string;
  readonly environmentIds: readonly string[];
  readonly legacyKeys?: readonly string[];
}): string[] {
  return [ref.key, ...(ref.legacyKeys ?? []), ...ref.environmentIds];
}

/**
 * The expansion list after folding or unfolding one worktree.
 *
 * One list, because the caller has one write: a second patch in the same tick
 * has to start from the first patch's result, not from a render's copy.
 */
export function foldWorkspaceExpansion(
  ids: readonly string[],
  keys: readonly string[],
  openKey: string,
  expanded: boolean,
): string[] {
  return keys.reduce<string[]>(
    (current, key) => withId(current, key, expanded && key === openKey),
    [...ids],
  );
}

export function withId(
  ids: readonly string[],
  id: string,
  present: boolean,
): string[] {
  if (!validId(id)) return [...ids];
  const has = ids.includes(id);
  if (present === has) return [...ids];
  return present ? [...ids, id] : ids.filter((value) => value !== id);
}

export interface ResolveGroupScopeOptions {
  /** Whether `"__all__"` is currently available as a visible scope destination. */
  readonly allowAll?: boolean;
  /** Group id to fall back to when `"All"` is hidden. */
  readonly fallbackGroupId?: string | null;
}

/**
 * The stored scope, checked against the groups that exist right now.
 *
 * A scope naming a group the user has since deleted would otherwise select an
 * empty tree with no visible cause, so it degrades to `"All"` (or the first
 * available group when `"All"` is hidden) instead.
 */
export function resolveGroupScope(
  key: string,
  validGroupIds: ReadonlySet<string>,
  options?: ResolveGroupScopeOptions,
): GroupScope {
  if (key === UNGROUPED_SCOPE_KEY) return { kind: "ungrouped" };
  if (key !== ALL_SCOPE_KEY && validGroupIds.has(key)) {
    return { kind: "group", groupId: key };
  }
  const allowAll = options?.allowAll ?? true;
  const fallbackGroupId = options?.fallbackGroupId ?? null;
  if (
    !allowAll &&
    fallbackGroupId !== null &&
    validGroupIds.has(fallbackGroupId)
  ) {
    return { kind: "group", groupId: fallbackGroupId };
  }
  return { kind: "all" };
}

function browserStorage(): ViewStateStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
