import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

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
  resolveCaptainDragIds,
  resolveCaptainDropZone,
  setActiveCaptainDragSource,
} from "../components/inbox/captain-row-helpers.ts";
import { MAX_CAPTAIN_ADOPT_BATCH } from "../lib/domain/captain.ts";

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

/**
 * Mirrors `isCaptainPanelVisible` from `components/captain/captain-tab-ref.ts`
 * (which imports React/SDK hooks via `@/hooks/use-harbor-store`).
 */
async function loadCaptainPanelVisiblePredicate() {
  const src = readSource("components/captain/captain-tab-ref.ts");
  assert.match(src, /export function isCaptainPanelVisible\(/);
  assert.match(src, /CAPTAIN_TAB_ID\s*=\s*"captain"/);
  assert.match(src, /availability:\s*"fixed"\s+as\s+const/);
  // Compile/evaluate the pure exported function body directly in isolation.
  const fnMatch = src.match(/export function isCaptainPanelVisible\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "Expected isCaptainPanelVisible definition in captain-tab-ref.ts");
  const stripped = fnMatch[0]
    .replace(/^export\s+function\s+isCaptainPanelVisible\([^)]*\):\s*boolean/, "return function isCaptainPanelVisible(input)");
  return new Function(stripped)() as (input: {
    enabled: boolean;
    captains: readonly { threadId: string; scopeKind: "standalone" | "feature"; state: "active" | "paused" | "demoted" }[];
    threadId: string | null;
    hasFeatureHub: boolean;
  }) => boolean;
}

describe("Harbor Captain Wave 2-B integration helpers and wiring contracts", () => {
  it("gates Captain tab visibility for disabled, standalone, and feature fallback cases", async () => {
    const isCaptainPanelVisible = await loadCaptainPanelVisiblePredicate();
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

  it("splits Captain rows 25/50/25 for reorder vs adopt and rejects unrelated MIME types", () => {
    const rect = { top: 100, height: 40 };
    assert.equal(resolveCaptainDropZone(rect, 100, true), "before");
    assert.equal(resolveCaptainDropZone(rect, 109.9, true), "before");
    assert.equal(resolveCaptainDropZone(rect, 110, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 120, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 130, true), "adopt");
    assert.equal(resolveCaptainDropZone(rect, 130.1, true), "after");
    assert.equal(resolveCaptainDropZone(rect, 140, true), "after");

    // Non-Captain rows keep standard 50/50 reorder split.
    assert.equal(resolveCaptainDropZone(rect, 119.9, false), "before");
    assert.equal(resolveCaptainDropZone(rect, 120, false), "after");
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

  it("encodes, validates, deduplicates, and caps Captain crew drag payloads", () => {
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

    const selected = new Set(["thr_cap0001", "thr_sample0001", "thr_sample0002"]);
    assert.deepEqual(
      resolveCaptainDragIds({
        threadId: "thr_sample0001",
        selectionMode: true,
        selectedRootIds: selected,
        isCaptainThread: (id) => id === "thr_cap0001",
      }),
      ["thr_sample0001", "thr_sample0002"],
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

  it("enforces lazy-loading and store-isolation boundaries across host surfaces", () => {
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

    const breadcrumbSrc = readSource("components/header/WorkspaceBreadcrumb.tsx");
    const badgeRenderCount = breadcrumbSrc.match(/\{crossProjectBadge\}/g)?.length ?? 0;
    assert.equal(badgeRenderCount, 3, "Expected crossProjectBadge in default, single-workspace, and menu breadcrumb branches");

    const threadCardSrc = readSource("components/inbox/thread-card.tsx");
    const dropAdoptIdx = threadCardSrc.indexOf("hasDataTransferType(event.dataTransfer.types, CAPTAIN_CREW_DRAG_TYPE)");
    const pinnedGuardIdx = threadCardSrc.indexOf("if (pinned) return;");
    assert.ok(dropAdoptIdx > 0 && pinnedGuardIdx > dropAdoptIdx, "Captain adopt drop must run before pinned early return");
    assert.match(threadCardSrc, /data-captain-drop-target=/);
  });
});
