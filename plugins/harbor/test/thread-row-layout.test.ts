import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { layoutHostVisibility } from "../lib/domain/host-identity.ts";
import {
  layoutRowStatusLabel,
  layoutStatusDisplay,
} from "../lib/domain/status-slot.ts";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  findSidebarRowItemPlacement,
  findSidebarRowToken,
  insertSidebarRowSpacer,
  isDefaultSidebarRowLayout,
  isSidebarRowCompact,
  moveSidebarRowToken,
  normalizeStoredSidebarRowLayout,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  SIDEBAR_ROW_ITEMS,
  sidebarRowFormLabel,
  storedSidebarRowLayout,
  toggleSidebarRowItemVisibility,
} from "../lib/domain/thread-row-layout.ts";

describe("lane-based sidebar thread row layout engine", () => {
  it("resolves defaults, serializes sparsely as {}, and remains forward compatible", () => {
    const resolved = resolveSidebarRowLayout({});
    assert.deepEqual(resolved, DEFAULT_SIDEBAR_ROW_LAYOUT);
    assert.equal(isDefaultSidebarRowLayout(resolved), true);
    assert.deepEqual(storedSidebarRowLayout(resolved), {});
    assert.equal(isSidebarRowCompact(resolved), false);
    assert.equal(layoutStatusDisplay(resolved), "dot");
    assert.equal(layoutRowStatusLabel(resolved), "smart");
    assert.deepEqual(layoutHostVisibility(resolved), {
      mode: "remote-only",
      compact: true,
    });
    assert.equal(sidebarRowFormLabel("host", "remote-icon"), "Remote · icon only");
    assert.equal(sidebarRowFormLabel("host", "remote"), "Remote · icon & name");
    assert.equal(sidebarRowFormLabel("host", "icon"), "All machines · icon only");
    assert.equal(sidebarRowFormLabel("host", "always"), "All machines · icon & name");

    // Forward compatibility: unknown tokens are skipped, and newly introduced items
    // omitted from an older saved layout append cleanly onto their default lanes.
    const partial = resolveSidebarRowLayout({
      top: ["status:icon", "title:wrap", "unknown-future-token", "spacer"],
      middle: ["branch:compact"],
      bottom: [],
      hidden: ["provider"],
      keep: [],
    });
    assert.equal(partial.top.some((t) => t.id === "title" && t.form === "wrap"), true);
    assert.equal(partial.top.some((t) => t.id === "status" && t.form === "icon"), true);
    assert.equal(partial.middle.some((t) => t.id === "branch" && t.form === "compact"), true);
    assert.equal(partial.hidden.some((t) => t.id === "provider"), true);

    // Every canonical item appears exactly once in resolved non-spacer tokens.
    const allIds = new Set<string>();
    for (const line of ["top", "middle", "bottom", "hidden"] as const) {
      for (const token of partial[line]) {
        if (token.id === "spacer") continue;
        assert.equal(allIds.has(token.id), false);
        allIds.add(token.id);
      }
    }
    const expectedNonSpacers = SIDEBAR_ROW_ITEMS.filter((i) => i.id !== "spacer");
    assert.equal(allIds.size, expectedNonSpacers.length);
  });

  it("never hides required title and rejects malformed stored payloads", () => {
    const attemptedHideTitle = moveSidebarRowToken(
      DEFAULT_SIDEBAR_ROW_LAYOUT,
      "title",
      "hidden",
      0,
    );
    assert.equal(attemptedHideTitle, DEFAULT_SIDEBAR_ROW_LAYOUT);

    const repaired = resolveSidebarRowLayout({
      top: ["status"],
      middle: [],
      bottom: [],
      hidden: ["title"],
    });
    assert.equal(
      findSidebarRowItemPlacement(repaired, "title").line,
      "middle",
    );

    assert.equal(normalizeStoredSidebarRowLayout("bad"), null);
    assert.equal(normalizeStoredSidebarRowLayout(["top"]), null);
    assert.equal(normalizeStoredSidebarRowLayout({ top: [123] }), null);
    assert.equal(normalizeStoredSidebarRowLayout({ keep: ["top"] }), null);
    assert.deepEqual(normalizeStoredSidebarRowLayout({}), {});
  });

  it("supports repeatable flexible spacers that disappear when dropped into hidden", () => {
    const initialSpacers = DEFAULT_SIDEBAR_ROW_LAYOUT.top.filter(
      (t) => t.id === "spacer",
    ).length;
    assert.equal(initialSpacers, 1);

    const added = insertSidebarRowSpacer(DEFAULT_SIDEBAR_ROW_LAYOUT, "middle", 0);
    assert.equal(added.layout.middle.length, 1);
    assert.equal(added.layout.middle[0]?.id, "spacer");
    assert.ok(findSidebarRowToken(added.layout, added.key) !== null);

    // Moving a spacer into hidden deletes that spacer cleanly instead of parking it in hidden.
    const removed = moveSidebarRowToken(added.layout, added.key, "hidden", 0);
    assert.equal(removed.middle.length, 0);
    assert.equal(removed.hidden.some((t) => t.id === "spacer"), false);
  });

  it("reorders across lanes, updates polymorphic forms, and toggles row height mode", () => {
    let layout = DEFAULT_SIDEBAR_ROW_LAYOUT;

    // Move branch onto middle line, switch host to icon form, and time to time-only.
    layout = moveSidebarRowToken(layout, "branch", "middle", 0);
    assert.equal(findSidebarRowItemPlacement(layout, "branch").line, "middle");

    layout = setSidebarRowTokenForm(layout, "host", "icon");
    assert.deepEqual(layoutHostVisibility(layout), {
      mode: "always",
      compact: true,
    });

    layout = setSidebarRowTokenForm(layout, "time", "time-only");
    assert.equal(layoutRowStatusLabel(layout), "off");

    // Switching middle + bottom empty & keepLines empty yields compact 1-line mode.
    let singleLine = layout;
    for (const token of [...singleLine.middle, ...singleLine.bottom]) {
      singleLine = moveSidebarRowToken(
        singleLine,
        token.key,
        "hidden",
        Number.POSITIVE_INFINITY,
      );
    }
    assert.equal(isSidebarRowCompact(singleLine), true);

    // Same height reserves empty middle/bottom lines, breaking single-line compact mode.
    const fixedHeight = setSidebarRowLineKept(
      setSidebarRowLineKept(singleLine, "middle", true),
      "bottom",
      true,
    );
    assert.deepEqual(fixedHeight.keepLines, ["bottom", "middle"]);
    assert.equal(isSidebarRowCompact(fixedHeight), false);

    // Quick Composer visibility helper toggles non-title items cleanly without duplicates.
    const toggled = toggleSidebarRowItemVisibility(
      fixedHeight,
      "diff",
      true,
      "top",
    );
    assert.equal(findSidebarRowItemPlacement(toggled, "diff").visible, true);
    assert.equal(findSidebarRowItemPlacement(toggled, "diff").line, "top");
  });

  it("keeps row lines non-blocking and base stretched row triggers above passive siblings", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const read = (rel: string) => readFileSync(path.resolve(dir, rel), "utf8");

    const rowLines = read("../components/inbox/thread-row-lines.tsx");
    assert.match(
      rowLines,
      /className="pointer-events-none relative flex min-w-0 flex-col"/u,
      "ThreadRowLines outer wrapper must never intercept pointer events over ThreadRowLink",
    );

    const rowLink = read("../components/inbox/thread-row-link.tsx");
    assert.match(
      rowLink,
      /"absolute inset-0 z-\[1\] cursor-pointer"/u,
      "ThreadRowLink base stretched anchor must sit at z-[1] above passive siblings",
    );

    const childRow = read("../components/inbox/thread-child-row.tsx");
    assert.match(
      childRow,
      /className="pointer-events-none relative z-10 flex shrink-0 items-center gap-1\.5 leading-none"/u,
      "ChildThreadRow trailing rail must pass row clicks through to ThreadRowLink",
    );

    for (const rel of [
      "../components/inbox/thread-card.tsx",
      "../components/inbox/project-node.tsx",
      "../components/inbox/feature-node.tsx",
      "../components/inbox/workspace-row.tsx",
      "../components/inbox/feature-parked-shelf.tsx",
      "../components/header/workspace-tab-item.tsx",
    ]) {
      assert.match(
        read(rel),
        /absolute inset-0 z-\[1\]/u,
        `${rel} stretched row trigger must stay on z-[1]`,
      );
    }
  });
});
