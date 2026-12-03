import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  coalesceDecision,
  REALTIME_COALESCE_MS,
} from "../lib/ui/realtime-coalesce.ts";
import { formatEvolveSubPath, parseEvolveSubPath } from "../lib/ui/subpath.ts";

function collectTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsxFiles(full));
    } else if (entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("evolve UI routing & realtime coalescing", () => {
  it("parses and formats project & section subPaths safely", () => {
    assert.deepEqual(parseEvolveSubPath(""), {
      projectKey: null,
      section: "overview",
    });
    assert.deepEqual(parseEvolveSubPath("acme-app-1234567890ab/codegraph"), {
      projectKey: "acme-app-1234567890ab",
      section: "codegraph",
    });
    assert.deepEqual(parseEvolveSubPath("wiki"), {
      projectKey: null,
      section: "wiki",
    });
    assert.equal(
      formatEvolveSubPath("acme-app-1234567890ab", "rules"),
      "acme-app-1234567890ab/rules",
    );
  });

  it("coalesces burst realtime signals with leading + trailing read policy", () => {
    const first = coalesceDecision({
      now: 1000,
      lastRunAt: 0,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: false,
    });
    assert.deepEqual(first, { kind: "run-now" });

    const burst = coalesceDecision({
      now: 1050,
      lastRunAt: 1000,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: false,
    });
    assert.deepEqual(burst, { kind: "schedule", delayMs: REALTIME_COALESCE_MS - 50 });

    const extra = coalesceDecision({
      now: 1080,
      lastRunAt: 1000,
      windowMs: REALTIME_COALESCE_MS,
      trailingScheduled: true,
    });
    assert.deepEqual(extra, { kind: "swallow" });
  });

  it("enforces ScrollArea viewport scrolling, valid icon names, and workbench key resets", () => {
    const componentsRoot = path.resolve(import.meta.dirname, "..", "components");
    const tsxFiles = collectTsxFiles(componentsRoot);
    assert.equal(tsxFiles.length > 0, true);

    for (const file of tsxFiles) {
      const src = readFileSync(file, "utf8");
      assert.doesNotMatch(
        src,
        /<ScrollArea[^>]*\bclassName=(?:"[^"]*\bmax-h-|\{`[^`]*maxListHeightClass)/u,
        `${path.basename(file)} should pass max-h-* to ScrollArea viewportProps instead of Root className`,
      );
      assert.doesNotMatch(
        src,
        /name=["']RefreshCw["']/u,
        `${path.basename(file)} must use BB built-in icon names instead of RefreshCw`,
      );
    }

    const workbenchSrc = readFileSync(
      path.join(componentsRoot, "workbench", "evolve-workbench-page.tsx"),
      "utf8",
    );
    for (const viewName of [
      "OverviewView",
      "MemoryView",
      "WikiView",
      "RulesSkillsView",
      "SessionsView",
      "CodegraphView",
    ]) {
      assert.match(
        workbenchSrc,
        new RegExp(`<${viewName}\\s+key=\\{detailState\\.data\\.project\\.projectKey\\}`, "u"),
      );
    }
  });
});
