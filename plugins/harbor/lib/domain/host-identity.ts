/**
 * Multi-host identity, remote visibility policy, and active-checkout conflict
 * detection for dual-machine / remote-host workflows.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type {
  HostBadgeScope,
  HostBadgeStyle,
  SidebarRowItemForm,
} from "./constants.ts";
import { threadIsWorking } from "./inbox.ts";
import {
  findSidebarRowItemPlacement,
  findSidebarRowToken,
  moveSidebarRowToken,
  setSidebarRowTokenForm,
  type SidebarRowLayout,
} from "./thread-row-layout.ts";
import { threadEnvironmentIds, type WorkspacePaths } from "./workspace.ts";

export type { HostBadgeScope, HostBadgeStyle };
export type HostBadgeMode = HostBadgeScope;

export type HostDeviceKind = "laptop" | "desktop" | "cloud" | "server";

export interface HostSummary {
  readonly id: string;
  readonly name: string;
  readonly type?: "persistent" | "ephemeral";
  readonly status?: "connected" | "disconnected";
  readonly machineProviderId?: string | null;
  readonly icon?: string;
}

const LAPTOP_HINTS = ["macbook", "laptop", "air", "notebook", "thinkpad", "xps"];
const DESKTOP_HINTS = [
  "studio",
  "imac",
  "mac-mini",
  "mac mini",
  "mac-pro",
  "mac pro",
  "desktop",
  "workstation",
  "tower",
  "mini",
];
const CLOUD_HINTS = ["cloud", "vm", "sandbox", "remote", "ephemeral", "docker", "codespace"];

/** Classify a host's hardware/runtime archetype from host metadata and name. */
export function classifyHostDeviceKind(input: {
  readonly name: string | null | undefined;
  readonly hostMeta?: Pick<HostSummary, "type" | "machineProviderId"> | null;
}): HostDeviceKind {
  if (
    input.hostMeta?.type === "ephemeral" ||
    (input.hostMeta?.machineProviderId ?? null) !== null
  ) {
    return "cloud";
  }
  const normalized = input.name?.trim().toLowerCase() ?? "";
  if (normalized.length === 0) return "server";
  if (LAPTOP_HINTS.some((hint) => normalized.includes(hint))) return "laptop";
  if (DESKTOP_HINTS.some((hint) => normalized.includes(hint))) return "desktop";
  if (CLOUD_HINTS.some((hint) => normalized.includes(hint))) return "cloud";
  return "server";
}

/**
 * Determine which host represents the user's primary / local device.
 *
 * When the server identifies its local host id (`serverHostId`) and that host
 * exists among observed hosts, it wins so switching machines flips the quiet
 * home host automatically. Otherwise the most-used persistent host wins so
 * headless/shared servers keep a calm primary host instead of flashing every row.
 */
export function inferPrimaryHostId(input: {
  readonly threads: readonly PluginSidebarThread[];
  readonly paths?: WorkspacePaths;
  readonly hosts?: Readonly<Record<string, HostSummary>>;
  readonly serverHostId?: string | null;
}): {
  readonly primaryHostId: string | null;
  readonly distinctHostCount: number;
  readonly hostNameById: ReadonlyMap<string, string>;
} {
  const counts = new Map<string, number>();
  const hostNameById = new Map<string, string>();

  const bump = (hostId: string | null | undefined, weight: number) => {
    if (!hostId) return;
    counts.set(hostId, (counts.get(hostId) ?? 0) + weight);
  };

  if (input.hosts) {
    for (const host of Object.values(input.hosts)) {
      if (host.name.length > 0 && !hostNameById.has(host.id)) {
        hostNameById.set(host.id, host.name);
      }
      counts.set(host.id, counts.get(host.id) ?? 0);
    }
  }

  if (input.paths) {
    for (const project of Object.values(input.paths.projects)) {
      bump(project.sourceHostId, 2);
    }
    for (const env of Object.values(input.paths.environments)) {
      bump(env.hostId, 1);
    }
  }

  for (const thread of input.threads) {
    if (thread.host === null) continue;
    if (thread.host.name.length > 0 && !hostNameById.has(thread.host.id)) {
      hostNameById.set(thread.host.id, thread.host.name);
    }
    bump(thread.host.id, 1);
  }

  const knownIds = [...counts.keys()];
  const distinctHostCount = knownIds.length;
  if (distinctHostCount === 0) {
    return { primaryHostId: null, distinctHostCount: 0, hostNameById };
  }

  if (input.serverHostId && counts.has(input.serverHostId)) {
    return {
      primaryHostId: input.serverHostId,
      distinctHostCount,
      hostNameById,
    };
  }

  const persistentBonus = (id: string): number =>
    input.hosts?.[id]?.type === "ephemeral" ? -1_000 : 0;

  let primaryHostId: string | null = null;
  let bestScore = -Infinity;
  for (const id of knownIds) {
    const score = (counts.get(id) ?? 0) + persistentBonus(id);
    if (
      primaryHostId === null ||
      score > bestScore ||
      (score === bestScore && id.localeCompare(primaryHostId) < 0)
    ) {
      primaryHostId = id;
      bestScore = score;
    }
  }

  return { primaryHostId, distinctHostCount, hostNameById };
}

