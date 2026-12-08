import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildEvolveDynamicInstructions } from "../bridge/runtime-context.ts";
import type { SyncProjectSnapshot } from "../bridge/sync-index-cache.ts";
import { loadUpstreamCore } from "../bridge/upstream-loader.ts";
import {
  indexSandboxCodegraph,
  overviewSandboxCodegraph,
  probeHostCodegraph,
} from "../host/codegraph-sandbox.ts";
import {
  mapMemoryRecordToDto,
  paginatedMemoryList,
  selectTopInjectionMemories,
  summarizeEpisodicTiers,
} from "../lib/domain/memory-helpers.ts";

const pluginRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

describe("PR #6 / v0.12.0 tiered memory, fuzzy consolidation & CodeGraph overview", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "bb-evolve-pr6-test-"));

  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("loads memoryConsolidate adapter cleanly alongside upstream capabilities", async () => {
    const bundle = await loadUpstreamCore({
      pluginRoot,
      storageRoot: path.join(tempRoot, "storage-caps"),
    });
    assert.equal(bundle.capabilities.memory, true);
    assert.equal(bundle.capabilities.memoryConsolidate, true);
    assert.ok(bundle.memoryConsolidate);
    assert.equal(typeof bundle.memoryConsolidate.consolidateMemories, "function");
    assert.equal(typeof bundle.memoryConsolidate.classifyMemoryDynamic, "function");
    assert.equal(typeof bundle.memoryConsolidate.maybeAutoConsolidate, "function");
    assert.equal(typeof bundle.knowledgeTelemetry?.recordLineageEdge, "function");
  });

  it("paginates >100 MemoryStore records without hitting the 100-limit cap", async () => {
    const bundle = await loadUpstreamCore({
      pluginRoot,
      storageRoot: path.join(tempRoot, "storage-page"),
    });
    const evolveRoot = path.join(tempRoot, "proj-paginate");
    mkdirSync(path.join(evolveRoot, ".evolve"), { recursive: true });
    const mem = new bundle.memory.MemoryStore(
      bundle.memory.defaultMemoryDbPath(evolveRoot),
    );
    try {
      for (let i = 0; i < 105; i += 1) {
        await mem.put({
          content: `Constraint #${i}: keep pagination safe across worker ${i % 7}`,
          type: "constraint",
          scene: "test",
          session: "s1",
          priority: 6,
          topic: i % 2 === 0 ? "pagination" : "workers",
        });
      }
      const all = paginatedMemoryList(mem, { status: "active", tier: "all" });
      assert.equal(all.length, 105);
      const summary = summarizeEpisodicTiers(all);
      assert.equal(summary.total, 105);
      assert.equal(summary.hot, 105);
    } finally {
      mem.close();
    }
  });

  it("consolidates atomic memories into Fuzzy clusters, hides deep tier from injection, and promotes on feedback + read", async () => {
    const bundle = await loadUpstreamCore({
      pluginRoot,
      storageRoot: path.join(tempRoot, "storage-consolidation"),
    });
    assert.ok(bundle.memoryConsolidate);
    const evolveRoot = path.join(tempRoot, "proj-consolidation");
    mkdirSync(path.join(evolveRoot, ".evolve"), { recursive: true });
    const mem = new bundle.memory.MemoryStore(
      bundle.memory.defaultMemoryDbPath(evolveRoot),
    );
    try {
      const m1 = await mem.put({
        content: "Auth middleware must reject expired JWT refresh tokens before session hydration in src/auth/jwt.ts",
        type: "decision",
        scene: "auth-review",
        session: "s-auth",
        priority: 5,
      });
      const m2 = await mem.put({
        content: "Auth middleware caches JWKS keys for 300s and rotates JWT signing certs in src/auth/jwt.ts",
        type: "decision",
        scene: "auth-review",
        session: "s-auth",
        priority: 5,
      });
      const m3 = await mem.put({
        content: "Auth middleware enforces RBAC scope checks after JWT verification in src/auth/jwt.ts",
        type: "fact",
        scene: "auth-review",
        session: "s-auth",
        priority: 4,
      });
      const c1 = bundle.memoryConsolidate.classifyMemoryDynamic({
        content: m1.content,
        scene: m1.scene,
        type: m1.type,
      });
      assert.ok(c1.topic.length > 0);

      // Run forceFold extractive consolidation so new memories fold into a Fuzzy parent
      const report = await bundle.memoryConsolidate.consolidateMemories(mem, {
        mode: "extractive",
        forceFold: true,
        minClusterSize: 3,
        telemetryRoot: evolveRoot,
        scope: "project",
      });
      assert.equal(report.summary.fuzzy_created, 1);
      assert.equal(report.summary.members_folded, 3);

      const topics = mem.listTopics();
      assert.equal(topics.length, 1);
      assert.equal(topics[0]?.fuzzy, 1);
      assert.equal(topics[0]?.deep, 3);

      const deepHidden = await mem.put({
        content: "Standalone deep detail DO_NOT_INJECT_DIRECTLY",
        type: "fact",
        scene: "auth-review",
        session: "s-auth",
        priority: 3,
        tier: "deep",
      });
      const allActive = paginatedMemoryList(mem, { status: "active", tier: "all" });
      const topDtos = selectTopInjectionMemories(
        allActive.map((r) => mapMemoryRecordToDto(r)),
        15,
      );
      assert.equal(topDtos.length, 1);
      assert.equal(topDtos[0]?.recordKind, "fuzzy");
      assert.equal(deepHidden.tier, "deep");

      const snap: SyncProjectSnapshot = {
        projectKey: "sample-consolidation-proj",
        displayName: "sample-portal",
        customDisplayName: null,
        bbProjectId: null,
        topology: "single-repo",
        normalizedRemote: null,
        commonDir: null,
        evolveRoot,
        overlays: [],
        topConstraints: topDtos,
        wikiConstraints: [],
        openSessions: [],
        pendingCandidatesCount: 0,
        memoryCount: allActive.length,
        topicsCount: topics.length,
        episodicByTier: summarizeEpisodicTiers(allActive),
        wikiCount: 0,
        worktrees: [],
        members: [],
        updatedAt: Date.now(),
      };
      const built = buildEvolveDynamicInstructions({
        snapshot: snap,
        projectName: "sample-portal",
        environmentPath: "/repos/sample-portal",
        branchName: "main",
        budgetChars: 10_000,
        maxMemories: 12,
      });
      assert.match(built.instructions, /\[FUZZY · 3 folded/);
      assert.match(built.instructions, /withinFuzzyId:/);
      assert.doesNotMatch(built.instructions, /DO_NOT_INJECT_DIRECTLY/);

      // Positive feedback promotes deep -> hot and writes lineage edge
      let promotedEv: unknown = null;
      const promoted = mem.recordFeedback(m1.id, "adopted");
      if (promoted && bundle.knowledgeTelemetry?.recordLineageEdge) {
        promotedEv = promoted;
        for (const parentId of promoted.parentFuzzyIds) {
          bundle.knowledgeTelemetry.recordLineageEdge(evolveRoot, {
            fromId: parentId,
            fromKind: "memory",
            toId: promoted.id,
            toKind: "memory",
            relation: "promotes_tier",
            scope: "project",
            rationale: "Promoted on feedback:adopted",
          });
        }
      }
      assert.ok(promotedEv);
      const afterFeedback = mem.getExact(m1.id);
      assert.equal(afterFeedback?.tier, "warm");
      for (let r = 0; r < 3; r += 1) {
        mem.get(m1.id, { trackUsage: true });
      }
      assert.equal(mem.getExact(m1.id)?.tier, "hot");
      const lineage = bundle.knowledgeTelemetry?.getKnowledgeLineage(
        evolveRoot,
        m1.id,
      );
      assert.ok((lineage?.tier_promotions.length ?? 0) >= 1);

      // Search filtering with expandFuzzy attaches folded children under fuzzy cluster
      const fuzzyHits = await mem.search("JWKS verification", {
        tier: "top",
        expandFuzzy: true,
        limit: 10,
      });
      assert.ok(fuzzyHits.results.length >= 1);
      // Verify withinFuzzyId returns deep folded members directly
      const fuzzyNode = topDtos[0];
      assert.ok(fuzzyNode);
      const drilled = paginatedMemoryList(mem, {
        withinFuzzyId: fuzzyNode.id,
        status: "active",
      });
      assert.ok(drilled.some((r) => r.id === m2.id));
      assert.ok(drilled.some((r) => r.id === m3.id));

      // Verify lintKnowledge emits accurate 4-tier episodic breakdown
      if (bundle.knowledgeLint) {
        const wiki = new bundle.wiki.Wiki(evolveRoot);
        const lint = bundle.knowledgeLint.lintKnowledge({
          root: evolveRoot,
          scope: "project",
          layers: [{ scope: "project", wiki, memory: mem }],
        });
        assert.equal(lint.summary.episodic_fuzzy, 1);
        assert.equal(lint.summary.episodic_hot, 1);
        assert.equal(lint.summary.episodic_deep, 3);
      }
    } finally {
      mem.close();
    }
  });

  it("computes CodeGraphOverview (hubs, kindCounts, files) via Host sandbox without touching repo files", async () => {
    const probe = probeHostCodegraph(tempRoot, pluginRoot);
    if (!probe.codegraphAvailable) {
      // Native optional addon may not be built in stripped environments; skip gracefully.
      return;
    }
    const repoDir = path.join(tempRoot, "sample-ts-repo");
    const hostDataDir = path.join(tempRoot, "host-data");
    mkdirSync(path.join(repoDir, "src"), { recursive: true });
    writeFileSync(
      path.join(repoDir, "src", "core.ts"),
      "export function sharedKernel(x: number): number { return x * 2; }\n",
    );
    writeFileSync(
      path.join(repoDir, "src", "service.ts"),
      "import { sharedKernel } from './core.ts';\nexport function runA(): number { return sharedKernel(1); }\nexport function runB(): number { return sharedKernel(2); }\n",
    );

    const indexed = await indexSandboxCodegraph({
      hostDataDir,
      projectKey: "sample-ts-repo",
      worktreeKey: "wt-main",
      worktreePath: repoDir,
      mode: "rebuild",
      pluginRootHint: pluginRoot,
    });
    assert.equal(indexed.ok, true);
    assert.ok(indexed.fileCount >= 2);
    assert.ok(indexed.nodeCount >= 3);

    const overview = await overviewSandboxCodegraph({
      hostDataDir,
      projectKey: "sample-ts-repo",
      worktreeKey: "wt-main",
      hubLimit: 10,
      fileLimit: 10,
      pluginRootHint: pluginRoot,
    });
    assert.equal(overview.indexed, true);
    assert.ok(overview.stats.files >= 2);
    assert.ok(overview.kindCounts.length >= 1);
    assert.ok(overview.files.some((f) => f.path.includes("service.ts")));
    assert.ok(overview.hubs.some((h) => h.name === "sharedKernel"));
  });
});
