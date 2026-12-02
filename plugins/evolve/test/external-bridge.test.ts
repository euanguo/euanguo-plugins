import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { resolveCandidateAction } from "../bridge/closeout-pipeline.ts";
import {
  ensureExternalEvolveRoot,
  resolveExternalProjectRoot,
} from "../bridge/external-root.ts";
import {
  listSkillsFromDirectories,
  upsertRuleOverlay,
} from "../bridge/overlay-manager.ts";
import {
  buildEvolveDynamicInstructions,
  isInternalEvolveThread,
} from "../bridge/runtime-context.ts";
import { ProjectSyncIndexCache } from "../bridge/sync-index-cache.ts";
import { loadUpstreamCore, resolvePluginRoot } from "../bridge/upstream-loader.ts";
import { computeProjectIdentity } from "../lib/domain/project-identity.ts";
import {
  createEvolveRepoStore,
  EVOLVE_MIGRATIONS,
  type SqlDatabase,
} from "../server/db.ts";

describe("upstream embed & zero-intrusion external bridge", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "bb-evolve-bridge-test-"));

  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("initializes external evolveRoot with upstream Wiki, MemoryStore, private Git skill pinning, Rule Overlays, and Candidate promotion without writing into business repo", async () => {
    const bizRepo = path.join(tempRoot, "acme-web");
    mkdirSync(path.join(bizRepo, "src"), { recursive: true });
    writeFileSync(path.join(bizRepo, "src", "index.ts"), "export const ok = true;\n");
    execFileSync("git", ["init", "-q"], { cwd: bizRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: bizRepo });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: bizRepo });
    execFileSync("git", ["add", "."], { cwd: bizRepo });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: bizRepo });

    const pluginRoot = resolvePluginRoot(import.meta.url);
    const storageRoot = path.join(tempRoot, "bb-plugin-storage");
    const upstream = await loadUpstreamCore({ pluginRoot, storageRoot });

    const db = new DatabaseSync(path.join(tempRoot, "plugin.db"));
    for (const stmt of EVOLVE_MIGRATIONS) {
      db.exec(stmt);
    }
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);

    const identity = computeProjectIdentity({
      bbProjectId: "proj_acme_web",
      bbProjectName: "acme-web",
      environmentPath: bizRepo,
    });
    const evolveRoot = resolveExternalProjectRoot(storageRoot, identity.projectKey);

    store.upsertProject({
      projectKey: identity.projectKey,
      displayName: identity.displayName,
      bbProjectId: "proj_acme_web",
      identitySource: identity.identitySource,
      normalizedRemote: identity.normalizedRemote,
      commonDir: identity.commonDir,
      evolveRoot,
    });

    const headCommit = ensureExternalEvolveRoot({
      evolveRoot,
      pluginRoot,
      upstream,
    });
    assert.match(headCommit, /^[0-9a-f]{40}$/u);

    // 1. Verify upstream bindWorkflowSkill pins against external evolveRoot Git repo!
    const bound = upstream.workflowSkills.bindWorkflowSkill(
      evolveRoot,
      "ew-orchestrate",
      headCommit,
    );
    assert.equal(bound.skill_id, "ew-orchestrate");
    assert.equal(bound.commit, headCommit);

    // 2. Verify external MemoryStore with CJK tokenization search!
    const mem = new upstream.memory.MemoryStore(
      upstream.memory.defaultMemoryDbPath(evolveRoot),
    );
    try {
      await mem.put({
        content: "禁止向业务项目注入任何 dotfiles 或 AGENTS.md 文件",
        type: "constraint",
        priority: 9,
      });
      const hit = await mem.search("禁止 注入 dotfiles", { limit: 5 });
      assert.equal(hit.results.length >= 1, true);
    } finally {
      mem.close();
    }

    // 3. Verify Rule Overlay writes + external Git commit!
    const ovRes = upsertRuleOverlay(evolveRoot, {
      title: "API 边界校验规范",
      content: "所有 RPC 入参必须在 contract.ts 用 Zod strict 校验。",
      priority: 90,
      enabled: true,
    });
    assert.notEqual(ovRes.commit, headCommit);

    // 4. Verify Candidate creation + Promote to Wiki (upstream KnowledgeStore + Wiki!)
    const candId = "cand_test_wiki_1";
    store.insertCandidate({
      id: candId,
      projectKey: identity.projectKey,
      worktreeKey: identity.worktreeKey,
      threadId: "thr_demo_1",
      source: "deterministic",
      kind: "decision",
      title: "外置存储边界结论",
      content: "所有外置演化状态一律写入 BB 插件私有目录，与业务仓完全解耦。",
      evidence: "integration check",
      status: "pending",
      createdAt: Date.now(),
      resolvedAt: null,
    });
    const resolved = await resolveCandidateAction({
      store,
      upstream,
      candidateId: candId,
      evolveRoot,
      projectKey: identity.projectKey,
      action: "promote_wiki",
    });
    assert.equal(resolved.status, "promoted_wiki");

    const wikiPages = upstream.wiki.readWikiPages(evolveRoot, true);
    assert.equal(wikiPages.some((p) => p.title.includes("外置存储边界结论")), true);

    // 5. Verify synchronous ProjectSyncIndexCache + dynamic configure instructions!
    const syncCache = new ProjectSyncIndexCache();
    const snap = syncCache.refreshProject({
      projectKey: identity.projectKey,
      store,
      upstream,
    });
    assert.ok(snap);
    assert.equal(snap.overlays.length, 1);
    assert.equal(snap.memoryCount >= 1, true);
    assert.equal(snap.wikiCount >= 1, true);

    const built = buildEvolveDynamicInstructions({
      snapshot: snap,
      projectName: "acme-web",
      environmentPath: bizRepo,
      branchName: "main",
      budgetChars: 10_000,
      maxMemories: 10,
    });
    assert.match(built.instructions, /API 边界校验规范/u);
    assert.match(built.instructions, /NEVER create `\.evolve\/`/u);
    assert.equal(
      isInternalEvolveThread({
        pluginMetadata: { evolveInternalRole: "closeout-extractor" },
      }),
      true,
    );

    const listedSkills = listSkillsFromDirectories({
      pluginRoot,
      evolveRoot,
      upstream,
    });
    assert.equal(listedSkills.some((s) => s.name === "ew-orchestrate"), true);
    assert.equal(listedSkills.some((s) => s.name === "evolve"), true);

    // 6. Verify ZERO intrusion in business repo!
    assert.equal(existsSync(path.join(bizRepo, ".evolve")), false);
    assert.equal(existsSync(path.join(bizRepo, "wiki")), false);
    assert.equal(existsSync(path.join(bizRepo, "skills")), false);
    const gitStatus = execFileSync("git", ["status", "--porcelain", "--ignored"], {
      cwd: bizRepo,
      encoding: "utf8",
    });
    assert.equal(gitStatus.trim(), "");

    db.close();
  });
});
