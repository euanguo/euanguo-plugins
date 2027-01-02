/**
 * Unified cold-start & scoped delta bootstrap RPC handler.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";
import type { CaptainSnapshot } from "../../lib/domain/captain.ts";
import type { AgentAccessStore } from "../../lib/stores/agent-access-store.ts";
import type { AppearanceStore } from "../../lib/stores/appearance-store.ts";
import { inspectNestMigration } from "../../lib/stores/nest-migration.ts";
import type { SidebarPresetStore } from "../../lib/stores/sidebar-preset-store.ts";
import type { createGroupStore } from "../../lib/stores/group-store.ts";
import type { createOrderStore } from "../../lib/stores/order-store.ts";
import type { createProjectColorStore } from "../../lib/stores/project-color-store.ts";
import type { createProjectIconStore } from "../../lib/stores/project-icon-store.ts";
import type { createViewPreferenceStore } from "../../lib/stores/view-preference-store.ts";
import {
  BOOTSTRAP_SCOPES,
  type BootstrapScope,
  type HarborRpcHandlers,
} from "../contract.ts";
import type { FeatureService } from "../feature/service.ts";
import type { StoredLifecycleRow } from "../lifecycle-service.ts";
import type { RetryOptions } from "../loopback-retry.ts";
import type { ThreadPage, ThreadReader } from "../thread-reader.ts";
import { createProjectIconReader, type ProjectIconDeps } from "./settings.ts";
import { readPinnedOrder, readSettledThreads } from "./sidebar.ts";

export interface BootstrapHandlerDeps {
  readonly bb: BbPluginApi;
  readonly db: Database.Database;
  readonly appearance: AppearanceStore;
  readonly viewPreferences: ReturnType<typeof createViewPreferenceStore>;
  readonly groups: ReturnType<typeof createGroupStore>;
  readonly orders: ReturnType<typeof createOrderStore>;
  readonly projectColors: ReturnType<typeof createProjectColorStore>;
  readonly projectIcons: ReturnType<typeof createProjectIconStore>;
  readonly sidebarPresets: SidebarPresetStore;
  readonly agentAccess: AgentAccessStore;
  readonly worktreeHost: ProjectIconDeps["worktreeHost"];
  readonly projectSource: ProjectIconDeps["projectSource"];
  readonly readAllLifecycle: () => StoredLifecycleRow[];
  readonly threads: ThreadReader;
  readonly listVisibleThreadRows: () => Promise<ThreadPage>;
  readonly featureService: FeatureService;
  readonly captainSnapshot?: () => CaptainSnapshot;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
}

export function bootstrapHandlers(
  deps: BootstrapHandlerDeps,
): HarborRpcHandlers<"getSidebarBootstrap"> {
  const iconReader = createProjectIconReader({
    bb: deps.bb,
    projectIcons: deps.projectIcons,
    worktreeHost: deps.worktreeHost,
    appearance: deps.appearance,
    projectSource: deps.projectSource,
    signal: deps.signal,
    retry: deps.retry,
  });

  return {
    async getSidebarBootstrap(input, context) {
      const requested = new Set<BootstrapScope>(
        input.scopes && input.scopes.length > 0 ? input.scopes : BOOTSTRAP_SCOPES,
      );
      const result: Record<string, unknown> = {};
      const tasks: Promise<void>[] = [];

      if (requested.has("appearance")) {
        tasks.push(
          deps.appearance.get().then((v) => {
            result.appearance = v;
          }),
        );
      }
      if (requested.has("viewPreferences")) {
        result.viewPreferences = deps.viewPreferences.get();
      }
      if (requested.has("groups")) {
        result.groups = {
          groups: deps.groups.list(),
          assignment: deps.groups.assignments(),
        };
      }
      if (requested.has("order")) {
        result.order = {
          ...deps.orders.list(),
          revision: deps.orders.revision(),
        };
      }
      if (requested.has("colors")) {
        result.colors = { colors: deps.projectColors.list() };
      }
      if (requested.has("lifecycle")) {
        result.lifecycle = { rows: deps.readAllLifecycle() };
      }
      if (requested.has("nestMigration")) {
        result.nestMigration = inspectNestMigration(deps.db);
      }
      if (requested.has("presets")) {
        tasks.push(
          deps.sidebarPresets.list().then((presets) => {
            result.presets = { presets };
          }),
        );
      }
      if (requested.has("agentAccess")) {
        tasks.push(
          deps.agentAccess.get().then((tier) => {
            result.agentAccess = { tier };
          }),
        );
      }
      if (requested.has("icons")) {
        tasks.push(
          iconReader.listProjectIcons().then((v) => {
            result.icons = v;
          }),
        );
      }
      if (requested.has("pinned")) {
        tasks.push(
          readPinnedOrder(deps.listVisibleThreadRows).then((v) => {
            result.pinned = v;
          }),
        );
      }
      if (requested.has("settledThreads")) {
        tasks.push(
          readSettledThreads(deps.bb, deps.readAllLifecycle, deps.threads, {
            signal: context?.experimental_signal,
            disposeSignal: deps.signal,
          }).then(
            (v) => {
              result.settledThreads = v;
            },
          ),
        );
      }
      if (requested.has("features")) {
        tasks.push(
          deps.featureService.refresh().then((snapshot) => {
            result.features = {
              features: snapshot.features,
              members: snapshot.members,
              refLinks: snapshot.refLinks,
              adoptions: snapshot.adoptions,
              threadLinks: snapshot.threadLinks,
              dispatchPolicies: snapshot.dispatchPolicies,
              homeProjects: snapshot.homeProjects,
              featureProjectIds: snapshot.featureProjectIds,
              meta: snapshot.meta,
            };
          }),
        );
      }

      if (requested.has("captain") && deps.captainSnapshot !== undefined) {
        result.captain = deps.captainSnapshot();
      }

      await Promise.all(tasks);
      return result as Awaited<ReturnType<HarborRpcHandlers<"getSidebarBootstrap">["getSidebarBootstrap"]>>;
    },
  };
}
