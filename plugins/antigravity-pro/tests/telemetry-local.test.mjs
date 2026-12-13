import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  clearTelemetryLocalCache,
  readThreadArtifactPreview,
  readThreadLocalTelemetry,
} from "../lib/telemetry-local.ts";
import { isNativeSubagentActive, isNativeSubagentKilled } from "../lib/telemetry-contract.ts";

function setupTempAgyRoot(t) {
  const root = mkdtempSync(join(tmpdir(), "agy-telemetry-local-"));
  t.after(() => {
    clearTelemetryLocalCache();
    rmSync(root, { recursive: true, force: true });
  });
  const convId = "11111111-2222-3333-4444-555555555555";
  const brainDir = join(root, "brain", convId);
  const logsDir = join(brainDir, ".system_generated", "logs");
  const subagentsDir = join(brainDir, ".system_generated", "subagents");
  const messagesDir = join(brainDir, ".system_generated", "messages");
  const stepsDir = join(brainDir, ".system_generated", "steps", "12");
  const crashesDir = join(root, "crashes");

  mkdirSync(logsDir, { recursive: true });
  mkdirSync(subagentsDir, { recursive: true });
  mkdirSync(messagesDir, { recursive: true });
  mkdirSync(stepsDir, { recursive: true });
  mkdirSync(crashesDir, { recursive: true });

  return { root, convId, brainDir, logsDir, subagentsDir, messagesDir, stepsDir, crashesDir };
}

