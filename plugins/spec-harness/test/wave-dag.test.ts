import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type PlannedWaveInput,
  parsePlanSubmissionText,
  scopesPotentiallyOverlap,
  validateWaveDag,
} from "../server/wave-dag.ts";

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
});
