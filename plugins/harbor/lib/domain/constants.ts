/**
 * Pure runtime constants and union types shared across Harbor domain, schemas,
 * and browser UI. Keeping constants free of `zod` prevents browser code from
 * pulling `zod` into `dist/app.js` when it imports option tuples or limits.
 */

// Settings & preferences
export const AGENT_ACCESS_TIERS = ["off", "read-only", "full"] as const;
export type AgentAccessTier = (typeof AGENT_ACCESS_TIERS)[number];

export const PALETTE_PRESET_OPTIONS = [
  "Default",
  "High contrast",
  "Colorblind-friendly",
] as const;
export const SIDEBAR_TEXT_SIZE_OPTIONS = ["compact", "default", "large"] as const;
export const FEATURES_SURFACE_MODES = ["auto", "always", "off"] as const;
export const WORKTREE_LABEL_OPTIONS = [
  "alias-over-branch",
  "alias-and-branch",
  "branch-only",
] as const;
export const CHILD_EXPANSION_OPTIONS = ["expanded", "collapsed"] as const;
export const PROJECT_BADGE_DISPLAY_OPTIONS = ["icon", "swatch", "dot", "off"] as const;
export const HEADER_WORKSPACE_TABS_OPTIONS = ["auto", "always", "off"] as const;
export const WORKSPACE_OWNERSHIP_OPTIONS = ["filesystem", "claimed"] as const;
export const HOST_BADGE_SCOPES = ["remote-only", "always", "off"] as const;
export const HOST_BADGE_STYLES = ["icon", "label"] as const;
export const WORKSPACE_ROW_LAYOUT_OPTIONS = ["single-line", "two-line"] as const;
export const WORKSPACE_META_ALIGN_OPTIONS = ["left", "spread", "right"] as const;
export const WORKSPACE_GLYPH_MODES = ["separate", "merged"] as const;
export const BOT_STATUS_DISPLAY_MODES = ["badge", "separate"] as const;
export const WORKSPACE_ACTIONS_VISIBILITIES = ["always", "hover", "off"] as const;
export const DIFF_DISPLAY_MODES = ["full", "compact", "major-only", "dot"] as const;
export const DIFF_MAJOR_THRESHOLD = 50;
export const WORKSPACE_ROW_BADGE_OPTIONS = [
  "branch",
  "threadCount",
  "pullRequest",
  "diff",
  "lastActive",
  "conflict",
] as const;

export const PROJECT_SORT_MODES = [
  "manual",
  "name-asc",
  "name-desc",
  "threads-desc",
  "updated-desc",
  "status",
] as const;
export const THREAD_SORT_MODES = [
  "manual",
  "created-desc",
  "created-asc",
  "updated-desc",
  "updated-asc",
  "attention-desc",
  "name-asc",
  "status",
] as const;
export const WORKTREE_SORT_MODES = [
  "manual",
  "name-asc",
  "updated-desc",
  "threads-desc",
  "status",
] as const;
export const ORGANIZATION_MODES = ["project", "machine"] as const;
export const SIDEBAR_MODES = ["threads", "workspaces", "focus"] as const;
export const SCOPE_STRIP_MODES = ["auto", "labels"] as const;
export const WORKTREE_GROUPING_OPTIONS = ["flat", "always", "multi-only"] as const;
export const SIDEBAR_PRESET_IDS = [
  "work-cockpit",
  "workspace-board",
  "focus-stream",
  "clean-slate",
  "clean-workspaces",
] as const;

export type PalettePreset = (typeof PALETTE_PRESET_OPTIONS)[number];
export type SidebarTextSize = (typeof SIDEBAR_TEXT_SIZE_OPTIONS)[number];
export type FeaturesSurfaceMode = (typeof FEATURES_SURFACE_MODES)[number];
export type WorktreeLabelOption = (typeof WORKTREE_LABEL_OPTIONS)[number];
export type ChildExpansionOption = (typeof CHILD_EXPANSION_OPTIONS)[number];
export type ProjectBadgeDisplayMode = (typeof PROJECT_BADGE_DISPLAY_OPTIONS)[number];
export type HeaderWorkspaceTabsMode = (typeof HEADER_WORKSPACE_TABS_OPTIONS)[number];
export type WorkspaceOwnershipMode = (typeof WORKSPACE_OWNERSHIP_OPTIONS)[number];
export type HostBadgeScope = (typeof HOST_BADGE_SCOPES)[number];
export type HostBadgeStyle = (typeof HOST_BADGE_STYLES)[number];
export type WorkspaceRowLayoutMode = (typeof WORKSPACE_ROW_LAYOUT_OPTIONS)[number];
export type WorkspaceMetaAlign = (typeof WORKSPACE_META_ALIGN_OPTIONS)[number];
export type WorkspaceGlyphMode = (typeof WORKSPACE_GLYPH_MODES)[number];
export type BotStatusDisplayMode = (typeof BOT_STATUS_DISPLAY_MODES)[number];
export type WorkspaceActionsVisibility = (typeof WORKSPACE_ACTIONS_VISIBILITIES)[number];
export type DiffDisplayMode = (typeof DIFF_DISPLAY_MODES)[number];
export type WorkspaceRowBadge = (typeof WORKSPACE_ROW_BADGE_OPTIONS)[number];
export type WorktreeGroupingMode = (typeof WORKTREE_GROUPING_OPTIONS)[number];
export type SidebarPresetId = (typeof SIDEBAR_PRESET_IDS)[number];
export type ProjectSortMode = (typeof PROJECT_SORT_MODES)[number];
export type ThreadSortMode = (typeof THREAD_SORT_MODES)[number];
export type WorktreeSortMode = (typeof WORKTREE_SORT_MODES)[number];
export type OrganizationMode = (typeof ORGANIZATION_MODES)[number];
export type SidebarMode = (typeof SIDEBAR_MODES)[number];
export type ScopeStripMode = (typeof SCOPE_STRIP_MODES)[number];

