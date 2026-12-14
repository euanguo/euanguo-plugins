import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi, PluginMentionItem } from "@get-bb/plugin-sdk";
import { DEFAULT_GLOBAL_SETTINGS } from "../lib/schemas.ts";
import registerPlugin from "../server.ts";
import {
  decodeHarnessMentionId,
  encodeHarnessMentionId,
} from "../server/mention-provider.ts";
import { OPERATOR_TOOL_NAMES } from "../server/tools-and-cli.ts";

interface RegisteredTool {
  readonly name: string;
  readonly execute: (
    params: Record<string, unknown>,
    ctx: { readonly threadId: string; readonly projectId?: string; readonly signal: AbortSignal },
  ) => Promise<{ readonly content: Array<{ readonly text?: string }>; readonly isError?: boolean }>;
}

interface RegisteredMentionProvider {
  readonly id: string;
  readonly triggers: readonly string[];
  readonly search: (ctx: {
    readonly trigger: string;
    readonly query: string;
    readonly projectId?: string;
    readonly experimental_signal: AbortSignal;
  }) => Promise<readonly PluginMentionItem[]>;
  readonly resolve: (itemId: string) => Promise<{ readonly context: string }>;
}

interface RegisteredCli {
  readonly name: string;
  readonly run: (
    args: string[],
    ctx: { readonly cwd: string; readonly projectId?: string; readonly threadId?: string },
  ) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
}

function createHarnessTestHost() {
  const db = new DatabaseSync(":memory:");
  const tools = new Map<string, RegisteredTool>();
  let configureFn: ((ctx: Record<string, unknown>) => Record<string, unknown>) | null = null;
  let mentionProvider: RegisteredMentionProvider | null = null;
  let cliHandler: RegisteredCli | null = null;
  let spawnSeq = 0;

  const mockBb = {
    storage: {
      database: () => db,
      migrate(targetDb: DatabaseSync, migrations: readonly string[]) {
        for (const sql of migrations) targetDb.exec(sql);
      },
    },
    realtime: {
      publish() {},
    },
    events: {
      on() {
        return () => {};
      },
    },
    rpc: {
      register() {},
    },
    cli: {
      register(def: RegisteredCli) {
        cliHandler = def;
      },
    },
    ui: {
      registerMentionProvider(provider: RegisteredMentionProvider) {
        mentionProvider = provider;
      },
    },
    agents: {
      registerTool(tool: RegisteredTool) {
        tools.set(tool.name, tool);
      },
      configure(fn: (ctx: Record<string, unknown>) => Record<string, unknown>) {
        configureFn = fn;
      },
    },
    onDispose() {},
    hosts: {
      experimental_client() {
        return {
          experimental_onSignal() {
            return () => {};
          },
          async call(method: string) {
            if (method === "inspectWorkspace") {
              return {
                commonDir: "/work/acme-app/.git",
                repositoryRoot: "/work/acme-app",
                remoteUrl: "https://github.com/example/acme-app.git",
                openspecDetected: true,
                openspecCliAvailable: true,
                openspecRoot: "openspec",
              };
            }
            if (method === "listOpenSpecChanges") {
              return {
                openspecRoot: "openspec",
                changes: [
                  {
                    id: "add-billing-alerts",
                    title: "Billing Alerts",
                    path: "/work/acme-app/openspec/changes/add-billing-alerts",
                    source: "local",
                    hasProposal: true,
                    hasDesign: true,
                    hasSpecs: true,
                    hasTasks: true,
                    tasksTotal: 4,
                    tasksCompleted: 1,
                    taskItems: ["Add billing threshold rule"],
                  },
                ],
              };
            }
            if (method === "captureTreeFingerprint") {
              return {
                isGit: true,
                branch: "main",
                headSha: "abc1234",
                dirtyCount: 0,
                statusHash: "fp_1",
                diffHash: "fp_1",
                combinedHash: "fp_1",
              };
            }
            if (method === "readDiff") {
              return {
                baseSha: "abc1234",
                headSha: "abc1234",
                stat: "",
                statusShort: "",
                changedFiles: [],
                deletedFiles: [],
                unifiedDiff: "",
                truncated: false,
              };
            }
            if (method === "listHoldouts") return { slots: [] };
            if (method === "detectProjectGates") return { suggestions: [] };
            if (method === "createCheckpoint") {
              return {
                headSha: "abc1234",
                branchName: "main",
                stashTreeSha: null,
                untrackedFiles: [],
              };
            }
            return { passed: true, output: "ok" };
          },
        };
      },
    },
    sdk: {
      hosts: {
        async list() {
          return [{ id: "host_local", lifecycle: { phase: "active" } }];
        },
      },
      projects: {
        async list() {
          return [{ id: "proj_sample0001", name: "acme-app", kind: "git" }];
        },
        async get(args: { projectId?: string } | string) {
          const id = typeof args === "string" ? args : (args?.projectId ?? "proj_sample0001");
          return {
            id,
            name: "acme-app",
            kind: "git",
            gitRemoteUrl: "https://github.com/example/acme-app.git",
            sources: [
              { id: "src_1", hostId: "host_local", path: "/work/acme-app", isDefault: true },
            ],
          };
        },
      },
      environments: {
        async list() {
          return [{ id: "env_primary", hostId: "host_local", path: "/work/acme-app" }];
        },
      },
      providers: {
        async list() {
          return [
            {
              id: "pi",
              displayName: "Pi",
              available: true,
              capabilities: { permissionModes: ["full"] },
            },
            {
              id: "codex",
              displayName: "Codex",
              available: true,
              capabilities: { permissionModes: ["auto", "full"] },
            },
          ];
        },
        async models(args?: { providerId?: string }) {
          if (args?.providerId === "pi") {
            return {
              models: [
                {
                  model: "deepseek-demo",
                  displayName: "DeepSeek Demo",
                  isDefault: true,
                  reasoningEfforts: ["max"],
                  defaultReasoningEffort: "max",
                },
              ],
              modelLoadError: null,
            };
          }
          return {
            models: [
              {
                model: "gpt-demo",
                displayName: "GPT Demo",
                isDefault: true,
                reasoningEfforts: ["high"],
                defaultReasoningEffort: "high",
              },
            ],
            modelLoadError: null,
          };
        },
      },
      skills: {
        async list() {
          return { skills: [] };
        },
      },
      threads: {
        async get(args: { threadId?: string } | string) {
          const id = typeof args === "string" ? args : (args?.threadId ?? "thr_sample0001");
          return {
            id,
            projectId: "proj_sample0001",
            environmentId: "env_primary",
            status: "idle",
          };
        },
        async spawn() {
          spawnSeq += 1;
          return { id: `thr_managed_${spawnSeq}` };
        },
        async send() {
          return {};
        },
        async stop() {
          return {};
        },
        async updateSettings() {
          return {};
        },
      },
    },
  } as unknown as BbPluginApi;

  registerPlugin(mockBb);

  return {
    db,
    tools,
    getConfigure: () => {
      assert.ok(configureFn);
      return configureFn;
    },
    getMention: () => {
      assert.ok(mentionProvider);
      return mentionProvider;
    },
    getCli: () => {
      assert.ok(cliHandler);
      return cliHandler;
    },
  };
}

