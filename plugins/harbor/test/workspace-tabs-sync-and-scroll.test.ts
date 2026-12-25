import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import { threadFamilies } from "../lib/domain/inbox.ts";
import { buildInboxView } from "../lib/domain/inbox-view.ts";
import { resolveShelf, type ThreadLifecycleRow, type ThreadShelf } from "../lib/domain/lifecycle.ts";
import { rollupSignalCount, rollupThreads } from "../lib/domain/rollup.ts";
import { mergeSettledThreads, toSidebarThread } from "../lib/domain/settled-threads.ts";
import { buildTree } from "../lib/domain/tree.ts";
import {
  compareWorkspaceTabThreads,
  resolveWorkspaceFamilies,
  shouldSurfaceThread,
  visibleRootOf,
} from "../lib/domain/workspace-family-view.ts";
import type { WorkspaceEnvironmentDescriptor } from "../lib/domain/workspace.ts";
import {
  canParkWorkspaceTab,
  computeHiddenAttention,
  resolveActiveFamily,
  resolveRootInWorkspace,
  resolveWorkspaceLandingThread,
  safeLastReadAt,
  untitledCloseTarget,
  workspaceSwitchTarget,
  workspaceTabs,
} from "../lib/domain/workspace-tabs.ts";
import { workspaceOpenTarget } from "../lib/domain/workspace-view.ts";
import {
  canConsumeScrollHandoff,
  computeHandoffRestoreScrollLeft,
  createScrollHandoffStore,
  createTabShapeMemoryStore,
  SCROLL_HANDOFF_TTL_MS,
  shouldSuppressProgrammaticScroll,
  type ScrollHandoff,
} from "../lib/ui/tab-strip-scroll-math.ts";
import {
  computeRevealScrollLeft,
  tabShapeReplay,
  type TabShapeFrame,
} from "../lib/ui/tab-strip-motion-math.ts";
import { testWorkspaceIndex } from "./_workspace-index.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const root = new URL("..", import.meta.url).href;
    const candidates = [
      `${root}${specifier.slice(2)}`,
      `${root}${specifier.slice(2)}.ts`,
      `${root}${specifier.slice(2)}.tsx`,
    ];
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return nextResolve(candidate, context);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  },
});

const { useTabStripScroll } = await import("../hooks/use-tab-strip-scroll.ts");

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const NOW = 1_750_000_000_000;

function makeEnvironment(
  id: string,
  projectId: string,
  dir: string,
  overrides: Partial<WorkspaceEnvironmentDescriptor> = {},
): WorkspaceEnvironmentDescriptor {
  return {
    id,
    projectId,
    hostId: "host_local",
    path: dir,
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    name: "main",
    providerId: "claude-code",
    workspaceDisplayKind: "other",
    ...overrides,
  };
}

function makeProject(id: string, name: string, isPersonal = false): PluginSidebarProject {
  return {
    id,
    name,
    isPersonal,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  };
}

function makeThread(
  id: string,
  projectId: string,
  environmentId: string | null,
  overrides: Partial<PluginSidebarThread> = {},
): PluginSidebarThread {
  return {
    id,
    projectId,
    title: id,
    titleFallback: id,
    displayTitle: id,
    parentThreadId: null,
    parentNotifications: "auto",
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
    },
    indicator: "none",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    isHidden: false,
    createdAt: 100,
    updatedAt: NOW - 10_000,
    lastReadAt: null,
    latestAttentionAt: 100,
    experimental_statusChangedAt: 100,
    experimental_workEnvironmentIds: [],
    environment:
      environmentId === null
        ? null
        : {
            id: environmentId,
            name: "main",
            branchName: "main",
            providerId: "claude-code",
            workspaceDisplayKind: null,
          },
    host: null,
    href: `/projects/${projectId}/threads/${id}`,
    ...overrides,
  } as unknown as PluginSidebarThread;
}

function makeShelfFor(
  rows: ReadonlyMap<string, ThreadLifecycleRow>,
  now: number,
): (thread: PluginSidebarThread) => ThreadShelf {
  return (thread) =>
    resolveShelf(
      rows.get(thread.id),
      {
        hasPendingInteraction: thread.hasPendingInteraction,
        isWorking:
          thread.indicator === "runtime" ||
          thread.indicator === "workflow" ||
          thread.indicator === "background-agent" ||
          thread.indicator === "background-command" ||
          thread.indicator === "plan-mode" ||
          thread.indicator === "working-draft" ||
          thread.activity.workflows > 0 ||
          thread.activity.backgroundAgents > 0 ||
          thread.activity.backgroundCommands > 0 ||
          thread.activity.planMode > 0,
        isUnread: thread.isUnread,
        latestAttentionAt: thread.latestAttentionAt,
      },
      now,
    );
}