export const FEATURE_ROW_ICON_OPTIONS = [
  "repoCount",
  "newThread",
  "hub",
  "disclosure",
] as const;
export type FeatureRowIcon = (typeof FEATURE_ROW_ICON_OPTIONS)[number];

export const DEFAULT_PAGE_SIZE = 5;
export const MIN_PAGE_SIZE = 1;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_FEATURE_BRANCH_TEMPLATE = "feat/{slug}";
export const DEFAULT_FEATURE_BASE_BRANCH = "";
export const MAX_FEATURE_TEMPLATE_LENGTH = 200;

// Sidebar presets
export const MAX_SIDEBAR_PRESETS = 24;
export const MAX_SIDEBAR_PRESET_ID_LENGTH = 64;
export const MAX_SIDEBAR_PRESET_NAME_LENGTH = 40;
export const MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH = 120;

// Thread row layout & section layout
export const SIDEBAR_ROW_LINES = ["top", "middle", "bottom", "hidden"] as const;
export type SidebarRowLine = (typeof SIDEBAR_ROW_LINES)[number];
export const SIDEBAR_ROW_COLLAPSIBLE_LINES = ["middle", "bottom"] as const;
export type SidebarRowCollapsibleLine = (typeof SIDEBAR_ROW_COLLAPSIBLE_LINES)[number];

export const SIDEBAR_ROW_ITEM_IDS = [
  "status",
  "title",
  "project",
  "branch",
  "host",
  "diff",
  "pullRequest",
  "subagents",
  "children",
  "provider",
  "pin",
  "conflict",
  "time",
  "spacer",
] as const;
export type SidebarRowItemId = (typeof SIDEBAR_ROW_ITEM_IDS)[number];

export const SIDEBAR_ROW_ITEM_FORMS = [
  "dot",
  "icon",
  "truncate",
  "wrap",
  "cross-project",
  "always",
  "wide",
  "compact",
  "remote-icon",
  "remote",
  "tree",
  "chip",
  "smart",
  "time-only",
] as const;
export type SidebarRowItemForm = (typeof SIDEBAR_ROW_ITEM_FORMS)[number];

export const SIDEBAR_SECTION_ZONES = [
  "top",
  "before",
  "after",
  "bottom",
  "hidden",
] as const;
export type SidebarSectionZone = (typeof SIDEBAR_SECTION_ZONES)[number];

export const SIDEBAR_SECTION_IDS = [
  "featuresSwitch",
  "pinned",
  "groupTabs",
  "bots",
  "working",
  "snoozed",
  "settled",
  "modeSwitcher",
] as const;
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const SIDEBAR_SECTION_FORMS = [
  "always",
  "auto",
  "all-groups",
  "active-group",
  "with-groups",
  "full",
  "compact",
] as const;
export type SidebarSectionForm = (typeof SIDEBAR_SECTION_FORMS)[number];

// Sidebar limits
export const MAX_PROJECT_COLOR_ROWS = 500;
export const MAX_PROJECT_ID_LENGTH = 200;
export const MAX_PROJECT_ICON_ROWS = 500;
export const MAX_PROJECT_ICON_LABEL_LENGTH = 80;
export const PROJECT_ICON_SOURCES = ["file", "favicon"] as const;
export type ProjectIconSource = (typeof PROJECT_ICON_SOURCES)[number];
export const MAX_GROUPS = 100;
export const MAX_GROUP_NAME_LENGTH = 60;
export const MAX_GROUP_ID_LENGTH = 100;
export const MAX_ORDER_SCOPES = 200;
export const MAX_ORDER_ITEMS = 500;
export const MAX_ORDER_ID_LENGTH = 1024;
export const MAX_BULK_DELETE_ROOTS = 50;
export const MAX_ARCHIVED_SHELF_ROWS = 50;
export const BULK_DELETE_SKIP_REASONS = [
  "missing",
  "current",
  "working",
  "waiting",
  "unread",
  "pinned",
  "overlap",
  "scope-changed",
] as const;
export type BulkDeleteSkipReason = (typeof BULK_DELETE_SKIP_REASONS)[number];

