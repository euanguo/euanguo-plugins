import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  FEATURE_HUB_PENDING_OPEN_TTL_MS,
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
  buildThreadActionLookupMaps,
  clearPendingFeatureHubOpen,
  consumePendingFeatureHubOpen,
  getPendingFeatureHubOpen,
  requestPendingFeatureHubOpen,
  subscribePendingFeatureHubOpen,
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
const BASE_NOW = 1_750_000_000_000;
const noopRename = () => {};

const IDLE_ACTIVITY = { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, planMode: 0 } as const;
const readSource = (relPath: string) => readFileSync(path.join(pluginRoot, relPath), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, "");

function staticImportSpecifiers(src: string): string[] {
  const specs: string[] = [];
  for (const match of stripComments(src).matchAll(/\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g)) {
    const [full, spec] = match;
    if (full !== undefined && !full.startsWith("import type") && spec !== undefined) specs.push(spec);
  }
  return specs;
}

const makeSnoozeRow = (threadId: string, snoozedUntil: number, snoozedAt: number): ThreadLifecycleRow => ({
  threadId, settledAt: null, snoozedUntil, snoozedAt,
});
const makeSettleRow = (threadId: string, settledAt: number): ThreadLifecycleRow => ({
  threadId, settledAt, snoozedUntil: null, snoozedAt: null,
});

function makeTarget(overrides: Partial<HarborThreadActionTarget> = {}): HarborThreadActionTarget {
  return {
    id: "thr_sample0001", projectId: "proj_sample0001", parentThreadId: null,
    archivedAt: null, status: "idle", environment: { id: "env_checkout", path: "/work/acme-app" },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<HarborThreadSnapshot> = {}): HarborThreadSnapshot {
  return {
    id: "thr_sample0001", projectId: "proj_sample0001", parentThreadId: null, providerId: "claude-code",
    isArchived: false, isHidden: false, hasPendingInteraction: false, indicator: "none",
    activity: IDLE_ACTIVITY, isUnread: false, latestAttentionAt: 0,
    environment: { id: "env_checkout", path: "/work/acme-app" },
    ...overrides,
  };
}

function makeFeature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: "feat_alpha", slug: "alpha", name: "Alpha Checkout", rootPath: "/work/harbor-features/alpha",
    phase: "materialized", draftRootPath: null, state: "active", position: 0, hostId: "host_local",
    ...overrides,
  };
}

function makeMember(overrides: Partial<FeatureMember> = {}): FeatureMember {
  return {
    featureId: "feat_alpha", directory: "acme-web", repository: "acme-web", repositoryPath: "/work/acme-web",
    path: "/work/harbor-features/alpha/acme-web", branch: "feat/alpha", hostId: "host_local", role: "worktree",
    ...overrides,
  };
}

function makeData(
  snapshots: readonly HarborThreadSnapshot[] = [makeSnapshot()],
  overrides: Partial<HarborThreadActionData> = {},
): { data: HarborThreadActionData; calls: string[] } {
  const calls: string[] = [];
  const lifecycleRows = overrides.lifecycleRows ?? new Map<string, ThreadLifecycleRow>();
  const { threadById, allChildrenByParent } = buildThreadActionLookupMaps(
    snapshots,
    lifecycleRows,
  );
  const data: HarborThreadActionData = {
    hasBbContext: true,
    focusedThreadId: "thr_sample0001",
    now: BASE_NOW,
    threadById,
    allChildrenByParent,
    lifecycleRows,
    features: [],
    members: [],
    adoptions: {},
    threadLinks: {},
    copyThreadId: (id) => calls.push(`copy:${id}`),
    navigateToThread: (id) => calls.push(`navigate:${id}`),
    onScheduleFeatureHubOpen: (id) => calls.push(`scheduleHub:${id}`),
    onLinkThreadToFeature: (id, featureId) => calls.push(`link:${id}:${featureId}`),
    onUnlinkThreadFromFeature: (id) => calls.push(`unlink:${id}`),
    onSnoozeThread: (id, until) => calls.push(`snooze:${id}:${until}`),
    onSettleThread: (id) => calls.push(`settle:${id}`),
    onUnsnoozeThread: (id) => calls.push(`unsnooze:${id}`),
    onUnsettleThread: (id) => calls.push(`unsettle:${id}`),
    resolveTomorrowSnooze: () => BASE_NOW + 86_400_000,
    ...overrides,
  };
  return { data, calls };
}

