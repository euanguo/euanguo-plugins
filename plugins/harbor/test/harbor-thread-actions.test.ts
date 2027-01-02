import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  PARK_BLOCK_EXTERNAL_SUBTHREAD,
  PARK_BLOCK_LOCAL_SUBTHREAD,
  PARK_BLOCK_SELF,
  SETTLE_BLOCK_PINNED,
  SETTLE_BLOCK_SOLE_TAB,
  buildHarborCopyIdThreadAction,
  buildHarborFeatureHubThreadAction,
  buildHarborFeatureLinkThreadAction,
  buildHarborSettleThreadAction,
  buildHarborSnoozeThreadAction,
  buildHarborWakeThreadAction,
  type HarborThreadActionData,
  type HarborThreadActionTarget,
  type HarborThreadSnapshot,
} from "../components/inbox/harbor-thread-action-builders.ts";
import type { Feature, FeatureMember } from "../lib/domain/features.ts";
import type { ThreadLifecycleRow } from "../lib/domain/lifecycle.ts";
import {
  getWorkspaceSettlePolicy,
  registerWorkspaceSettleInterceptor,
} from "../lib/ui/workspace-settle-handoff.ts";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function readSource(relPath: string): string {
  return readFileSync(path.join(pluginRoot, relPath), "utf8");
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, "");
}

function staticImportSpecifiers(src: string): string[] {
  const specs: string[] = [];
  const code = stripComments(src);
  for (const match of code.matchAll(
    /\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g,
  )) {
    const full = match[0];
    const spec = match[1];
    if (!full.startsWith("import type") && spec !== undefined) specs.push(spec);
  }
  return specs;
}

const IDLE_ACTIVITY = {
  workflows: 0,
  backgroundAgents: 0,
  backgroundCommands: 0,
  planMode: 0,
} as const;

function makeTarget(
  overrides: Partial<HarborThreadActionTarget> = {},
): HarborThreadActionTarget {
  return {
    id: "thr_sample0001",
    projectId: "proj_sample0001",
    parentThreadId: null,
    archivedAt: null,
    status: "idle",
    environment: {
      id: "env_checkout",
      path: "/work/acme-app",
    },
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<HarborThreadSnapshot> = {},
): HarborThreadSnapshot {
  return {
    id: "thr_sample0001",
    projectId: "proj_sample0001",
    parentThreadId: null,
    providerId: "claude-code",
    isArchived: false,
    isHidden: false,
    hasPendingInteraction: false,
    indicator: "none",
    activity: IDLE_ACTIVITY,
    isUnread: false,
    latestAttentionAt: 0,
    environment: {
      id: "env_checkout",
      path: "/work/acme-app",
    },
    ...overrides,
  };
}

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: "feat_alpha",
    slug: "alpha",
    name: "Alpha Checkout",
    rootPath: "/work/harbor-features/alpha",
    phase: "materialized",
    draftRootPath: null,
    state: "active",
    position: 0,
    hostId: "host_local",
    ...overrides,
  };
}

function makeMember(overrides: Partial<FeatureMember> = {}): FeatureMember {
  return {
    featureId: "feat_alpha",
    directory: "acme-web",
    repository: "acme-web",
    repositoryPath: "/work/acme-web",
    path: "/work/harbor-features/alpha/acme-web",
    branch: "feat/alpha",
    hostId: "host_local",
    role: "worktree",
    ...overrides,
  };
}

function indexSnapshots(snapshots: readonly HarborThreadSnapshot[]) {
  const threadById = new Map<string, HarborThreadSnapshot>();
  const allChildrenByParent = new Map<string, HarborThreadSnapshot[]>();
  for (const snapshot of snapshots) {
    threadById.set(snapshot.id, snapshot);
    if (snapshot.parentThreadId === null) continue;
    const bucket = allChildrenByParent.get(snapshot.parentThreadId) ?? [];
    bucket.push(snapshot);
    allChildrenByParent.set(snapshot.parentThreadId, bucket);
  }
  return { threadById, allChildrenByParent };
}