// Features
export const MAX_FEATURES = 500;
export const MAX_FEATURE_NAME_LENGTH = 60;
export const MAX_FEATURE_ID_LENGTH = 100;
export const MAX_FEATURE_SLUG_LENGTH = 40;
export const MAX_PARK_REASON_LENGTH = 60;
export const MAX_PARK_NOTE_LENGTH = 240;
export const MAX_BRIEF_FIELD_LENGTH = 4_000;
export const MAX_BRIEF_ITEM_LENGTH = 500;
export const MAX_BRIEF_ITEMS = 20;
export const MAX_REF_TITLE_LENGTH = 300;
export const MAX_REF_ID_LENGTH = 200;
export const MAX_REF_URL_LENGTH = 2_000;
export const MAX_REFS = 20;
export const MAX_DECISION_TITLE_LENGTH = 200;
export const MAX_DECISION_CHOICE_LENGTH = 4_000;
export const MAX_DECISION_RATIONALE_LENGTH = 8_000;
export const MAX_DECISION_IMPACT_LENGTH = 2_000;
export const MAX_DECISION_ALTERNATIVE_LENGTH = 500;
export const MAX_DECISION_ALTERNATIVES = 10;
export const MAX_DECISIONS = 200;
// Feature state: notes, questions, tasks, events
export const NOTE_KINDS = ["progress", "handoff", "blocker", "finding"] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const MAX_NOTE_BODY_LENGTH = 600;
export const MAX_NOTES = 200;
export const QUESTION_STATUSES = ["open", "answered"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];
export const MAX_QUESTION_LENGTH = 300;
export const MAX_QUESTION_CONTEXT_LENGTH = 600;
export const MAX_ANSWER_LENGTH = 2_000;
export const MAX_QUESTIONS = 100;
export const TASK_STATUSES = ["suggested", "dispatched", "done", "dropped"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const MAX_TASK_TITLE_LENGTH = 120;
export const MAX_TASK_PROMPT_LENGTH = 4_000;
export const MAX_TASKS = 50;
export const MAX_PLAN_TASKS = 12;
export const MAX_PRESET_NAME_LENGTH = 60;
export const MAX_PRESETS = 50;
export const MAX_PRESET_REPOS = 20;
export const FEATURE_STATES = ["active", "parked", "archived"] as const;
export type FeatureState = (typeof FEATURE_STATES)[number];
export const FEATURE_PHASES = ["draft", "materialized"] as const;
export type FeaturePhase = (typeof FEATURE_PHASES)[number];
export const PARK_REASON_PRESETS = [
  "waiting-qa",
  "waiting-backend",
  "waiting-release",
  "deferred",
] as const;
export type ParkReasonPreset = (typeof PARK_REASON_PRESETS)[number];
export const REF_KINDS = ["ticket", "document", "link"] as const;
export type RefKind = (typeof REF_KINDS)[number];
export const DECISION_STATUSES = ["draft", "confirmed", "superseded"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export const DECISION_AUTHORS = ["human", "agent"] as const;
export type DecisionAuthor = (typeof DECISION_AUTHORS)[number];
export const FEATURE_MEMBER_ROLES = ["worktree", "ref", "submodule"] as const;
export type FeatureMemberRole = (typeof FEATURE_MEMBER_ROLES)[number];
export const FEATURE_REPO_ROLES = ["worktree", "ref"] as const;
export const DIFF_FILE_STATUSES = [
  "modified",
  "added",
  "deleted",
  "renamed",
  "untracked",
] as const;
export type DiffFileStatus = (typeof DIFF_FILE_STATUSES)[number];

// Workspaces
export const MAX_FACTS_PATHS = 500;
export const MAX_BATCH_WORKTREES = 200;
export const WORKSPACE_DISPLAY_KINDS = [
  "managed-worktree",
  "unmanaged-worktree",
  "other",
] as const;
export const WORKSPACE_KINDS = [
  "project-checkout",
  "git-worktree",
  "nested-checkout",
  "external-checkout",
  "external-directory",
  "personal",
  "unresolved",
] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];
export const REPO_DIAGNOSTIC_CODES = [
  "split-repo",
  "multi-repo-project",
  "orphan-workspace",
  "ownership-conflict",
  "ambiguous-owner",
  "dangling-path",
  "duplicate-path",
  "unseen-worktree",
  "path-not-canonical",
  "ephemeral-snapshot-residue",
] as const;
export const REPO_KINDS = ["git-remote", "git-local", "directory"] as const;
export const OWNERSHIP_CONFIDENCES = [
  "exact-source",
  "local-repository",
  "shared-remote",
  "contained",
  "claimed",
  "unresolved",
] as const;