describe("Universal Harbor thread action builders", () => {
  it("harbor-copy-id copies thread IDs across active and archived threads", () => {
    const { data, calls } = makeData();
    for (const thread of [
      makeTarget({ id: "thr_sample0001" }),
      makeTarget({ id: "thr_sample0002", archivedAt: BASE_NOW - 10_000 }),
    ]) {
      const action = buildHarborCopyIdThreadAction({ thread, data });
      assert.equal(action.label, "Copy thread ID");
      assert.equal(action.icon, "Copy");
      action.run({ requestRename: noopRename });
    }
    assert.deepEqual(calls, ["copy:thr_sample0001", "copy:thr_sample0002"]);
  });

  it("harbor-feature-hub navigates on non-thread pages and cross-thread clicks without synchronously hitting the stale panel", () => {
    const activeFeature = makeFeature();
    const archivedFeature = makeFeature({
      id: "feat_done",
      slug: "done",
      name: "Archived Flow",
      rootPath: "/work/harbor-features/done",
      state: "archived",
    });
    const member = makeMember();

    // Ordinary BB-archived thread -> hidden; Harbor-settled thread -> shown; archived feature -> hidden.
    assert.equal(
      buildHarborFeatureHubThreadAction({
        thread: makeTarget({
          id: "thr_arch_ordinary",
          archivedAt: BASE_NOW - 1_000,
          environment: { id: "env_feat", path: "/work/harbor-features/alpha/acme-web" },
        }),
        data: makeData([], { features: [activeFeature], members: [member] }).data,
      }),
      null,
    );
    const settledHub = buildHarborFeatureHubThreadAction({
      thread: makeTarget({ id: "thr_settled_linked", archivedAt: BASE_NOW - 1_000, environment: null }),
      data: makeData([], {
        features: [activeFeature],
        threadLinks: { thr_settled_linked: "feat_alpha" },
        lifecycleRows: new Map([["thr_settled_linked", makeSettleRow("thr_settled_linked", BASE_NOW - 1_000)]]),
      }).data,
    });
    assert.equal(settledHub?.label, "Open Alpha Checkout Hub");
    assert.equal(
      buildHarborFeatureHubThreadAction({
        thread: makeTarget({ id: "thr_arch_feat", environment: null }),
        data: makeData([], {
          features: [archivedFeature],
          threadLinks: { thr_arch_feat: "feat_done" },
        }).data,
      }),
      null,
    );

    // Non-thread page (hasBbContext: true, focusedThreadId: null) and cross-Feature switch:
    // use the real module pending-open store, skip stale sync openTab, leave unrelated panes
    // unmatched, and let only the target thread pane consume + open its own Feature Hub tab.
    clearPendingFeatureHubOpen();
    let notifications = 0;
    const unsubscribe = subscribePendingFeatureHubOpen(() => {
      notifications += 1;
    });
    try {
      const nonThreadEvents: string[] = [];
      const { data: settingsPageData } = makeData([], {
        hasBbContext: true,
        focusedThreadId: null,
        features: [activeFeature],
        members: [member],
        environmentPathById: new Map([["env_member", "/work/harbor-features/alpha/acme-web"]]),
        onScheduleFeatureHubOpen: (id) => {
          requestPendingFeatureHubOpen(id, BASE_NOW);
          nonThreadEvents.push(`schedule:${id}`);
        },
        navigateToThread: (id) => nonThreadEvents.push(`navigate:${id}`),
      });
      const fromNonThread = buildHarborFeatureHubThreadAction({
        thread: makeTarget({ id: "thr_target_b", environment: { id: "env_member", path: null } }),
        data: settingsPageData,
        openFeatureHubTab: () => {
          nonThreadEvents.push("syncOpenTab");
          return true;
        },
      });
      assert.ok(fromNonThread);
      fromNonThread.run({ requestRename: noopRename });
      assert.deepEqual(nonThreadEvents, ["schedule:thr_target_b", "navigate:thr_target_b"]);
      assert.equal(getPendingFeatureHubOpen()?.threadId, "thr_target_b");
      // Another mounted pane must NOT consume thr_target_b's pending open.
      assert.equal(consumePendingFeatureHubOpen("thr_feat_a", BASE_NOW + 50), "unmatched");
      assert.equal(getPendingFeatureHubOpen()?.threadId, "thr_target_b");
      // Target thread pane consumes atomically; a second pane sees "idle".
      assert.equal(consumePendingFeatureHubOpen("thr_target_b", BASE_NOW + 100), "consumed");
      assert.equal(getPendingFeatureHubOpen(), null);
      assert.equal(consumePendingFeatureHubOpen("thr_target_b", BASE_NOW + 120), "idle");

      // Cross-Feature switch (focusedThreadId === "thr_feat_a" !== "thr_target_c"):
      // default store wiring (onScheduleFeatureHubOpen omitted) writes directly to module store;
      // expired requests are dropped cleanly without opening Feature Hub.
      const crossEvents: string[] = [];
      const { data: crossFeatureData } = makeData([], {
        hasBbContext: true,
        focusedThreadId: "thr_feat_a",
        features: [activeFeature],
        threadLinks: { thr_target_c: "feat_alpha" },
        onScheduleFeatureHubOpen: undefined,
        navigateToThread: (id) => crossEvents.push(`navigate:${id}`),
      });
      const crossAction = buildHarborFeatureHubThreadAction({
        thread: makeTarget({ id: "thr_target_c", environment: null }),
        data: crossFeatureData,
        openFeatureHubTab: () => {
          crossEvents.push("staleOpenTab");
          return true;
        },
      });
      assert.ok(crossAction);
      crossAction.run({ requestRename: noopRename });
      assert.deepEqual(crossEvents, ["navigate:thr_target_c"]);
      const created = getPendingFeatureHubOpen();
      assert.equal(created?.threadId, "thr_target_c");
      assert.equal(
        consumePendingFeatureHubOpen("thr_target_c", (created?.expiresAt ?? 0) + 1),
        "expired",
      );
      assert.equal(getPendingFeatureHubOpen(), null);
      assert.ok(notifications >= 4);
      assert.equal(FEATURE_HUB_PENDING_OPEN_TTL_MS, 3_000);
    } finally {
      unsubscribe();
      clearPendingFeatureHubOpen();
    }

    // Focused thread OR missing useBbContext stub (hasBbContext: false): opens in-place with retry and swallows errors.
    const retryQueue: Array<() => void> = [];
    const inPlaceEvents: string[] = [];
    let attempts = 0;
    const { data: focusedData } = makeData([], {
      hasBbContext: true,
      focusedThreadId: "thr_sample0001",
      features: [activeFeature],
      threadLinks: { thr_sample0001: "feat_alpha" },
      navigateToThread: (id) => inPlaceEvents.push(`navigate:${id}`),
    });
    const focusedAction = buildHarborFeatureHubThreadAction({
      thread: makeTarget({ id: "thr_sample0001", environment: null }),
      data: focusedData,
      openFeatureHubTab: () => {
        attempts += 1;
        inPlaceEvents.push(`openTab:${attempts}`);
        return attempts >= 2;
      },
      openTabRetryOptions: { retryMs: 25, schedule: (cb) => retryQueue.push(cb) },
    });
    assert.ok(focusedAction);
    focusedAction.run({ requestRename: noopRename });
    while (retryQueue.length > 0) retryQueue.shift()?.();
    assert.deepEqual(inPlaceEvents, ["openTab:1", "openTab:2"]);

    const noContextAction = buildHarborFeatureHubThreadAction({
      thread: makeTarget({ id: "thr_sample0001", environment: null }),
      data: makeData([], {
        hasBbContext: false,
        focusedThreadId: null,
        features: [activeFeature],
        threadLinks: { thr_sample0001: "feat_alpha" },
        navigateToThread: () => {
          throw new Error("must not navigate when useBbContext is absent");
        },
      }).data,
      openFeatureHubTab: () => {
        throw new Error("no panel");
      },
    });
    assert.ok(noContextAction);
    noContextAction.run({ requestRename: noopRename });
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

    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({ archivedAt: BASE_NOW - 1_000 }),
        data: makeData([], { features }).data,
      }),
      null,
    );
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({
          environment: { id: "env_member", path: "/work/harbor-features/alpha/acme-web" },
        }),
        data: makeData([], {
          features,
          members: [makeMember()],
          threadLinks: { thr_sample0001: "feat_beta" },
        }).data,
      }),
      null,
    );
    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget({ environment: { id: "env_adopted", path: "/work/acme-sdk" } }),
        data: makeData([], { features, adoptions: { env_adopted: "feat_alpha" } }).data,
      }),
      null,
    );

    const { data: linkedData, calls: linkedCalls } = makeData([], {
      features,
      threadLinks: { thr_sample0001: "feat_alpha" },
    });
    const unlinkAction = buildHarborFeatureLinkThreadAction({
      thread: makeTarget(),
      data: linkedData,
    });
    assert.equal(unlinkAction?.label, "Unlink from Alpha Checkout");
    assert.equal(unlinkAction?.icon, "CircleX");
    unlinkAction?.run({ requestRename: noopRename });
    assert.deepEqual(linkedCalls, ["unlink:thr_sample0001"]);

    const { data: unlinkedData, calls: unlinkedCalls } = makeData([], { features });
    const linkAction = buildHarborFeatureLinkThreadAction({
      thread: makeTarget(),
      data: unlinkedData,
    });
    assert.equal(linkAction?.label, "Link to Feature");
    assert.deepEqual(linkAction?.choices, {
      heading: "Link to Feature",
      items: [
        { id: "feat_alpha", label: "Alpha Checkout", icon: "Layers" },
        { id: "feat_beta", label: "Beta Billing", icon: "Layers" },
      ],
    });
    linkAction?.run({ requestRename: noopRename });
    linkAction?.run({ value: "feat_beta", requestRename: noopRename });
    assert.deepEqual(unlinkedCalls, ["link:thr_sample0001:feat_beta"]);

    assert.equal(
      buildHarborFeatureLinkThreadAction({
        thread: makeTarget(),
        data: makeData([], { features: [archivedFeature] }).data,
      }),
      null,
    );
  });

  it("buildThreadActionLookupMaps preserves ordinary archived middle nodes and resolveShelf handles expired and activity-woken snoozes", () => {
    // Ordinary archived intermediate node stays indexed in allChildrenByParent.
    const lookup = buildThreadActionLookupMaps([
      makeSnapshot({ id: "thr_root" }),
      makeSnapshot({ id: "thr_arch_mid", parentThreadId: "thr_root", isArchived: true }),
      makeSnapshot({ id: "thr_live_leaf", parentThreadId: "thr_arch_mid", indicator: "runtime" }),
    ]);
    assert.deepEqual(
      lookup.allChildrenByParent.get("thr_root")?.map((t) => t.id),
      ["thr_arch_mid"],
    );
    assert.deepEqual(
      lookup.allChildrenByParent.get("thr_arch_mid")?.map((t) => t.id),
      ["thr_live_leaf"],
    );

    // 1. Expired snooze (snoozedUntil <= now): back on active shelf -> snooze & settle shown, wake hidden.
    const expiredData = makeData([makeSnapshot()], {
      now: BASE_NOW,
      lifecycleRows: new Map([["thr_sample0001", makeSnoozeRow("thr_sample0001", BASE_NOW - 1, BASE_NOW - 60_000)]]),
    }).data;
    assert.equal(buildHarborSnoozeThreadAction({ thread: makeTarget(), data: expiredData })?.disabled, undefined);
    assert.equal(buildHarborSettleThreadAction({ thread: makeTarget(), data: expiredData })?.disabled, undefined);
    assert.equal(buildHarborWakeThreadAction({ thread: makeTarget(), data: expiredData }), null);

    // 2. Message-woken snooze (latestAttentionAt > snoozedAt while snoozedUntil > now): back on active shelf.
    const msgWokenData = makeData(
      [makeSnapshot({ latestAttentionAt: BASE_NOW - 5_000 })],
      {
        now: BASE_NOW,
        lifecycleRows: new Map([["thr_sample0001", makeSnoozeRow("thr_sample0001", BASE_NOW + 3_600_000, BASE_NOW - 10_000)]]),
      },
    ).data;
    assert.ok(buildHarborSnoozeThreadAction({ thread: makeTarget(), data: msgWokenData }));
    assert.ok(buildHarborSettleThreadAction({ thread: makeTarget(), data: msgWokenData }));
    assert.equal(buildHarborWakeThreadAction({ thread: makeTarget(), data: msgWokenData }), null);

    // 3. Work/waiting-woken snooze (indicator: "waiting-for-input"): back on active shelf as disabled, wake hidden.
    const waitWokenData = makeData(
      [makeSnapshot({ hasPendingInteraction: false, indicator: "waiting-for-input" })],
      {
        now: BASE_NOW,
        lifecycleRows: new Map([["thr_sample0001", makeSnoozeRow("thr_sample0001", BASE_NOW + 3_600_000, BASE_NOW - 10_000)]]),
      },
    ).data;
    const waitSnooze = buildHarborSnoozeThreadAction({ thread: makeTarget(), data: waitWokenData });
    const waitSettle = buildHarborSettleThreadAction({ thread: makeTarget(), data: waitWokenData });
    assert.equal(waitSnooze?.disabled, true);
    assert.equal(waitSnooze?.detail, PARK_BLOCK_SELF);
    assert.equal(waitSettle?.disabled, true);
    assert.equal(waitSettle?.detail, PARK_BLOCK_SELF);
    assert.equal(buildHarborWakeThreadAction({ thread: makeTarget(), data: waitWokenData }), null);

    // 4. Settled thread with new activity while still archived in BB (archivedAt !== null): wake stays visible as fallback.
    const settledStillArchived = makeData(
      [makeSnapshot({ isArchived: true, latestAttentionAt: BASE_NOW })],
      {
        now: BASE_NOW,
        lifecycleRows: new Map([["thr_sample0001", makeSettleRow("thr_sample0001", BASE_NOW - 10_000)]]),
      },
    ).data;
    const archivedTarget = makeTarget({ archivedAt: BASE_NOW - 10_000 });
    assert.equal(buildHarborSnoozeThreadAction({ thread: archivedTarget, data: settledStillArchived }), null);
    assert.equal(buildHarborSettleThreadAction({ thread: archivedTarget, data: settledStillArchived }), null);
    assert.equal(
      buildHarborWakeThreadAction({ thread: archivedTarget, data: settledStillArchived })?.label,
      "Un-settle thread",
    );
  });

  it("harbor-snooze-tomorrow blocks direct local descendants (incl. waiting-for-input) while allowing promoted/bridged and cross-workspace children", () => {
    // Active snooze stays hidden from snooze action.
    assert.equal(
      buildHarborSnoozeThreadAction({
        thread: makeTarget(),
        data: makeData([makeSnapshot()], {
          lifecycleRows: new Map([["thr_sample0001", makeSnoozeRow("thr_sample0001", BASE_NOW + 3_600_000, BASE_NOW - 10_000)]]),
        }).data,
      }),
      null,
    );

    // Direct local live chain R -> active local M -> waiting-for-input local G blocks snooze,
    // including when M is a recently woken settled thread not yet unarchived by BB.
    const directLocal = buildHarborSnoozeThreadAction({
      thread: makeTarget(),
      data: makeData([
        makeSnapshot({ id: "thr_sample0001" }),
        makeSnapshot({ id: "thr_mid_live", parentThreadId: "thr_sample0001" }),
        makeSnapshot({
          id: "thr_grand_wait",
          parentThreadId: "thr_mid_live",
          indicator: "waiting-for-input",
        }),
      ]).data,
    });
    assert.equal(directLocal?.disabled, true);
    assert.equal(directLocal?.detail, PARK_BLOCK_LOCAL_SUBTHREAD);

    const wokenSettledMid = buildHarborSnoozeThreadAction({
      thread: makeTarget(),
      data: makeData(
        [
          makeSnapshot({ id: "thr_sample0001" }),
          makeSnapshot({
            id: "thr_mid_woken",
            parentThreadId: "thr_sample0001",
            isArchived: true,
            latestAttentionAt: BASE_NOW,
          }),
          makeSnapshot({
            id: "thr_grand_busy",
            parentThreadId: "thr_mid_woken",
            indicator: "runtime",
          }),
        ],
        { lifecycleRows: new Map([["thr_mid_woken", makeSettleRow("thr_mid_woken", BASE_NOW - 10_000)]]) },
      ).data,
    });
    assert.equal(wokenSettledMid?.disabled, true);
    assert.equal(wokenSettledMid?.detail, PARK_BLOCK_LOCAL_SUBTHREAD);

    // Bridged local grandchild under settled / snoozed / quiet-hidden / archived middle node:
    // already promoted to independent orphan root -> snooze ALLOWED, settle BLOCKED.
    const bridgedCases: Array<{
      readonly name: string;
      readonly mid: HarborThreadSnapshot;
      readonly rows?: ThreadLifecycleRow[];
    }> = [
      {
        name: "settled-mid",
        mid: makeSnapshot({ id: "thr_mid", parentThreadId: "thr_sample0001", isArchived: true }),
        rows: [makeSettleRow("thr_mid", BASE_NOW - 1_000)],
      },
      {
        name: "snoozed-mid",
        mid: makeSnapshot({ id: "thr_mid", parentThreadId: "thr_sample0001" }),
        rows: [makeSnoozeRow("thr_mid", BASE_NOW + 3_600_000, BASE_NOW - 1_000)],
      },
      {
        name: "quiet-hidden-mid",
        mid: makeSnapshot({ id: "thr_mid", parentThreadId: "thr_sample0001", isHidden: true }),
      },
      {
        name: "ordinary-archived-mid",
        mid: makeSnapshot({ id: "thr_mid", parentThreadId: "thr_sample0001", isArchived: true }),
      },
    ];
    for (const tc of bridgedCases) {
      const { data, calls } = makeData(
        [
          makeSnapshot({ id: "thr_sample0001" }),
          tc.mid,
          makeSnapshot({
            id: "thr_grand_local",
            parentThreadId: "thr_mid",
            indicator: "runtime",
          }),
        ],
        tc.rows ? { lifecycleRows: new Map(tc.rows.map((r) => [r.threadId, r])) } : {},
      );
      const snooze = buildHarborSnoozeThreadAction({ thread: makeTarget(), data });
      const settle = buildHarborSettleThreadAction({ thread: makeTarget(), data });
      assert.equal(snooze?.disabled, undefined, `${tc.name}: snooze must be allowed`);
      assert.equal(settle?.disabled, true, `${tc.name}: settle must be blocked`);
      assert.equal(settle?.detail, PARK_BLOCK_LOCAL_SUBTHREAD, `${tc.name}: exact settle detail`);
      snooze?.run({ requestRename: noopRename });
      assert.deepEqual(calls, [`snooze:thr_sample0001:${BASE_NOW + 86_400_000}`]);
    }

    // Cross-workspace active child does NOT block snooze; cycles terminate safely.
    const { data: cycleData, calls: cycleCalls } = makeData([
      makeSnapshot({ id: "thr_sample0001", parentThreadId: "thr_cycle_b" }),
      makeSnapshot({ id: "thr_cycle_b", parentThreadId: "thr_sample0001" }),
      makeSnapshot({
        id: "thr_ext_child",
        parentThreadId: "thr_sample0001",
        environment: { id: "env_wt2", path: "/work/acme-app/wt-2" },
        indicator: "runtime",
      }),
    ]);
    const snoozeOk = buildHarborSnoozeThreadAction({
      thread: makeTarget({ parentThreadId: "thr_cycle_b" }),
      data: cycleData,
    });
    assert.equal(snoozeOk?.disabled, undefined);
    snoozeOk?.run({ requestRename: noopRename });
    assert.deepEqual(cycleCalls, [`snooze:thr_sample0001:${BASE_NOW + 86_400_000}`]);
  });

  it("harbor-settle enforces the exact 5-tier blocker priority and cascade-safe descendant checks", () => {
    // Tier 1: Pinned beats working self + active subthreads + soleTab.
    const tier1 = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([makeSnapshot({ indicator: "runtime" })], {
        getWorkspaceTabGuard: () => ({ isPinned: true, isSoleTab: true }),
      }).data,
    });
    assert.equal(tier1?.disabled, true);
    assert.equal(tier1?.detail, SETTLE_BLOCK_PINNED);

    // Tier 2: Working/waiting self beats active subthreads AND soleTab!
    const tier2 = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData(
        [
          makeSnapshot({ id: "thr_sample0001", indicator: "waiting-for-input" }),
          makeSnapshot({ id: "thr_local_busy", parentThreadId: "thr_sample0001", indicator: "runtime" }),
        ],
        { getWorkspaceTabGuard: () => ({ isPinned: false, isSoleTab: true }) },
      ).data,
    });
    assert.equal(tier2?.disabled, true);
    assert.equal(tier2?.detail, PARK_BLOCK_SELF);

    // Tier 3: Local subthread (direct or bridged) beats external subthread AND soleTab.
    const tier3 = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData(
        [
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
            indicator: "runtime",
          }),
        ],
        { getWorkspaceTabGuard: () => ({ isPinned: false, isSoleTab: true }) },
      ).data,
    });
    assert.equal(tier3?.disabled, true);
    assert.equal(tier3?.detail, PARK_BLOCK_LOCAL_SUBTHREAD);

    // Tier 4: External subthread (bridged across ordinary archived middle node) beats soleTab.
    const tier4 = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData(
        [
          makeSnapshot({ id: "thr_sample0001" }),
          makeSnapshot({
            id: "thr_mid_archived",
            parentThreadId: "thr_sample0001",
            isArchived: true,
            indicator: "runtime",
          }),
          makeSnapshot({
            id: "thr_ext_grandchild",
            parentThreadId: "thr_mid_archived",
            projectId: "proj_sample0002",
            environment: { id: "env_other", path: "/work/sample-portal" },
            hasPendingInteraction: true,
          }),
        ],
        { getWorkspaceTabGuard: () => ({ isPinned: false, isSoleTab: true }) },
      ).data,
    });
    assert.equal(tier4?.disabled, true);
    assert.equal(tier4?.detail, PARK_BLOCK_EXTERNAL_SUBTHREAD);

    // Tier 5: Idle sole tab with no active subthreads returns soleTab detail.
    const tier5 = buildHarborSettleThreadAction({
      thread: makeTarget(),
      data: makeData([makeSnapshot()], {
        getWorkspaceTabGuard: () => ({ isPinned: false, isSoleTab: true }),
      }).data,
    });
    assert.equal(tier5?.disabled, true);
    assert.equal(tier5?.detail, SETTLE_BLOCK_SOLE_TAB);

    // Ordinary archived child alone does not block settle; fallback active status blocks self.
    const fallbackBusy = buildHarborSettleThreadAction({
      thread: makeTarget({ status: "active" }),
      data: makeData([]).data,
    });
    assert.equal(fallbackBusy?.detail, PARK_BLOCK_SELF);

    const { data: allowData, calls: allowCalls } = makeData([
      makeSnapshot({ id: "thr_sample0001" }),
      makeSnapshot({
        id: "thr_archived_only",
        parentThreadId: "thr_sample0001",
        isArchived: true,
        indicator: "runtime",
      }),
    ]);
    const allowed = buildHarborSettleThreadAction({ thread: makeTarget(), data: allowData });
    assert.equal(allowed?.disabled, undefined);
    allowed?.run({ requestRename: noopRename });
    assert.deepEqual(allowCalls, ["settle:thr_sample0001"]);
  });

  it("harbor-wake strictly gates on Harbor lifecycleRows and never appears on ordinary BB-archived threads", () => {
    assert.equal(
      buildHarborWakeThreadAction({
        thread: makeTarget({ archivedAt: BASE_NOW - 1_000 }),
        data: makeData().data,
      }),
      null,
    );
    assert.equal(
      buildHarborWakeThreadAction({
        thread: makeTarget(),
        data: makeData([], {
          lifecycleRows: new Map([
            ["thr_sample0001", { threadId: "thr_sample0001", settledAt: null, snoozedUntil: null, snoozedAt: null }],
          ]),
        }).data,
      }),
      null,
    );

    const { data: snoozedData, calls: snoozedCalls } = makeData([makeSnapshot()], {
      lifecycleRows: new Map([["thr_sample0001", makeSnoozeRow("thr_sample0001", BASE_NOW + 3_600_000, BASE_NOW - 10_000)]]),
    });
    const wake = buildHarborWakeThreadAction({ thread: makeTarget(), data: snoozedData });
    assert.equal(wake?.label, "Wake thread");
    assert.equal(wake?.icon, "Clock");
    wake?.run({ requestRename: noopRename });
    assert.deepEqual(snoozedCalls, ["unsnooze:thr_sample0001"]);

    const { data: settledData, calls: settledCalls } = makeData([makeSnapshot({ isArchived: true })], {
      lifecycleRows: new Map([["thr_sample0001", makeSettleRow("thr_sample0001", BASE_NOW - 10_000)]]),
    });
    const unsettle = buildHarborWakeThreadAction({
      thread: makeTarget({ archivedAt: BASE_NOW - 10_000 }),
      data: settledData,
    });
    assert.equal(unsettle?.label, "Un-settle thread");
    assert.equal(unsettle?.icon, "ArchiveRestore");
    unsettle?.run({ requestRename: noopRename });
    assert.deepEqual(settledCalls, ["unsettle:thr_sample0001"]);
  });

  it("workspace-settle-handoff registry aggregates structured tab guards and handoffs across panes", () => {
    assert.deepEqual(getWorkspaceSettlePolicy().getTabGuard("thr_sample0001"), { isPinned: false, isSoleTab: false });
    assert.equal(getWorkspaceSettlePolicy().settleThread("thr_sample0001"), false);

    const handled: string[] = [];
    const unregisterA = registerWorkspaceSettleInterceptor({
      getTabGuard: (id) => (id === "thr_pinned" ? { isPinned: true, isSoleTab: false } : null),
      settleThread: (id) => {
        if (id !== "thr_pane_a") return false;
        handled.push(`paneA:${id}`);
        return true;
      },
    });
    const unregisterB = registerWorkspaceSettleInterceptor({
      getTabGuard: (id) => (id === "thr_sole" || id === "thr_pinned" ? { isPinned: false, isSoleTab: true } : null),
      settleThread: (id) => {
        if (id !== "thr_pane_b") return false;
        handled.push(`paneB:${id}`);
        return true;
      },
    });

    try {
      const policy = getWorkspaceSettlePolicy();
      assert.deepEqual(policy.getTabGuard("thr_pinned"), { isPinned: true, isSoleTab: true });
      assert.deepEqual(policy.getTabGuard("thr_sole"), { isPinned: false, isSoleTab: true });
      assert.deepEqual(policy.getTabGuard("thr_other"), { isPinned: false, isSoleTab: false });
      assert.equal(policy.settleThread("thr_pane_a"), true);
      assert.equal(policy.settleThread("thr_pane_b"), true);
      assert.equal(policy.settleThread("thr_other"), false);
      assert.deepEqual(handled, ["paneA:thr_pane_a", "paneB:thr_pane_b"]);

      unregisterA();
      assert.deepEqual(getWorkspaceSettlePolicy().getTabGuard("thr_pinned"), { isPinned: false, isSoleTab: true });
      assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_a"), false);
      assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_b"), true);
    } finally {
      unregisterA();
      unregisterB();
    }

    assert.deepEqual(getWorkspaceSettlePolicy().getTabGuard("thr_sole"), { isPinned: false, isSoleTab: false });
    assert.equal(getWorkspaceSettlePolicy().settleThread("thr_pane_b"), false);
  });

  it("enforces app registration, lightweight import boundaries, menu deduplication, toast feedback, and sidebar coarse touch targets", () => {
    const appSrc = readSource("app.tsx");
    const appStatic = staticImportSpecifiers(appSrc);
    for (const forbidden of ["rename-dialog", "feature-hub-panel", "captain-panel", "zod"]) {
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
    for (const forbidden of ["rename-dialog", "feature-hub-panel", "captain-panel", "zod"]) {
      assert.equal(
        actionsHookStatic.some((spec) => spec.includes(forbidden)),
        false,
        `harbor-thread-actions.ts must not statically import ${forbidden}`,
      );
    }
    assert.match(actionsHookSrc, /typeof pluginSdkApp\.useBbContext === "function"/);
    assert.match(actionsHookSrc, /typeof pluginSdkApp\.experimental_useAppPanel === "function"/);
    assert.match(actionsHookSrc, /export function useConsumePendingFeatureHubOpen/);
    const useDataBody = actionsHookSrc.slice(
      actionsHookSrc.indexOf("export function useHarborThreadActionData"),
    );
    assert.equal(
      useDataBody.includes("useSafeAppPanel") ||
        useDataBody.includes("experimental_useAppPanel"),
      false,
      "useHarborThreadActionData runs at app root and must never call experimental_useAppPanel",
    );
    assert.match(actionsHookSrc, /buildThreadActionLookupMaps\(/);
    assert.match(actionsHookSrc, /consumePendingFeatureHubOpen\(/);
    assert.match(actionsHookSrc, /toast\.error\(warning\)/);
    assert.match(actionsHookSrc, /toast\.error\(fallbackAnnouncement\)/);
    assert.match(appSrc, /useConsumePendingFeatureHubOpen\(props\.threadId\)/);
    assert.match(
      appSrc,
      /app\.slots\.experimental_threadHeaderTitle\(\{[\s\S]*?component:\s*HarborThreadHeaderTitle/,
    );

    const builderSrc = readSource("components/inbox/harbor-thread-action-builders.ts");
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
    assert.match(menuSrc, /export function ThreadRowMenu[\s\S]*?buildTreeRowLocalInlineActions\(/);

    const rowActionsSrc = readSource("components/inbox/row-actions.tsx");
    assert.match(
      rowActionsSrc,
      /\[@media\(pointer:coarse\)\]:size-6 \[@media\(pointer:coarse\)\]:\[&_\[data-icon-root\]\]:size-3\.5/,
    );
    assert.match(rowActionsSrc, /\[@media\(pointer:coarse\)\]:gap-1/);

    const rowContextMenuSrc = readSource("components/inbox/row-context-menu.tsx");
    assert.match(
      rowContextMenuSrc,
      /\[@media\(pointer:coarse\)\]:size-6 \[@media\(pointer:coarse\)\]:\[&_\[data-icon-root\]\]:size-3\.5/,
    );

    assert.match(
      readSource("components/inbox/group-section.tsx"),
      /flex h-6\.5 w-full items-center gap-1\.5 rounded-md px-1\.5/,
    );
    assert.match(
      readSource("components/inbox/project-node.tsx"),
      /relative flex h-7 w-full items-center gap-1\.5 rounded-md px-1\.5/,
    );
    assert.match(
      readSource("components/inbox/feature-node.tsx"),
      /relative flex h-7 w-full items-center gap-1\.5 rounded-md px-1\.5/,
    );
    const workspaceRowSrc = readSource("components/inbox/workspace-row.tsx");
    assert.match(workspaceRowSrc, /"min-h-7 pl-2"/);
    assert.match(workspaceRowSrc, /row\.stacked \? "min-h-11 py-1" : "h-7"/);
    for (const rel of [
      "components/inbox/workspace-row.tsx",
      "components/inbox/project-node.tsx",
      "components/inbox/feature-node.tsx",
      "components/inbox/group-section.tsx",
    ]) {
      assert.doesNotMatch(
        readSource(rel),
        /\[@media\(pointer:coarse\)\]:min-h-10/,
        `${rel} must keep compact sidebar row density on coarse pointers`,
      );
    }
  });
});
