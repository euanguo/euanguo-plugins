import type {
  AcceptanceVerdict,
  AcceptBenchmarkReport,
  BenchmarkRequirement,
} from "../domain/index.ts";

/**
 * Pure fail-closed benchmark requirement evaluator shared by upstream and
 * downstream acceptance runners. Returns FAIL only for regressions or missing
 * required improvement; insufficient/ambiguous evidence yields BLOCKED.
 */
export function evaluateBenchmarkRequirement(
  requirement: BenchmarkRequirement,
  benchmark: AcceptBenchmarkReport | undefined,
): {
  readonly ok: boolean;
  readonly verdict: AcceptanceVerdict;
  readonly reasons: readonly string[];
} {
  if (benchmark === undefined) {
    return {
      ok: false,
      verdict: "BLOCKED",
      reasons: [`benchmark report missing for scenario requiring metric '${requirement.metric}'`],
    };
  }
  const reasons: string[] = [];
  let failed = false;
  if (benchmark.metric !== undefined && benchmark.metric !== requirement.metric) {
    reasons.push(
      `benchmark metric mismatch: expected '${requirement.metric}', got '${benchmark.metric}'`,
    );
  }
  if (benchmark.direction !== undefined && benchmark.direction !== requirement.direction) {
    reasons.push(
      `benchmark direction mismatch: expected '${requirement.direction}', got '${benchmark.direction}'`,
    );
  }
  if (benchmark.samples < requirement.minSamples) {
    reasons.push(
      `insufficient benchmark samples: got ${benchmark.samples}, require >= ${requirement.minSamples}`,
    );
  }
  if (requirement.maxSpreadPct !== undefined) {
    if (benchmark.spreadPct === undefined) {
      reasons.push(`benchmark spreadPct missing (maxSpreadPct=${requirement.maxSpreadPct})`);
    } else if (benchmark.spreadPct > requirement.maxSpreadPct) {
      reasons.push(
        `benchmark spreadPct ${benchmark.spreadPct} exceeds maxSpreadPct ${requirement.maxSpreadPct}`,
      );
    }
  }
  if (benchmark.status === "inconclusive") {
    reasons.push("benchmark status is inconclusive");
  }
  if (benchmark.status === "slower") {
    failed = true;
    reasons.push("benchmark regression: status is slower");
  }
  if (benchmark.status === "unchanged" && requirement.allowUnchanged !== true) {
    failed = true;
    reasons.push("benchmark improvement required: status is unchanged");
  }
  if (reasons.length === 0) {
    return { ok: true, verdict: "PASS", reasons: [] };
  }
  return { ok: false, verdict: failed ? "FAIL" : "BLOCKED", reasons };
}