function makeData(
  snapshots: readonly HarborThreadSnapshot[] = [makeSnapshot()],
  overrides: Partial<HarborThreadActionData> = {},
): { data: HarborThreadActionData; calls: string[] } {
  const calls: string[] = [];
  const { threadById, allChildrenByParent } = indexSnapshots(snapshots);
  const data: HarborThreadActionData = {
    focusedThreadId: "thr_sample0001",
    threadById,
    allChildrenByParent,
    lifecycleRows: new Map<string, ThreadLifecycleRow>(),
    features: [],
    members: [],
    adoptions: {},
    threadLinks: {},
    copyThreadId: (threadId) => calls.push(`copy:${threadId}`),
    navigateToThread: (threadId) => calls.push(`navigate:${threadId}`),
    onLinkThreadToFeature: (threadId, featureId) =>
      calls.push(`link:${threadId}:${featureId}`),
    onUnlinkThreadFromFeature: (threadId) => calls.push(`unlink:${threadId}`),
    onSnoozeThread: (threadId, snoozedUntil) =>
      calls.push(`snooze:${threadId}:${snoozedUntil}`),
    onSettleThread: (threadId) => calls.push(`settle:${threadId}`),
    onUnsnoozeThread: (threadId) => calls.push(`unsnooze:${threadId}`),
    onUnsettleThread: (threadId) => calls.push(`unsettle:${threadId}`),
    resolveTomorrowSnooze: () => 1_800_000_000_000,
    ...overrides,
  };
  return { data, calls };
}

const noopRename = () => {};

function lifecycleMap(...rows: ThreadLifecycleRow[]): Map<string, ThreadLifecycleRow> {
  return new Map(rows.map((row) => [row.threadId, row]));
}

