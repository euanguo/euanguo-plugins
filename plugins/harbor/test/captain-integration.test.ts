import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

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
    assert.match(appSrc, /experimental_lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-panel"\)/);
    assert.match(appSrc, /experimental_lazy\(\(\)\s*=>\s*import\("@\/components\/captain\/captain-context-row"\)/);
    assert.match(appSrc, /app\.composer\.customize\(/);
    assert.match(appSrc, /id:\s*"open-captain"/);
    assert.match(appSrc, /resolveCaptainPanelVisibility\(/);
    assert.equal(appSrc.includes("captain.featureId"), false);

    const menuSrc = readSource("components/inbox/thread-menu-items.tsx");
    assert.equal(menuSrc.includes("use-harbor-store"), false);
    assert.equal(menuSrc.includes("use-captain"), false);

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
});
