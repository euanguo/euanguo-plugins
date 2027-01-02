// The server entry point wires storage, host reads, RPC handlers, scheduling,
// and agent tools. Domain rules stay in lib, and each RPC subject lives under
// server/rpc.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

// Relative, not the `@/` alias the frontend uses: bb loads this file directly
// as a path source, so nothing rewrites tsconfig paths for it.
import {
  PROJECT_COLOR_MIGRATION,
  createProjectColorStore,
} from "./lib/stores/project-color-store.ts";
import {
  PROJECT_ICON_MIGRATION,
  PROJECT_ICON_MTIME_MIGRATION,
  createProjectIconStore,
} from "./lib/stores/project-icon-store.ts";
import {
  MAX_FACTS_PATHS,
  worktreeDirectoryContract,
} from "./host/contract.ts";
import {
  GROUP_ASSIGNMENT_MIGRATION,
  GROUP_MIGRATION,
  createGroupStore,
} from "./lib/stores/group-store.ts";
import { MANUAL_ORDER_MIGRATION, createOrderStore } from "./lib/stores/order-store.ts";
import type { OrderWrite } from "./lib/stores/order-store.ts";
import {
  ORDER_REVISION_MIGRATION,
  ORDER_REVISION_SEED,
} from "./lib/stores/order-store.ts";
import {
  VIEW_PREFERENCE_MIGRATION,
  createViewPreferenceStore,
} from "./lib/stores/view-preference-store.ts";
import {
  SIDEBAR_CHANNEL,
} from "./lib/realtime-channels.ts";
import { createRepoFactsCache, type WorkspaceProbe } from "./lib/stores/repo-facts.ts";
import { createAgentAccessStore } from "./lib/stores/agent-access-store.ts";
import { CAPTAIN_MIGRATIONS } from "./lib/stores/captain-store.ts";
import { featureRootParent } from "./lib/domain/feature-root.ts";
import { normalizeFeaturePath } from "./lib/domain/features.ts";
import {
  SIDEBAR_INDEX_MIGRATION,
  createSidebarIndexCache,
} from "./lib/agent/index-cache.ts";
import { wireAgentTools } from "./lib/agent/wire.ts";
import type { AgentToolDeps } from "./lib/agent/actions.ts";

const SCOPE_ICON_MIGRATION = `CREATE TABLE IF NOT EXISTS scope_icons (
  scope_key  TEXT PRIMARY KEY,
  icon       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
)`;

const migrations = [
  // bb's archive cascades to child threads and reports every id it took,
  // stored alongside the row so un-settling restores children too.
  `CREATE TABLE IF NOT EXISTS thread_lifecycle (
     thread_id           TEXT PRIMARY KEY,
     settled_at          INTEGER,
     snoozed_until       INTEGER,
     snoozed_at          INTEGER,
     archived_thread_ids TEXT
   )`,
  PROJECT_COLOR_MIGRATION,
  GROUP_MIGRATION,
  GROUP_ASSIGNMENT_MIGRATION,
  MANUAL_ORDER_MIGRATION,
  VIEW_PREFERENCE_MIGRATION,
  SCOPE_ICON_MIGRATION,
  PROJECT_ICON_MIGRATION,
  ORDER_REVISION_MIGRATION,
  SIDEBAR_INDEX_MIGRATION,
  ...FEATURE_REPOSITORY_MIGRATIONS,
  // Appended: project icons now remember the source file's mtime, so a changed
  // icon replaces its cached bytes instead of being believed forever.
  PROJECT_ICON_MTIME_MIGRATION,
  // Appended: Feature Hub Threads — explicit external thread links and
  // per-feature default dispatch policies.
  FEATURE_THREAD_LINK_MIGRATION,
  FEATURE_THREAD_LINK_INDEX_MIGRATION,
  FEATURE_DISPATCH_POLICY_MIGRATION,
  // Appended: explicit draft vs materialized phase and retired draft root path
  // tracking for clean draft isolation and garbage collection.
  ...FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
  // Appended: live feature state — notes, questions, planned tasks, the event
  // journal (state version) and per-thread dispatch intents.
  ...FEATURE_STATE_MIGRATIONS,
  // Appended: Harbor Captain orchestration tables and indexes.
  ...CAPTAIN_MIGRATIONS,
];

