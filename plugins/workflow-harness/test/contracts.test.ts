import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  WORKFLOW_ACTION_NAMES,
  WORKFLOW_ACTIONS,
  WORKFLOW_RPC_METHOD_NAMES,
  toRpcMethodName,
  workflowHarnessRpcContract } from "../lib/contracts.ts";
import {
  workflowHarnessHostContract,
  workflowHarnessHostSignals } from "../lib/host-contract.ts";
import { graph, humanGate } from "./support/fixtures.ts";

/**
 * The action registry is the single source for RPC, CLI, and UI. If a derived
 * name collides or a payload drifts, this test fails before a handler exists.
 */

describe("single-source action registry", () => {
  it("exposes every orthogonal action exactly once", () => {
    assert.equal(WORKFLOW_ACTION_NAMES.length, 30);
    assert.equal(new Set(WORKFLOW_ACTION_NAMES).size, 30);
    for (const name of WORKFLOW_ACTION_NAMES) {
      const action = WORKFLOW_ACTIONS[name];
      assert.ok(action.summary.length > 0, name);
      assert.ok(action.cliPath.startsWith("workflow-harness "), name);
      assert.ok(
        ["read", "operator", "ui_only_human"].includes(action.access),
        name,
      );
      assert.ok(action.input !== undefined && action.output !== undefined, name);
    }
  });

  it("derives a collision-free RPC surface with zero duplicated schemas", () => {
    assert.equal(
      WORKFLOW_RPC_METHOD_NAMES.length,
      WORKFLOW_ACTION_NAMES.length,
    );
    assert.equal(
      new Set(WORKFLOW_RPC_METHOD_NAMES).size,
      WORKFLOW_RPC_METHOD_NAMES.length,
    );
    for (const name of WORKFLOW_ACTION_NAMES) {
      const rpcName = toRpcMethodName(name);
      assert.equal(
        workflowHarnessRpcContract[rpcName]?.input,
        WORKFLOW_ACTIONS[name].input,
        name,
      );
      assert.equal(
        workflowHarnessRpcContract[rpcName]?.output,
        WORKFLOW_ACTIONS[name].output,
        name,
      );
    }
    assert.ok(WORKFLOW_RPC_METHOD_NAMES.includes("presetList"));
    assert.ok(WORKFLOW_RPC_METHOD_NAMES.includes("runApproveGraph"));
    assert.ok(WORKFLOW_RPC_METHOD_NAMES.includes("gateAnswer"));
    assert.ok(WORKFLOW_RPC_METHOD_NAMES.includes("catalogList"));
    assert.ok(WORKFLOW_RPC_METHOD_NAMES.includes("policyDetectGates"));
  });

  it("validates preset.validate with a real graph", () => {
    const input = WORKFLOW_ACTIONS["preset.validate"].input.parse({
      graph: graph([humanGate("gate")], [], "gate") });
    assert.ok(input);
    const output = WORKFLOW_ACTIONS["preset.validate"].output.parse({
      ok: true,
      violations: [],
      warnings: [] });
    assert.equal(output.ok, true);
  });

  it("keeps catalog and gate detection read-only and strict", () => {
    assert.equal(WORKFLOW_ACTIONS["catalog.list"].access, "read");
    assert.equal(WORKFLOW_ACTIONS["policy.detect_gates"].access, "read");
    const catalog = WORKFLOW_ACTIONS["catalog.list"].input.parse({ includeOpenSpec: true, repoPath: "/repos/acme-app" });
    assert.equal(catalog.includeOpenSpec, true);
    assert.equal(
      WORKFLOW_ACTIONS["catalog.list"].input.safeParse({ projectId: "" }).success,
      false,
    );
    const detected = WORKFLOW_ACTIONS["policy.detect_gates"].output.parse({
      fast: ["npm test"], milestone: [], holdout: [], detectedFrom: ["package.json"] });
    assert.deepEqual(detected.fast, ["npm test"]);
  });

  it("accepts a global or a project policy update, never a half-specified one", () => {
    const action = WORKFLOW_ACTIONS["policy.update"];
    const global = {
      maxTotalNodes: 12, maxFanoutWidth: 4, maxLoopVisits: 3, maxCostUsd: 5,
      maxActiveDurationMin: 60, protectedGlobs: [], uiOnlyGateKinds: [], gates: {} };
    assert.equal(action.input.safeParse({ scope: "global", global }).success, true);
    assert.equal(action.input.safeParse({ projectId: "proj_sample0001", project: {} }).success, true);
    assert.equal(action.input.safeParse({ scope: "project", project: {} }).success, false);
    assert.equal(action.input.safeParse({ projectId: "proj_sample0001" }).success, false);
    assert.equal(action.input.safeParse({ global: { maxTotalNodes: 1 } }).success, false);
  });

  it("refuses a malformed graph hash on graph approval", () => {
    const action = WORKFLOW_ACTIONS["run.approve_graph"];
    assert.equal(
      action.input.safeParse({ runId: "run_one", graphHash: "not-a-hash" })
        .success,
      false,
    );
    assert.equal(
      action.input.safeParse({
        runId: "run_one",
        graphHash: "a".repeat(64) }).success,
      true,
    );
  });
});

describe("host contract", () => {
  it("covers every machine operation and stays strict", () => {
    const methods = Object.keys(workflowHarnessHostContract);
    assert.equal(methods.length, 25);
    assert.ok(methods.includes("deleteRepoPreset"));
    assert.ok(methods.includes("localCommitOnly"));
    assert.ok(methods.includes("hostJobStart"));
    assert.ok(methods.includes("openspecOp"));
    for (const method of methods) {
      assert.ok(method.length > 0);
    }
    const readData = workflowHarnessHostContract.readDataDirectory;
    assert.equal(readData.output.parse({ dataDir: "/repos/acme-app" }).dataDir, "/repos/acme-app");
    assert.equal(
      workflowHarnessHostContract.executeProjectGates.input.safeParse({
        repoPath: "/repos/acme-app",
        runId: "run_one",
        nodeExecId: "exec-one",
        tier: "fast",
        commands: ["npm test"],
        timeoutSec: 600 }).success,
      true,
    );
    assert.equal(
      workflowHarnessHostContract.executeProjectGates.input.safeParse({
        repoPath: "/repos/acme-app",
        runId: "run_one",
        nodeExecId: "exec-one",
        tier: "fast",
        commands: [],
        timeoutSec: 600 }).success,
      false,
    );
  });

  it("declares both long-job signal channels", () => {
    assert.deepEqual(Object.keys(workflowHarnessHostSignals), [
      "jobProgress",
      "gateProgress" ]);
    const progress = workflowHarnessHostSignals.gateProgress.payload.parse({
      runId: "run_one",
      nodeExecId: "exec-one",
      tier: "milestone",
      phase: "command",
      commandIndex: 1,
      commandCount: 3,
      command: "npm test",
      at: 1_700_000_000_000 });
    assert.equal(progress.tier, "milestone");
  });
});
