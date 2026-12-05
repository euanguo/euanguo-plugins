import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  cleanDuplicateMemoryPrefix,
  dedentCodeSnippet,
  formatCompactTargetId,
} from "../lib/ui/format.ts";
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
    assert.deepEqual(parseEvolveSubPath("health"), {
      projectKey: null,
      section: "health",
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
      assert.doesNotMatch(
        src,
        /<DropdownMenuItem\b[^>]*\bonClick=/u,
        `${path.basename(file)} must use onSelect on DropdownMenuItem (onClick is ignored in @bb-ui compact mobile bottom-sheet menus)`,
      );
      assert.doesNotMatch(
        src,
        /<TabsList\b[^>]*\bclassName="[^"]*\bh-(?:7|8|9)\b/u,
        `${path.basename(file)} must use h-auto on TabsList so BB mobile coarse-pointer font scaling never pushes TabsTrigger off-center`,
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
      "HealthView",
      "SessionsView",
      "CodegraphView",
    ]) {
      assert.match(
        workbenchSrc,
        new RegExp(`<${viewName}\\s+key=\\{detailState\\.data\\.project\\.projectKey\\}`, "u"),
      );
    }

    const tonesCss = readFileSync(
      path.join(componentsRoot, "ui", "semantic-tones.css"),
      "utf8",
    );
    assert.match(
      tonesCss,
      /\[data-sidebar="content"\]:has\(\[data-evolve-sidebar\]\)/u,
      "Evolve sidebar must take ownership of host sidebar padding and scrollport",
    );
    assert.match(
      tonesCss,
      /\[data-bb-plugin="evolve"\] \[data-radix-scroll-area-viewport\]/u,
      "Evolve ScrollArea viewports must suppress native thin scrollbars and override display:table",
    );
    const sidebarSrc = readFileSync(
      path.join(componentsRoot, "sidebar", "evolve-sidebar.tsx"),
      "utf8",
    );
    assert.match(sidebarSrc, /data-evolve-sidebar=""/u);
    assert.match(sidebarSrc, /pl-2 pr-3/u);

    // Every surface that clamps long memory/candidate text must provide ExpandableText
    for (const relPath of [
      "thread-tab/evolve-thread-tab.tsx",
      "workbench/overview-view.tsx",
      "workbench/memory-view.tsx",
      "workbench/rules-skills-view.tsx",
      "workbench/health-view.tsx",
      "workbench/sessions-view.tsx",
    ]) {
      const content = readFileSync(path.join(componentsRoot, relPath), "utf8");
      assert.match(
        content,
        /<ExpandableText\b/u,
        `${relPath} must use ExpandableText so clamped entries can be expanded in place`,
      );
    }
  });

  it("deduplicates auto-truncated memory prefixes and compacts long technical IDs", () => {
    assert.equal(
      cleanDuplicateMemoryPrefix(
        "Use shared UI tokens across plugins: Use shared UI tokens across plugins for theme parity.",
      ),
      "Use shared UI tokens across plugins for theme parity.",
    );
    assert.equal(
      cleanDuplicateMemoryPrefix(
        "短标题: 这是一条标题与正文语义不同的架构决策。",
      ),
      "短标题: 这是一条标题与正文语义不同的架构决策。",
    );
    assert.equal(
      formatCompactTargetId(
        "candidate:0123456789abcdef0123456789abcdef0123456789abcdef",
        26,
      ),
      "candidate:01234567…cdef",
    );
    assert.equal(formatCompactTargetId("entries/auth-flow", 26), "entries/auth-flow");
    assert.equal(
      dedentCodeSnippet("    function demo() {\n      return 1;\n    }"),
      "function demo() {\n  return 1;\n}",
    );
  });
});