export const HARBOR_MIGRATIONS: readonly string[] = migrations;

// The RPC surface lives in `server/contract.ts` — it is the whole file there,
// which is what lets a handler and the shape it promises be read together.
import { createThreadReader } from "./server/thread-reader.ts";
import { createLifecycleService } from "./server/lifecycle-service.ts";
import { createHarborAgentActions } from "./server/agent-actions.ts";
import { createBulkDeleteService } from "./server/bulk-delete-service.ts";
import { createWorktreeRemovalService } from "./server/worktree-removal-service.ts";
import { createProjectService } from "./server/project-service.ts";
import {
  createWorkspaceService,
  WORKTREE_REMOVAL_TIMEOUT_MS,
} from "./server/workspace-service.ts";
import { createSidebarIndexService } from "./server/sidebar-index-service.ts";
import { FEATURE_REPOSITORY_MIGRATIONS } from "./lib/stores/feature-repository.ts";
import { FEATURE_DISPATCH_POLICY_MIGRATION } from "./lib/stores/feature-dispatch-store.ts";
import { FEATURE_STATE_MIGRATIONS } from "./lib/stores/feature-state-store.ts";
import {
  FEATURE_LIFECYCLE_PHASE_MIGRATIONS,
  FEATURE_THREAD_LINK_INDEX_MIGRATION,
  FEATURE_THREAD_LINK_MIGRATION,
} from "./lib/stores/feature-store.ts";
import { registerStartupPrimeService } from "./server/startup-prime.ts";
import { wireCaptain } from "./server/captain/wiring.ts";
import { wireFeatures } from "./server/feature/wiring.ts";
import { createAppearanceStore } from "./lib/stores/appearance-store.ts";
import { createSidebarPresetStore } from "./lib/stores/sidebar-preset-store.ts";
import { bootstrapHandlers } from "./server/rpc/bootstrap.ts";
import { settingsHandlers } from "./server/rpc/settings.ts";
import { sidebarHandlers } from "./server/rpc/sidebar.ts";
import { workspaceHandlers } from "./server/rpc/workspaces.ts";
import { harborRpcContract } from "./server/contract.ts";

/**
 * A `realpath` and a few small reads per directory, over a whole sidebar.
 *
 * Longer than the icon probe because it is one call for every workspace rather
 * than one call for one checkout, and still short enough that a machine which is
 * not going to answer does not hold the first frame.
 */
const WORKSPACE_FACTS_TIMEOUT_MS = 15_000;