function buildSampleInbox(input: {
  threads: readonly PluginSidebarThread[];
  projects: readonly PluginSidebarProject[];
  environments: Readonly<Record<string, WorkspaceEnvironmentDescriptor>>;
  projectDescriptors: Readonly<
    Record<string, { projectId: string; sourcePath: string; sourceHostId: string }>
  >;
  lifecycleRows?: ReadonlyMap<string, ThreadLifecycleRow>;
  activeThreadId?: string | null;
}) {
  const lifecycleRows = input.lifecycleRows ?? new Map<string, ThreadLifecycleRow>();
  const parkedThreadIds = new Set(lifecycleRows.keys());
  const shelfFor = makeShelfFor(lifecycleRows, NOW);
  const workspaceIndex = testWorkspaceIndex({
    environments: input.environments,
    projects: input.projectDescriptors,
  });
  const view = buildInboxView({
    threads: input.threads,
    projects: input.projects,
    parkedThreadIds,
    shelfFor,
    wakeAtFor: (t) => lifecycleRows.get(t.id)?.snoozedUntil ?? null,
    now: NOW,
    filterPreset: "all",
    searchQuery: "",
    selectedRootIds: new Set(),
    selectionMode: false,
    groupScope: { kind: "all" },
    organization: { assignment: {}, sections: [] },
    organizationIds: new Set(),
    groups: [],
    viewPreferences: {
      organizationMode: "project",
      projectSort: "manual",
      threadSort: "manual",
      worktreeSort: "manual",
    },
    projectOrder: {},
    familyOrder: {},
    workspaceOrder: {},
    paths: { environments: input.environments, projects: input.projectDescriptors },
    repoFacts: { repoKeyByProject: {} },
    workspaceOwnership: undefined,
    workspaceIndex,
    sidebarMode: "workspaces",
    activeThreadId: input.activeThreadId ?? null,
    mergeRepos: false,
    features: [],
    featureAdoptions: {},
  });
  return { view, workspaceIndex, parkedThreadIds, shelfFor };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Module 1: unified sidebar/header visible family resolution", () => {
  const environments = {
    env_personal: makeEnvironment("env_personal", "proj_personal", "/repos/personal"),
    env_primary: makeEnvironment("env_primary", "proj_sample0001", "/repos/acme-app"),
    env_wt_b: makeEnvironment("env_wt_b", "proj_sample0001", "/repos/acme-app-wt", {
      isWorktree: true,
      branchName: "feat/side",
    }),
  };
  const projectDescriptors = {
    proj_personal: {
      projectId: "proj_personal",
      sourcePath: "/repos/personal",
      sourceHostId: "host_local",
    },
    proj_sample0001: {
      projectId: "proj_sample0001",
      sourcePath: "/repos/acme-app",
      sourceHostId: "host_local",
    },
  };
  const projects = [
    makeProject("proj_personal", "Personal", true),
    makeProject("proj_sample0001", "acme-app"),
  ];
  const keyPrimary = "ws:host_local:/repos/acme-app";
  const keyWtB = "ws:host_local:/repos/acme-app-wt";

  it("promotes cross-project dispatched threads and their descendants permanently even when unselected", () => {
    const threads = [
      makeThread("thr_personal_plan", "proj_personal", "env_personal", { createdAt: 1 }),
      makeThread("thr_quiet_root", "proj_sample0001", "env_primary", { createdAt: 10 }),
      makeThread("thr_sample_orch", "proj_sample0001", "env_primary", {
        parentThreadId: "thr_personal_plan",
        createdAt: 20,
        indicator: "runtime",
      }),
      makeThread("thr_sample_worker", "proj_sample0001", "env_primary", {
        parentThreadId: "thr_sample_orch",
        createdAt: 30,
        hasPendingInteraction: true,
      }),
      makeThread("thr_sample_reviewer", "proj_sample0001", "env_primary", {
        parentThreadId: "thr_personal_plan",
        createdAt: 15,
      }),
    ];

    const { view, workspaceIndex, parkedThreadIds, shelfFor } = buildSampleInbox({
      threads,
      projects,
      environments,
      projectDescriptors,
      activeThreadId: "thr_quiet_root",
    });

    const primaryWs = view.treeNodes
      .flatMap((g) => g.projects)
      .find((p) => p.project.id === "proj_sample0001")
      ?.workspaces.find((w) => w.ref.key === keyPrimary);
    assert.ok(primaryWs);

    // Selecting an unrelated quiet root still exposes both cross-project orphan roots.
    const tabs = workspaceTabs(threads, keyPrimary, "thr_quiet_root", workspaceIndex, NOW, {
      parkedThreadIds,
      shelfFor,
    });
    assert.deepEqual(
      tabs.map((tab) => tab.thread.id),
      ["thr_sample_orch", "thr_sample_reviewer", "thr_quiet_root"],
    );

    const orchTab = tabs.find((tab) => tab.thread.id === "thr_sample_orch");
    assert.ok(orchTab);
    assert.equal(orchTab.orphanReason, "cross-project");
    assert.equal(orchTab.isOrphanFallback, true);
    assert.equal(orchTab.externalParent?.id, "thr_personal_plan");
    assert.equal(orchTab.childCount, 1);
    assert.equal(orchTab.children[0]?.thread.id, "thr_sample_worker");
    assert.equal(orchTab.status.kind, "needs-you");

    // An orphan root with children stays `attached` so sub-bar shows BOTH Back-to-parent and children.
    const activeOrch = resolveActiveFamily(tabs, threads, "thr_sample_orch");
    assert.equal(activeOrch.kind, "attached");
    if (activeOrch.kind === "attached") {
      assert.equal(activeOrch.orphanReason, "cross-project");
      assert.equal(activeOrch.externalParent?.id, "thr_personal_plan");
      assert.equal(activeOrch.rootTab.childCount, 1);
    }

    // Hard invariant I1: sidebar WorkspaceNode.rollup equals header tab rollup counts.
    const tabRollup = rollupThreads(
      tabs.flatMap((tab) => [tab.thread, ...tab.children.map((c) => c.thread)]),
      NOW,
    );
    assert.equal(primaryWs.rollup.failed, tabRollup.failed);
    assert.equal(primaryWs.rollup.needsYou, tabRollup.needsYou);
    assert.equal(primaryWs.rollup.working, tabRollup.working);
    assert.equal(primaryWs.rollup.unread, tabRollup.unread);
  });

  it("promotes active children whose root is settled or snoozed on both sidebar and header", () => {
    const lifecycleRows = new Map<string, ThreadLifecycleRow>([
      [
        "thr_settled_root",
        { threadId: "thr_settled_root", settledAt: NOW - 5_000, snoozedUntil: null, snoozedAt: null },
      ],
      [
        "thr_snoozed_root",
        { threadId: "thr_snoozed_root", settledAt: null, snoozedUntil: NOW + 60_000, snoozedAt: NOW - 5_000 },
      ],
    ]);
    const threads = [
      makeThread("thr_settled_root", "proj_sample0001", "env_primary", {
        createdAt: 10,
        isArchived: true,
        latestAttentionAt: NOW - 10_000,
      }),
      makeThread("thr_working_child", "proj_sample0001", "env_primary", {
        parentThreadId: "thr_settled_root",
        createdAt: 20,
        indicator: "runtime",
      }),
      makeThread("thr_snoozed_root", "proj_sample0001", "env_primary", {
        createdAt: 30,
        latestAttentionAt: NOW - 10_000,
      }),
      makeThread("thr_waiting_child", "proj_sample0001", "env_primary", {
        parentThreadId: "thr_snoozed_root",
        createdAt: 40,
        hasPendingInteraction: true,
      }),
      makeThread("thr_idle_root", "proj_sample0001", "env_primary", { createdAt: 5 }),
    ];

    const { view, workspaceIndex, parkedThreadIds, shelfFor } = buildSampleInbox({
      threads,
      projects,
      environments,
      projectDescriptors,
      lifecycleRows,
      activeThreadId: "thr_idle_root",
    });

    const primaryWs = view.treeNodes
      .flatMap((g) => g.projects)
      .find((p) => p.project.id === "proj_sample0001")
      ?.workspaces.find((w) => w.ref.key === keyPrimary);
    assert.ok(primaryWs);

    const tabs = workspaceTabs(threads, keyPrimary, "thr_idle_root", workspaceIndex, NOW, {
      parkedThreadIds,
      shelfFor,
    });
    assert.deepEqual(
      tabs.map((tab) => [tab.thread.id, tab.orphanReason]),
      [
        ["thr_waiting_child", "snoozed"],
        ["thr_working_child", "settled"],
        ["thr_idle_root", null],
      ],
    );

    const tabRollup = rollupThreads(
      tabs.flatMap((tab) => [tab.thread, ...tab.children.map((c) => c.thread)]),
      NOW,
    );
    assert.equal(primaryWs.rollup.needsYou, 1);
    assert.equal(primaryWs.rollup.working, 1);
    assert.equal(primaryWs.rollup.needsYou, tabRollup.needsYou);
    assert.equal(primaryWs.rollup.working, tabRollup.working);
  });

  it("keeps quiet vs actionable isHidden threads consistent on both sidebar and header", () => {
    const quietHidden = makeThread("thr_hidden_quiet", "proj_sample0001", "env_primary", {
      isHidden: true,
      createdAt: 20,
    });
    const workingHidden = makeThread("thr_hidden_work", "proj_sample0001", "env_primary", {
      isHidden: true,
      indicator: "runtime",
      createdAt: 30,
    });
    const visibleIdle = makeThread("thr_visible_idle", "proj_sample0001", "env_primary", {
      createdAt: 10,
    });

    assert.equal(shouldSurfaceThread(quietHidden, null), false);
    assert.equal(shouldSurfaceThread(quietHidden, "thr_hidden_quiet"), true);
    assert.equal(shouldSurfaceThread(workingHidden, null), true);

    const threads = [quietHidden, workingHidden, visibleIdle];
    const { view, workspaceIndex, parkedThreadIds, shelfFor } = buildSampleInbox({
      threads,
      projects,
      environments,
      projectDescriptors,
      activeThreadId: "thr_visible_idle",
    });

    const primaryWs = view.treeNodes
      .flatMap((g) => g.projects)
      .find((p) => p.project.id === "proj_sample0001")
      ?.workspaces.find((w) => w.ref.key === keyPrimary);
    assert.ok(primaryWs);

    const sidebarIds = primaryWs.families.map((f) => f.root.id).sort();
    const headerTabs = workspaceTabs(threads, keyPrimary, "thr_visible_idle", workspaceIndex, NOW, {
      parkedThreadIds,
      shelfFor,
    });
    const headerIds = headerTabs.map((t) => t.thread.id).sort();

    assert.deepEqual(sidebarIds, ["thr_hidden_work", "thr_visible_idle"]);
    assert.deepEqual(headerIds, sidebarIds);
    assert.equal(primaryWs.rollup.working, 1);
  });

  it("preserves exact rollup signal parity between sidebar and header across 200 random topologies", () => {
    const rng = mulberry32(0x4b0101);
    const indicators = [
      "none",
      "unread-success",
      "runtime",
      "waiting-for-input",
      "unread-error",
    ] as const;

    for (let trial = 0; trial < 200; trial += 1) {
      const threads: PluginSidebarThread[] = [];
      const lifecycleRows = new Map<string, ThreadLifecycleRow>();
      const count = 4 + Math.floor(rng() * 10);

      for (let i = 0; i < count; i += 1) {
        const id = `thr_t${trial}_${i}`;
        const proj = rng() < 0.3 ? "proj_personal" : "proj_sample0001";
        const envId =
          proj === "proj_personal"
            ? "env_personal"
            : rng() < 0.7
              ? "env_primary"
              : "env_wt_b";
        const parentId =
          i > 0 && rng() < 0.55
            ? threads[Math.floor(rng() * i)]?.id ?? null
            : null;
        const indicator = indicators[Math.floor(rng() * indicators.length)] ?? "none";
        const isArchived = rng() < 0.15;
        const isHidden = rng() < 0.2;
        const t = makeThread(id, proj, envId, {
          parentThreadId: parentId,
          indicator,
          isUnread: indicator === "unread-success" || rng() < 0.15,
          hasPendingInteraction: indicator === "waiting-for-input",
          isArchived,
          isHidden,
          createdAt: i + 1,
          latestAttentionAt: NOW - 10_000,
        });
        threads.push(t);

        const parkRoll = rng();
        if (!isArchived && indicator === "none" && !t.isUnread && parkRoll < 0.15) {
          lifecycleRows.set(id, {
            threadId: id,
            settledAt: NOW - 5_000,
            snoozedUntil: null,
            snoozedAt: null,
          });
        } else if (!isArchived && indicator === "none" && !t.isUnread && parkRoll < 0.25) {
          lifecycleRows.set(id, {
            threadId: id,
            settledAt: null,
            snoozedUntil: NOW + 60_000,
            snoozedAt: NOW - 5_000,
          });
        }
      }

      const { view, workspaceIndex, parkedThreadIds, shelfFor } = buildSampleInbox({
        threads,
        projects,
        environments,
        projectDescriptors,
        lifecycleRows,
      });

      const sampleProject = view.treeNodes
        .flatMap((g) => g.projects)
        .find((p) => p.project.id === "proj_sample0001");
      for (const wsKey of [keyPrimary, keyWtB]) {
        const wsNode = sampleProject?.workspaces.find((w) => w.ref.key === wsKey);
        const tabs = workspaceTabs(threads, wsKey, "", workspaceIndex, NOW, {
          parkedThreadIds,
          shelfFor,
        });
        const tabRollup = rollupThreads(
          tabs.flatMap((tab) => [tab.thread, ...tab.children.map((c) => c.thread)]),
          NOW,
        );
        if (wsNode === undefined) {
          assert.equal(rollupSignalCount(tabRollup), 0, `trial ${trial} ws ${wsKey}`);
        } else {
          assert.equal(wsNode.rollup.failed, tabRollup.failed, `failed parity trial ${trial} ${wsKey}`);
          assert.equal(wsNode.rollup.needsYou, tabRollup.needsYou, `needsYou parity trial ${trial} ${wsKey}`);
          assert.equal(wsNode.rollup.working, tabRollup.working, `working parity trial ${trial} ${wsKey}`);
          assert.equal(wsNode.rollup.unread, tabRollup.unread, `unread parity trial ${trial} ${wsKey}`);
        }
      }

      const families = resolveWorkspaceFamilies({
        threads,
        workspaceKey: keyPrimary,
        index: workspaceIndex,
        parkedThreadIds,
        shelfFor,
      });
      const seenIds = new Set<string>();
      for (const fam of families) {
        assert.equal(seenIds.has(fam.root.id), false);
        seenIds.add(fam.root.id);
        for (const d of fam.descendants) {
          assert.equal(seenIds.has(d.id), false);
          seenIds.add(d.id);
        }
      }
    }
  });
});

