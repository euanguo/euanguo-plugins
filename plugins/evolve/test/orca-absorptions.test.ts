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
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  ensureExternalEvolveRoot,
  inspectProjectExternalStorage,
  migrateExternalRootContents,
  resolveExternalProjectRoot,
  validateCustomExternalRoot,
} from "../bridge/external-root.ts";
import { ProjectSyncIndexCache } from "../bridge/sync-index-cache.ts";
import { loadUpstreamCore, resolvePluginRoot } from "../bridge/upstream-loader.ts";
import { computeProjectIdentity } from "../lib/domain/project-identity.ts";
import {
  createEvolveRepoStore,
  EVOLVE_MIGRATIONS,
  type SqlDatabase,
} from "../server/db.ts";
import { createEvolveService } from "../server/evolve-service.ts";

function createMockBbApi(args: {
  readonly pluginDataDir: string;
  readonly bizRepoPath: string;
  readonly spawnCalls: Array<Record<string, unknown>>;
}): BbPluginApi {
  const kvStore = new Map<string, unknown>();
  let seq = 0;

  return {
    pluginId: "evolve",
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    server: {
      experimental_dataDir: args.pluginDataDir,
    },
    storage: {
      kv: {
        get: async <T>(k: string) => kvStore.get(k) as T | undefined,
        set: async (k: string, v: unknown) => {
          kvStore.set(k, v);
        },
      },
    },
    realtime: {
      publish: () => {},
    },
    hosts: {
      experimental_client: () => ({
        call: async () => {
          throw new Error("Host unavailable in unit test");
        },
      }),
    },
    sdk: {
      hosts: {
        list: async () => [],
      },
      projects: {
        list: async () => [
          {
            id: "proj_acme_app",
            name: "acme-app",
            kind: "standard",
            gitRemoteUrl: "git@github.com:example/acme-app.git",
            sources: [
              { hostId: "host_local", path: args.bizRepoPath, isDefault: true },
            ],
          },
        ],
        get: async ({ projectId }: { projectId: string }) =>
          projectId === "proj_acme_app"
            ? {
                id: "proj_acme_app",
                name: "acme-app",
                kind: "standard",
                gitRemoteUrl: "git@github.com:example/acme-app.git",
                sources: [
                  { hostId: "host_local", path: args.bizRepoPath, isDefault: true },
                ],
              }
            : null,
      },
      environments: {
        list: async () => [],
        get: async () => null,
      },
      threads: {
        spawn: async (opts: Record<string, unknown>) => {
          args.spawnCalls.push(opts);
          if (opts.providerId === "pi" && opts.permissionMode !== "full") {
            throw new Error("pi provider only supports full permission mode");
          }
          const id = `thr_mock_${++seq}`;
          return { id };
        },
        wait: async () => ({ status: "idle" }),
        output: async () => ({ output: "EVOLVE_PROBE_OK" }),
        archive: async () => ({}),
        messages: {
          list: async () => ({
            messages: [
              {
                id: "msg_1",
                role: "assistant",
                content: "EVOLVE_PROBE_OK",
              },
            ],
          }),
        },
      },
    },
  } as unknown as BbPluginApi;
}