export default function plugin(bb: BbPluginApi) {
  const disposeController = new AbortController();
  const agentAccess = createAgentAccessStore(bb);
  const appearance = createAppearanceStore(bb);
  const sidebarPresets = createSidebarPresetStore(bb);

  const db = bb.storage.database();
  bb.storage.migrate(db, migrations);
  // The counter's single row. `INSERT OR IGNORE` so a database that already has
  // it — every one after the first boot on this build — is left alone.
  db.prepare(ORDER_REVISION_SEED).run();
  const projectColors = createProjectColorStore(db);
  const projectIcons = createProjectIconStore(db);
  const groups = createGroupStore(db);
  const orders = createOrderStore(db);
  const viewPreferences = createViewPreferenceStore(db);
  const threadReader = createThreadReader(bb, {
    signal: disposeController.signal,
  });
  const worktreeHost = bb.hosts.experimental_client({
    contract: worktreeDirectoryContract,
  });

  /**
   * What each machine last said about the directories it holds.
   *
   * The probe is the only place this plugin asks a machine something bb cannot
   * answer, and it is deliberately not fatal: a machine that does not reply
   * leaves the workspaces on it placed by their paths alone, which the tree
   * draws and the diagnostics say is unverified.
   */
  const probeWorkspaceFacts: WorkspaceProbe = async (hostId, paths) => {
    const facts = [];
    for (let start = 0; start < paths.length; start += MAX_FACTS_PATHS) {
      const chunk = paths.slice(start, start + MAX_FACTS_PATHS);
      const answer = await worktreeHost.call(
        "resolveWorkspaceFacts",
        { paths: chunk },
        { hostId, timeoutMs: WORKSPACE_FACTS_TIMEOUT_MS },
      );
      for (const fact of answer.facts) {
        facts.push({ ...fact, hostId });
      }
    }
    return facts;
  };
  const repoFacts = createRepoFactsCache({ probe: probeWorkspaceFacts });

  const workspaceService = createWorkspaceService({
    bb,
    removeViaGit: (args) =>
      worktreeHost.call(
        "removeWorktree",
        { path: args.path, mainRepoPath: args.mainRepoPath },
        {
          hostId: args.hostId,
          timeoutMs: WORKTREE_REMOVAL_TIMEOUT_MS,
        },
      ),
    probeWorkspaceFacts,
    signal: disposeController.signal,
  });

  /**
   * The one worktree-removal implementation, shared by the RPC and the agent
   * tools so both survey twice and follow the same archive-before-delete order.
   */
  const worktreeRemoval = createWorktreeRemovalService({
    bb,
    surveyWorktree: workspaceService.surveyWorktree,
    removeWorktreeDirectory: workspaceService.removeWorktreeDirectory,
    invalidateFacts: () => repoFacts.invalidate(),
  });

  /**
   * The four writes an agent and the sidebar's own menus share.
   *
   * One seam rather than two implementations of "file this project under that
   * group". Two would be two places for the publish to be forgotten, and the
   * symptom is the one thing a user will not forgive — a click that appears to do
   * nothing, or a list that changes without being asked.
   *
   * `createGroup` answers null where the store throws, because a tool has to say
   * what happened and the sidebar's own dialog already has a message for it.
   */
  const lifecycleService = createLifecycleService({ bb, db });
  const {
    readAll,
    readOne,
    clear,
    settleThread,
    unsettleThread,
    snoozeThread,
    batchSettle,
  } = lifecycleService;

  const sidebarIndex = createSidebarIndexCache(db);
  let refreshSidebarIndexRef: (options?: {
    readonly afterWrite?: boolean;
  }) => Promise<unknown> = async () => null;

  const { projectSource } = workspaceService;
  let captainCleanupRef: {
    readonly handleFeatureArchived: (featureId: string) => void;
    readonly handleFeatureDeleted: (featureId: string) => void;
  } | null = null;
  const featureWiring = wireFeatures({
    db,
    bb,
    worktreeHost,
    projectSource,
    lifecycle: lifecycleService,
    getSidebarIndex: () => sidebarIndex.read(),
    refreshSidebarIndex: (options) => refreshSidebarIndexRef(options),
    onFeatureArchived: (featureId) => captainCleanupRef?.handleFeatureArchived(featureId),
    onFeatureDeleted: (featureId) => captainCleanupRef?.handleFeatureDeleted(featureId),
  });

  const captainWiring = wireCaptain({
    bb,
    db,
    getTier: () => agentAccess.current(),
    lifecycle: lifecycleService,
    features: {
      findFeature: (featureId) => {
        const snap = featureWiring.service.snapshot();
        const feature = snap.features.find((candidate) => candidate.id === featureId);
        if (feature === undefined) return null;
        return {
          feature,
          members: snap.members.filter((member) => member.featureId === featureId),
        };
      },
      locateForThread: (context) => featureWiring.service.locateForThread(context),
      linkThread: (args) => featureWiring.service.linkThread(args),
      homeProjectId: async (feature) => {
        const rootPath = feature.rootPath ?? feature.draftRootPath ?? null;
        if (rootPath === null) return null;
        const containerPath = normalizeFeaturePath(featureRootParent(rootPath));
        return featureWiring.service.snapshot().homeProjects[containerPath] ?? null;
      },
    },
    spawnPort: {
      spawn: (args) => featureWiring.spawnPort.spawn(args),
      environment: (environmentId) => featureWiring.spawnPort.environment(environmentId),
    },
  });
  captainCleanupRef = captainWiring.service;

  /**
   * The sidebar's own state, written down where a synchronous callback can read it.
   *
   * `bb.agents.contributeInstructions` and `bb.agents.configure` both run on the
   * thread-start path and both must be synchronous, and both need things that
   * only come back from an await. This is the answer: refreshed by every read the
   * server already performs, and by a prime at load so the first thread of a
   * session is not told nothing.
   */
  const sidebarIndexService = createSidebarIndexService({
    bb,
    groups,
    repoFacts,
    index: sidebarIndex,
    featureStore: featureWiring.store,
    featureMembers: () => featureWiring.service.snapshot().members,
    signal: disposeController.signal,
  });
  const {
    readWorkspaceDescriptors,
    refreshAndReadDescriptors,
    refresh: refreshSidebarIndex,
  } = sidebarIndexService;
  refreshSidebarIndexRef = refreshSidebarIndex;

  const bulkDelete = createBulkDeleteService({
    bb,
    threads: threadReader,
  });

  /**
   * Project and group writes share one service, so a click and an agent tool
   * cannot disagree about publishing or refreshing the materialized index.
   */
  const projectService = createProjectService({
    bb,
    groups,
    orders,
    refreshIndex: refreshSidebarIndex,
  });

  const harborAgentActions = createHarborAgentActions({
    bb,
    projects: projectService,
    lifecycle: lifecycleService,
    bulkDelete,
    removal: worktreeRemoval,
    getSidebarIndex: () => sidebarIndex.read(),
    refreshIndex: refreshSidebarIndex,
  });

  const agentDeps: AgentToolDeps = {
    index: () => sidebarIndex.read(),
    refreshIndex: (options) => refreshSidebarIndex(options),
    actions: harborAgentActions,
  };

  const orderOutcome = (result: OrderWrite) => {
    if (result.ok) bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["order"] });
    if (result.ok) bb.rpc?.experimental_invalidate?.(["order"]);
    return {
      ok: result.ok,
      stale: !result.ok && result.reason === "stale",
      revision: result.revision,
    };
  };

  /**
   * The environment and project records both workspace-level reads describe.
   *
   * One mapper, because the two reads are about the same two tables: a second
   * copy would be a second place for a field to be forgotten, and a workspace
   * classified from a field that is always undefined is drawn wrong rather than
   * not drawn.
   */
  bb.rpc.register(harborRpcContract, {
    ...bootstrapHandlers({
      bb,
      db,
      appearance,
      viewPreferences,
      groups,
      orders,
      projectColors,
      projectIcons,
      sidebarPresets,
      agentAccess,
      worktreeHost,
      projectSource,
      readAllLifecycle: readAll,
      threads: threadReader,
      listVisibleThreadRows: () => threadReader.listVisibleThreadRows(),
      featureService: featureWiring.service,
      captainSnapshot: () => captainWiring.service.snapshot(),
      signal: disposeController.signal,
    }),
    ...settingsHandlers({
      bb,
      db,
      appearance,
      sidebarPresets,
      viewPreferences,
      agentAccess,
      projectColors,
      projectIcons,
      worktreeHost,
      projectSource,
      refreshFeatures: () => featureWiring.service.refresh({ afterWrite: true }),
      refreshSidebarIndex,
      signal: disposeController.signal,
    }),
    ...sidebarHandlers({
      bb,
      groups,
      projects: projectService,
      orders,
      orderOutcome,
      readAll,
      settleThread,
      unsettleThread,
      snoozeThread,
      batchSettleThreads: (threadIds) => batchSettle(threadIds, true),
      threads: threadReader,
      listVisibleThreadRows: () => threadReader.listVisibleThreadRows(),
      bulkDelete,
      signal: disposeController.signal,
    }),
    ...workspaceHandlers({
      bb,
      projects: projectService,
      harborAgentActions,
      readWorkspaceDescriptors,
      refreshSidebarIndex,
      getWorkspaceOwnershipMode: async () => (await appearance.get()).workspaceOwnership,
      verifyPathExists: async (hostId, path) => {
        const facts = await probeWorkspaceFacts(hostId, [path]).catch(() => []);
        const match = facts.find((fact) => fact.path === path) ?? facts[0];
        return match === undefined ? null : match.isDirectory;
      },
      refreshAndReadDescriptors,
      removal: worktreeRemoval,
      signal: disposeController.signal,
    }),
    ...featureWiring.handlers,
    ...captainWiring.handlers,
  });

  // A deleted thread must not leave a row behind that would park a future
  // thread reusing the id, and stale links/rows accumulate otherwise.
  bb.events.on("thread.deleted", ({ thread }) => {
    clear(thread.id);
    featureWiring.service.unlinkThread(thread.id);
    captainWiring.service.handleThreadDeleted(thread.id);
    void featureWiring.service.cleanupRetiredDraftRoots();
  });

  /**
   * The settled shelf's heartbeat.
   *
   * An archived thread is invisible to the host's sidebar view, so no host
   * update can tell the frontend that a settled thread started working or
   * finished a turn. Without this the un-settle rule — new attention brings a
   * thread back — would never fire again for anything on the shelf. A publish
   * only asks the frontend to re-read; the decision stays where it was.
   */
  const onThreadActivity = ({ thread }: { thread: { id: string } }) => {
    void featureWiring.service.handleThreadActivity(thread.id);
    if (readOne(thread.id)?.settledAt == null) return;
    bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["lifecycle"], threadId: thread.id });
  };
  bb.events.on("thread.active", onThreadActivity);
  bb.events.on("thread.idle", onThreadActivity);
  bb.events.on("thread.failed", onThreadActivity);
  bb.onDispose(() => {
    disposeController.abort(new Error("plugin disposed"));
    captainWiring.dispose();
    featureWiring.service.dispose();
  });

  /**
   * Harbor in front of agents: the map they can read, the four writes they may
   * make, and the summary every thread is told.
   *
   * Registered last because it is the one part of the plugin that is optional at
   * runtime: everything above is the sidebar, and this is a surface on top of it.
   */
  const agentTools = wireAgentTools({
    bb,
    getTier: () => agentAccess.current(),
    deps: agentDeps,
    features: featureWiring.agentPort,
    spawn: featureWiring.spawnPort,
    captain: captainWiring.agentPort,
  });

  /**
   * Prime the index so the first thread of a session is told about the sidebar
   * rather than about the fact that nothing has been read yet.
   *
   * Deliberately not awaited: it is a round trip to every machine holding a
   * workspace, and the plugin's own load should not wait on one. Until it lands,
   * the instruction provider contributes a sentence saying so, and the map tool
   * says the same thing — both true, neither wrong.
   */
  /**
   * Prime the index, and keep trying until a machine answers.
   *
   * The retry is not belt-and-braces, it is the difference between the feature
   * working and not. bb's own sidebar list stays the default, so a user who has
   * not switched to Harbor never opens it — and if the only thing that refreshed
   * the index were a sidebar read, every agent in that install would be told
   * nothing about the organization layer, for ever.
   *
   * Bounded and self-cancelling: it stops on the first answer, and a machine that
   * is truly gone leaves the index unread rather than wrong.
   */
  registerStartupPrimeService(bb, "prime-sidebar-index", (signal) =>
    sidebarIndexService.prime(5, signal),
  );

  /**
   * `bb harbor status` — what an agent can reach right now, and why.
   */
  bb.cli.register({
    name: "harbor",
    summary: "Inspect Harbor's agent access tier and exposed tools",
    commands: [
      {
        name: "status",
        summary: "Show the active agent access tier and the tools it exposes",
        usage: "bb harbor status [--json]",
      },
    ],
    run(argv) {
      const tier = agentAccess.current();
      const enabled = agentTools.enabledToolNames();
      const index = sidebarIndex.read();
      const describeIndex = (): string =>
        index === null
          ? "index: not read yet"
          : `index: ${index.projects.length} projects, ${index.groups.length} groups, ` +
            `${index.repoFacts.repos.length} repositories, ` +
            `${index.repoFacts.diagnostics.length} findings`;
      return {
        exitCode: 0,
        stdout: argv.includes("--json")
          ? JSON.stringify({
              tier,
              tools: enabled,
            })
          : [
              `access: ${tier}`,
              `tools (${enabled.length}): ${enabled.join(", ") || "(none)"}`,
              describeIndex(),
            ].join("\n"),
        stderr: "",
      };
    },
  });
}
