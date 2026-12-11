/**
 * Pure runtime persistence codecs for sidebar stores (`groups`, `order`,
 * `viewPreferences`, `workspacePaths`, and `sidebarPresets`) with zero `zod`
 * dependency in browser bundles.
 */
import {
  MAX_GROUP_ID_LENGTH,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUPS,
  MAX_ORDER_ID_LENGTH,
  MAX_ORDER_ITEMS,
  MAX_ORDER_SCOPES,
  ORGANIZATION_MODES,
  PROJECT_SORT_MODES,
  SCOPE_STRIP_MODES,
  SIDEBAR_MODES,
  THREAD_SORT_MODES,
  WORKSPACE_DISPLAY_KINDS,
  WORKTREE_SORT_MODES,
} from "../domain/constants.ts";
import { canonicalGroupIcon, validGroupIcon } from "../domain/group-icons.ts";
import { DEFAULT_SCOPE_STRIP_MODE } from "../domain/scope-strip.ts";
import type { ViewPreferencesSnapshot } from "../schemas/settings.ts";
import type {
  GroupsSnapshot,
  OrderSnapshot,
  ProjectGroup,
} from "../schemas/sidebar.ts";
import type {
  WorkspaceEnvironmentDescriptor,
  WorkspaceHostDescriptor,
  WorkspacePaths,
  WorkspaceProjectDescriptor,
} from "../schemas/workspace.ts";
import { jsonCodec, type StoreSnapshotCodec } from "./snapshot.ts";

export type { GroupsSnapshot, OrderSnapshot, ViewPreferencesSnapshot };

const SAFE_ID_PATTERN = /^[^\u0000-\u001F\u007F]+$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const MAX_GROUP_ASSIGNMENT_ENTRIES = 1_000;
const MAX_WORKSPACE_SNAPSHOT_ENTRIES = 2_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !Object.hasOwn(value, "__proto__")
  );
}

function validBoundedId(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    SAFE_ID_PATTERN.test(value)
  );
}

function isOption<const T extends readonly string[]>(
  value: unknown,
  options: T,
): value is T[number] {
  return typeof value === "string" && options.includes(value);
}

function decodeGroupsSnapshot(raw: unknown): GroupsSnapshot | null {
  if (!isRecord(raw) || !Array.isArray(raw.groups) || raw.groups.length > MAX_GROUPS) {
    return null;
  }
  const groups: ProjectGroup[] = [];
  for (const item of raw.groups) {
    if (!isRecord(item)) return null;
    if (
      !validBoundedId(item.id, MAX_GROUP_ID_LENGTH) ||
      typeof item.name !== "string" ||
      item.name.trim().length === 0 ||
      item.name.trim().length > MAX_GROUP_NAME_LENGTH ||
      CONTROL_CHAR_PATTERN.test(item.name) ||
      typeof item.position !== "number" ||
      !Number.isFinite(item.position) ||
      !validGroupIcon(item.icon)
    ) {
      return null;
    }
    groups.push({
      id: item.id,
      name: item.name,
      position: item.position,
      icon: canonicalGroupIcon(item.icon),
    });
  }
  if (!isRecord(raw.assignment)) return null;
  const entries = Object.entries(raw.assignment);
  if (entries.length > MAX_GROUP_ASSIGNMENT_ENTRIES) return null;
  const assignment: Record<string, string> = {};
  for (const [projectId, groupId] of entries) {
    if (
      projectId === "__proto__" ||
      !validBoundedId(projectId, MAX_ORDER_ID_LENGTH) ||
      !validBoundedId(groupId, MAX_GROUP_ID_LENGTH)
    ) {
      return null;
    }
    assignment[projectId] = groupId;
  }
  return { groups, assignment };
}