test("readThreadLocalTelemetry tracks incremental usage, cache drops, retries, compaction, and reset on truncate", async (t) => {
  const { root, convId, logsDir, subagentsDir, messagesDir, stepsDir, brainDir } =
    setupTempAgyRoot(t);
  const transcriptPath = join(logsDir, "transcript.jsonl");

  const chunk1 =
    [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        created_at: "2026-12-01T10:00:00.000Z",
        model: "gemini-3.5-pro",
        input_tokens: 10_000,
        cache_read_tokens: 40_000,
        output_tokens: 300,
        tool_calls: [
          {
            name: "update_steps",
            args: {
              steps: [
                { title: "Inspect architecture", status: "done" },
                { title: "Write tests", status: "in_progress" },
              ],
            },
          },
          {
            name: "write_file",
            args: {
              Path: join(brainDir, "implementation_plan.md"),
              ArtifactMetadata: {
                Summary: "Telemetry refactor plan",
                UserFacing: true,
                RequestFeedback: true,
              },
            },
          },
        ],
      }),
      JSON.stringify({
        type: "CHECKPOINT",
        step_index: 2,
        status: "DONE",
        created_at: "2026-12-01T10:01:00.000Z",
        input_tokens: 60_000,
        cache_read_tokens: 32_000,
        output_tokens: 18_000,
      }),
      JSON.stringify({
        type: "ERROR_MESSAGE",
        step_index: 3,
        created_at: "2026-12-01T10:02:00.000Z",
        error: "Attempt 1 failed: 429 Rate limit exceeded, retrying...",
      }),
      JSON.stringify({
        type: "ERROR_MESSAGE",
        step_index: 3,
        created_at: "2026-12-01T10:02:05.000Z",
        error: "Attempt 2 failed: 503 Service unavailable, retrying...",
      }),
    ].join("\n") + "\n";

  writeFileSync(transcriptPath, chunk1, "utf8");

  writeFileSync(
    join(brainDir, "implementation_plan.md"),
    "# Refactor Plan\n\n## Goals\nMake telemetry rock solid.\n",
    "utf8",
  );
  writeFileSync(
    join(brainDir, "implementation_plan.md.metadata.json"),
    JSON.stringify({
      artifactType: "ARTIFACT_TYPE_IMPLEMENTATION_PLAN",
      summary: "Telemetry refactor plan",
      UserFacing: true,
      RequestFeedback: true,
      updatedAt: "2026-12-01T10:01:30.000Z",
    }),
    "utf8",
  );
  writeFileSync(join(stepsDir, "output.txt"), "command output ok", "utf8");
  writeFileSync(join(brainDir, "mockup.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  writeFileSync(
    join(subagentsDir, "sub_1.json"),
    JSON.stringify({
      conversationId: "sub_1",
      subagentDescriptor: { typeName: "research", role: "Code Researcher" },
      state: "SUBAGENT_STATE_ALIVE",
      spawnStepIndex: 1,
      workspaceUris: ["file:///work/acme-app"],
    }),
    "utf8",
  );

  writeFileSync(
    join(messagesDir, "msg_1.json"),
    JSON.stringify({
      id: "msg_1",
      sender: "timer_agent",
      renderDetails: { messageTitle: "Cron wake" },
      content: "Triggered check on schedule task_99",
      timestamp: "2026-12-01T10:02:10.000Z",
      priority: "normal",
    }),
    "utf8",
  );

  const first = await readThreadLocalTelemetry(convId, { appDataDir: root });
  assert.equal(first.exists, true);
  assert.equal(first.usage.model, "gemini-3.5-pro");
  assert.equal(first.usage.stepsCount, 1);
  assert.equal(first.usage.totalInputTokens, 10_000);
  assert.equal(first.usage.totalCacheReadTokens, 40_000);
  assert.equal(first.usage.compactionCount, 1);
  assert.equal(first.usage.checkpoints.length, 1);
  assert.equal(first.usage.checkpoints[0].beforeTokens, 92_000);
  assert.equal(first.usage.checkpoints[0].outputTokens, 18_000);
  assert.equal(first.usage.retryCount, 2);
  assert.equal(first.usage.activeRetry?.attempt, 2);
  assert.match(first.usage.activeRetry?.error ?? "", /503 Service unavailable/);
  assert.equal(first.planFallback.steps.length, 2);
  assert.equal(first.subagents.length, 1);
  assert.equal(first.subagents[0].role, "Code Researcher");
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].title, "Cron wake");

  const planArtifact = first.artifacts.find((a) => a.relativePath === "implementation_plan.md");
  assert.ok(planArtifact);
  assert.equal(planArtifact.kind, "plan");
  assert.equal(planArtifact.userFacing, true);
  assert.equal(planArtifact.requestFeedback, true);
  assert.ok(first.artifacts.some((a) => a.kind === "image" && a.relativePath === "mockup.png"));
  assert.ok(first.artifacts.some((a) => a.kind === "step-output"));

  // Append a recovery PLANNER_RESPONSE that drops cache sharply -> clears activeRetry and logs cacheDrop
  const chunk2 =
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 4,
      created_at: "2026-12-01T10:03:00.000Z",
      input_tokens: 9_000,
      cache_read_tokens: 2_000,
      output_tokens: 450,
    }) + "\n";
  writeFileSync(transcriptPath, chunk1 + chunk2, "utf8");

  const second = await readThreadLocalTelemetry(convId, { appDataDir: root });
  assert.equal(second.usage.stepsCount, 2);
  assert.equal(second.usage.activeRetry, null);
  assert.equal(second.usage.cacheDrops.length, 1);
  assert.equal(second.usage.cacheDrops[0].prevCacheRead, 40_000);
  assert.equal(second.usage.cacheDrops[0].nextCacheRead, 2_000);

  // Truncate/rewrite transcript cleanly -> offsets reset and recount accurately
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 1,
      input_tokens: 200,
      cache_read_tokens: 100,
      output_tokens: 50,
    }) + "\n",
    "utf8",
  );
  const third = await readThreadLocalTelemetry(convId, { appDataDir: root });
  assert.equal(third.usage.stepsCount, 1);
  assert.equal(third.usage.totalInputTokens, 200);
  assert.equal(third.usage.compactionCount, 0);
});