/** Decide whether a host badge should render on an individual row or workspace header. */
export function shouldShowHostBadge(input: {
  readonly mode: HostBadgeMode;
  readonly hostId: string | null;
  readonly primaryHostId: string | null;
  readonly distinctHostCount: number;
}): boolean {
  if (input.hostId === null || input.mode === "off") return false;
  if (input.mode === "always") return true;
  if (input.distinctHostCount <= 1 || input.primaryHostId === null) return false;
  return input.hostId !== input.primaryHostId;
}

/** Resolve host visibility & compact (icon-only) form from `sidebarRowLayout`. */
export function layoutHostVisibility(layout: SidebarRowLayout): {
  readonly mode: HostBadgeMode;
  readonly compact: boolean;
} {
  const placement = findSidebarRowItemPlacement(layout, "host");
  if (!placement.visible) {
    return { mode: "off", compact: false };
  }
  if (placement.form === "remote-icon") {
    return { mode: "remote-only", compact: true };
  }
  if (placement.form === "icon") {
    return { mode: "always", compact: true };
  }
  if (placement.form === "always") {
    return { mode: "always", compact: false };
  }
  return { mode: "remote-only", compact: false };
}

/** Map visible host scope + style axes to the stored `sidebarRowLayout` host token form. */
export function hostFormFromAxes(
  scope: Exclude<HostBadgeScope, "off">,
  style: HostBadgeStyle,
): SidebarRowItemForm {
  if (scope === "always") {
    return style === "icon" ? "icon" : "always";
  }
  return style === "icon" ? "remote-icon" : "remote";
}

/**
 * Read both host axes from `sidebarRowLayout`, inspecting hidden tokens so the
 * remembered icon/label style survives toggling scope to `"off"` and back.
 */
export function hostAxesFromLayout(layout: SidebarRowLayout): {
  readonly scope: HostBadgeScope;
  readonly style: HostBadgeStyle;
} {
  const found = findSidebarRowToken(layout, "host");
  const form = found?.token.form ?? null;
  const style: HostBadgeStyle =
    form === "remote-icon" || form === "icon" ? "icon" : "label";
  if (!found || found.line === "hidden") {
    return { scope: "off", style };
  }
  if (form === "icon" || form === "always") {
    return { scope: "always", style };
  }
  return { scope: "remote-only", style };
}

/**
 * Update `sidebarRowLayout` from independent scope & style axes without losing
 * the preferred style while hidden or pushing `host` past the bottom spacer.
 */
export function applyHostAxesToLayout(
  layout: SidebarRowLayout,
  scope: HostBadgeScope,
  style: HostBadgeStyle,
  defaultLine: "top" | "bottom" = "bottom",
): SidebarRowLayout {
  const found = findSidebarRowToken(layout, "host");
  if (!found) return layout;
  if (scope === "off") {
    const withForm = setSidebarRowTokenForm(
      layout,
      "host",
      hostFormFromAxes("remote-only", style),
    );
    return found.line === "hidden"
      ? withForm
      : moveSidebarRowToken(withForm, "host", "hidden", Number.POSITIVE_INFINITY);
  }
  let ensured = layout;
  if (found.line === "hidden") {
    const spacerIndex =
      defaultLine === "bottom"
        ? layout.bottom.findIndex((token) => token.id === "spacer")
        : -1;
    const insertIndex =
      spacerIndex >= 0 ? spacerIndex : layout[defaultLine].length;
    ensured = moveSidebarRowToken(layout, "host", defaultLine, insertIndex);
  }
  return setSidebarRowTokenForm(ensured, "host", hostFormFromAxes(scope, style));
}

/**
 * Environment IDs that currently have two or more actively working threads
 * sharing the same checkout or worktree.
 */
export function activeWorkspaceConflictIds(
  threads: readonly PluginSidebarThread[],
): ReadonlySet<string> {
  const workingCountByEnv = new Map<string, number>();
  for (const thread of threads) {
    if (thread.isArchived || thread.isHidden) continue;
    if (!threadIsWorking(thread) && !thread.hasPendingInteraction) continue;
    const envIds = new Set(threadEnvironmentIds(thread));
    for (const envId of envIds) {
      workingCountByEnv.set(envId, (workingCountByEnv.get(envId) ?? 0) + 1);
    }
  }
  const conflicts = new Set<string>();
  for (const [envId, count] of workingCountByEnv) {
    if (count >= 2) conflicts.add(envId);
  }
  return conflicts;
}

/** Concise label suitable for narrow sidebar device pills while keeping tooltips detailed. */
export function shortHostLabel(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 14) return trimmed;
  const cleaned = trimmed.replace(/\.local$/i, "");
  if (cleaned.length <= 14) return cleaned;
  return `${cleaned.slice(0, 13)}…`;
}
