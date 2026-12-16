import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type PlannedWaveInput,
  computeReadyWaveFrontier,
  parsePlanSubmissionText,
  scopesPotentiallyOverlap,
  stepDownConcurrencyOn429,
  validateWaveDag,
} from "../server/wave-dag.ts";
import type { WaveRecord } from "../lib/schemas.ts";

function wave(
  waveKey: string,
  extra: Partial<PlannedWaveInput> = {},
): PlannedWaveInput {
  return {
    waveKey,
    title: `Wave ${waveKey}`,
    dependsOn: [],
    executionMode: "serial",
    maxConcurrency: 1,
    taskItems: [`Task for ${waveKey}`],
    allowedScope: [],
    exemplars: [],
    negativeCases: [],
    verifyCommands: [],
    ...extra,
  };
}

describe("wave-dag", () => {
  it("topologically orders an acyclic DAG and groups frontier layers", () => {
    const res = validateWaveDag([
      wave("w4", { dependsOn: ["w2", "w3"] }),
      wave("w2", {
        dependsOn: ["w1"],
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/api/**"],
      }),
      wave("w3", {
        dependsOn: ["w1"],
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/ui/**"],
      }),
      wave("w1", { executionMode: "serial", allowedScope: ["src/shared/**"] }),
    ]);

    assert.equal(res.ok, true);
    assert.deepEqual(
      res.orderedWaves.map((w) => w.waveKey),
      ["w1", "w2", "w3", "w4"],
    );
    assert.deepEqual(res.layers, [["w1"], ["w2", "w3"], ["w4"]]);
  });

  it("rejects cyclic dependencies, self-loops, and unknown dependencies", () => {
    const cycle = validateWaveDag([
      wave("w1", { dependsOn: ["w2"] }),
      wave("w2", { dependsOn: ["w1"] }),
    ]);
    assert.equal(cycle.ok, false);
    assert.match(cycle.errors.join(" "), /Cyclic dependency/i);

    const dangling = validateWaveDag([
      wave("w1", { dependsOn: ["w99"] }),
      wave("w2", { dependsOn: ["w2"] }),
    ]);
    assert.equal(dangling.ok, false);
    assert.match(dangling.errors.join(" "), /unknown dependency/i);
    assert.match(dangling.errors.join(" "), /depend on itself/i);

    const invalidKey = validateWaveDag([wave("a/b")]);
    assert.equal(invalidKey.ok, false);
    assert.match(invalidKey.errors.join(" "), /Invalid waveKey/i);
  });

  it("blocks concurrent parallel_slices waves with overlapping or empty allowedScope", () => {
    assert.equal(scopesPotentiallyOverlap("src/billing/**", "src/billing/retry.ts"), true);
    assert.equal(scopesPotentiallyOverlap("src/billing/**", "src/auth/**"), false);

    const overlap = validateWaveDag([
      wave("w1", {
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/billing/**"],
      }),
      wave("w2", {
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/billing/checkout.ts"],
      }),
    ]);
    assert.equal(overlap.ok, false);
    assert.equal(overlap.scopeOverlaps.length, 1);

    const emptyScope = validateWaveDag([
      wave("w1", { executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: [] }),
      wave("w2", {
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/ui/**"],
      }),
    ]);
    assert.equal(emptyScope.ok, false);
    assert.match(emptyScope.errors.join(" "), /non-empty disjoint allowedScope/i);

    // Same scope IS allowed when waves are ordered by dependsOn
    const ordered = validateWaveDag([
      wave("w1", {
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/billing/**"],
      }),
      wave("w2", {
        dependsOn: ["w1"],
        executionMode: "parallel_slices",
        maxConcurrency: 2,
        allowedScope: ["src/billing/checkout.ts"],
      }),
    ]);
    assert.equal(ordered.ok, true);
  });

  it("coerces serial/exclusive_singleton concurrency to 1 and parses valid JSON fallback fail-closed", () => {
    const res = validateWaveDag([
      wave("w1", { executionMode: "exclusive_singleton", maxConcurrency: 4 }),
    ]);
    assert.equal(res.ok, true);
    assert.equal(res.orderedWaves[0]?.maxConcurrency, 1);

    const parsed = parsePlanSubmissionText(
      `Here is the DAG:\n\`\`\`json\n${JSON.stringify({
        summary: "Two-stage foundation and UI split",
        waves: [
          { waveKey: "w1", title: "Schemas", allowedScope: ["lib/**"], taskItems: ["Add schemas"] },
        ],
      })}\n\`\`\``,
    );
    assert.ok(parsed);
    assert.equal(parsed.waves.length, 1);

    // Ambiguous multiple blocks rejected fail-closed
    const ambiguous = parsePlanSubmissionText(
      '```json\n{"summary":"First plan","waves":[{"waveKey":"w1","title":"A"}]}\n```\n```json\n{"summary":"Second plan","waves":[{"waveKey":"w1","title":"B"}]}\n```',
    );
    assert.equal(ambiguous, null);
  });

  const makeWaveRecord = (
    seq: number,
    waveKey: string,
    overrides: Partial<WaveRecord> = {},
  ): WaveRecord => ({
    id: `wave_${waveKey}`,
    runId: "run_dag_1",
    seq,
    waveKey,
    title: `Wave ${waveKey}`,
    dependsOn: [],
    executionMode: "serial",
    maxConcurrency: 1,
    taskItems: [],
    allowedScope: [],
    exemplars: [],
    negativeCases: [],
    verifyCommands: [],
    status: "pending",
    threadId: null,
    checkpointId: null,
    worktreePath: null,
    branchName: null,
    baseSha: null,
    mergedSha: null,
    mergeStatus: "none",
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    attemptedCandidateIds: [],
    lastActivityAt: null,
    lastSideEffectHash: null,
    stalledAt: null,
    fastGate: null,
    diffGuard: null,
    summary: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });

  it("computes Dynamic Frontier DAG batches, respects scope/serial exclusivity, and steps down concurrency on 429", () => {
    assert.equal(stepDownConcurrencyOn429(4), 2);
    assert.equal(stepDownConcurrencyOn429(3), 2);
    assert.equal(stepDownConcurrencyOn429(2), 1);
    assert.equal(stepDownConcurrencyOn429(1), 1);

    const w1 = makeWaveRecord(1, "w1", { status: "passed", allowedScope: ["src/core/**"] });
    const w2 = makeWaveRecord(2, "w2", {
      dependsOn: ["w1"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/api/**"],
    });
    const w3 = makeWaveRecord(3, "w3", {
      dependsOn: ["w1"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/ui/**"],
    });
    const w4 = makeWaveRecord(4, "w4", {
      dependsOn: ["w2"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/docs/**"],
    });

    // Two disjoint parallel slices ready -> dispatches both in worktrees
    const f1 = computeReadyWaveFrontier({
      waves: [w1, w2, w3, w4],
      effectiveConcurrency: 4,
      enableParallelWorktrees: true,
    });
    assert.equal(f1.useWorktree, true);
    assert.deepEqual(
      f1.readyToDispatch.map((w) => w.waveKey),
      ["w2", "w3"],
    );

    // Dynamic Frontier unlock: once w2 passes while w3 is still running in worktree, w4 unlocks immediately!
    const f2 = computeReadyWaveFrontier({
      waves: [
        w1,
        { ...w2, status: "passed" },
        { ...w3, status: "running", worktreePath: "/work/wt/w3" },
        w4,
      ],
      effectiveConcurrency: 2,
      enableParallelWorktrees: true,
    });
    assert.equal(f2.useWorktree, true);
    assert.deepEqual(
      f2.readyToDispatch.map((w) => w.waveKey),
      ["w4"],
    );

    // Single retried slice with preserved worktree still uses worktree mode!
    const fRetry = computeReadyWaveFrontier({
      waves: [
        w1,
        { ...w2, status: "pending", worktreePath: "/work/wt/w2" },
        { ...w3, status: "passed" },
      ],
      effectiveConcurrency: 2,
      enableParallelWorktrees: true,
    });
    assert.equal(fRetry.useWorktree, true);
    assert.deepEqual(
      fRetry.readyToDispatch.map((w) => w.waveKey),
      ["w2"],
    );
  });

  it("supports parallelIsolation auto/in_place/worktree modes, per-wave isolationHint, and Frontier Barrier for in_place slices", () => {
    const w1Clean = makeWaveRecord(1, "w1", {
      executionMode: "serial",
      status: "passed",
      allowedScope: ["src/shared/**"],
    });
    const w2 = makeWaveRecord(2, "w2", {
      dependsOn: ["w1"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/api/**"],
    });
    const w3 = makeWaveRecord(3, "w3", {
      dependsOn: ["w1"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/ui/**"],
    });
    const w4 = makeWaveRecord(4, "w4", {
      dependsOn: ["w2"],
      executionMode: "parallel_slices",
      maxConcurrency: 3,
      allowedScope: ["src/docs/**"],
    });

    // 1. P0-R2-1 Fail-Closed default: auto without explicit in_place hint defaults to worktree (strict OS per-slice isolation)
    const fAutoDefault = computeReadyWaveFrontier({
      waves: [w1Clean, w2, w3, w4],
      effectiveConcurrency: 4,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
      track: "standard",
    });
    assert.equal(fAutoDefault.useWorktree, true);
    assert.equal(fAutoDefault.useInPlaceParallel, false);
    assert.deepEqual(
      fAutoDefault.readyToDispatch.map((w) => w.waveKey),
      ["w2", "w3"],
    );

    // 1b. auto on standard WITH Planner isolationHint="in_place" chooses in_place parallel (zero worktree overhead)
    const fAutoHintInPlace = computeReadyWaveFrontier({
      waves: [w1Clean, { ...w2, isolationHint: "in_place" }, { ...w3, isolationHint: "in_place" }, w4],
      effectiveConcurrency: 4,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
      track: "standard",
    });
    assert.equal(fAutoHintInPlace.useInPlaceParallel, true);
    assert.equal(fAutoHintInPlace.useWorktree, false);
    assert.deepEqual(
      fAutoHintInPlace.readyToDispatch.map((w) => w.waveKey),
      ["w2", "w3"],
    );

    // 1c. auto on strict ALWAYS chooses worktree when worktrees enabled (even if waves hint in_place)
    const fStrictAuto = computeReadyWaveFrontier({
      waves: [w1Clean, { ...w2, isolationHint: "in_place" }, { ...w3, isolationHint: "in_place" }, w4],
      effectiveConcurrency: 4,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
      track: "strict",
    });
    assert.equal(fStrictAuto.useWorktree, true);
    assert.equal(fStrictAuto.useInPlaceParallel, false);

    // 2. Frontier Barrier: while w3 is still running in_place, w4 waits (no partial-frontier mixing)
    const fBarrier = computeReadyWaveFrontier({
      waves: [
        w1Clean,
        { ...w2, status: "passed", isolationMode: "in_place" },
        { ...w3, status: "running", isolationMode: "in_place" },
        w4,
      ],
      effectiveConcurrency: 4,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
    });
    assert.equal(fBarrier.useInPlaceParallel, true);
    assert.deepEqual(fBarrier.readyToDispatch, []);

    // 3. Explicit in_place works even when enableParallelWorktrees=false
    const fExplicitInPlace = computeReadyWaveFrontier({
      waves: [
        makeWaveRecord(1, "w1a", { executionMode: "parallel_slices", allowedScope: ["src/a/**"] }),
        makeWaveRecord(2, "w1b", { executionMode: "parallel_slices", allowedScope: ["src/b/**"] }),
      ],
      effectiveConcurrency: 2,
      enableParallelWorktrees: false,
      parallelIsolation: "in_place",
    });
    assert.equal(fExplicitInPlace.useInPlaceParallel, true);
    assert.equal(fExplicitInPlace.useWorktree, false);
    assert.equal(fExplicitInPlace.readyToDispatch.length, 2);

    // 4. Per-wave isolationHint="worktree" overrides sibling in_place hint under auto
    const fHintWorktree = computeReadyWaveFrontier({
      waves: [
        w1Clean,
        { ...w2, isolationHint: "worktree" },
        { ...w3, isolationHint: "in_place" },
      ],
      effectiveConcurrency: 2,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
      track: "standard",
    });
    assert.equal(fHintWorktree.useWorktree, true);
    assert.equal(fHintWorktree.useInPlaceParallel, false);
  });
});
