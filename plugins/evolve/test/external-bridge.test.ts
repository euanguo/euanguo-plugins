import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { parse as parseYaml } from "yaml";
import { registerEvolveToolsAndCli } from "../server/tools-and-cli.ts";
import {
  createBbHiddenThreadLlmClient,
  deterministicSignalsFromTranscript,
  resolveCandidateAction,
  runCloseoutCapturePipeline,
} from "../bridge/closeout-pipeline.ts";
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
import { buildUnifiedDiffPatch } from "../lib/ui/unified-diff.ts";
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
    assert.ok(upstream.workflowSkills);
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
    assert.equal(listedSkills.some((s) => s.name === "ew-knowledge-curate"), true);
    assert.equal(listedSkills.some((s) => s.name === "evolve"), true);

    // 5b. Verify v0.10.0 upstream capabilities: Telemetry, Export, and SHA-verified Wiki propose -> diff -> apply!
    assert.equal(upstream.capabilities.knowledgeTelemetry, true);
    assert.equal(upstream.capabilities.knowledgeExport, true);
    assert.equal(upstream.capabilities.wikiChange, true);
    assert.ok(upstream.wikiChange);
    assert.ok(upstream.knowledgeTelemetry);
    assert.ok(upstream.knowledgeExport);

    const wikiInstance = new upstream.wiki.Wiki(evolveRoot);
    const staged = upstream.wikiChange.proposeWikiChange(
      wikiInstance,
      {
        operation: "create",
        entry: "entries/v010-governance-check",
        title: "v0.10.0 治理验证条目",
        mode: "reference",
        body: "通过 propose -> diff -> apply 落盘至外置 Wiki。",
      },
      ["test:external-bridge"],
    );
    const patch = buildUnifiedDiffPatch({
      filePath: `wiki/${staged.entry}.md`,
      before: staged.before,
      after: staged.after,
    });
    assert.match(patch, /^\+\+\+ b\/wiki\/entries\/v010-governance-check\.md/mu);
    const applied = upstream.wikiChange.applyWikiChange(wikiInstance, staged.id);
    assert.equal(applied.state, "applied");

    const analytics = upstream.knowledgeTelemetry.computeKnowledgeAnalytics({
      root: evolveRoot,
      scope: "project",
      layers: [{ scope: "project", wiki: wikiInstance }],
    });
    assert.equal(analytics.schema_version, "evolve-kb-analytics/1.0");

    const exportBundle = upstream.knowledgeExport.buildKnowledgeExportBundle({
      root: evolveRoot,
      scope: "project",
      layers: [{ scope: "project", wiki: wikiInstance }],
    });
    assert.equal(exportBundle.entries.length >= 1, true);

    const skillPrefixes = JSON.parse(
      readFileSync(path.join(pluginRoot, "scripts", "skill-zh-prefixes.json"), "utf8"),
    ) as Record<string, string>;
    for (const [skillName, expectedPrefix] of Object.entries(skillPrefixes)) {
      const skillItem = listedSkills.find((s) => s.name === skillName);
      assert.ok(skillItem, `Expected skill ${skillName} in listedSkills`);
      assert.equal(
        skillItem.description.startsWith(`${expectedPrefix} — `),
        true,
        `Expected ${skillName} description to start with configured Chinese prefix`,
      );
      assert.equal(
        skillItem.description.length > expectedPrefix.length + 10,
        true,
        `Expected ${skillName} description to preserve original English summary`,
      );
      assert.equal(
        skillItem.description.includes('\\"'),
        false,
        `Expected unescaped quotes in parsed description for ${skillName}`,
      );
      const rawMarkdown = readFileSync(skillItem.packagePath, "utf8");
      const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(rawMarkdown);
      assert.ok(fmMatch?.[1], `Expected YAML frontmatter in ${skillItem.packagePath}`);
      const parsedFm = parseYaml(fmMatch[1]) as { description?: unknown };
      assert.equal(parsedFm.description, skillItem.description);
    }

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

  it("filters exploratory/voice questions while capturing declarative rules, dedupes candidates, and passes reasoningLevel on spawn", async () => {
    const det = deterministicSignalsFromTranscript(
      [
        {
          id: "u1",
          role: "user",
          timestamp: 1,
          content:
            "帮我梳理一下这些方案的界面怎么样？不要只看讨论多的。这个无头必须结合官方的订阅吗？还是说我们的同步必须挂在外部",
        },
        {
          id: "u2",
          role: "user",
          timestamp: 2,
          content:
            "严禁向任何业务仓写入 .evolve/ 或 AGENTS.md 文件。所有 RPC 入参必须通过 Zod strict 校验！",
        },
      ],
      [],
    );
    assert.equal(
      det.some((d) => d.content.includes("必须结合官方") || d.content.includes("同步必须挂在外部")),
      false,
    );
    assert.equal(det.length, 2);
    assert.match(det[0]?.content ?? "", /严禁向任何业务仓写入/u);
    assert.match(det[1]?.content ?? "", /Zod strict/u);

    const db = new DatabaseSync(path.join(tempRoot, "dedupe.db"));
    for (const stmt of EVOLVE_MIGRATIONS) db.exec(stmt);
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);
    store.insertCandidate({
      id: "cand_dedupe_1",
      projectKey: "acme-web-123",
      worktreeKey: null,
      threadId: "thr_1",
      source: "deterministic",
      kind: "constraint",
      title: "rule",
      content: det[0]?.content ?? "",
      evidence: null,
      status: "rejected",
      createdAt: Date.now(),
      resolvedAt: Date.now(),
    });
    assert.equal(
      store.hasMatchingCandidate({
        projectKey: "acme-web-123",
        kind: "constraint",
        content: det[0]?.content ?? "",
      }),
      true,
    );

    store.insertCandidate({
      id: "cand_pending_a",
      projectKey: "acme-web-123",
      worktreeKey: null,
      threadId: "thr_2",
      source: "deterministic",
      kind: "fact",
      title: "a",
      content: "pending item",
      evidence: null,
      status: "pending",
      createdAt: Date.now(),
      resolvedAt: null,
    });
    assert.equal(store.rejectAllPendingCandidates("acme-web-123"), 1);
    assert.equal(store.countPendingCandidates("acme-web-123"), 0);
    db.close();

    // Verify reasoningLevel propagation on hidden extractor thread spawn
    const spawnCalls: Array<Record<string, unknown>> = [];
    const fakeBb = {
      sdk: {
        threads: {
          async spawn(arg: Record<string, unknown>) {
            spawnCalls.push(arg);
            return { id: "thr_hidden_1" };
          },
          async wait() {
            return {};
          },
          async output() {
            return { output: "[]" };
          },
          async archive() {
            return { ok: true };
          },
        },
      },
    } as unknown as Parameters<typeof createBbHiddenThreadLlmClient>[0]["bb"];

    const llm = createBbHiddenThreadLlmClient({
      bb: fakeBb,
      projectId: "proj_demo",
      environmentId: "env_demo",
      providerId: "pi",
      model: "magpie/auto/deepseek-v4.1-flash",
      reasoningLevel: "high",
    });
    const rawOut = await llm.chat({
      system: "sys",
      prompt: "user",
      label: "harvest",
    });
    assert.equal(rawOut, "[]");
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0]?.providerId, "pi");
    assert.equal(spawnCalls[0]?.model, "magpie/auto/deepseek-v4.1-flash");
    assert.equal(spawnCalls[0]?.reasoningLevel, "high");
    assert.equal(spawnCalls[0]?.permissionMode, "full");

    // Verify default/unspecified provider falls back to full when host rejects accept-edits
    const fallbackCalls: Array<Record<string, unknown>> = [];
    const fallbackBb = {
      sdk: {
        threads: {
          async spawn(arg: Record<string, unknown>) {
            fallbackCalls.push(arg);
            if (arg.permissionMode === "accept-edits") {
              throw new Error(
                "HTTP 400: Provider pi only supports full permission mode.",
              );
            }
            return { id: "thr_hidden_2" };
          },
          async wait() {
            return {};
          },
          async output() {
            return { output: "[]" };
          },
          async archive() {
            return { ok: true };
          },
        },
      },
    } as unknown as Parameters<typeof createBbHiddenThreadLlmClient>[0]["bb"];
    const fallbackLlm = createBbHiddenThreadLlmClient({
      bb: fallbackBb,
      projectId: "proj_demo",
      environmentId: null,
    });
    assert.equal(
      await fallbackLlm.chat({ system: "sys", prompt: "user", label: "retry" }),
      "[]",
    );
    assert.equal(fallbackCalls.length, 2);
    assert.equal(fallbackCalls[0]?.permissionMode, "accept-edits");
    assert.equal(fallbackCalls[1]?.permissionMode, "full");
  });

  it("degrades gracefully when optional upstream internal dist submodules are absent (upgrade compatibility)", async () => {
    const compatPluginRoot = path.join(tempRoot, "compat-plugin");
    const compatVendorRoot = path.join(
      compatPluginRoot,
      "vendor",
      "self-evolving-workflow",
    );
    mkdirSync(path.join(compatVendorRoot, "dist"), { recursive: true });
    writeFileSync(
      path.join(compatVendorRoot, "package.json"),
      JSON.stringify(
        {
          name: "self-evolving-workflow",
          version: "0.9.9-sim",
          type: "module",
          exports: {
            ".": { default: "./dist/index.js" },
            "./wiki": { default: "./dist/wiki.js" },
            "./memory": { default: "./dist/memory.js" },
            "./code": { default: "./dist/code.js" },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      path.join(compatVendorRoot, "dist", "memory.js"),
      "export class MemoryStore {}\nexport const defaultMemoryDbPath = (r) => r + '/.evolve/memory.db';\n",
    );
    writeFileSync(
      path.join(compatVendorRoot, "dist", "wiki.js"),
      "export class Wiki { constructor(r){ this.r = r; } pages(){ return []; } }\nexport const initWiki = () => {};\n",
    );
    writeFileSync(
      path.join(compatVendorRoot, "dist", "code.js"),
      "export class CodeGraph {}\n",
    );
    // Simulate upstream consolidation: knowledge-lint functions live on ".", and skill-route.js / closeout.js are absent!
    writeFileSync(
      path.join(compatVendorRoot, "dist", "index.js"),
      "export { MemoryStore } from './memory.js';\nexport { Wiki, initWiki } from './wiki.js';\nexport { CodeGraph } from './code.js';\nexport const lintKnowledge = () => ({ findings: [] });\nexport const renderKbLintCompact = () => 'ok';\n",
    );

    const storageRoot = path.join(tempRoot, "compat-storage");
    const bundle = await loadUpstreamCore({
      pluginRoot: compatPluginRoot,
      storageRoot,
    });
    assert.equal(bundle.version, "0.9.9-sim");
    assert.equal(bundle.capabilities.memory, true);
    assert.equal(bundle.capabilities.wiki, true);
    assert.equal(bundle.capabilities.knowledgeLint, true);
    assert.equal(bundle.capabilities.closeout, false);
    assert.equal(bundle.capabilities.workflowRuntime, false);
  });

  it("registers evolve_recall with experimental_alwaysListed: true for deferBridgeTools agents", () => {
    const registered: Array<{ name: string; experimental_alwaysListed?: boolean }> = [];
    const fakeBb = {
      agents: {
        registerTool(def: { name: string; experimental_alwaysListed?: boolean }) {
          registered.push({
            name: def.name,
            experimental_alwaysListed: def.experimental_alwaysListed,
          });
        },
      },
      cli: {
        register() {},
      },
    };
    registerEvolveToolsAndCli(fakeBb as never, {} as never);
    const recall = registered.find((tool) => tool.name === "evolve_recall");
    assert.ok(recall);
    assert.equal(recall.experimental_alwaysListed, true);
  });

  it("deduplicates across federated member Memory/Wiki/Overlays and auto-routes ephemeral draft candidates to target repo", async () => {
    const pluginRoot = resolvePluginRoot();
    const storageRoot = path.join(tempRoot, "fed-closeout-storage");
    const upstream = await loadUpstreamCore({ pluginRoot, storageRoot });
    const db = new DatabaseSync(path.join(tempRoot, "fed-closeout.db"));
    for (const stmt of EVOLVE_MIGRATIONS) db.exec(stmt);
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);

    const draftKey = "draft-bright-meadow-1111";
    const draftRoot = resolveExternalProjectRoot(storageRoot, draftKey);
    ensureExternalEvolveRoot({ evolveRoot: draftRoot, pluginRoot, upstream });
    store.upsertProject({
      projectKey: draftKey,
      displayName: "draft-bright-meadow",
      bbProjectId: null,
      identitySource: "directory",
      topology: "composite-workspace",
      normalizedRemote: null,
      commonDir: null,
      evolveRoot: draftRoot,
    });

    const targetKey = "acme-web-2222";
    const targetRoot = resolveExternalProjectRoot(storageRoot, targetKey);
    ensureExternalEvolveRoot({ evolveRoot: targetRoot, pluginRoot, upstream });
    store.upsertProject({
      projectKey: targetKey,
      displayName: "acme-web",
      bbProjectId: "proj_web",
      identitySource: "git-remote",
      topology: "single-repo",
      normalizedRemote: "github.com/example/acme-web",
      commonDir: "/repos/acme-web/.git",
      evolveRoot: targetRoot,
    });

    // Seed an active memory AND an overlay AND a wiki entry inside targetRoot
    const targetMem = new upstream.memory.MemoryStore(
      upstream.memory.defaultMemoryDbPath(targetRoot),
    );
    await targetMem.put({
      content: "所有支付请求必须经过幂等校验中间件，禁止直接跳过签名验证",
      type: "constraint",
      scene: "seed",
      priority: 9,
    });
    targetMem.close();

    upsertRuleOverlay(targetRoot, {
      title: "弹窗 Portal 隔离",
      content: "禁止在 DialogPortal 外部绑定全局快捷键拦截",
      enabled: true,
      priority: 80,
    });

    const wiki = new upstream.wiki.Wiki(targetRoot);
    if (upstream.wikiChange) {
      const stagedWiki = upstream.wikiChange.proposeWikiChange(
        wiki,
        {
          operation: "create",
          entry: "entries/auth-token-rule",
          title: "Token 自动续期约定",
          mode: "constraint",
          body: "前端请求鉴权失败后必须统一经由 refreshToken 单飞队列重放",
        },
        ["seed"],
      );
      upstream.wikiChange.applyWikiChange(wiki, stagedWiki.id);
    }

    // Fake BB SDK returning:
    // - m1: read-only subagent noise
    // - m2: duplicate of target Memory
    // - m3: duplicate of target Wiki page
    // - m4: duplicate of target Rule Overlay
    // - m5: fresh rule specifically naming acme-web that should auto-route to targetKey.
    const fakeBb = {
      log: { warn() {}, info() {}, error() {}, debug() {} },
      sdk: {
        threads: {
          async get() {
            return { id: "thr_draft_1", title: "Draft Session" };
          },
          async conversationOutline() {
            return {
              items: [
                {
                  id: "m1",
                  role: "user",
                  preview:
                    "【硬约束】只读：禁止修改/创建任何仓库文件，禁止 commit。请检查代码。",
                },
                {
                  id: "m2",
                  role: "user",
                  preview:
                    "严禁在 acme-web 中绕过签名验证或跳过支付请求的幂等校验中间件。",
                },
                {
                  id: "m3",
                  role: "user",
                  preview:
                    "规范：前端请求鉴权失败后必须统一经由 refreshToken 单飞队列重放。",
                },
                {
                  id: "m4",
                  role: "user",
                  preview:
                    "严禁在 DialogPortal 外部绑定全局快捷键拦截事件。",
                },
                {
                  id: "m5",
                  role: "user",
                  preview:
                    "约定：acme-web 表单提交按钮在请求未返回前必须进入 loading 防重点击态。",
                },
              ],
            };
          },
          async output() {
            return { output: "" };
          },
        },
      },
    } as unknown as Parameters<typeof runCloseoutCapturePipeline>[0]["bb"];

    const res = await runCloseoutCapturePipeline({
      bb: fakeBb,
      store,
      upstream,
      projectKey: draftKey,
      evolveRoot: draftRoot,
      bbProjectId: "proj_draft",
      environmentId: null,
      worktreeKey: null,
      worktreeDirtyFiles: [],
      memberDirToProjectKey: new Map([["acme-web", targetKey]]),
      extraDedupScopes: [{ projectKey: targetKey, evolveRoot: targetRoot }],
      routableTargetRoots: new Map([[targetKey, targetRoot]]),
      isEphemeralWorkspace: true,
      isEphemeralPlainWorkspace: false,
      ignoreEphemeralWorkspaces: true,
      autoRouteTempWorkspaceCandidates: true,
      threadId: "thr_draft_1",
      trigger: "thread.archived",
      closeoutMode: "capture_only",
      autoSettleLowRiskMemories: true,
      extractorProviderId: null,
      extractorModel: null,
    });

    assert.ok(res);
    // Ephemeral workspace must never auto-settle silently
    assert.equal(res.autoSettledCount, 0);
    // Only the fresh acme-web rule survives; read-only noise & duplicate of target memory are dropped!
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0]?.projectKey, targetKey);
    assert.match(res.candidates[0]?.content ?? "", /loading 防重点击态/);
    assert.deepEqual(res.routedTargetProjectKeys, [targetKey]);
    assert.equal(store.countPendingCandidates(draftKey), 0);
    assert.equal(store.countPendingCandidates(targetKey), 1);

    db.close();
  });
});
