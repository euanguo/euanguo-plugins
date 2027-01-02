import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CAPTAIN_TAB_OPEN_MAX_RETRIES,
  CAPTAIN_TAB_OPEN_RETRY_MS,
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  openTabWithRetry,
  type CaptainActionMenuTarget,
  type CaptainThreadActionData,
  type CaptainThreadActionTarget,
} from "../components/captain/captain-thread-action-builders.ts";
import {
  isCaptainPanelVisible,
  resolveCaptainPanelVisibility,
} from "../components/captain/captain-visibility.ts";
import { resolveCaptainCrossProjectCount } from "../components/header/captain-breadcrumb-helper.ts";
import {
  CAPTAIN_CREW_DRAG_TYPE,
  canAcceptCaptainDrop,
  clearActiveCaptainDragSource,
  encodeDraggedCaptainCrew,
  formatCaptainRowBadgeLabel,
  getActiveCaptainDragSource,
  hasDataTransferType,
  parseDraggedCaptainCrew,
  resolveCaptainCardDropZone,
  resolveCaptainDragIds,
  resolveCaptainDropZone,
  setActiveCaptainDragSource,
} from "../components/inbox/captain-row-helpers.ts";
import { MAX_CAPTAIN_ADOPT_BATCH } from "../lib/domain/captain.ts";
import type { Feature } from "../lib/domain/features.ts";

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
  for (const match of code.matchAll(/\bimport\s+(?:type\s+)?[\s\S]*?\bfrom\s*["']([^"']+)["']/g)) {
    const full = match[0];
    const spec = match[1];
    if (!full.startsWith("import type") && spec !== undefined) specs.push(spec);
  }
  return specs;
}

function makeFeature(overrides: Partial<Feature>): Feature {
  return {
    id: "feat_alpha",
    slug: "alpha",
    name: "Alpha Feature",
    rootPath: "/repos/harbor-features/alpha",
    phase: "materialized",
    draftRootPath: null,
    state: "active",
    position: 0,
    hostId: null,
    ...overrides,
  };
}