describe("Module 2: created-desc stability, safeLastReadAt, and unified landing resolution", () => {
  const environments = {
    env_personal: makeEnvironment("env_personal", "proj_personal", "/repos/personal"),
    env_primary: makeEnvironment("env_primary", "proj_sample0001", "/repos/acme-app"),
  };
  const index = testWorkspaceIndex({
    environments,
    projects: {
      proj_personal: {
        projectId: "proj_personal",
        sourcePath: "/repos/personal",
        sourceHostId: "host_local",
      },
      proj_sample0001: {
        projectId: "proj_sample0001",
        sourcePath: "/repos/acme-app",
        sourceHostId: "host_local",
      },
    },
  });
  const ws = index.byKey.get("ws:host_local:/repos/acme-app");
  assert.ok(ws);

  it("never reorders tabs when lastReadAt updates asynchronously and guards lastReadAt === 0", () => {
    assert.equal(safeLastReadAt({ lastReadAt: 0, createdAt: 500 }), 500);
    assert.equal(safeLastReadAt({ lastReadAt: null, createdAt: 500 }), 500);
    assert.equal(safeLastReadAt({ lastReadAt: 900, createdAt: 500 }), 900);

    const before = Array.from({ length: 12 }, (_, i) =>
      makeThread(`thr_sample_${String(i).padStart(2, "0")}`, "proj_sample0001", "env_primary", {
        createdAt: i + 1,
        lastReadAt: 100 + i,
      }),
    );
    const tabsBefore = workspaceTabs(before, ws.key, "thr_sample_02", index, NOW);
    const after = before.map((t) =>
      t.id === "thr_sample_01" ? { ...t, lastReadAt: NOW } : t,
    );
    const tabsAfter = workspaceTabs(after, ws.key, "thr_sample_01", index, NOW);

    assert.deepEqual(
      tabsAfter.map((t) => t.thread.id),
      tabsBefore.map((t) => t.thread.id),
    );
    assert.equal(tabsAfter[0]?.thread.id, "thr_sample_11");
    assert.equal(tabsAfter[11]?.thread.id, "thr_sample_00");
  });

  it("aligns workspaceOpenTarget, workspaceSwitchTarget, and untitledCloseTarget without jumping to oldest tail", () => {
    const personalParent = makeThread("thr_personal_parent", "proj_personal", "env_personal", {
      createdAt: 1,
    });
    const oldest = makeThread("thr_oldest", "proj_sample0001", "env_primary", { createdAt: 5 });
    const newest = makeThread("thr_newest", "proj_sample0001", "env_primary", { createdAt: 50 });
    const orphanRoot = makeThread("thr_orphan_root", "proj_sample0001", "env_primary", {
      parentThreadId: personalParent.id,
      createdAt: 25,
    });
    const threads = [personalParent, oldest, orphanRoot, newest];
    const tabs = workspaceTabs(threads, ws.key, "", index, NOW);
    const families = tabs.map((t) => ({
      root: t.thread,
      children: t.children.map((c) => c.thread),
    }));
    const rollup = rollupThreads(threads.filter((t) => t.projectId === "proj_sample0001"), NOW);

    // Remembered orphan root stays valid and never falls back to `oldest`.
    assert.equal(resolveWorkspaceLandingThread(tabs, "thr_orphan_root"), "thr_orphan_root");
    assert.deepEqual(
      workspaceSwitchTarget(ws, threads, index, "thr_orphan_root", { now: NOW }),
      { kind: "thread", threadId: "thr_orphan_root" },
    );
    assert.equal(
      untitledCloseTarget(ws, threads, index, "thr_orphan_root", { now: NOW }),
      "thr_orphan_root",
    );
    assert.deepEqual(
      workspaceOpenTarget({ rollup, families, lastActiveThreadId: "thr_orphan_root" }),
      { kind: "thread", threadId: "thr_orphan_root" },
    );

    // Missing/stale lastActive falls back to `tabs[0]` (newest), never `oldest`.
    assert.equal(resolveWorkspaceLandingThread(tabs, "thr_stale_gone"), "thr_newest");
    assert.deepEqual(
      workspaceSwitchTarget(ws, threads, index, "thr_stale_gone", { now: NOW }),
      { kind: "thread", threadId: "thr_newest" },
    );
    assert.equal(
      untitledCloseTarget(ws, threads, index, "thr_stale_gone", { now: NOW }),
      "thr_newest",
    );
    assert.deepEqual(
      workspaceOpenTarget({ rollup, families, lastActiveThreadId: "thr_stale_gone" }),
      { kind: "thread", threadId: "thr_newest" },
    );

    // Working outranks stale/quiet fallback when lastActive is missing, while valid lastActive beats working.
    const withWorking = [
      personalParent,
      makeThread("thr_oldest_work", "proj_sample0001", "env_primary", {
        createdAt: 5,
        indicator: "runtime",
      }),
      orphanRoot,
      newest,
    ];
    const workingTabs = workspaceTabs(withWorking, ws.key, "", index, NOW);
    assert.equal(resolveWorkspaceLandingThread(workingTabs, null), "thr_oldest_work");
    assert.equal(resolveWorkspaceLandingThread(workingTabs, "thr_newest"), "thr_newest");

    // failed > needs-you > valid lastActive > working > tabs[0].
    const withUrgent = [
      personalParent,
      makeThread("thr_failed", "proj_sample0001", "env_primary", {
        createdAt: 1,
        indicator: "unread-error",
      }),
      makeThread("thr_waiting", "proj_sample0001", "env_primary", {
        createdAt: 2,
        hasPendingInteraction: true,
      }),
      newest,
    ];
    const urgentTabs = workspaceTabs(withUrgent, ws.key, "", index, NOW);
    assert.equal(resolveWorkspaceLandingThread(urgentTabs, "thr_newest"), "thr_failed");
  });
});