test("readThreadArtifactPreview enforces brain containment and previews text, truncation, and images", async (t) => {
  const { root, convId, brainDir } = setupTempAgyRoot(t);
  writeFileSync(join(brainDir, "report.md"), "# Hello Report\nLine 2\n", "utf8");
  writeFileSync(join(brainDir, "huge.txt"), "A".repeat(600 * 1024), "utf8");
  writeFileSync(join(brainDir, "shot.png"), Buffer.from("fake-png-bytes"));
  writeFileSync(join(root, "secret.txt"), "should-not-escape", "utf8");

  const md = readThreadArtifactPreview(convId, "report.md", "text", { appDataDir: root });
  assert.equal(md.ok, true);
  assert.equal(md.truncated, false);
  assert.match(md.content ?? "", /Hello Report/);

  const huge = readThreadArtifactPreview(convId, "huge.txt", "text", { appDataDir: root });
  assert.equal(huge.ok, true);
  assert.equal(huge.truncated, true);
  assert.ok((huge.content?.length ?? 0) <= 512 * 1024);

  const img = readThreadArtifactPreview(convId, "shot.png", "image", { appDataDir: root });
  assert.equal(img.ok, true);
  assert.equal(img.mimeType, "image/png");
  assert.ok(img.content?.startsWith("data:image/png;base64,"));

  const traversal = readThreadArtifactPreview(convId, "../../secret.txt", "text", {
    appDataDir: root,
  });
  assert.equal(traversal.ok, false);
  assert.equal(traversal.content, null);
});

test("enrichSubagentsFromSqlite downgrades settled standby subagents from SUBAGENT_STATE_ALIVE to IDLE and tracks kills", async (t) => {
  const { DatabaseSync } = await import("node:sqlite");
  const { root, convId, subagentsDir } = setupTempAgyRoot(t);

  for (const [id, state, role] of [
    ["sub_idle", "SUBAGENT_STATE_ALIVE", "Idle Auditor"],
    ["sub_running", "SUBAGENT_STATE_ALIVE", "Active Runner"],
    ["sub_killed", "SUBAGENT_STATE_KILLED", "Killed Worker"],
  ]) {
    writeFileSync(
      join(subagentsDir, `${id}.json`),
      JSON.stringify({
        conversationId: id,
        subagentDescriptor: { typeName: "self", role },
        state,
        spawnStepIndex: 10,
        workspaceUris: ["file:///work/acme-app"],
      }),
      "utf8",
    );
  }

  const db = new DatabaseSync(join(root, "conversation_summaries.db"));
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      step_count INTEGER,
      not_fully_idle INTEGER,
      killed INTEGER,
      agent_name TEXT,
      parent_conversation_id TEXT
    );
  `);
  const insert = db.prepare(
    "INSERT INTO conversation_summaries (conversation_id, title, step_count, not_fully_idle, killed, agent_name, parent_conversation_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run("sub_idle", "Idle Auditor", 42, 0, 0, "self", convId);
  insert.run("sub_running", "Active Runner", 7, 1, 0, "self", convId);
  insert.run("sub_killed", "Killed Worker", 12, 0, 1, "self", convId);
  db.close();

  const snapshot = await readThreadLocalTelemetry(convId, { appDataDir: root });
  const byId = new Map(snapshot.subagents.map((s) => [s.conversationId, s]));

  const idleEntry = byId.get("sub_idle");
  assert.equal(idleEntry?.state, "IDLE");
  assert.equal(idleEntry?.notFullyIdle, false);
  assert.equal(idleEntry?.killed, false);
  assert.equal(idleEntry?.stepCount, 42);
  assert.equal(isNativeSubagentActive(idleEntry), false);

  const runningEntry = byId.get("sub_running");
  assert.equal(runningEntry?.state, "SUBAGENT_STATE_ALIVE");
  assert.equal(runningEntry?.notFullyIdle, true);
  assert.equal(isNativeSubagentActive(runningEntry), true);

  const killedEntry = byId.get("sub_killed");
  assert.equal(killedEntry?.state, "KILLED");
  assert.equal(killedEntry?.killed, true);
  assert.equal(isNativeSubagentKilled(killedEntry), true);
  assert.equal(isNativeSubagentActive(killedEntry), false);
});