describe("Harbor Captain Wave 2-B integration helpers and wiring contracts", () => {
  it("gates Captain tab visibility for disabled, standalone, and feature fallback cases", () => {
    const standalone = { threadId: "thr_cap0001", scopeKind: "standalone" as const, state: "active" as const };
    const pausedStandalone = { threadId: "thr_cap0002", scopeKind: "standalone" as const, state: "paused" as const };
    const featureCaptain = { threadId: "thr_cap0003", scopeKind: "feature" as const, state: "active" as const };
    const demoted = { threadId: "thr_cap0004", scopeKind: "standalone" as const, state: "demoted" as const };
    const captains = [standalone, pausedStandalone, featureCaptain, demoted];

    assert.equal(
      isCaptainPanelVisible({ enabled: false, captains, threadId: "thr_cap0001", hasFeatureHub: false }),
      false,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: null, hasFeatureHub: false }),
      false,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_cap0001", hasFeatureHub: true }),
      true,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_cap0002", hasFeatureHub: false }),
      true,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_cap0003", hasFeatureHub: true }),
      false,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_cap0003", hasFeatureHub: false }),
      true,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_cap0004", hasFeatureHub: false }),
      false,
    );
    assert.equal(
      isCaptainPanelVisible({ enabled: true, captains, threadId: "thr_other01", hasFeatureHub: false }),
      false,
    );
  });

  it("unifies 4-tier Feature Hub visibility across tab slot and open-captain palette action", () => {
    const archivedFeature = makeFeature({
      id: "feat_archived",
      slug: "archived",
      name: "Archived Feature",
      rootPath: "/repos/harbor-features/archived",
      state: "archived",
    });
    const activeFeature = makeFeature({
      id: "feat_active",
      slug: "active",
      name: "Active Feature",
      rootPath: "/repos/harbor-features/active",
      state: "active",
    });
    const featureCaptain = {
      threadId: "thr_cap_feat",
      scopeKind: "feature" as const,
      state: "active" as const,
    };

    // Divergence #1: archived feature's Captain residing inside another active feature
    // is surfaced by Feature Hub -> standalone Captain tab must stay hidden.
    assert.equal(
      resolveCaptainPanelVisibility({
        enabled: true,
        captains: [featureCaptain],
        threadId: "thr_cap_feat",
        environmentId: "env_active",
        environmentPath: "/repos/harbor-features/active/acme-web",
        features: [archivedFeature, activeFeature],
        members: [],
        adoptions: {},
        threadLinks: {},
      }),
      false,
    );

    // Divergence #2: active feature's Captain unlinked and outside any feature workspace
    // is not surfaced by Feature Hub -> standalone Captain tab must show as fallback.
    assert.equal(
      resolveCaptainPanelVisibility({
        enabled: true,
        captains: [featureCaptain],
        threadId: "thr_cap_feat",
        environmentId: "env_plain",
        environmentPath: "/repos/acme-web",
        features: [activeFeature],
        members: [],
        adoptions: {},
        threadLinks: {},
      }),
      true,
    );

    // Linked via threadLinks (tier 4) -> hidden because Feature Hub covers it.
    assert.equal(
      resolveCaptainPanelVisibility({
        enabled: true,
        captains: [featureCaptain],
        threadId: "thr_cap_feat",
        environmentId: null,
        environmentPath: null,
        features: [activeFeature],
        members: [],
        adoptions: {},
        threadLinks: { thr_cap_feat: "feat_active" },
      }),
      false,
    );
  });

  it("splits Captain root cards 25/50/25, excludes expanded child rows, and rejects unrelated MIME types", () => {
    const rect = { top: 100, height: 40 };
    assert.equal(resolveCaptainDropZone(rect, 100, true), "before");
    assert.equal(resolveCaptainDropZone(rect, 109.9, true), "before");
    assert.equal(resolveCaptainDropZone(rect, 110, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 120, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 130, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 130.1, true), "after");
    assert.equal(resolveCaptainDropZone(rect, 140, true), "after");

    // Expanded Captain: outer <li> is 242px tall while root card is 42px tall.
    const rootCardRect = { top: 100, height: 42 };
    const expandedRowRect = { top: 100, height: 242 };
    // Center of root card (y=121) would have been misclassified as "before" on 242px <li>.
    assert.equal(
      resolveCaptainCardDropZone({
        isCaptainTarget: true,
        inRootCard: true,
        rootCardRect,
        rowRect: expandedRowRect,
        clientY: 121,
      }),
      "adopt",
    );
    // Child row area (y=221) must never trigger "adopt" even though it is center of <li>.
    assert.equal(
      resolveCaptainCardDropZone({
        isCaptainTarget: true,
        inRootCard: false,
        rootCardRect,
        rowRect: expandedRowRect,
        clientY: 221,
      }),
      null,
    );
    assert.equal(
      resolveCaptainCardDropZone({
        isCaptainTarget: true,
        inRootCard: true,
        rootCardRect: null,
        rowRect: expandedRowRect,
        clientY: 121,
      }),
      null,
    );

    // Non-Captain rows keep standard 50/50 reorder split.
    assert.equal(resolveCaptainDropZone(rect, 119.9, false), "before");
    assert.equal(resolveCaptainDropZone(rect, 120, false), "after");
    assert.equal(
      resolveCaptainCardDropZone({
        isCaptainTarget: false,
        inRootCard: false,
        rootCardRect: null,
        rowRect: rect,
        clientY: 119.9,
      }),
      "before",
    );
    assert.equal(resolveCaptainDropZone({ top: 0, height: 0 }, 0, true), "adopt");
    assert.equal(resolveCaptainDropZone({ top: 0, height: 0 }, 0, false), "after");

    assert.equal(canAcceptCaptainDrop(["text/plain"], true, false), false);
    assert.equal(canAcceptCaptainDrop(["Files"], true, false), false);
    assert.equal(canAcceptCaptainDrop([CAPTAIN_CREW_DRAG_TYPE], false, false), false);
    assert.equal(canAcceptCaptainDrop([CAPTAIN_CREW_DRAG_TYPE], true, true), false);
    assert.equal(canAcceptCaptainDrop([CAPTAIN_CREW_DRAG_TYPE], true, false), true);
    assert.equal(hasDataTransferType({ 0: CAPTAIN_CREW_DRAG_TYPE, length: 1 }, CAPTAIN_CREW_DRAG_TYPE), true);
    assert.equal(hasDataTransferType(null, CAPTAIN_CREW_DRAG_TYPE), false);
  });

  it("encodes, validates, deduplicates, caps, and single-layer filters Captain crew drag payloads", () => {
    const encoded = encodeDraggedCaptainCrew(["thr_sample0001", " thr_sample0002 ", "thr_sample0001", ""]);
    assert.deepEqual(parseDraggedCaptainCrew(encoded), ["thr_sample0001", "thr_sample0002"]);

    assert.equal(parseDraggedCaptainCrew(""), null);
    assert.equal(parseDraggedCaptainCrew("not-json"), null);
    assert.equal(parseDraggedCaptainCrew('{"threadIds":[]}'), null);
    assert.equal(parseDraggedCaptainCrew('{"threadIds":[123]}'), null);
    assert.equal(parseDraggedCaptainCrew('["thr_sample0001"]'), null);

    const oversized = Array.from({ length: MAX_CAPTAIN_ADOPT_BATCH + 10 }, (_, i) => `thr_bulk_${i}`);
    const parsedOversized = parseDraggedCaptainCrew(encodeDraggedCaptainCrew(oversized));
    assert.equal(parsedOversized?.length, MAX_CAPTAIN_ADOPT_BATCH);

    const selected = new Set(["thr_cap0001", "thr_crew_existing", "thr_sample0001", "thr_sample0002"]);
    assert.deepEqual(
      resolveCaptainDragIds({
        threadId: "thr_sample0001",
        selectionMode: true,
        selectedRootIds: selected,
        isCaptainThread: (id) => id === "thr_cap0001",
        isMemberThread: (id) => id === "thr_crew_existing",
      }),
      ["thr_sample0001", "thr_sample0002"],
    );
    assert.deepEqual(
      resolveCaptainDragIds({
        threadId: "thr_crew_existing",
        selectionMode: false,
        selectedRootIds: selected,
        isCaptainThread: (id) => id === "thr_cap0001",
        isMemberThread: (id) => id === "thr_crew_existing",
      }),
      [],
    );
    assert.deepEqual(
      resolveCaptainDragIds({
        threadId: "thr_cap0001",
        selectionMode: false,
        selectedRootIds: selected,
        isCaptainThread: (id) => id === "thr_cap0001",
      }),
      [],
    );
    assert.deepEqual(
      resolveCaptainDragIds({
        threadId: "thr_sample0003",
        selectionMode: true,
        selectedRootIds: selected,
        isCaptainThread: (id) => id === "thr_cap0001",
      }),
      ["thr_sample0003"],
    );

    setActiveCaptainDragSource(["thr_sample0001"]);
    assert.deepEqual(getActiveCaptainDragSource(), ["thr_sample0001"]);
    clearActiveCaptainDragSource();
    assert.equal(getActiveCaptainDragSource(), null);

    assert.equal(formatCaptainRowBadgeLabel({ state: "paused", memberCount: 3, pendingCount: 2 }), "Paused");
    assert.equal(formatCaptainRowBadgeLabel({ state: "active", memberCount: 3, pendingCount: 2 }), "2 needs you");
    assert.equal(formatCaptainRowBadgeLabel({ state: "active", memberCount: 4, pendingCount: 0 }), "4 crew");
  });

  it("computes cross-project Captain crew counts accurately", () => {
    const projectMap = new Map<string, string>([
      ["thr_sample0001", "acme-web"],
      ["thr_sample0002", "acme-web"],
      ["thr_sample0003", "acme-api"],
      ["thr_sample0004", "acme-sdk"],
    ]);

    assert.equal(
      resolveCaptainCrossProjectCount({
        enabled: false,
        captainThreadId: "thr_cap0001",
        captainProjectId: "acme-web",
        isCaptain: true,
        members: [{ captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0003", state: "active" }],
        threadProjectIds: projectMap,
      }),
      null,
    );

    // Same project only -> null
    assert.equal(
      resolveCaptainCrossProjectCount({
        enabled: true,
        captainThreadId: "thr_cap0001",
        captainProjectId: "acme-web",
        isCaptain: true,
        members: [
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0001", state: "active" },
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0003", state: "released" },
        ],
        threadProjectIds: projectMap,
      }),
      null,
    );

    // One crew in another project -> Captain project + crew project = 2
    assert.equal(
      resolveCaptainCrossProjectCount({
        enabled: true,
        captainThreadId: "thr_cap0001",
        captainProjectId: "acme-web",
        isCaptain: true,
        members: [{ captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0003", state: "active" }],
        threadProjectIds: projectMap,
      }),
      2,
    );

    // Multiple distinct crew projects plus Captain project -> 3
    assert.equal(
      resolveCaptainCrossProjectCount({
        enabled: true,
        captainThreadId: "thr_cap0001",
        captainProjectId: "acme-web",
        isCaptain: true,
        members: [
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0003", state: "active" },
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0004", state: "active" },
        ],
        threadProjectIds: projectMap,
      }),
      3,
    );

    // Unknown Captain project but 2 distinct active crew projects -> 2
    assert.equal(
      resolveCaptainCrossProjectCount({
        enabled: true,
        captainThreadId: "thr_cap0001",
        captainProjectId: null,
        isCaptain: true,
        members: [
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0003", state: "active" },
          { captainThreadId: "thr_cap0001", crewThreadId: "thr_sample0004", state: "active" },
        ],
        threadProjectIds: projectMap,
      }),
      2,
    );
  });

  it("enforces lazy-loading, unified visibility, and store-isolation boundaries across host surfaces", () => {
    const appSrc = readSource("app.tsx");
    const appStatic = staticImportSpecifiers(appSrc);
    for (const forbidden of [
      "captain-panel",
      "captain-requests-banner",
      "captain-worker-banner",
      "captain-settings-section",
      "captain-header-strip",
      "captain-handoff-dialog",
      "captain-context-row",
    ]) {
      assert.equal(
        appStatic.some((spec) => spec.includes(forbidden)),
        false,
        `app.tsx must not statically import ${forbidden}`,
      );
    }
    assert.ok(appStatic.some((spec) => spec.includes("captain-tab-ref")));
    assert.ok(appStatic.some((spec) => spec.includes("captain-thread-actions")));
    assert.match(appSrc, /experimental_lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-panel"\)/);
    assert.match(appSrc, /experimental_lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-context-row"\)/);
    assert.match(appSrc, /app\.composer\.customize\(/);
    assert.match(appSrc, /app\.slots\.experimental_threadAction\(\{[\s\S]*?id:\s*"captain-role"/);
    assert.match(appSrc, /app\.slots\.experimental_threadAction\(\{[\s\S]*?id:\s*"captain-crew"/);
    assert.match(appSrc, /id:\s*"open-captain"/);
    assert.match(appSrc, /resolveCaptainPanelVisibility\(/);
    assert.equal(appSrc.includes("captain.featureId"), false);

    const threadActionsSrc = readSource("components/captain/captain-thread-actions.ts");
    const threadActionsStatic = staticImportSpecifiers(threadActionsSrc);
    assert.match(threadActionsSrc, /useSidebarThreads\(\{\s*experimental_enabled:\s*enabled\s*\}\)/);
    assert.match(threadActionsSrc, /enabled\s*\?\s*s\.features\s*:\s*EMPTY_FEATURES_SLICE/);
    for (const forbidden of [
      "captain-panel",
      "captain-requests-banner",
      "captain-worker-banner",
      "captain-settings-section",
      "captain-header-strip",
      "captain-handoff-dialog",
      "captain-context-row",
    ]) {
      assert.equal(
        threadActionsStatic.some((spec) => spec.includes(forbidden)),
        false,
        `captain-thread-actions.ts must not statically import ${forbidden}`,
      );
    }

    const treeActionsSrc = readSource("hooks/use-captain-tree-actions.ts");
    assert.match(treeActionsSrc, /const EMPTY_TITLE_MAP\b/);
    assert.match(treeActionsSrc, /if \(!enabled\) return EMPTY_TITLE_MAP;/);

    const menuSrc = readSource("components/inbox/thread-menu-items.tsx");
    assert.equal(menuSrc.includes("use-harbor-store"), false);
    assert.equal(menuSrc.includes("use-captain"), false);
    assert.equal(menuSrc.includes("harbor-captain-"), false);

    const tabsSrc = readSource("components/header/WorkspaceTabs.tsx");
    assert.match(tabsSrc, /CAPTAIN_TAB_REF/);
    assert.match(tabsSrc, /resolveCaptainPanelVisibility\(/);
    assert.match(tabsSrc, /data-harbor-header-captain=/);

    const settingsSrc = readSource("components/settings/agent-features-panel.tsx");
    assert.equal(
      staticImportSpecifiers(settingsSrc).some((spec) => spec.includes("captain-settings-section")),
      false,
    );
    assert.match(settingsSrc, /lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-settings-section"\)/);

    const featureHubSrc = readSource("components/feature-hub/feature-hub-threads.tsx");
    const fhStatic = staticImportSpecifiers(featureHubSrc);
    assert.equal(fhStatic.some((spec) => spec.includes("captain-header-strip")), false);
    assert.equal(fhStatic.some((spec) => spec.includes("captain-handoff-dialog")), false);
    assert.match(featureHubSrc, /lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-header-strip"\)/);
    assert.match(featureHubSrc, /\[feature\.id,\s*featureCaptain\?\.threadId\]/);

    const breadcrumbSrc = readSource("components/header/WorkspaceBreadcrumb.tsx");
    const badgeRenderCount = breadcrumbSrc.match(/\{crossProjectBadge\}/g)?.length ?? 0;
    assert.equal(
      badgeRenderCount,
      4,
      "Expected crossProjectBadge in Bots, default, single-workspace, and menu breadcrumb branches",
    );

    const threadCardSrc = readSource("components/inbox/thread-card.tsx");
    const dropAdoptIdx = threadCardSrc.indexOf("hasDataTransferType(event.dataTransfer.types, CAPTAIN_CREW_DRAG_TYPE)");
    const pinnedGuardIdx = threadCardSrc.indexOf("if (pinned) return;");
    assert.ok(dropAdoptIdx > 0 && pinnedGuardIdx > dropAdoptIdx, "Captain adopt drop must run before pinned early return");
    assert.match(threadCardSrc, /data-captain-drop-target=/);
    assert.match(threadCardSrc, /closest\("\[data-harbor-root-card\]"\)\s*!==\s*rootCardEl/);
    assert.match(threadCardSrc, /resolveCaptainCardDropZone\(/);
    assert.match(threadCardSrc, /window\.addEventListener\("dragend", clear, \{ once: true \}\)/);
    assert.match(threadCardSrc, /captain\.memberOfThread\(id\) === undefined/);
  });

  it("builds universal captain-role and captain-crew thread actions with single-layer, archive, and bulk guards", async () => {
    const noopRename = () => {};
    const makeThread = (
      overrides: Partial<CaptainThreadActionTarget> = {},
    ): CaptainThreadActionTarget => ({
      id: "thr_root_1",
      parentThreadId: null,
      archivedAt: null,
      environment: null,
      ...overrides,
    });

    const capA: CaptainActionMenuTarget = {
      threadId: "thr_cap_a",
      title: "Rollout Captain",
      scopeKind: "feature",
      featureId: "feat_alpha",
      state: "active",
    };
    const capB: CaptainActionMenuTarget = {
      threadId: "thr_cap_b",
      title: "Triage Captain",
      scopeKind: "standalone",
      featureId: null,
      state: "paused",
    };

    const calls: string[] = [];
    let openedTabCount = 0;
    let promoteResult = true;
    const makeData = (
      overrides: Partial<CaptainThreadActionData> = {},
      membersByCrew: Record<
        string,
        { captainThreadId: string; captainTitle: string; origin: "spawned" | "adopted" }
      > = {},
    ): CaptainThreadActionData => {
      const activeCaptains = overrides.activeCaptains ?? [capA, capB];
      return {
        enabled: true,
        activeCaptains,
        captainOfThread: (id) => activeCaptains.find((c) => c.threadId === id),
        memberOfThread: (id) => membersByCrew[id],
        onPromoteCaptain: async ({ threadId, scopeKind, featureId }) => {
          calls.push(`promote:${threadId}:${scopeKind}:${featureId ?? ""}`);
          return promoteResult;
        },
        onDemoteCaptain: (threadId) => {
          calls.push(`demote:${threadId}`);
        },
        onAdoptToCaptain: (captainThreadId, crewThreadIds) => {
          calls.push(`adopt:${captainThreadId}:${crewThreadIds.join(",")}`);
        },
        onReleaseFromCaptain: (captainThreadId, crewThreadId) => {
          calls.push(`release:${captainThreadId}:${crewThreadId}`);
        },
        features: [],
        members: [],
        adoptions: {},
        threadLinks: {},
        ...overrides,
      };
    };

    // Disabled state returns null across all three builders.
    const disabledData = makeData({ enabled: false });
    assert.equal(buildCaptainRoleThreadAction({ thread: makeThread(), data: disabledData }), null);
    assert.equal(buildCaptainCrewThreadAction({ thread: makeThread(), data: disabledData }), null);
    assert.equal(
      buildCaptainCrewBulkThreadAction({
        threads: [makeThread({ id: "thr_1" }), makeThread({ id: "thr_2" })],
        data: disabledData,
      }),
      null,
    );

    // Archived threads and child threads (for role) return null.
    const archived = makeThread({ id: "thr_arch", archivedAt: 1_700_000_000_000 });
    assert.equal(buildCaptainRoleThreadAction({ thread: archived, data: makeData() }), null);
    assert.equal(buildCaptainCrewThreadAction({ thread: archived, data: makeData() }), null);
    assert.equal(
      buildCaptainRoleThreadAction({
        thread: makeThread({ id: "thr_child_1", parentThreadId: "thr_root_1" }),
        data: makeData(),
      }),
      null,
    );

    // Free root outside any Feature -> direct Standalone Promote; opens panel only on success.
    const directPromote = buildCaptainRoleThreadAction({
      thread: makeThread({ id: "thr_free_1" }),
      data: makeData(),
      openCaptainTab: () => {
        openedTabCount += 1;
        return true;
      },
    });
    assert.ok(directPromote);
    assert.equal(directPromote.label, "Promote to Captain");
    assert.equal(directPromote.choices, undefined);
    promoteResult = false;
    await directPromote.run({ requestRename: noopRename });
    assert.equal(openedTabCount, 0);
    promoteResult = true;
    await directPromote.run({ requestRename: noopRename });
    assert.equal(openedTabCount, 1);

    // Swallows errors thrown by panel.openTab outside thread panel contexts.
    const safeOpenPromote = buildCaptainRoleThreadAction({
      thread: makeThread({ id: "thr_free_throw" }),
      data: makeData(),
      openCaptainTab: () => {
        throw new Error("no panel");
      },
    });
    assert.ok(safeOpenPromote);
    await safeOpenPromote.run({ requestRename: noopRename });

    // Free root inside a Feature with no active/paused Captain -> choices (feature / standalone).
    const featureNoCap = makeFeature({
      id: "feat_beta",
      slug: "beta",
      name: "Beta Feature",
      rootPath: "/repos/harbor-features/beta",
    });
    const featureChoices = buildCaptainRoleThreadAction({
      thread: makeThread({
        id: "thr_feat_free",
        environment: { id: "env_beta", path: "/repos/harbor-features/beta/acme-web" },
      }),
      data: makeData({ features: [featureNoCap] }),
      openCaptainTab: () => {
        openedTabCount += 1;
        return true;
      },
    });
    assert.ok(featureChoices);
    assert.equal(featureChoices.label, "Promote to Captain");
    assert.deepEqual(featureChoices.choices, {
      heading: "Promote to Captain",
      items: [
        { id: "feature", label: "Feature Captain", icon: "Layers" },
        { id: "standalone", label: "Standalone Captain", icon: "Compass" },
      ],
    });
    await featureChoices.run({ value: "feature", requestRename: noopRename });
    assert.equal(openedTabCount, 1);
    await featureChoices.run({ value: "standalone", requestRename: noopRename });
    assert.equal(openedTabCount, 2);

    // Feature that already owns an active or paused Captain -> direct Standalone Promote only.
    const featureWithActiveCap = makeFeature({
      id: "feat_alpha",
      slug: "alpha",
      name: "Alpha Feature",
      rootPath: "/repos/harbor-features/alpha",
    });
    const pausedFeatureCap: CaptainActionMenuTarget = {
      threadId: "thr_cap_paused",
      title: "Paused Feature Captain",
      scopeKind: "feature",
      featureId: "feat_beta",
      state: "paused",
    };
    const fallbackActive = buildCaptainRoleThreadAction({
      thread: makeThread({ id: "thr_linked_alpha" }),
      data: makeData({
        features: [featureWithActiveCap],
        threadLinks: { thr_linked_alpha: "feat_alpha" },
      }),
    });
    assert.ok(fallbackActive);
    assert.equal(fallbackActive.choices, undefined);

    const fallbackPaused = buildCaptainRoleThreadAction({
      thread: makeThread({
        id: "thr_paused_beta",
        environment: { id: "env_beta", path: "/repos/harbor-features/beta/acme-web" },
      }),
      data: makeData({
        features: [featureNoCap],
        activeCaptains: [pausedFeatureCap],
      }),
    });
    assert.ok(fallbackPaused);
    assert.equal(fallbackPaused.choices, undefined);

    // Existing Captain returns destructive Demote Captain and hides crew handoff.
    const demote = buildCaptainRoleThreadAction({
      thread: makeThread({ id: "thr_cap_a" }),
      data: makeData(),
    });
    assert.ok(demote);
    assert.equal(demote.label, "Demote Captain");
    assert.equal(demote.variant, "destructive");
    await demote.run({ requestRename: noopRename });
    assert.equal(buildCaptainCrewThreadAction({ thread: makeThread({ id: "thr_cap_a" }), data: makeData() }), null);

    // Assigned crew member: role is null, crew offers Release only (Unlink), no cross-Captain handoff.
    const crewData = makeData(
      {},
      { thr_crew_1: { captainThreadId: "thr_cap_a", captainTitle: "Rollout Captain", origin: "adopted" } },
    );
    assert.equal(buildCaptainRoleThreadAction({ thread: makeThread({ id: "thr_crew_1" }), data: crewData }), null);
    const release = buildCaptainCrewThreadAction({ thread: makeThread({ id: "thr_crew_1" }), data: crewData });
    assert.ok(release);
    assert.equal(release.label, "Release from Rollout Captain");
    assert.equal(release.icon, "Unlink");
    assert.equal(release.choices, undefined);
    await release.run({ requestRename: noopRename });

    // Single target vs multi-target crew handoff.
    const singleTarget = buildCaptainCrewThreadAction({
      thread: makeThread({ id: "thr_child_free", parentThreadId: "thr_other_root" }),
      data: makeData({ activeCaptains: [capB] }),
    });
    assert.ok(singleTarget);
    assert.equal(singleTarget.label, "Hand off to Triage Captain");
    assert.equal(singleTarget.choices, undefined);
    await singleTarget.run({ requestRename: noopRename });

    const multiTarget = buildCaptainCrewThreadAction({
      thread: makeThread({ id: "thr_free_multi" }),
      data: makeData(),
    });
    assert.ok(multiTarget);
    assert.equal(multiTarget.label, "Hand off to Captain");
    assert.deepEqual(multiTarget.choices?.items.map((item) => item.id), ["thr_cap_a", "thr_cap_b"]);
    await multiTarget.run({ value: "thr_cap_a", requestRename: noopRename });

    // Bulk handoff filters archived, already-assigned crew, and selected Captains.
    const bulkSingleTarget = buildCaptainCrewBulkThreadAction({
      threads: [
        makeThread({ id: "thr_cap_a" }),
        makeThread({ id: "thr_arch", archivedAt: 1_700_000_000_000 }),
        makeThread({ id: "thr_crew_1" }),
        makeThread({ id: "thr_ok_1" }),
        makeThread({ id: "thr_ok_2" }),
      ],
      data: crewData,
    });
    assert.ok(bulkSingleTarget);
    assert.equal(bulkSingleTarget.label, "Hand off 2 threads to Triage Captain");
    assert.equal(bulkSingleTarget.choices, undefined);
    await bulkSingleTarget.run({ requestRename: noopRename });

    const bulkMultiTarget = buildCaptainCrewBulkThreadAction({
      threads: [makeThread({ id: "thr_ok_1" }), makeThread({ id: "thr_ok_1" })],
      data: makeData(),
    });
    assert.ok(bulkMultiTarget);
    assert.equal(bulkMultiTarget.label, "Hand off 1 thread to Captain");
    assert.equal(bulkMultiTarget.choices?.items.length, 2);
    await bulkMultiTarget.run({ value: "thr_cap_b", requestRename: noopRename });

    assert.equal(
      buildCaptainCrewBulkThreadAction({
        threads: [makeThread({ id: "thr_crew_1" }), makeThread({ id: "thr_arch", archivedAt: 1 })],
        data: crewData,
      }),
      null,
    );
    assert.equal(
      buildCaptainCrewBulkThreadAction({
        threads: [makeThread({ id: "thr_cap_a" }), makeThread({ id: "thr_cap_b" }), makeThread({ id: "thr_ok_1" })],
        data: makeData(),
      }),
      null,
    );

    assert.deepEqual(calls, [
      "promote:thr_free_1:standalone:",
      "promote:thr_free_1:standalone:",
      "promote:thr_free_throw:standalone:",
      "promote:thr_feat_free:feature:feat_beta",
      "promote:thr_feat_free:standalone:",
      "demote:thr_cap_a",
      "release:thr_cap_a:thr_crew_1",
      "adopt:thr_cap_b:thr_child_free",
      "adopt:thr_cap_a:thr_free_multi",
      "adopt:thr_cap_b:thr_ok_1,thr_ok_2",
      "adopt:thr_cap_b:thr_ok_1",
    ]);
  });

  it("retries panel.openTab on false until accepted, bounds exhausted retries, and swallows sync/async errors", async () => {
    const createScheduler = () => {
      const delays: number[] = [];
      const queue: Array<() => void> = [];
      return {
        delays,
        schedule(callback: () => void, delayMs: number) {
          delays.push(delayMs);
          queue.push(callback);
        },
        drain() {
          let steps = 0;
          while (queue.length > 0) {
            steps += 1;
            assert.ok(steps <= 50, "retry scheduler must terminate");
            queue.shift()?.();
          }
        },
      };
    };

    // Case 1: first two attempts return false, third returns true -> stops immediately.
    const winSched = createScheduler();
    let winAttempts = 0;
    openTabWithRetry(
      () => {
        winAttempts += 1;
        return winAttempts >= 3;
      },
      { schedule: winSched.schedule },
    );
    winSched.drain();
    assert.equal(winAttempts, 3);
    assert.deepEqual(winSched.delays, [CAPTAIN_TAB_OPEN_RETRY_MS, CAPTAIN_TAB_OPEN_RETRY_MS]);

    // Case 2: always returns false -> stops after 1 initial + CAPTAIN_TAB_OPEN_MAX_RETRIES retries.
    const loseSched = createScheduler();
    let loseAttempts = 0;
    openTabWithRetry(
      () => {
        loseAttempts += 1;
        return false;
      },
      { schedule: loseSched.schedule },
    );
    loseSched.drain();
    assert.equal(loseAttempts, 1 + CAPTAIN_TAB_OPEN_MAX_RETRIES);
    assert.equal(loseSched.delays.length, CAPTAIN_TAB_OPEN_MAX_RETRIES);

    // Case 3: async rejection and sync throw are swallowed without scheduling retries.
    const errSched = createScheduler();
    let asyncAttempts = 0;
    openTabWithRetry(
      async () => {
        asyncAttempts += 1;
        throw new Error("panel gone async");
      },
      { schedule: errSched.schedule },
    );
    await new Promise((resolve) => setImmediate(resolve));
    errSched.drain();
    assert.equal(asyncAttempts, 1);
    assert.equal(errSched.delays.length, 0);

    // Case 4: buildCaptainRoleThreadAction passes through retry logic after successful promote.
    const roleSched = createScheduler();
    let roleOpenAttempts = 0;
    const action = buildCaptainRoleThreadAction({
      thread: { id: "thr_retry_promote", parentThreadId: null, archivedAt: null, environment: null },
      data: {
        enabled: true,
        activeCaptains: [],
        captainOfThread: () => undefined,
        memberOfThread: () => undefined,
        onPromoteCaptain: async () => true,
        onDemoteCaptain: () => {},
        onAdoptToCaptain: () => {},
        onReleaseFromCaptain: () => {},
        features: [],
        members: [],
        adoptions: {},
        threadLinks: {},
      },
      openCaptainTab: () => {
        roleOpenAttempts += 1;
        return roleOpenAttempts >= 3;
      },
      openTabRetryOptions: { schedule: roleSched.schedule },
    });
    assert.ok(action);
    await action.run({ requestRename: () => {} });
    assert.equal(roleOpenAttempts, 1);
    roleSched.drain();
    assert.equal(roleOpenAttempts, 3);
    assert.deepEqual(roleSched.delays, [CAPTAIN_TAB_OPEN_RETRY_MS, CAPTAIN_TAB_OPEN_RETRY_MS]);
  });
});
