/**
 * Consolidated settings, preferences, agent access, project badges, and
 * unified bootstrap/delta RPC handlers.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
import {
  MAX_PROJECT_ICON_BYTES,
  MAX_PROJECT_ICON_ROWS,
  canonicalProjectIcon,
  type ProjectIcon,
} from "../../lib/domain/project-icons.ts";
import { CONFIG_CHANNEL, SIDEBAR_CHANNEL } from "../../lib/realtime-channels.ts";
import type { AgentAccessStore } from "../../lib/stores/agent-access-store.ts";
import type { AppearanceStore } from "../../lib/stores/appearance-store.ts";
import type { SidebarPresetStore } from "../../lib/stores/sidebar-preset-store.ts";
import {
  dismissNestMigrationTip,
  inspectNestMigration,
  migrateFromNestDatabase,
} from "../../lib/stores/nest-migration.ts";
import type { createProjectColorStore } from "../../lib/stores/project-color-store.ts";
import type { createProjectIconStore } from "../../lib/stores/project-icon-store.ts";
import type { createViewPreferenceStore } from "../../lib/stores/view-preference-store.ts";
import type { HarborRpcHandlers } from "../contract.ts";
import { retryIdempotentSdkRead, type RetryOptions } from "../loopback-retry.ts";

export const PROJECT_ICON_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const PROJECT_ICON_DETECT_TIMEOUT_MS = 10_000;

export interface ProjectIconDeps {
  readonly bb: BbPluginApi;
  readonly projectIcons: ReturnType<typeof createProjectIconStore>;
  readonly worktreeHost: {
    call(
      method: "detectProjectIcon",
      input: {
        path: string;
        knownLabel?: string | null;
        knownMtimeMs?: number | null;
      },
      options: { hostId: string; timeoutMs: number },
    ): Promise<
      | {
          status: "found";
          src: string;
          label: string;
          source: "favicon" | "file";
          mtimeMs: number | null;
        }
      | { status: "unchanged" }
      | { status: "none"; reason?: string }
      | { status: "too-large"; label: string; size: number }
      | { status: "failed"; message: string }
    >;
  };
  readonly appearance: { get(): Promise<{ autoProjectIcons: boolean }> };
  readonly projectSource: (
    projectId: string,
  ) => Promise<{ path: string; hostId: string } | null>;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
}

export function createProjectIconReader(deps: ProjectIconDeps) {
  const { bb, projectIcons, worktreeHost, appearance, projectSource, signal, retry } = deps;
  const readRetryOpts: RetryOptions = { ...retry, disposeSignal: signal };

  /**
   * One project's probe. A local icon whose mtime still matches the cached row
   * is answered by the host with `unchanged` after a single stat; everything
   * else is re-read and written back. `force` is the settings-page refresh.
   */
  const probeOne = async (
    projectId: string,
    force: boolean,
  ): Promise<{
    entry: { projectId: string; icon: ProjectIcon | null };
    outcome: "refreshed" | "unchanged" | "skipped";
    diagnostic?: string;
  }> => {
    const source = await projectSource(projectId);
    const cached = projectIcons.get(projectId);
    const usable =
      cached !== undefined &&
      source !== null &&
      cached.sourcePath === source.path &&
      cached.sourceHostId === source.hostId
        ? cached
        : undefined;
    if (source === null || (await appearance.get()).autoProjectIcons !== true) {
      return {
        entry: { projectId, icon: usable?.icon ?? null },
        outcome: "skipped",
      };
    }
    const ageExpired =
      usable !== undefined &&
      usable.sourceMtime == null &&
      Date.now() - usable.updatedAt >= PROJECT_ICON_MISS_TTL_MS;
    const missExpired =
      usable !== undefined &&
      usable.icon === null &&
      Date.now() - usable.updatedAt >= PROJECT_ICON_MISS_TTL_MS;
    if (!force && usable?.icon === null && !missExpired) {
      return {
        entry: { projectId, icon: null },
        outcome: "unchanged",
      };
    }
    const useKnown = !force && !ageExpired && !missExpired;
    const attempt = await worktreeHost
      .call(
        "detectProjectIcon",
        {
          path: source.path,
          knownLabel: useKnown ? (usable?.icon?.label ?? null) : null,
          knownMtimeMs: useKnown ? (usable?.sourceMtime ?? null) : null,
        },
        { hostId: source.hostId, timeoutMs: PROJECT_ICON_DETECT_TIMEOUT_MS },
      )
      .catch(() => ({ status: "failed" as const, message: "unreachable" }));

    switch (attempt.status) {
      case "unchanged":
        return { entry: { projectId, icon: usable?.icon ?? null }, outcome: "unchanged" };
      case "failed":
        return { entry: { projectId, icon: usable?.icon ?? null }, outcome: "skipped" };
      case "too-large":
        return {
          entry: { projectId, icon: usable?.icon ?? null },
          outcome: "skipped",
          diagnostic: `${attempt.label} is ${Math.round(attempt.size / 1024)} KB; the limit is ${Math.round(MAX_PROJECT_ICON_BYTES / 1024)} KB`,
        };
      case "none": {
        projectIcons.set({
          projectId,
          icon: null,
          sourcePath: source.path,
          sourceHostId: source.hostId,
          sourceMtime: null,
        });
        bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["icons"], projectId });
        return {
          entry: { projectId, icon: null },
          outcome: "refreshed",
          ...(attempt.reason === undefined ? {} : { diagnostic: attempt.reason }),
        };
      }
      case "found": {
        const icon = canonicalProjectIcon({
          src: attempt.src,
          label: attempt.label,
          source: attempt.source,
        });
        if (icon === null) {
          return { entry: { projectId, icon: usable?.icon ?? null }, outcome: "skipped" };
        }
        const stored = projectIcons.set({
          projectId,
          icon,
          sourcePath: source.path,
          sourceHostId: source.hostId,
          sourceMtime: attempt.mtimeMs,
        });
        bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["icons"], projectId });
        return { entry: { projectId, icon: stored.icon }, outcome: "refreshed" };
      }
    }
  };

  async function listProjectIcons() {
    const projects = await retryIdempotentSdkRead(
      () => bb.sdk.projects.list({}),
      readRetryOpts,
    );
    const sources = new Map<string, { path: string | null; hostId: string | null }>();
    for (const project of projects) {
      const source =
        project.sources.find((candidate) => candidate.isDefault) ?? project.sources[0];
      sources.set(project.id, {
        path: source?.path ?? null,
        hostId: source?.hostId ?? null,
      });
    }
    const now = Date.now();
    const icons: Array<{ projectId: string; icon: ProjectIcon | null }> = [];
    for (const row of projectIcons.list()) {
      const current = sources.get(row.projectId);
      if (current === undefined) continue;
      if (current.path !== row.sourcePath || current.hostId !== row.sourceHostId) continue;
      if (row.icon === null && now - row.updatedAt >= PROJECT_ICON_MISS_TTL_MS) continue;
      icons.push({ projectId: row.projectId, icon: row.icon });
      if (icons.length === MAX_PROJECT_ICON_ROWS) break;
    }
    return { icons };
  }

  async function detectProjectIcon(projectId: string) {
    const result = await probeOne(projectId, false);
    return result.diagnostic === undefined
      ? result.entry
      : { ...result.entry, diagnostic: result.diagnostic };
  }

  async function detectProjectIcons(projectIds: readonly string[]) {
    const uniqueIds = [...new Set(projectIds)];
    const entries: Array<Awaited<ReturnType<typeof detectProjectIcon>>> = [];
    const concurrency = 4;
    let cursor = 0;
    const worker = async () => {
      while (cursor < uniqueIds.length) {
        const index = cursor;
        cursor += 1;
        const projectId = uniqueIds[index];
        if (projectId === undefined) continue;
        entries.push(await detectProjectIcon(projectId));
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(concurrency, uniqueIds.length) }, worker),
    );
    return entries;
  }

  async function refreshProjectIcons() {
    const projects = await retryIdempotentSdkRead(
      () => bb.sdk.projects.list({}),
      readRetryOpts,
    );
    let refreshed = 0;
    let unchanged = 0;
    const diagnostics: string[] = [];
    for (const project of projects) {
      const result = await probeOne(project.id, true);
      if (result.outcome === "refreshed") refreshed += 1;
      if (result.outcome === "unchanged") unchanged += 1;
      if (result.diagnostic !== undefined) {
        diagnostics.push(`${project.id}: ${result.diagnostic}`);
      }
    }
    return { refreshed, unchanged, diagnostics };
  }

  return { listProjectIcons, detectProjectIcon, detectProjectIcons, refreshProjectIcons };
}