describe("Module 3: off-screen OverflowAttentionPill calculation", () => {
  const environments = {
    env_primary: makeEnvironment("env_primary", "proj_sample0001", "/repos/acme-app"),
  };
  const index = testWorkspaceIndex({ environments });
  const key = "ws:host_local:/repos/acme-app";

  it("reports off-screen working/waiting threads and hides when all attention tabs are visible", () => {
    const threads = Array.from({ length: 16 }, (_, i) => {
      const id = `thr_sample_${String(i).padStart(2, "0")}`;
      if (i === 2) {
        return makeThread(id, "proj_sample0001", "env_primary", {
          createdAt: i + 1,
          indicator: "runtime",
        });
      }
      if (i === 1) {
        return makeThread(id, "proj_sample0001", "env_primary", {
          createdAt: i + 1,
          hasPendingInteraction: true,
        });
      }
      return makeThread(id, "proj_sample0001", "env_primary", { createdAt: i + 1 });
    });
    const tabs = workspaceTabs(threads, key, "thr_sample_15", index, NOW);

    const hiddenOffscreen = computeHiddenAttention({
      tabs,
      hiddenTabIds: new Set(["thr_sample_02", "thr_sample_01", "thr_sample_00"]),
      now: NOW,
    });
    assert.ok(hiddenOffscreen !== null);
    assert.equal(hiddenOffscreen.rollup.kind, "needs-you");
    assert.equal(hiddenOffscreen.leadThreadId, "thr_sample_01");
    assert.equal(hiddenOffscreen.leadTabId, "thr_sample_01");
    assert.equal(hiddenOffscreen.label, "1 waiting");

    assert.equal(
      computeHiddenAttention({
        tabs,
        hiddenTabIds: new Set(["thr_sample_00"]),
        now: NOW,
      }),
      null,
    );
    assert.equal(
      computeHiddenAttention({
        tabs,
        hiddenTabIds: new Set(),
        now: NOW,
      }),
      null,
    );
  });
});