describe("Spec Harness Chat-First Operator, Mention Provider & Zero-Trust", () => {
  it("encodes and decodes mention IDs safely and rejects malformed inputs", () => {
    const samples = [
      { kind: "overview" as const },
      { kind: "flow" as const, track: "lite" as const },
      { kind: "flow" as const, track: "standard" as const },
      { kind: "flow" as const, track: "strict" as const },
      { kind: "run" as const, runId: "run_sample_1" },
      {
        kind: "change" as const,
        bbProjectId: "proj_sample0001",
        changeId: "add-billing-alerts",
      },
    ];
    for (const sample of samples) {
      const encoded = encodeHarnessMentionId(sample);
      assert.deepEqual(decodeHarnessMentionId(encoded), sample);
    }

    assert.equal(decodeHarnessMentionId(""), null);
    assert.equal(decodeHarnessMentionId("flow:invalid"), null);
    assert.equal(decodeHarnessMentionId("run:"), null);
    assert.equal(decodeHarnessMentionId("change:only-one"), null);
    assert.equal(decodeHarnessMentionId("run:%E0%A4%A"), null);
    assert.equal(decodeHarnessMentionId("unknown:foo"), null);
  });

  it("enforces strict Zero-Trust tool isolation between user chat, forks, and managed threads", async () => {
    const host = createHarnessTestHost();
    const configure = host.getConfigure();

    // 1. Regular user chat thread gets Operator Control Tools
    const userCfg = configure({
      thread: { id: "thr_user_chat_1" },
      origin: { kind: "user" },
      pluginMetadata: {},
    });
    assert.deepEqual(userCfg.tools, [...OPERATOR_TOOL_NAMES]);
    assert.deepEqual(userCfg.skills, ["spec-harness"]);

    // 2. Side-chat fork stays strictly read-only
    const forkCfg = configure({
      thread: { id: "thr_user_fork_1" },
      origin: { kind: "fork" },
      pluginMetadata: {},
    });
    assert.deepEqual(forkCfg.tools, ["spec_harness_status"]);

    // 3. Seed cascades & start a run directly from regular user chat tools
    const configTool = host.tools.get("spec_harness_configure");
    const statusTool = host.tools.get("spec_harness_status");
    const startTool = host.tools.get("spec_harness_start_run");
    const controlTool = host.tools.get("spec_harness_control");
    assert.ok(configTool && statusTool && startTool && controlTool);

    const ac = new AbortController();
    const userCtx = {
      threadId: "thr_user_chat_1",
      projectId: "proj_sample0001",
      signal: ac.signal,
    };

    // Inspect project overview without runId
    const overviewRes = await statusTool.execute({}, userCtx);
    assert.equal(overviewRes.isError, undefined);
    const overviewJson = JSON.parse(overviewRes.content[0]?.text ?? "{}") as {
      mode: string;
      availableOpenSpecChanges: Array<{ id: string }>;
    };
    assert.equal(overviewJson.mode, "project_overview");
    assert.equal(overviewJson.availableOpenSpecChanges[0]?.id, "add-billing-alerts");

    // Seed cascades from chat
    const seedRes = await configTool.execute({ action: "seed_cascades" }, userCtx);
    assert.equal(seedRes.isError, undefined);
    const seedJson = JSON.parse(seedRes.content[0]?.text ?? "{}") as {
      ok: boolean;
      seededCount: number;
    };
    assert.equal(seedJson.ok, true);
    assert.ok(seedJson.seededCount > 0);

    // Start run from chat
    const startRes = await startTool.execute(
      {
        changeId: "add-billing-alerts",
        track: "standard",
        autoApprovePlan: false,
      },
      userCtx,
    );
    assert.equal(startRes.isError, undefined);
    const startJson = JSON.parse(startRes.content[0]?.text ?? "{}") as {
      ok: boolean;
      runId: string;
      activeThreadId: string;
      stage: string;
    };
    assert.equal(startJson.ok, true);
    assert.ok(startJson.runId);
    assert.equal(startJson.stage, "preflight");
    const managedThreadId = startJson.activeThreadId;
    assert.ok(managedThreadId);

    // 4. Managed thread gets ONLY stage-scoped tools (NEVER operator control tools)
    const managedCfg = configure({
      thread: { id: managedThreadId },
      origin: { kind: "plugin" },
      pluginMetadata: {},
    });
    const managedTools = managedCfg.tools as string[];
    assert.ok(managedTools.includes("spec_harness_record_preflight"));
    assert.ok(!managedTools.includes("spec_harness_start_run"));
    assert.ok(!managedTools.includes("spec_harness_control"));
    assert.ok(!managedTools.includes("spec_harness_configure"));

    // 5. Physical server-side Zero-Trust block if managed thread attempts operator write tools
    const managedCtx = {
      threadId: managedThreadId,
      projectId: "proj_sample0001",
      signal: ac.signal,
    };
    for (const [tool, args] of [
      [startTool, { changeId: "hijack-change" }],
      [controlTool, { action: "pause", runId: startJson.runId }],
      [configTool, { action: "set_defaults", autoApprovePlan: true }],
    ] as const) {
      const blocked = await tool.execute(args as Record<string, unknown>, managedCtx);
      assert.equal(blocked.isError, true);
      assert.match(blocked.content[0]?.text ?? "", /Permission denied/i);
    }

    // 6. Regular user chat can pause & resume the sole active run without even passing runId
    const pauseRes = await controlTool.execute({ action: "pause", note: "check diff" }, userCtx);
    assert.equal(pauseRes.isError, undefined);
    const pauseJson = JSON.parse(pauseRes.content[0]?.text ?? "{}") as { status: string };
    assert.equal(pauseJson.status, "paused");

    const resumeRes = await controlTool.execute({ action: "resume" }, userCtx);
    assert.equal(resumeRes.isError, undefined);

    // 7. Mention provider searches active run + OpenSpec change + flows, and resolves instructions
    const mention = host.getMention();
    assert.deepEqual(mention.triggers, ["@", "#"]);
    const found = await mention.search({
      trigger: "@",
      query: "billing",
      projectId: "proj_sample0001",
      experimental_signal: ac.signal,
    });
    assert.ok(found.some((item) => item.id.startsWith("run:")));
    assert.ok(found.some((item) => item.id.startsWith("change:")));

    const resolvedFlow = await mention.resolve("flow:standard");
    assert.match(resolvedFlow.context, /Spec Harness — Chat Delivery Invocation/);
    assert.match(resolvedFlow.context, /spec_harness_start_run/);

    const resolvedRun = await mention.resolve(
      encodeHarnessMentionId({ kind: "run", runId: startJson.runId }),
    );
    assert.match(resolvedRun.context, new RegExp(startJson.runId));

    await assert.rejects(() => mention.resolve("invalid:payload"));

    // 8. CLI parity (`bb spec-harness changes --project ... --json`)
    const cli = host.getCli();
    const cliRes = await cli.run(["changes", "--project", "proj_sample0001", "--json"], {
      cwd: "/work/acme-app",
      projectId: "proj_sample0001",
    });
    assert.equal(cliRes.exitCode, 0);
    const cliJson = JSON.parse(cliRes.stdout) as {
      changes: Array<{ id: string }>;
      openspecDetected: boolean;
    };
    assert.equal(cliJson.openspecDetected, true);
    assert.equal(cliJson.changes[0]?.id, "add-billing-alerts");

    // Sanity check default global settings remained unpolluted by rejected managed call
    assert.equal(DEFAULT_GLOBAL_SETTINGS.autoApprovePlan, false);
  });
});