function decodeOrderMap(raw: unknown): Readonly<Record<string, readonly string[]>> | null {
  if (!isRecord(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_ORDER_SCOPES) return null;
  const out: Record<string, readonly string[]> = {};
  for (const [scopeId, items] of entries) {
    if (
      scopeId === "__proto__" ||
      !validBoundedId(scopeId, MAX_ORDER_ID_LENGTH) ||
      !Array.isArray(items) ||
      items.length > MAX_ORDER_ITEMS
    ) {
      return null;
    }
    const seen = new Set<string>();
    const list: string[] = [];
    for (const id of items) {
      if (!validBoundedId(id, MAX_ORDER_ID_LENGTH) || seen.has(id)) return null;
      seen.add(id);
      list.push(id);
    }
    out[scopeId] = list;
  }
  return out;
}

function decodeOrderSnapshot(raw: unknown): OrderSnapshot | null {
  if (!isRecord(raw)) return null;
  const projects = decodeOrderMap(raw.projects);
  const families = decodeOrderMap(raw.families);
  const workspaces = decodeOrderMap(raw.workspaces);
  if (projects === null || families === null || workspaces === null) return null;
  return { projects, families, workspaces };
}

function decodeViewPreferencesSnapshot(raw: unknown): ViewPreferencesSnapshot | null {
  if (!isRecord(raw)) return null;
  if (
    !isOption(raw.projectSort, PROJECT_SORT_MODES) ||
    !isOption(raw.threadSort, THREAD_SORT_MODES) ||
    !isOption(raw.worktreeSort, WORKTREE_SORT_MODES) ||
    !isOption(raw.organizationMode, ORGANIZATION_MODES) ||
    !isOption(raw.sidebarMode, SIDEBAR_MODES)
  ) {
    return null;
  }
  return {
    projectSort: raw.projectSort,
    threadSort: raw.threadSort,
    worktreeSort: raw.worktreeSort,
    organizationMode: raw.organizationMode,
    sidebarMode: raw.sidebarMode,
    // Deliberately not strict: the strip has one layout, so a record that
    // predates this field, or carries a value this build does not know, is
    // still a whole record. Dropping it would throw away every other
    // preference with it.
    scopeStrip: isOption(raw.scopeStrip, SCOPE_STRIP_MODES)
      ? raw.scopeStrip
      : DEFAULT_SCOPE_STRIP_MODE,
  };
}

function nullableString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string") return value;
  return undefined;
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function decodeKeyedMap<T>(
  raw: unknown,
  parseEntry: (value: unknown) => T | null,
  keyOf: (entry: T) => string,
): Record<string, T> | null {
  if (!isRecord(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length > MAX_WORKSPACE_SNAPSHOT_ENTRIES) return null;
  const out: Record<string, T> = {};
  for (const [key, value] of entries) {
    if (key === "__proto__") return null;
    const entry = parseEntry(value);
    if (entry === null || keyOf(entry) !== key) return null;
    out[key] = entry;
  }
  return out;
}

function decodeEnv(raw: unknown): WorkspaceEnvironmentDescriptor | null {
  if (!isRecord(raw)) return null;
  if (
    !validBoundedId(raw.id, MAX_ORDER_ID_LENGTH) ||
    !validBoundedId(raw.projectId, MAX_ORDER_ID_LENGTH) ||
    !validBoundedId(raw.hostId, MAX_ORDER_ID_LENGTH) ||
    !isStringOrNull(raw.path) ||
    typeof raw.isGitRepo !== "boolean" ||
    typeof raw.isWorktree !== "boolean" ||
    !isStringOrNull(raw.branchName) ||
    !isStringOrNull(raw.name) ||
    !isStringOrNull(raw.providerId) ||
    (raw.workspaceDisplayKind !== null && !isOption(raw.workspaceDisplayKind, WORKSPACE_DISPLAY_KINDS))
  ) {
    return null;
  }
  if (raw.managed !== undefined && typeof raw.managed !== "boolean") return null;
  if (raw.dangling !== undefined && typeof raw.dangling !== "boolean") return null;
  if (raw.createdAt !== undefined && raw.createdAt !== null && typeof raw.createdAt !== "number") return null;
  if (raw.updatedAt !== undefined && raw.updatedAt !== null && typeof raw.updatedAt !== "number") return null;
  if (raw.providerInstanceKey !== undefined && !isStringOrNull(raw.providerInstanceKey)) return null;
  return {
    id: raw.id,
    projectId: raw.projectId,
    hostId: raw.hostId,
    path: raw.path,
    isGitRepo: raw.isGitRepo,
    isWorktree: raw.isWorktree,
    branchName: raw.branchName,
    name: raw.name,
    providerId: raw.providerId,
    workspaceDisplayKind: raw.workspaceDisplayKind,
    ...(raw.managed === undefined ? {} : { managed: raw.managed }),
    ...(raw.createdAt === undefined ? {} : { createdAt: raw.createdAt }),
    ...(raw.updatedAt === undefined ? {} : { updatedAt: raw.updatedAt }),
    ...(raw.providerInstanceKey === undefined ? {} : { providerInstanceKey: raw.providerInstanceKey }),
    ...(raw.dangling === undefined ? {} : { dangling: raw.dangling }),
  };
}

function decodeProject(raw: unknown): WorkspaceProjectDescriptor | null {
  if (!isRecord(raw)) return null;
  if (
    !validBoundedId(raw.projectId, MAX_ORDER_ID_LENGTH) ||
    !isStringOrNull(raw.sourcePath) ||
    !isStringOrNull(raw.sourceHostId)
  ) {
    return null;
  }
  return {
    projectId: raw.projectId,
    sourcePath: raw.sourcePath,
    sourceHostId: raw.sourceHostId,
  };
}

function decodeHost(raw: unknown): WorkspaceHostDescriptor | null {
  if (!isRecord(raw)) return null;
  if (!validBoundedId(raw.id, MAX_ORDER_ID_LENGTH) || typeof raw.name !== "string") return null;
  if (raw.type !== undefined && raw.type !== "persistent" && raw.type !== "ephemeral") return null;
  if (raw.status !== undefined && raw.status !== "connected" && raw.status !== "disconnected") return null;
  if (raw.machineProviderId !== undefined && !isStringOrNull(raw.machineProviderId)) return null;
  if (raw.icon !== undefined && typeof raw.icon !== "string") return null;
  return {
    id: raw.id,
    name: raw.name,
    ...(raw.type === undefined ? {} : { type: raw.type }),
    ...(raw.status === undefined ? {} : { status: raw.status }),
    ...(raw.machineProviderId === undefined ? {} : { machineProviderId: raw.machineProviderId }),
    ...(raw.icon === undefined ? {} : { icon: raw.icon }),
  };
}

function decodeWorkspacePathsSnapshot(raw: unknown): WorkspacePaths | null {
  if (!isRecord(raw)) return null;
  const environments = decodeKeyedMap(raw.environments, decodeEnv, (e) => e.id);
  const projects = decodeKeyedMap(raw.projects, decodeProject, (p) => p.projectId);
  if (environments === null || projects === null) return null;
  let hosts: Record<string, WorkspaceHostDescriptor> | undefined;
  if (raw.hosts !== undefined) {
    const parsedHosts = decodeKeyedMap(raw.hosts, decodeHost, (h) => h.id);
    if (parsedHosts === null) return null;
    hosts = parsedHosts;
  }
  let localHostId: string | null | undefined;
  if (raw.localHostId !== undefined) {
    if (raw.localHostId !== null && !validBoundedId(raw.localHostId, MAX_ORDER_ID_LENGTH)) {
      return null;
    }
    localHostId = raw.localHostId;
  }
  void nullableString;
  return {
    environments,
    projects,
    ...(hosts === undefined ? {} : { hosts }),
    ...(localHostId === undefined ? {} : { localHostId }),
  };
}

export const GROUPS_SNAPSHOT_CODEC: StoreSnapshotCodec<GroupsSnapshot> =
  jsonCodec(decodeGroupsSnapshot, {
    prepare: (value) => ({
      groups: value.groups.map(({ id, name, icon, position }) => ({
        id,
        name,
        icon,
        position,
      })),
      assignment: { ...value.assignment },
    }),
  });

export const ORDER_SNAPSHOT_CODEC: StoreSnapshotCodec<OrderSnapshot> = jsonCodec(
  decodeOrderSnapshot,
  {
    prepare: (value) => ({
      projects: value.projects,
      families: value.families,
      workspaces: value.workspaces,
    }),
  },
);

export const VIEW_PREFERENCES_SNAPSHOT_CODEC: StoreSnapshotCodec<ViewPreferencesSnapshot> =
  jsonCodec(decodeViewPreferencesSnapshot, {
    prepare: (value) => ({
      projectSort: value.projectSort,
      threadSort: value.threadSort,
      worktreeSort: value.worktreeSort,
      organizationMode: value.organizationMode,
      sidebarMode: value.sidebarMode,
      scopeStrip: value.scopeStrip,
    }),
  });

export const WORKSPACE_PATHS_SNAPSHOT_CODEC: StoreSnapshotCodec<WorkspacePaths> =
  jsonCodec(decodeWorkspacePathsSnapshot, {
    prepare: (value) => ({
      environments: value.environments,
      projects: value.projects,
      ...(value.hosts === undefined ? {} : { hosts: value.hosts }),
      ...(value.localHostId === undefined
        ? {}
        : { localHostId: value.localHostId }),
    }),
  });