describe("Module 4: single-writer horizontal scroll state machine and split-pane isolation", () => {
  it("contains zero scrollIntoView calls in WorkspaceTabStrip and WorkspaceFamilySubbar", () => {
    const stripSrc = readFileSync(
      path.join(pluginRoot, "components/header/WorkspaceTabStrip.tsx"),
      "utf8",
    );
    const subbarSrc = readFileSync(
      path.join(pluginRoot, "components/header/workspace-family-subbar.tsx"),
      "utf8",
    );
    const motionSrc = readFileSync(
      path.join(pluginRoot, "hooks/tab-strip-motion.ts"),
      "utf8",
    );
    assert.doesNotMatch(stripSrc, /scrollIntoView/);
    assert.doesNotMatch(subbarSrc, /scrollIntoView/);
    assert.doesNotMatch(motionSrc, /savedScrollByScope/);
    assert.doesNotMatch(motionSrc, /\.scrollLeft\s*=/);
  });

  it("keeps ΔscrollLeft === 0 for visible clicks and reveals clipped edge tabs minimally", () => {
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 120, scrollWidth: 1600, clientWidth: 400 },
        { offsetLeft: 180, offsetWidth: 160 },
        10,
      ),
      null,
    );
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 120, scrollWidth: 1600, clientWidth: 400 },
        { offsetLeft: 450, offsetWidth: 160 },
        10,
      ),
      220,
    );
  });

  it("isolates one-shot ScrollHandoff across split panes, activeTabId, TTL expiry, and consume-once", () => {
    const store = createScrollHandoffStore(8);
    const handoffA: ScrollHandoff = {
      scopeKey: "ws:host_local:/repos/acme-app",
      activeTabId: "thr_sample_08",
      anchorTabId: "thr_sample_08",
      anchorOffsetPx: 140,
      stripLeft: 240,
      stripTop: 40,
      scrollLeft: 760,
      createdAt: 1_000,
    };
    store.record(handoffA);

    // Pane B at a different horizontal origin must never consume Pane A's scroll handoff.
    assert.equal(
      canConsumeScrollHandoff(handoffA, {
        scopeKey: handoffA.scopeKey,
        activeTabId: handoffA.activeTabId,
        stripLeft: 860,
        stripTop: 40,
        now: 1_100,
      }),
      false,
    );
    assert.equal(
      store.take({
        scopeKey: handoffA.scopeKey,
        activeTabId: handoffA.activeTabId,
        stripLeft: 860,
        stripTop: 40,
        now: 1_100,
      }),
      null,
    );

    // Vertical split pane at a different stripTop must also stay isolated.
    assert.equal(
      store.take({
        scopeKey: handoffA.scopeKey,
        activeTabId: handoffA.activeTabId,
        stripLeft: 240,
        stripTop: 420,
        now: 1_100,
      }),
      null,
    );

    // Different active tab or different workspace scope must not consume it either.
    assert.equal(
      store.take({
        scopeKey: handoffA.scopeKey,
        activeTabId: "thr_sample_01",
        stripLeft: 244,
        stripTop: 42,
        now: 1_100,
      }),
      null,
    );
    assert.equal(
      store.take({
        scopeKey: "ws:host_local:/repos/other",
        activeTabId: handoffA.activeTabId,
        stripLeft: 240,
        stripTop: 40,
        now: 1_100,
      }),
      null,
    );

    // Matching remount consumes once and restores the exact anchor offset.
    const taken = store.take({
      scopeKey: handoffA.scopeKey,
      activeTabId: handoffA.activeTabId,
      stripLeft: 244,
      stripTop: 42,
      now: 1_200,
    });
    assert.deepEqual(taken, handoffA);
    assert.equal(store.size(), 0);
    assert.equal(
      computeHandoffRestoreScrollLeft({
        scroller: { scrollLeft: 0, scrollWidth: 1600, clientWidth: 400 },
        scrollerLeft: 280,
        anchorTabLeft: 1180,
        handoff: handoffA,
      }),
      760,
    );
    // Already aligned anchor -> null (zero jitter).
    assert.equal(
      computeHandoffRestoreScrollLeft({
        scroller: { scrollLeft: 760, scrollWidth: 1600, clientWidth: 400 },
        scrollerLeft: 280,
        anchorTabLeft: 420,
        handoff: handoffA,
      }),
      null,
    );

    // Expired handoff is discarded cleanly.
    store.record(handoffA);
    assert.equal(
      store.take({
        scopeKey: handoffA.scopeKey,
        activeTabId: handoffA.activeTabId,
        stripLeft: 240,
        stripTop: 40,
        now: handoffA.createdAt + SCROLL_HANDOFF_TTL_MS + 1,
      }),
      null,
    );
    assert.equal(store.size(), 0);
  });

  it("suppresses only matching programmatic scrolls and guards zero-width measurements", () => {
    assert.equal(shouldSuppressProgrammaticScroll(240, 240.5, false), true);
    assert.equal(shouldSuppressProgrammaticScroll(240, 242, false), false);
    assert.equal(shouldSuppressProgrammaticScroll(240, 240, true), false);
    assert.equal(shouldSuppressProgrammaticScroll(null, 240, false), false);

    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 0, scrollWidth: 1200, clientWidth: 0 },
        { offsetLeft: 400, offsetWidth: 120 },
      ),
      null,
    );
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 0, scrollWidth: 1200, clientWidth: 400 },
        { offsetLeft: 400, offsetWidth: 0 },
      ),
      null,
    );
    assert.equal(
      computeHandoffRestoreScrollLeft({
        scroller: { scrollLeft: 0, scrollWidth: 1200, clientWidth: 0 },
        scrollerLeft: 0,
        anchorTabLeft: 500,
        handoff: {
          scopeKey: "ws:1",
          activeTabId: "thr_a",
          anchorTabId: "thr_a",
          anchorOffsetPx: 100,
          stripLeft: 0,
          stripTop: 0,
          scrollLeft: 400,
          createdAt: 0,
        },
      }),
      null,
    );
  });

  it("isolates bounded TabShapeMemory across horizontal and vertical split panes", () => {
    const store = createTabShapeMemoryStore(16);
    const frameA: TabShapeFrame = {
      left: 40,
      top: 4,
      width: 120,
      height: 32,
      clipStart: false,
      clipEnd: false,
    };
    const frameB: TabShapeFrame = { ...frameA, left: 260 };

    store.set({
      frame: frameA,
      stripLeft: 100,
      stripTop: 40,
      stripWidth: 600,
      scopeKey: "ws:1",
      targetTabId: "thr_a",
      slide: null,
      unmountedAt: null,
    });
    store.set({
      frame: frameB,
      stripLeft: 100,
      stripTop: 420,
      stripWidth: 600,
      scopeKey: "ws:1",
      targetTabId: "thr_b",
      slide: null,
      unmountedAt: null,
    });
    assert.equal(store.size(), 2);

    store.markUnmounted({ scopeKey: "ws:1", stripLeft: 100, stripTop: 40 }, 1_234);
    assert.equal(
      store.get({ scopeKey: "ws:1", stripLeft: 100, stripTop: 40 })?.unmountedAt,
      1_234,
    );
    assert.equal(
      store.get({ scopeKey: "ws:1", stripLeft: 100, stripTop: 420 })?.unmountedAt,
      null,
    );

    const upper = store.get({ scopeKey: "ws:1", stripLeft: 100, stripTop: 40 });
    assert.equal(
      tabShapeReplay(upper, frameB, { left: 100, top: 420, width: 600 }, 1_300, {
        scopeKey: "ws:1",
        activeTabId: "thr_b",
      }),
      null,
    );
  });

  it("defers zero-width handoff recovery until ResizeObserver reports width and re-reveals on compact exit", async () => {
    const globals = globalThis as {
      IS_REACT_ACT_ENVIRONMENT?: boolean;
      document?: Document;
      window?: unknown;
      ResizeObserver?: typeof ResizeObserver;
      MutationObserver?: typeof MutationObserver;
      requestAnimationFrame?: (cb: FrameRequestCallback) => number;
      cancelAnimationFrame?: (id: number) => void;
    };
    const prevAct = globals.IS_REACT_ACT_ENVIRONMENT;
    const prevDoc = globals.document;
    const prevWindow = globals.window;
    const prevRO = globals.ResizeObserver;
    const prevMO = globals.MutationObserver;
    const prevRAF = globals.requestAnimationFrame;
    const prevCAF = globals.cancelAnimationFrame;

    const roCallbacks: Array<() => void> = [];
    const rafQueue: FrameRequestCallback[] = [];
    let scrollerWidth = 400;
    let scrollerScrollLeft = 0;
    const programmaticWrites: number[] = [];
    let restoredCount = 0;

    const tabMetrics = new Map<string, { offsetLeft: number; width: number }>([
      ["thr_0", { offsetLeft: 0, width: 150 }],
      ["thr_1", { offsetLeft: 160, width: 150 }],
      ["thr_2", { offsetLeft: 320, width: 150 }],
      ["thr_3", { offsetLeft: 480, width: 150 }],
      ["thr_4", { offsetLeft: 640, width: 150 }],
    ]);

    const tabNodes = [...tabMetrics.entries()].map(([tabId, metric]) => ({
      dataset: { tabId },
      offsetWidth: metric.width,
      parentElement: null as unknown,
      isConnected: true,
      getBoundingClientRect: () => ({
        left: 200 + metric.offsetLeft - scrollerScrollLeft,
        right: 200 + metric.offsetLeft - scrollerScrollLeft + metric.width,
        top: 40,
        bottom: 68,
        width: metric.width,
        height: 28,
      }),
    }));
    const scrollerEl = {
      get scrollLeft() {
        return scrollerScrollLeft;
      },
      set scrollLeft(val: number) {
        const max = Math.max(0, 800 - scrollerWidth);
        scrollerScrollLeft = Math.max(0, Math.min(max, val));
      },
      scrollWidth: 800,
      get clientWidth() {
        return scrollerWidth;
      },
      children: tabNodes,
      contains: (el: unknown) => tabNodes.includes(el as (typeof tabNodes)[number]),
      querySelectorAll: () => tabNodes,
      getBoundingClientRect: () => ({
        left: 200,
        right: 200 + scrollerWidth,
        top: 40,
        bottom: 76,
        width: scrollerWidth,
        height: 36,
      }),
      addEventListener() {},
      removeEventListener() {},
    };
    for (const node of tabNodes) node.parentElement = scrollerEl;
    const rowEl = {
      get clientWidth() {
        return scrollerWidth;
      },
      querySelector: () => scrollerEl,
      getBoundingClientRect: () => ({
        left: 160,
        right: 160 + scrollerWidth + 40,
        top: 40,
        bottom: 76,
        width: scrollerWidth + 40,
        height: 36,
      }),
    };

    const dummyContainer = {
      nodeType: 1,
      tagName: "DIV",
      ownerDocument: null as unknown as Document,
      appendChild() {},
      removeChild() {},
      insertBefore() {},
      addEventListener() {},
      removeEventListener() {},
    };
    class FakeIFrame {}
    const fakeDoc = {
      body: dummyContainer,
      activeElement: null,
      HTMLIFrameElement: FakeIFrame,
      defaultView: { HTMLIFrameElement: FakeIFrame },
      createElement: () => dummyContainer,
      createTextNode: (t: string) => ({ nodeType: 3, textContent: t }),
      addEventListener() {},
      removeEventListener() {},
    } as unknown as Document;
    dummyContainer.ownerDocument = fakeDoc;

    globals.IS_REACT_ACT_ENVIRONMENT = true;
    globals.document = fakeDoc;
    globals.window = { HTMLIFrameElement: FakeIFrame };
    globals.ResizeObserver = class {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
        roCallbacks.push(() => cb([], this as unknown as ResizeObserver));
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    globals.MutationObserver = class {
      observe() {}
      disconnect() {}
    } as unknown as typeof MutationObserver;
    globals.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globals.cancelAnimationFrame = () => {};

    const sampleTabs = [...tabMetrics.keys()].map((id) => ({
      thread: makeThread(id, "proj_sample0001", "env_primary"),
      status: { kind: "inactive" as const, label: "Inactive" as const, description: "", colorRole: "inactive" as const, icon: "Pause" as const, animated: false, receded: true },
      selfStatus: { kind: "inactive" as const, label: "Inactive" as const, description: "", colorRole: "inactive" as const, icon: "Pause" as const, animated: false, receded: true },
      childrenStatus: null,
      children: [],
      childCount: 0,
    }));

    let latestHandle: ReturnType<typeof useTabStripScroll> | null = null;
    const rowRef = { current: rowEl as unknown as HTMLElement };
    function Harness(props: { scopeKey: string; activeTabId: string; enabled: boolean }) {
      latestHandle = useTabStripScroll({
        rowRef,
        scopeKey: props.scopeKey,
        activeTabId: props.activeTabId,
        enabled: props.enabled,
        tabs: sampleTabs,
        now: NOW,
        onProgrammaticScroll: (target) => programmaticWrites.push(target),
        onScrollRestored: () => {
          restoredCount += 1;
        },
      });
      return null;
    }

    const root1 = createRoot(dummyContainer as unknown as HTMLElement);
    const root2 = createRoot(dummyContainer as unknown as HTMLElement);
    try {
      // Mount Pane 1, click off-screen `thr_4` to arm a one-shot handoff.
      await act(async () => {
        root1.render(createElement(Harness, { scopeKey: "ws:defer", activeTabId: "thr_0", enabled: true }));
      });
      assert.equal(scrollerScrollLeft, 0);
      await act(async () => {
        latestHandle?.prepareClickScroll("thr_4");
      });
      assert.equal(scrollerScrollLeft, 400);
      assert.ok(programmaticWrites.length >= 1);

      // Remount with `clientWidth === 0`: must NOT consume handoff prematurely.
      scrollerWidth = 0;
      scrollerScrollLeft = 0;
      const beforeRemountRestores = restoredCount;
      await act(async () => {
        root1.unmount();
        root2.render(createElement(Harness, { scopeKey: "ws:defer", activeTabId: "thr_4", enabled: true }));
      });
      assert.equal(scrollerScrollLeft, 0);

      // Once layout yields valid width, ResizeObserver flushes pending restore.
      scrollerWidth = 400;
      await act(async () => {
        for (const cb of roCallbacks) cb();
        while (rafQueue.length > 0) rafQueue.shift()?.(16);
      });
      assert.equal(scrollerScrollLeft, 400);
      assert.ok(restoredCount > beforeRemountRestores);

      // Collapse to compact (`enabled: false`), scroll resets externally, widen back -> re-reveals active tab.
      scrollerScrollLeft = 0;
      await act(async () => {
        root2.render(createElement(Harness, { scopeKey: "ws:defer", activeTabId: "thr_4", enabled: false }));
      });
      await act(async () => {
        root2.render(createElement(Harness, { scopeKey: "ws:defer", activeTabId: "thr_4", enabled: true }));
      });
      assert.equal(scrollerScrollLeft, 400);
    } finally {
      await act(async () => {
        root2.unmount();
      });
      globals.IS_REACT_ACT_ENVIRONMENT = prevAct;
      globals.document = prevDoc;
      globals.window = prevWindow;
      globals.ResizeObserver = prevRO;
      globals.MutationObserver = prevMO;
      globals.requestAnimationFrame = prevRAF;
      globals.cancelAnimationFrame = prevCAF;
    }
  });
});