export interface SettingsHandlerDeps {
  readonly bb: BbPluginApi;
  readonly db: Database.Database;
  readonly appearance: AppearanceStore;
  readonly sidebarPresets: SidebarPresetStore;
  readonly viewPreferences: ReturnType<typeof createViewPreferenceStore>;
  readonly agentAccess: AgentAccessStore;
  readonly projectColors: ReturnType<typeof createProjectColorStore>;
  readonly projectIcons: ReturnType<typeof createProjectIconStore>;
  readonly worktreeHost: ProjectIconDeps["worktreeHost"];
  readonly projectSource: ProjectIconDeps["projectSource"];
  readonly refreshFeatures: () => Promise<unknown>;
  readonly refreshSidebarIndex: () => Promise<unknown>;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
}

export function settingsHandlers(
  deps: SettingsHandlerDeps,
): HarborRpcHandlers<
  | "setAppearance"
  | "setViewPreferences"
  | "mutateProjectBadge"
  | "mutateSidebarPreset"
  | "nestMigration"
  | "agentAccess"
> {
  const {
    bb,
    db,
    appearance,
    sidebarPresets,
    viewPreferences,
    agentAccess,
    projectColors,
    refreshFeatures,
    refreshSidebarIndex,
    signal,
    retry,
  } = deps;
  const iconReader = createProjectIconReader(deps);
  const readRetryOpts: RetryOptions = { ...retry, disposeSignal: signal };

  return {
    async setAppearance(patch) {
      const next = await appearance.set(patch);
      bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["appearance"] });
      bb.rpc?.experimental_invalidate?.(["appearance"]);
      return next;
    },

    async setViewPreferences(patch) {
      const next = viewPreferences.set(patch);
      bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["viewPreferences"] });
      bb.rpc?.experimental_invalidate?.(["prefs"]);
      return next;
    },

    async mutateProjectBadge(input) {
      switch (input.action) {
        case "setColor": {
          await retryIdempotentSdkRead(
            () => bb.sdk.projects.get({ projectId: input.projectId }),
            readRetryOpts,
          );
          const color = projectColors.set(input.projectId, input.color);
          bb.realtime.publish(SIDEBAR_CHANNEL, {
            scopes: ["colors"],
            projectId: input.projectId,
          });
          return { color };
        }
        case "resetColor": {
          await retryIdempotentSdkRead(
            () => bb.sdk.projects.get({ projectId: input.projectId }),
            readRetryOpts,
          );
          const reset = projectColors.reset(input.projectId);
          bb.realtime.publish(SIDEBAR_CHANNEL, {
            scopes: ["colors"],
            projectId: input.projectId,
          });
          return { reset };
        }
        case "detectIcon":
          return { iconEntry: await iconReader.detectProjectIcon(input.projectId) };
        case "detectIcons":
          return { iconEntries: await iconReader.detectProjectIcons(input.projectIds) };
        case "refreshIcons":
          return iconReader.refreshProjectIcons();
      }
    },

    async mutateSidebarPreset(input) {
      switch (input.action) {
        case "save": {
          const result = await sidebarPresets.save(input);
          bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["presets"] });
          bb.rpc?.experimental_invalidate?.(["sidebarPresets"]);
          return result;
        }
        case "rename": {
          const result = await sidebarPresets.rename(input);
          if (result === null) {
            throw new Error(`Sidebar preset "${input.id}" was not found.`);
          }
          bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["presets"] });
          bb.rpc?.experimental_invalidate?.(["sidebarPresets"]);
          return result;
        }
        case "delete": {
          const result = await sidebarPresets.remove(input.id);
          if (result.deleted) {
            bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["presets"] });
            bb.rpc?.experimental_invalidate?.(["sidebarPresets"]);
          }
          return result;
        }
      }
    },

    async nestMigration(input) {
      switch (input.action) {
        case "preview":
          return { preview: inspectNestMigration(db) };
        case "apply": {
          const applyResult = migrateFromNestDatabase(db, {
            includeGroups: input.includeGroups,
            includeFeatures: input.includeFeatures,
            includeExtras: input.includeExtras,
            force: true,
            log: (message) => bb.log.info(message),
          });
          if (applyResult.status === "migrated") {
            const hasFeatures =
              applyResult.imported.features > 0 ||
              applyResult.imported.featureBranches > 0 ||
              applyResult.imported.featureAdoptions > 0 ||
              applyResult.imported.featureBriefs > 0 ||
              applyResult.imported.featureDecisions > 0 ||
              applyResult.imported.featureRefs > 0;
            if (hasFeatures) await refreshFeatures().catch(() => {});
            void refreshSidebarIndex();
            bb.realtime.publish(SIDEBAR_CHANNEL, {
              scopes: ["groups", "order", "lifecycle", "colors"],
            });
            bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["nestMigration"] });
            if (hasFeatures) bb.realtime.publish("harbor:features", {});
            bb.rpc?.experimental_invalidate?.([
              "groups",
              "features",
              "nestMigration",
            ]);
          }
          return { applyResult };
        }
        case "dismissTip": {
          dismissNestMigrationTip(db);
          bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["nestMigration"] });
          bb.rpc?.experimental_invalidate?.(["nestMigration"]);
          return { ok: true };
        }
      }
    },

    async agentAccess(input) {
      if (input.action === "get") {
        return { tier: await agentAccess.get() };
      }
      const next = await agentAccess.set(input.tier);
      bb.realtime.publish(CONFIG_CHANNEL, { scopes: ["agentAccess"] });
      bb.rpc?.experimental_invalidate?.(["agentAccess"]);
      return { tier: next };
    },
  };
}
