import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyToolCall, inferAntigravityToolName } from "../lib/dialect.ts";
import { createTelemetryBridgeEnricher } from "../lib/telemetry-bridge.ts";

test("dialect recognizes update_steps, enter_plan_mode, and exit_plan_mode structurally and presents them cleanly", () => {
  assert.equal(
    inferAntigravityToolName({ rawInput: { steps: [{ title: "Step 1", status: "done" }] } }),
    "update_steps",
  );
  assert.equal(
    inferAntigravityToolName({ rawInput: { plan: "# Plan\nDetails" } }),
    "exit_plan_mode",
  );
  assert.equal(
    inferAntigravityToolName({
      title: "enter_plan_mode",
      rawInput: { reason: "Design review needed" },
    }),
    "enter_plan_mode",
  );

  const planStepsCard = classifyToolCall(
    {
      title: "update_steps",
      rawInput: {
        steps: [
          { title: "Scan DB", status: "done" },
          { title: "Render Card", status: "in_progress" },
        ],
      },
    },
    {},
  );
  assert.equal(planStepsCard.kind, "tool_use");
  assert.match(planStepsCard.presentation?.title ?? "", /1\/2/);

  const enterPlan = classifyToolCall(
    {
      title: "enter_plan_mode",
      rawInput: { reason: "Large refactor" },
    },
    {},
  );
  assert.equal(enterPlan.kind, "tool_use");
  assert.match(enterPlan.presentation?.label?.completed ?? "", /Entered plan mode/i);
  assert.match(enterPlan.presentation?.title ?? "", /Large refactor/);

  const exitPlan = classifyToolCall(
    {
      title: "exit_plan_mode",
      rawInput: { plan: "# Final Architecture\nBody" },
    },
    {},
  );
  assert.equal(exitPlan.kind, "tool_use");
  assert.match(exitPlan.presentation?.title ?? "", /Final Architecture/);
});

test("telemetry bridge enricher stays strictly silent unless enrichNativeBridgeDeltas is explicitly enabled", (t) => {
  const root = mkdtempSync(join(tmpdir(), "agy-bridge-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const convId = "33333333-4444-5555-6666-777777777777";
  const logsDir = join(root, "brain", convId, ".system_generated", "logs");
  mkdirSync(logsDir, { recursive: true });
  const transcriptPath = join(logsDir, "transcript.jsonl");
  writeFileSync(transcriptPath, "", "utf8");

  const enricher = createTelemetryBridgeEnricher({ home: root });
  t.after(() => enricher.dispose());

  // 1. Thread with enrichNativeBridgeDeltas = false (default) stays completely unchanged
  enricher.handleInboundRequest({
    method: "thread/start",
    params: {
      threadId: "thr_silent",
      providerThreadId: convId,
      options: {
        envVars: { BB_ANTIGRAVITY_APP_DATA_DIR: root },
        providerOptions: { enrichNativeBridgeDeltas: false },
      },
    },
  });
  const silentMsg = {
    method: "thread/delta",
    params: {
      threadId: "thr_silent",
      deltas: [
        {
          kind: "item.open",
          item: { type: "tool", tool: "update_steps", args: { steps: [{ title: "A", status: "done" }] } },
        },
      ],
    },
  };
  assert.equal(enricher.processStdoutMessage(silentMsg), false);
  assert.equal(silentMsg.params.deltas[0].item.type, "tool");

  // 2. Thread with enrichNativeBridgeDeltas = true upgrades planSteps and emits usage/retry deltas
  enricher.handleInboundRequest({
    method: "thread/start",
    params: {
      threadId: "thr_live",
      providerThreadId: convId,
      options: {
        envVars: { BB_ANTIGRAVITY_APP_DATA_DIR: root },
        providerOptions: { enrichNativeBridgeDeltas: true },
      },
    },
  });

  writeFileSync(
    transcriptPath,
    [
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 1,
        input_tokens: 1500,
        cache_read_tokens: 900,
        output_tokens: 200,
      }),
      JSON.stringify({
        type: "ERROR_MESSAGE",
        step_index: 2,
        error: "Temporary 503 error",
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const liveMsg = {
    method: "thread/delta",
    params: {
      threadId: "thr_live",
      deltas: [
        {
          kind: "item.open",
          item: {
            type: "tool",
            tool: "update_steps",
            args: { steps: [{ title: "Run build", status: "in_progress" }] },
          },
        },
      ],
    },
  };
  assert.equal(enricher.processStdoutMessage(liveMsg), true);
  assert.equal(liveMsg.params.deltas[0].item.type, "planSteps");
  assert.equal(liveMsg.params.deltas[0].item.steps[0].status, "active");
  assert.ok(
    liveMsg.params.deltas.some(
      (d) => d.kind === "usage" && d.last.inputTokens === 1500 && d.last.cacheReadInputTokens === 900 && d.modelContextWindow === null,
    ),
  );
  assert.equal(
    liveMsg.params.deltas.some((d) => d.kind === "provider.error"),
    false,
    "transient retries are left to native agy acp (v1.5.13+) and read-only Artifacts telemetry",
  );
});