describe("Universal Harbor thread action builders", () => {
  it("harbor-copy-id copies the thread id across active, parked, and archived threads", () => {
    const { data, calls } = makeData();
    for (const thread of [
      makeTarget({ id: "thr_sample0001" }),
      makeTarget({ id: "thr_sample0002", archivedAt: 1_700_000_000_000 }),
    ]) {
      const action = buildHarborCopyIdThreadAction({ thread, data });
      assert.equal(action.label, "Copy thread ID");
      assert.equal(action.icon, "Copy");
      action.run({ requestRename: noopRename });
    }
    assert.deepEqual(calls, ["copy:thr_sample0001", "copy:thr_sample0002"]);
  });

  it("harbor-feature-hub resolves owned and linked features, gates archived threads, and navigates before retrying openTab for non-active threads", () => {
    const activeFeature = makeFeature();
    const archivedFeature = makeFeature({
      id: "feat_done",
      slug: "done",
      name: "Archived Flow",
      rootPath: "/work/harbor-features/done",
      state: "archived",
    });
    const member = makeMember();

    // Ordinary BB-archived thread -> hidden.
    const ordinaryArchived = makeTarget({
      id: "thr_sample0009",
      archivedAt: 1_700_000_000_000,
      environment: {
        id: "env_feat",
        path: "/work/harbor-features/alpha/acme-web",
      },
    });
    assert.equal(
      buildHarborFeatureHubThreadAction({
        thread: ordinaryArchived,
        data: makeData([], { features: [activeFeature], members: [member] })
          .data,
      }),
      null,
    );

    // Harbor-settled thread -> still shows Open <Feature> Hub.
    const settledLinked = makeTarget({
      id: "thr_sample0010",
      archivedAt: 1_700_000_000_000,
      environment: null,
    });
    const settledHub = buildHarborFeatureHubThreadAction({
      thread: settledLinked,
      data: makeData([], {
        features: [activeFeature],
        threadLinks: { thr_sample0010: "feat_alpha" },
        lifecycleRows: lifecycleMap({
          threadId: "thr_sample0010",
          settledAt: 1_700_000_000_000,
          snoozedUntil: null,
          snoozedAt: null,
        }),
      }).data,
    });
    assert.ok(settledHub);
    assert.equal(settledHub.label, "Open Alpha Checkout Hub");
    assert.equal(settledHub.icon, "Layers");

    // Archived feature resolves null.
    assert.equal(
      buildHarborFeatureHubThreadAction({
        thread: makeTarget({ id: "thr_sample0011", environment: null }),
        data: makeData([], {
          features: [archivedFeature],
          threadLinks: { thr_sample0011: "feat_done" },
        }).data,
      }),
      null,
    );

    // Non-active owned thread (resolved via environmentPathById fallback):
    // navigates first, then retries openFeatureHubTab on false.
    const events: string[] = [];
    const queue: Array<() => void> = [];
    let attempts = 0;
    const nonActive = makeTarget({
      id: "thr_sample0002",
      environment: { id: "env_member", path: null },
    });
    const { data: nonActiveData } = makeData([], {
      focusedThreadId: "thr_sample0001",
      features: [activeFeature],
      members: [member],
      environmentPathById: new Map([
        ["env_member", "/work/harbor-features/alpha/acme-web"],
      ]),
      navigateToThread: (id) => events.push(`navigate:${id}`),
    });
    const nonActiveAction = buildHarborFeatureHubThreadAction({
      thread: nonActive,
      data: nonActiveData,
      openFeatureHubTab: () => {
        attempts += 1;
        events.push(`openTab:${attempts}`);
        return attempts >= 2;
      },
      openTabRetryOptions: {
        retryMs: 25,
        schedule: (cb) => queue.push(cb),
      },
    });
    assert.ok(nonActiveAction);
    assert.equal(nonActiveAction.label, "Open Alpha Checkout Hub");
    nonActiveAction.run({ requestRename: noopRename });
    while (queue.length > 0) queue.shift()?.();
    assert.deepEqual(events, [
      "navigate:thr_sample0002",
      "openTab:1",
      "openTab:2",
    ]);

    // Focused thread: does not call navigateToThread.
    const focusedEvents: string[] = [];
    const { data: focusedData } = makeData([], {
      focusedThreadId: "thr_sample0001",
      features: [activeFeature],
      threadLinks: { thr_sample0001: "feat_alpha" },
      navigateToThread: (id) => focusedEvents.push(`navigate:${id}`),
    });
    const focusedAction = buildHarborFeatureHubThreadAction({
      thread: makeTarget({ id: "thr_sample0001", environment: null }),
      data: focusedData,
      openFeatureHubTab: () => {
        focusedEvents.push("openTab");
        return true;
      },
    });
    assert.ok(focusedAction);
    focusedAction.run({ requestRename: noopRename });
    assert.deepEqual(focusedEvents, ["openTab"]);

    // Unknown focus (null) skips navigation and swallows sync/async openTab errors.
    const unknownFocusAction = buildHarborFeatureHubThreadAction({
      thread: makeTarget({ id: "thr_sample0001", environment: null }),
      data: makeData([], {
        focusedThreadId: null,
        features: [activeFeature],
        threadLinks: { thr_sample0001: "feat_alpha" },
        navigateToThread: () => {
          throw new Error("should not navigate when focusedThreadId is null");
        },
      }).data,
      openFeatureHubTab: () => {
        throw new Error("no panel");
      },
    });
    assert.ok(unknownFocusAction);
    unknownFocusAction.run({ requestRename: noopRename });
  });

  it("harbor-feature-link distinguishes owned vs linked vs unlinked threads and hides on archived threads", () => {
    const activeFeature = makeFeature();
    const parkedFeature = makeFeature({
      id: "feat_beta",
      slug: "beta",
      name: "Beta Billing",
      rootPath: "/work/harbor-features/beta",
      state: "parked",
    });
    const archivedFeature = makeFeature({
      id: "feat_archived",
      slug: "archived",
      name: "Old Flow",
      rootPath: "/work/harbor-features/archived",
      state: "archived",
    });
    const features = [activeFeature, parkedFeature, archivedFeature];

    // Archived thread -> hidden.
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({ archivedAt: 1_700_000_000_000 }),
        data: makeData([], { features }).data,
      }),
      null,
    );

    // Path-owned thread -> hidden (cannot unlink owned threads).
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({
          environment: {
            id: "env_member",
            path: "/work/harbor-features/alpha/acme-web",
          },
        }),
        data: makeData([], {
          features,
          members: [makeMember()],
          threadLinks: { thr_sample0001: "feat_beta" },
        }).data,
      }),
      null,
    );

    // Adopted environment thread -> hidden.
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({
          environment: { id: "env_adopted", path: "/work/acme-sdk" },
        }),
        data: makeData([], {
          features,
          adoptions: { env_adopted: "feat_alpha" },
        }).data,
      }),
      null,
    );

    // Explicitly linked thread -> Unlink from <Feature>.
    const { data: linkedData, calls: linkedCalls } = makeData([], {
      features,
      threadLinks: { thr_sample0001: "feat_alpha" },
    });
    const unlinkAction = buildHarborFeatureLinkThreadAction({
      thread: makeTarget(),
      data: linkedData,
    });
    assert.ok(unlinkAction);
    assert.equal(unlinkAction.label, "Unlink from Alpha Checkout");
    assert.equal(unlinkAction.icon, "CircleX");
    unlinkAction.run({ requestRename: noopRename });
    assert.deepEqual(linkedCalls, ["unlink:thr_sample0001"]);

    // Unlinked thread -> Link to Feature choices (excluding archived features).
    const { data: unlinkedData, calls: unlinkedCalls } = makeData([], {
      features,
    });
    const linkAction = buildHarborFeatureLinkThreadAction({
      thread: makeTarget(),
      data: unlinkedData,
    });
    assert.ok(linkAction);
    assert.equal(linkAction.label, "Link to Feature");
    assert.equal(linkAction.icon, "Layers");
    assert.deepEqual(linkAction.choices, {
      heading: "Link to Feature",
      items: [
        { id: "feat_alpha", label: "Alpha Checkout", icon: "Layers" },
        { id: "feat_beta", label: "Beta Billing", icon: "Layers" },
      ],
    });
    linkAction.run({ requestRename: noopRename });
    linkAction.run({ value: "feat_beta", requestRename: noopRename });
    assert.deepEqual(unlinkedCalls, ["link:thr_sample0001:feat_beta"]);

    // Unlinked with only archived features -> hidden.
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget(),
        data: makeData([], { features: [archivedFeature] }).data,
      }),
      null,
    );
  });

  it("harbor-snooze-tomorrow blocks on self and same-workspace descendants (bridging settled/hidden/cycles) while allowing cross-workspace active children", () => {
    // Hidden on archived or already-parked thread.
    assert.equal(
      buildHarborSnoozeThreadAction({
        thread: makeTarget({ archivedAt: 1_700_000_000_000 }),
        data: makeData().data,
      }),
      null,
    );
    assert.equal(
      buildHarborSnoozeThreadAction({
        thread: makeTarget(),
        data: makeData([makeSnapshot()], {
          lifecycleRows: lifecycleMap({
            threadId: "thr_sample0001",
            settledAt: null,
            snoozedUntil: 1_800_000_000_000,
            snoozedAt: 1_700_000_000_000,
          }),
        }).data,
      }),
      null,
    );

    // Self working / waiting -> disabled with exact detail.
    const selfWaiting = buildHarborSnoozeThreadAction({
      thread: makeTarget(),
      data: makeData([makeSnapshot({ hasPendingInteraction: true })]).data,
    });
    assert.ok(selfWaiting);
    assert.equal(selfWaiting.disabled, true);
    assert.equal(selfWaiting.detail, PARK_BLOCK_SELF);

    // Intermediate settled + hidden child bridging to same-workspace working grandchild -> blocked.
    const bridgedSameWorkspace = buildHarborSnoozeThreadAction({
      thread: makeTarget(),
      data: makeData(
        [
          makeSnapshot({ id: "thr_sample0001" }),
          makeSnapshot({
            id: "thr_mid_settled",
            parentThreadId: "thr_sample0001",
            isArchived: true,
            isHidden: true,
          }),
          makeSnapshot({
            id: "thr_grand_local",
            parentThreadId: "thr_mid_settled",
            indicator: "runtime",
          }),
        ],
        {
          lifecycleRows: lifecycleMap({
            threadId: "thr_mid_settled",
            settledAt: 1_700_000_000_000,
            snoozedUntil: null,
            snoozedAt: null,
          }),
        },
      ).data,
    });
    assert.ok(bridgedSameWorkspace);
    assert.equal(bridgedSameWorkspace.disabled, true);
    assert.equal(bridgedSameWorkspace.detail, PARK_BLOCK_LOCAL_SUBTHREAD);

    // Cross-workspace active child does NOT block snooze.
    const { data: crossWsData, calls: crossWsCalls } = makeData([
      makeSnapshot({ id: "thr_sample0001" }),
      makeSnapshot({
        id: "thr_ext_child",
        parentThreadId: "thr_sample0001",
        environment: { id: "env_other", path: "/work/acme-app/wt-2" },
        indicator: "runtime",
      }),
    ]);
    const crossWsSnooze = buildHarborSnoozeThreadAction({
      thread: makeTarget(),
      data: crossWsData,
    });
    assert.ok(crossWsSnooze);
    assert.equal(crossWsSnooze.disabled, undefined);
    crossWsSnooze.run({ requestRename: noopRename });
    assert.deepEqual(crossWsCalls, ["snooze:thr_sample0001:1800000000000"]);

    // Cycle safety: A -> B -> A terminates cleanly and allows idle snooze.
    const { data: cycleData, calls: cycleCalls } = makeData([
      makeSnapshot({ id: "thr_sample0001", parentThreadId: "thr_cycle_b" }),
      makeSnapshot({ id: "thr_cycle_b", parentThreadId: "thr_sample0001" }),
    ]);
    const cycleSnooze = buildHarborSnoozeThreadAction({
      thread: makeTarget({ parentThreadId: "thr_cycle_b" }),
      data: cycleData,
    });
    assert.ok(cycleSnooze);
    assert.equal(cycleSnooze.disabled, undefined);
    cycleSnooze.run({ requestRename: noopRename });
    assert.deepEqual(cycleCalls, ["snooze:thr_sample0001:1800000000000"]);
  });

  it("harbor-settle enforces workspace policy, self/local/external descendant cascade guards, bridging, and cycle safety", () => {
    // Hidden on archived or already-parked thread.
    assert.equal(
      buildHarborSettleThreadAction({
        thread: makeTarget({ archivedAt: 1_700_000_000_000 }),
        data: makeData().data,
      }),
      null,
    );

    // Pinned and sole-tab blocks from workspace settle policy.
    const pinnedBlocked = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([makeSnapshot()], {
        settleBlockReason: () => SETTLE_BLOCK_PINNED,
      }).data,
    });
    assert.equal(pinnedBlocked?.disabled, true);
    assert.equal(pinnedBlocked?.detail, SETTLE_BLOCK_PINNED);

    const soleTabBlocked = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([makeSnapshot()], {
        settleBlockReason: () => SETTLE_BLOCK_SOLE_TAB,
      }).data,
    });
    assert.equal(soleTabBlocked?.disabled, true);
    assert.equal(soleTabBlocked?.detail, SETTLE_BLOCK_SOLE_TAB);

    // Self working via backgroundAgents signal.
    const selfBusy = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([
        makeSnapshot({
          activity: { ...IDLE_ACTIVITY, backgroundAgents: 1 },
        }),
      ]).data,
    });
    assert.equal(selfBusy?.disabled, true);
    assert.equal(selfBusy?.detail, PARK_BLOCK_SELF);

    // Fallback status when snapshot not yet in threadById.
    const fallbackBusy = buildHarborSettleThreadAction({
      thread: makeTarget({ status: "active" }),
      data: makeData([]).data,
    });
    assert.equal(fallbackBusy?.disabled, true);
    assert.equal(fallbackBusy?.detail, PARK_BLOCK_SELF);

    // Cross-workspace active grandchild bridged across an intermediate snoozed + archived node.
    const crossWsBlocked = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([
        makeSnapshot({ id: "thr_sample0001" }),
        makeSnapshot({
          id: "thr_mid_archived",
          parentThreadId: "thr_sample0001",
          isArchived: true,
          indicator: "runtime", // ordinary archived node itself does not block
        }),
        makeSnapshot({
          id: "thr_ext_grandchild",
          parentThreadId: "thr_mid_archived",
          projectId: "proj_sample0002",
          environment: { id: "env_other", path: "/work/sample-portal" },
          hasPendingInteraction: true,
        }),
      ]).data,
    });
    assert.equal(crossWsBlocked?.disabled, true);
    assert.equal(crossWsBlocked?.detail, PARK_BLOCK_EXTERNAL_SUBTHREAD);

    // Ordinary archived child alone (no active grandchild) does NOT block settle.
    const { data: archivedChildOnly, calls: archivedCalls } = makeData([
      makeSnapshot({ id: "thr_sample0001" }),
      makeSnapshot({
        id: "thr_archived_only",
        parentThreadId: "thr_sample0001",
        isArchived: true,
        indicator: "runtime",
      }),
    ]);
    const allowedWithArchivedChild = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: archivedChildOnly,
    });
    assert.ok(allowedWithArchivedChild);
    assert.equal(allowedWithArchivedChild.disabled, undefined);
    allowedWithArchivedChild.run({ requestRename: noopRename });
    assert.deepEqual(archivedCalls, ["settle:thr_sample0001"]);

    // Same-workspace blocker wins over external-workspace blocker when both exist.
    const bothBlockers = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([
        makeSnapshot({ id: "thr_sample0001" }),
        makeSnapshot({
          id: "thr_ext_busy",
          parentThreadId: "thr_sample0001",
          environment: { id: "env_wt2", path: "/work/acme-app/wt-2" },
          indicator: "runtime",
        }),
        makeSnapshot({
          id: "thr_local_busy",
          parentThreadId: "thr_sample0001",
          environment: { id: "env_checkout", path: "/work/acme-app" },
          indicator: "runtime",
        }),
      ]).data,
    });
    assert.equal(bothBlockers?.disabled, true);
    assert.equal(bothBlockers?.detail, PARK_BLOCK_LOCAL_SUBTHREAD);
  });

  it("harbor-wake strictly gates on Harbor lifecycleRows and never appears on ordinary BB-archived threads", () => {
    const { data: ordinaryData } = makeData();
    assert.equal(
      buildHarborWakeThreadAction({
        thread: makeTarget({ archivedAt: 1_700_000_000_000 }),
        data: ordinaryData,
      }),
      null,
    );

    // Defensive null/null row returns null.
    assert.equal(
      buildHarborWakeThreadAction({
        thread: makeTarget(),
        data: makeData([], {
          lifecycleRows: lifecycleMap({
            threadId: "thr_sample0001",
            settledAt: null,
            snoozedUntil: null,
            snoozedAt: null,
          }),
        }).data,
      }),
      null,
    );

    // Snoozed row -> Wake thread (Clock) -> onUnsnoozeThread.
    const { data: snoozedData, calls: snoozedCalls } = makeData([], {
      lifecycleRows: lifecycleMap({
        threadId: "thr_sample0001",
        settledAt: null,
        snoozedUntil: 1_800_000_000_000,
        snoozedAt: 1_700_000_000_000,
      }),
    });
    const wakeAction = buildHarborWakeThreadAction({
      thread: makeTarget(),
      data: snoozedData,
    });
    assert.ok(wakeAction);
    assert.equal(wakeAction.label, "Wake thread");
    assert.equal(wakeAction.icon, "Clock");
    wakeAction.run({ requestRename: noopRename });
    assert.deepEqual(snoozedCalls, ["unsnooze:thr_sample0001"]);

    // Settled row -> Un-settle thread (ArchiveRestore) -> onUnsettleThread.
    const { data: settledData, calls: settledCalls } = makeData([], {
      lifecycleRows: lifecycleMap({
        threadId: "thr_sample0001",
        settledAt: 1_700_000_000_000,
        snoozedUntil: null,
        snoozedAt: null,
      }),
    });
    const unsettleAction = buildHarborWakeThreadAction({
      thread: makeTarget({ archivedAt: 1_700_000_000_000 }),
      data: settledData,
    });
    assert.ok(unsettleAction);
    assert.equal(unsettleAction.label, "Un-settle thread");
    assert.equal(unsettleAction.icon, "ArchiveRestore");
    unsettleAction.run({ requestRename: noopRename });
    assert.deepEqual(settledCalls, ["unsettle:thr_sample0001"]);
  });

  it("workspace-settle-handoff registry handles empty fallback, single/multi-pane interceptors, and clean teardown", () => {
    assert.equal(
      getWorkspaceSettlePolicy().settleBlockReason("thr_sample0001"),
      null,
    );
    assert.equal(
      getWorkspaceSettlePolicy().settleThread("thr_sample0001"),
      false,
    );

    const handled: string[] = [];
    const unregisterA = registerWorkspaceSettleInterceptor({
      settleBlockReason: (id) =>
        id === "thr_pinned" ? SETTLE_BLOCK_PINNED : null,
      settleThread: (id) => {
        if (id !== "thr_pane_a") return false;
        handled.push(`paneA:${id}`);
        return true;
      },
    });
    const unregisterB = registerWorkspaceSettleInterceptor({
      settleBlockReason: (id) =>
        id === "thr_sole" ? SETTLE_BLOCK_SOLE_TAB : null,
      settleThread: (id) => {
        if (id !== "thr_pane_b") return false;
        handled.push(`paneB:${id}`);
        return true;
      },
    });

    try {
      const policy = getWorkspaceSettlePolicy();
      assert.equal(policy.settleBlockReason("thr_pinned"), SETTLE_BLOCK_PINNED);
      assert.equal(policy.settleBlockReason("thr_sole"), SETTLE_BLOCK_SOLE_TAB);
      assert.equal(policy.settleBlockReason("thr_other"), null);
      assert.equal(policy.settleThread("thr_pane_a"), true);
      assert.equal(policy.settleThread("thr_pane_b"), true);
      assert.equal(policy.settleThread("thr_other"), false);
      assert.deepEqual(handled, ["paneA:thr_pane_a", "paneB:thr_pane_b"]);

      unregisterA();
      assert.equal(getWorkspaceSettlePolicy().settleBlockReason("thr_pinned"), null);
      assert.equal(
        getWorkspaceSettlePolicy().settleBlockReason("thr_sole"),
        SETTLE_BLOCK_SOLE_TAB,
      );
      assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_a"), false);
      assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_b"), true);
    } finally {
      unregisterA();
      unregisterB();
    }

    assert.equal(getWorkspaceSettlePolicy().settleBlockReason("thr_sole"), null);
    assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_b"), false);
  });

  it("enforces app registration, lightweight import boundaries, menu deduplication, and sidebar coarse touch targets", () => {
    const appSrc = readSource("app.tsx");
    const appStatic = staticImportSpecifiers(appSrc);
    for (const forbidden of [
      "rename-dialog",
      "feature-hub-panel",
      "captain-panel",
      "zod",
    ]) {
      assert.equal(
        appStatic.some((spec) => spec.includes(forbidden)),
        false,
        `app.tsx must not statically import ${forbidden}`,
      );
    }
    for (const [id, group, order] of [
      ["harbor-copy-id", "open", 30],
      ["harbor-feature-hub", "organize", 10],
      ["harbor-feature-link", "organize", 11],
      ["harbor-snooze-tomorrow", "lifecycle", 10],
      ["harbor-settle", "lifecycle", 11],
      ["harbor-wake", "lifecycle", 12],
    ] as const) {
      assert.match(
        appSrc,
        new RegExp(
          `app\\.slots\\.experimental_threadAction\\(\\{[\\s\\S]*?id:\\s*"${id}"[\\s\\S]*?group:\\s*experimental_THREAD_ACTION_GROUPS\\.${group},[\\s\\S]*?order:\\s*${order},`,
        ),
        `app.tsx must register ${id} in ${group} at order ${order}`,
      );
    }

    const actionsHookSrc = readSource("components/inbox/harbor-thread-actions.ts");
    const actionsHookStatic = staticImportSpecifiers(actionsHookSrc);
    for (const forbidden of [
      "rename-dialog",
      "feature-hub-panel",
      "captain-panel",
      "zod",
    ]) {
      assert.equal(
        actionsHookStatic.some((spec) => spec.includes(forbidden)),
        false,
        `harbor-thread-actions.ts must not statically import ${forbidden}`,
      );
    }
    assert.match(actionsHookSrc, /typeof pluginSdkApp\.useBbContext === "function"/);

    const builderSrc = readSource(
      "components/inbox/harbor-thread-action-builders.ts",
    );
    assert.equal(builderSrc.includes("navigator.clipboard"), false);
    for (const spec of staticImportSpecifiers(builderSrc)) {
      assert.equal(spec.startsWith("@/"), false, `builder must not use @/ alias: ${spec}`);
      assert.equal(spec === "react" || spec.startsWith("react/"), false);
      assert.equal(spec.startsWith("@get-bb/plugin-sdk"), false);
      assert.equal(spec === "zod" || spec.startsWith("zod/"), false);
    }

    const menuSrc = readSource("components/inbox/thread-menu-items.tsx");
    assert.equal(menuSrc.includes("use-harbor-store"), false);
    assert.equal(menuSrc.includes("use-captain"), false);
    assert.equal(menuSrc.includes("harbor-captain-"), false);
    assert.match(menuSrc, /export function buildTreeRowLocalInlineActions/);
    assert.match(menuSrc, /export function HarborThreadContextMenu/);
    assert.match(menuSrc, /export function HarborThreadActionsButton/);
    assert.match(
      menuSrc,
      /export function ThreadRowMenu[\s\S]*?buildTreeRowLocalInlineActions\(/,
    );

    const rowActionsSrc = readSource("components/inbox/row-actions.tsx");
    assert.match(
      rowActionsSrc,
      /\[@media\(pointer:coarse\)\]:size-8 \[@media\(pointer:coarse\)\]:\[&_\[data-icon-root\]\]:size-4/,
    );
    assert.match(rowActionsSrc, /\[@media\(pointer:coarse\)\]:gap-2/);

    const rowContextMenuSrc = readSource("components/inbox/row-context-menu.tsx");
    assert.match(
      rowContextMenuSrc,
      /\[@media\(pointer:coarse\)\]:size-8 \[@media\(pointer:coarse\)\]:\[&_\[data-icon-root\]\]:size-4/,
    );

    for (const rel of [
      "components/inbox/workspace-row.tsx",
      "components/inbox/project-node.tsx",
      "components/inbox/feature-node.tsx",
      "components/inbox/group-section.tsx",
    ]) {
      assert.match(
        readSource(rel),
        /\[@media\(pointer:coarse\)\]:min-h-10 \[@media\(pointer:coarse\)\]:py-1/,
        `${rel} must expand row height cleanly on coarse pointers`,
      );
    }
  });
});