describe("Wave 4D parity, cycle safety, and family parking guards", () => {
  it("backfills tree.ts WorkspaceNode when two projects share one physical directory in claimed mode", () => {
    const sharedDir = "/repos/shared-dir";
    const envA = makeEnvironment("env_shared", "proj_owner", sharedDir);
    const workspaceIndex = testWorkspaceIndex({
      environments: { env_shared: envA },
      projects: {
        proj_owner: {
          projectId: "proj_owner",
          sourcePath: sharedDir,
          sourceHostId: "host_local",
        },
      },
    });
    const claimedThread = makeThread("thr_claimed_on_b", "proj_other", "env_shared", {
      indicator: "runtime",
    });
    const nodes = buildTree({
      projectGroups: [
        {
          project: makeProject("proj_other", "Other"),
          families: [{ root: claimedThread, children: [] }],
        },
      ],
      now: NOW,
      assignment: {},
      groupOrder: [],
      workspaceOrder: {},
      ungroupedIcon: "Folder",
      workspaceIndex,
    });
    const otherProj = nodes[0]?.projects[0];
    assert.ok(otherProj);
    assert.equal(otherProj.workspaces.length, 1);
    assert.equal(otherProj.workspaces[0]?.families[0]?.root.id, "thr_claimed_on_b");
    assert.equal(otherProj.workspaces[0]?.rollup.working, 1);
  });

  it("identifies orphanReason 'settled' after mergeSettledThreads and 'hidden' for quiet hidden parents", () => {
    const environments = {
      env_primary: makeEnvironment("env_primary", "proj_sample0001", "/repos/acme-app"),
    };
    const index = testWorkspaceIndex({ environments });
    const key = "ws:host_local:/repos/acme-app";
    const settledRow = toSidebarThread({
      id: "thr_settled_archived",
      projectId: "proj_sample0001",
      title: "Settled root",
      titleFallback: null,
      parentThreadId: null,
      sectionId: null,
      originKind: null,
      originPluginId: null,
      providerId: "codex",
      status: "idle",
      hasPendingInteraction: false,
      activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 },
      isPinned: false,
      createdAt: 1,
      updatedAt: NOW - 10_000,
      lastReadAt: NOW - 10_000,
      latestAttentionAt: NOW - 10_000,
      settledAt: NOW - 5_000,
    });
    const activeChildOfSettled = makeThread("thr_live_child", "proj_sample0001", "env_primary", {
      parentThreadId: "thr_settled_archived",
      indicator: "runtime",
      createdAt: 20,
    });
    const hiddenQuietParent = makeThread("thr_hidden_parent", "proj_sample0001", "env_primary", {
      isHidden: true,
      createdAt: 5,
    });
    const visibleChildOfHidden = makeThread("thr_child_of_hidden", "proj_sample0001", "env_primary", {
      parentThreadId: "thr_hidden_parent",
      createdAt: 25,
    });

    const hostThreads = [activeChildOfSettled, visibleChildOfHidden, hiddenQuietParent];
    const merged = mergeSettledThreads(hostThreads, [settledRow]);
    const lifecycleRows = new Map<string, ThreadLifecycleRow>([
      [
        "thr_settled_archived",
        {
          threadId: "thr_settled_archived",
          settledAt: NOW - 5_000,
          snoozedUntil: null,
          snoozedAt: null,
        },
      ],
    ]);
    const parkedThreadIds = new Set(lifecycleRows.keys());
    const shelfFor = makeShelfFor(lifecycleRows, NOW);
    const tabs = workspaceTabs(merged, key, "thr_child_of_hidden", index, NOW, {
      parkedThreadIds,
      shelfFor,
    });

    const settledChildTab = tabs.find((t) => t.thread.id === "thr_live_child");
    assert.equal(settledChildTab?.orphanReason, "settled");
    assert.equal(settledChildTab?.externalParent?.id, "thr_settled_archived");

    const hiddenChildTab = tabs.find((t) => t.thread.id === "thr_child_of_hidden");
    assert.equal(hiddenChildTab?.orphanReason, "hidden");
    assert.equal(hiddenChildTab?.externalParent?.id, "thr_hidden_parent");

    // `resolveRootInWorkspace` stops at the visible child, matching `tabs`.
    assert.equal(
      resolveRootInWorkspace(merged, key, "thr_child_of_hidden", index, {
        parkedThreadIds,
        shelfFor,
      })?.id,
      "thr_child_of_hidden",
    );
  });

  it("prevents 2x double counting on dirty A -> B -> A cycles in both threadFamilies and workspaceTabs", () => {
    const environments = {
      env_primary: makeEnvironment("env_primary", "proj_sample0001", "/repos/acme-app"),
    };
    const index = testWorkspaceIndex({ environments });
    const nodeA = makeThread("thr_a", "proj_sample0001", "env_primary", {
      parentThreadId: "thr_b",
      createdAt: 10,
    });
    const nodeB = makeThread("thr_b", "proj_sample0001", "env_primary", {
      parentThreadId: "thr_a",
      createdAt: 20,
      indicator: "runtime",
    });
    const byId = new Map([
      ["thr_a", nodeA],
      ["thr_b", nodeB],
    ]);
    assert.equal(visibleRootOf(nodeA, byId).id, "thr_a");
    assert.equal(visibleRootOf(nodeB, byId).id, "thr_a");

    const fams = threadFamilies([nodeA, nodeB]);
    assert.equal(fams.length, 1);
    assert.equal(fams[0]?.root.id, "thr_a");
    assert.deepEqual(fams[0]?.children.map((c) => c.id), ["thr_b"]);

    const tabs = workspaceTabs([nodeA, nodeB], "ws:host_local:/repos/acme-app", "", index, NOW);
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0]?.thread.id, "thr_a");
    assert.deepEqual(tabs[0]?.children.map((c) => c.thread.id), ["thr_b"]);
    assert.equal(tabs[0]?.status.kind, "working");
  });

  it("blocks parking a quiet root when any descendant is working or waiting, and sorts negative pinnedAt numerically", () => {
    const root = makeThread("thr_quiet_root", "proj_sample0001", "env_primary");
    const busyChild = makeThread("thr_busy_child", "proj_sample0001", "env_primary", {
      parentThreadId: root.id,
      indicator: "runtime",
    });
    const quietChild = makeThread("thr_quiet_child", "proj_sample0001", "env_primary", {
      parentThreadId: root.id,
    });
    const canPark = (t: PluginSidebarThread) =>
      !t.hasPendingInteraction && t.indicator !== "runtime";
    const baseTab = {
      thread: root,
      status: { kind: "working" as const, label: "Working" as const, description: "", colorRole: "working" as const, icon: "Loading" as const, animated: true, receded: false },
      selfStatus: { kind: "inactive" as const, label: "Inactive" as const, description: "", colorRole: "inactive" as const, icon: "Pause" as const, animated: false, receded: true },
      childrenStatus: null,
      children: [{ thread: busyChild, status: { kind: "working" as const, label: "Working" as const, description: "", colorRole: "working" as const, icon: "Loading" as const, animated: true, receded: false }, depth: 1 }],
      childCount: 1,
    };
    assert.equal(canParkWorkspaceTab(baseTab, canPark), false);
    assert.equal(
      canParkWorkspaceTab(
        {
          ...baseTab,
          children: [{ thread: quietChild, status: baseTab.selfStatus, depth: 1 }],
        },
        canPark,
      ),
      true,
    );

    const negEarly = makeThread("thr_neg_early", "proj_sample0001", "env_primary", {
      isPinned: true,
      pinnedAt: -20,
      pinSortKey: null,
    });
    const negLate = makeThread("thr_neg_late", "proj_sample0001", "env_primary", {
      isPinned: true,
      pinnedAt: -5,
      pinSortKey: null,
    });
    assert.ok(compareWorkspaceTabThreads(negEarly, negLate) < 0);
  });
});