describe("orca absorptions v0.4.0: storage, governance, sessions, skill bloat & context gate", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "bb-evolve-v04-test-"));

  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("validates custom external storage roots against zero-intrusion boundaries and migrates safely", () => {
    const bizRepo = path.join(tempRoot, "acme-app");
    mkdirSync(path.join(bizRepo, "src"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: bizRepo });
    writeFileSync(path.join(bizRepo, "src", "main.ts"), "export const v = 1;\n");

    assert.throws(
      () =>
        validateCustomExternalRoot({
          targetPath: bizRepo,
          forbiddenRepoPaths: [bizRepo],
        }),
      /禁止与业务仓库|重叠/u,
    );

    assert.throws(
      () =>
        validateCustomExternalRoot({
          targetPath: path.join(bizRepo, "src"),
          forbiddenRepoPaths: [bizRepo],
        }),
      /禁止与业务仓库|重叠/u,
    );

    // Unrelated git checkout must be blocked even if omitted from forbiddenRepoPaths
    const otherGitRepo = path.join(tempRoot, "other-checkout");
    mkdirSync(otherGitRepo, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: otherGitRepo });
    assert.throws(
      () =>
        validateCustomExternalRoot({
          targetPath: path.join(otherGitRepo, "nested"),
          forbiddenRepoPaths: [bizRepo],
        }),
      /Git 业务仓/u,
    );

    assert.throws(
      () =>
        validateCustomExternalRoot({
          targetPath: path.parse(tempRoot).root,
          forbiddenRepoPaths: [],
        }),
      /根目录/u,
    );

    const safeTarget = path.join(tempRoot, "external-stores", "acme-app-custom");
    const validated = validateCustomExternalRoot({
      targetPath: safeTarget,
      forbiddenRepoPaths: [bizRepo],
    });
    assert.equal(validated, path.resolve(safeTarget));

    const fromRoot = path.join(tempRoot, "default-stores", "acme-app");
    mkdirSync(path.join(fromRoot, ".evolve"), { recursive: true });
    mkdirSync(path.join(fromRoot, "wiki", "entries"), { recursive: true });
    mkdirSync(path.join(fromRoot, "overlays"), { recursive: true });
    writeFileSync(path.join(fromRoot, ".evolve", "memory.db"), "mock-sqlite-bytes");
    writeFileSync(path.join(fromRoot, ".evolve", "memory.db-wal"), "transient-wal");
    writeFileSync(path.join(fromRoot, "wiki", "entries", "auth.md"), "# Auth\n");
    writeFileSync(path.join(fromRoot, "overlays", "RULES_OVERLAY.md"), "- Rule\n");

    const migrated = migrateExternalRootContents({ fromRoot, toRoot: validated });
    assert.ok(migrated.migratedItems.includes(".evolve/memory.db"));
    assert.ok(!migrated.migratedItems.includes(".evolve/memory.db-wal"));
    assert.ok(migrated.migratedItems.includes("wiki"));
    assert.ok(migrated.migratedItems.includes("overlays"));

    const storageStatus = inspectProjectExternalStorage({
      evolveRoot: validated,
      defaultEvolveRoot: fromRoot,
      customEvolveRoot: validated,
    });
    assert.equal(storageStatus.isCustomRoot, true);
    assert.equal(storageStatus.slots.length, 6);
    const memSlot = storageStatus.slots.find((s) => s.key === "memory");
    assert.equal(memSlot?.exists, true);
    assert.ok((memSlot?.bytes ?? 0) > 0);
  });

  it("preserves per-project customEvolveRoot across upsertProject and serves full v0.4.0 service workflows", async () => {
    const bizRepo = path.join(tempRoot, "acme-web-shop");
    mkdirSync(path.join(bizRepo, "src"), { recursive: true });
    writeFileSync(path.join(bizRepo, "src", "app.ts"), "export const shop = true;\n");
    execFileSync("git", ["init", "-q"], { cwd: bizRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], {
      cwd: bizRepo,
    });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: bizRepo });
    execFileSync("git", ["add", "."], { cwd: bizRepo });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: bizRepo });

    const pluginDataDir = path.join(tempRoot, "bb-plugin-data");
    const dbFile = path.join(pluginDataDir, "evolve.db");
    mkdirSync(pluginDataDir, { recursive: true });

    const db = new DatabaseSync(dbFile);
    for (const stmt of EVOLVE_MIGRATIONS) {
      db.exec(stmt);
    }
    const store = createEvolveRepoStore(db as unknown as SqlDatabase);
    const pluginRoot = resolvePluginRoot(import.meta.url);
    const storageRoot = path.join(pluginDataDir, "evolve-storage");
    const upstream = await loadUpstreamCore({ pluginRoot, storageRoot });
    assert.equal(upstream.capabilities.skillLearnings, true);

    const identity = computeProjectIdentity({
      bbProjectId: "proj_acme_app",
      bbProjectName: "acme-web-shop",
      environmentPath: bizRepo,
    });
    const defaultRoot = resolveExternalProjectRoot(storageRoot, identity.projectKey);
    ensureExternalEvolveRoot({ evolveRoot: defaultRoot, pluginRoot, upstream });

    store.upsertProject({
      projectKey: identity.projectKey,
      displayName: identity.displayName,
      bbProjectId: "proj_acme_app",
      identitySource: identity.identitySource,
      normalizedRemote: identity.normalizedRemote,
      commonDir: identity.commonDir,
      evolveRoot: defaultRoot,
    });
    store.upsertWorktree({
      worktreeKey: "wt_main",
      projectKey: identity.projectKey,
      hostId: "host_local",
      environmentId: "env_main",
      path: bizRepo,
      branch: "main",
      isMainWorktree: true,
    });

    // Populate Memory, Wiki, Telemetry, Workflow Session/Run/Artifact, and bloated inline skill learnings
    const mem = new upstream.memory.MemoryStore(
      upstream.memory.defaultMemoryDbPath(defaultRoot),
    );
    const hotConstraint = await mem.put({
      content: "Never commit .env secrets into acme-web-shop repositories",
      type: "constraint",
      scene: "security",
      session: "s1",
      priority: 9,
      topic: "security",
    });
    const warmEpisodic = await mem.put({
      content: "Use retry backoff helper when fetching payment webhook tokens",
      type: "decision",
      scene: "payments",
      session: "s1",
      priority: 7,
      topic: "payments",
    });
    mem.close();

    const wiki = new upstream.wiki.Wiki(defaultRoot);
    if (upstream.wikiChange) {
      const staged = upstream.wikiChange.proposeWikiChange(
        wiki,
        {
          operation: "create",
          entry: "entries/payments-webhook",
          title: "Payments Webhook Retry Guide",
          mode: "reference",
          body: "Use exponential backoff and idempotency keys when handling payment webhook tokens.",
        },
        ["test:orca-absorptions"],
      );
      upstream.wikiChange.applyWikiChange(wiki, staged.id);
    }

    if (upstream.knowledgeTelemetry) {
      upstream.knowledgeTelemetry.recordQueryAndHits(defaultRoot, {
        command: "kb_search",
        scope: "project",
        query: "payment webhook",
        host: "bb",
        returnedItems: [
          {
            id: warmEpisodic.id,
            raw_id: warmEpisodic.id,
            kind: "episodic",
            storage_kind: "memory",
            scope: "project",
            score: 0.9,
          },
        ],
      });
      upstream.knowledgeTelemetry.recordUsageEvent?.(defaultRoot, {
        eventType: "read",
        knowledgeId: warmEpisodic.id,
        storageKind: "memory",
        storageScope: "project",
        knowledgeKind: "episodic",
      });
      upstream.knowledgeTelemetry.recordUsageEvent?.(defaultRoot, {
        eventType: "feedback",
        knowledgeId: warmEpisodic.id,
        storageKind: "memory",
        storageScope: "project",
        knowledgeKind: "episodic",
        outcome: "helpful",
      });
      upstream.knowledgeTelemetry.recordLineageEdge?.(defaultRoot, {
        fromId: warmEpisodic.id,
        fromKind: "memory",
        toId: "entries/payments-webhook",
        toKind: "wiki",
        relation: "promotes_to",
        scope: "project",
        rationale: "Promoted to wiki payment guide",
      });
    }

    // Seed 4 inline learnings inside external skill copy to trigger bloat detection (>3 limit)
    const sampleSkillPath = path.join(defaultRoot, "skills", "ew-orchestrate", "SKILL.md");
    assert.ok(existsSync(sampleSkillPath));
    const originalSkill = readFileSync(sampleSkillPath, "utf8");
    const learningBlocks = [1, 2, 3, 4]
      .map(
        (n) =>
          `<!-- evolve:learning:${String(n).repeat(20).slice(0, 20)} -->\n- Rule ${n}: Always verify payment webhook idempotency and custom external storage bounds.\n<!-- /evolve:learning -->`,
      )
      .join("\n\n");
    writeFileSync(sampleSkillPath, `${originalSkill.trimEnd()}\n\n${learningBlocks}\n`);

    const spawnCalls: Array<Record<string, unknown>> = [];
    const bb = createMockBbApi({
      pluginDataDir,
      bizRepoPath: bizRepo,
      spawnCalls,
    });
    const service = createEvolveService({
      bb,
      db: db as unknown as SqlDatabase,
    });

    // Create a Workflow Session + Run + knowledge trace before storage migration
    const createdSess = await service.createWorkflowSession({
      projectKey: identity.projectKey,
      objective: "Verify webhook idempotency",
      definitionOfDone: "All tests green and provenance recorded",
      command: "ew-orchestrate",
    });
    const createdSessionId = createdSess.id;
    if (upstream.workflowRuntime) {
      const wfStore = new upstream.workflowRuntime.WorkflowStore(defaultRoot);
      const nextRun = wfStore.next(createdSessionId, { actor: "worker-a" });
      wfStore.recordKnowledge(createdSessionId, nextRun.run_id, (trace) => {
        const searchId = trace.recordSearch({
          source: "memory",
          query: "payment webhook",
          returnedIds: [warmEpisodic.id],
        });
        trace.recordQuery("payment webhook", [
          { idx: 1, kind: "memory", id: warmEpisodic.id },
        ]);
        trace.recordRead({
          kind: "memory",
          id: warmEpisodic.id,
          fromSearchId: searchId,
        });
      });
      wfStore.close();
    }

    // 1. Custom storage migration + persistence across upsertProject
    const customStorePath = path.join(tempRoot, "custom-stores", "acme-web-shop");
    const storageRes = await service.setProjectStorageRoot({
      projectKey: identity.projectKey,
      customEvolveRoot: customStorePath,
      migrateExisting: true,
    });
    assert.equal(storageRes.project.customEvolveRoot, path.resolve(customStorePath));
    assert.equal(storageRes.project.evolveRoot, path.resolve(customStorePath));
    assert.ok(storageRes.project.storageStatus?.isCustomRoot);

    store.upsertProject({
      projectKey: identity.projectKey,
      displayName: identity.displayName,
      bbProjectId: "proj_acme_app",
      identitySource: identity.identitySource,
      normalizedRemote: identity.normalizedRemote,
      commonDir: identity.commonDir,
      evolveRoot: defaultRoot,
    });
    assert.equal(
      store.getProject(identity.projectKey)?.evolve_root,
      path.resolve(customStorePath),
    );
    assert.equal(
      store.getProject(identity.projectKey)?.custom_evolve_root,
      path.resolve(customStorePath),
    );

    // 2. SyncCache includes storageStatus & customEvolveRoot
    const syncCache = new ProjectSyncIndexCache(storageRoot);
    syncCache.primeFromStore(store);
    const summaries = syncCache.listProjectSummaries(
      store,
      service.getSettings(),
    );
    const projSummary = summaries.find((s) => s.projectKey === identity.projectKey);
    assert.equal(projSummary?.customEvolveRoot, path.resolve(customStorePath));
    assert.equal(projSummary?.storageStatus?.slots.length, 6);

    // 3. Context Gate Simulation
    const gate = await service.simulateContextGate({
      projectKey: identity.projectKey,
      query: "webhook secrets payment",
    });
    assert.ok(
      gate.constraints.some((c) => c.id === hotConstraint.id) ||
        gate.episodic.some((e) => e.id === warmEpisodic.id) ||
        gate.references.some((w) => w.id === "entries/payments-webhook"),
    );

    // 4. Health snapshot includes lineageEdges
    const health = await service.getKnowledgeHealth({
      projectKey: identity.projectKey,
    });
    assert.ok(
      health.lineageEdges.some(
        (e) => e.fromId === warmEpisodic.id && e.toId === "entries/payments-webhook",
      ),
    );

    // 5. Workflow Session Detail + Knowledge Provenance
    const sDetail = await service.getWorkflowSessionDetail({
      projectKey: identity.projectKey,
      sessionId: createdSessionId,
    });
    assert.ok(sDetail);
    assert.equal(sDetail.runs.length, 1);
    assert.equal(sDetail.runs[0]?.readIds.includes(warmEpisodic.id), true);
    assert.ok((sDetail.runs[0]?.queryCount ?? 0) >= 1);

    // 6. Skill Bloat Detection (4 inline learnings exceeds LEARNING_LIMITS.inline = 3)
    const skillHealth = await service.inspectSkillLearnings({
      projectKey: identity.projectKey,
      validateContracts: false,
    });
    const orchestrateHealth = skillHealth.skills.find(
      (s) => s.skillName === "ew-orchestrate",
    );
    assert.ok(orchestrateHealth);
    assert.equal(orchestrateHealth.inline, 4);
    assert.equal(orchestrateHealth.total, 4);
    assert.equal(orchestrateHealth.consolidateRecommended, true);

    // 7. Governance Launcher + Model Connectivity Probe
    const govRes = await service.spawnGovernanceThread({
      projectKey: identity.projectKey,
      title: "Governance Sweep",
      prompt: "Audit pending items",
      providerId: "pi",
      model: "magpie/auto/glm-5.3-flash",
      reasoningLevel: "high",
    });
    assert.ok(govRes.threadId.startsWith("thr_mock_"));
    const lastSpawn = spawnCalls.at(-1);
    assert.equal(lastSpawn?.visibility, "visible");
    assert.equal(lastSpawn?.permissionMode, "full");
    assert.match(String(lastSpawn?.prompt ?? ""), /严禁在业务仓库/);

    const probe = await service.testExtractorModel({
      projectKey: identity.projectKey,
      providerId: "pi",
      model: "magpie/auto/deepseek-v4.1-flash",
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.output, "EVOLVE_PROBE_OK");

    db.close();
  });
});
