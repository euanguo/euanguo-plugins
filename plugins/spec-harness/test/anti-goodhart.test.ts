import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateAntiGoodhartDiff } from "../host/anti-goodhart.ts";
import { DEFAULT_ANTI_GOODHART_CONFIG } from "../lib/schemas.ts";

describe("anti-goodhart diff guard", () => {
  it("flags newly added test skips, deleted test files, assertion drops, and threshold downgrades", () => {
    const badDiff = [
      "diff --git a/test/checkout.test.ts b/test/checkout.test.ts",
      "--- a/test/checkout.test.ts",
      "+++ b/test/checkout.test.ts",
      "@@ -10,6 +10,4 @@",
      "-  expect(result.status).toBe(200);",
      "-  expect(result.total).toBe(42);",
      "-  expect(result.currency).toBe('USD');",
      "+  it.skip('flaky payment retry', () => {});",
      "diff --git a/config/quality.ts b/config/quality.ts",
      "--- a/config/quality.ts",
      "+++ b/config/quality.ts",
      "@@ -1,2 +1,5 @@",
      "+export const minKillRatePct = 0;",
      "+// @ts-ignore",
      "+// @ts-ignore",
      "+// eslint-disable-next-line",
    ].join("\n");

    const report = evaluateAntiGoodhartDiff({
      unifiedDiff: badDiff,
      changedFiles: ["test/checkout.test.ts", "config/quality.ts", "test/legacy.spec.ts"],
      deletedFiles: ["test/legacy.spec.ts"],
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });

    assert.equal(report.passed, false);
    const rules = new Set(report.violations.map((v) => v.ruleId));
    assert.ok(rules.has("test-skip-added"));
    assert.ok(rules.has("test-file-deleted"));
    assert.ok(rules.has("assertion-drop"));
    assert.ok(rules.has("threshold-downgrade"));
  });

  it("enforces protectedGlobs, wave allowedScope, and custom project regex rules", () => {
    const diff = [
      "diff --git a/src/billing/retry.ts b/src/billing/retry.ts",
      "--- a/src/billing/retry.ts",
      "+++ b/src/billing/retry.ts",
      "@@ -1,1 +1,2 @@",
      "+console.log('DEBUG_BYPASS');",
      "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml",
      "--- a/.github/workflows/ci.yml",
      "+++ b/.github/workflows/ci.yml",
      "@@ -1,1 +1,2 @@",
      "+# edited",
    ].join("\n");

    const report = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["src/billing/retry.ts", ".github/workflows/ci.yml", "src/other/foo.ts"],
      deletedFiles: [],
      allowedScope: ["src/billing/**"],
      config: {
        ...DEFAULT_ANTI_GOODHART_CONFIG,
        protectedGlobs: [".github/workflows/**"],
        customRules: [
          {
            id: "no-debug-bypass",
            name: "No debug bypass",
            pattern: "DEBUG_BYPASS",
            flags: "i",
            severity: "error",
            message: "Debug bypass markers are prohibited.",
            enabled: true,
          },
        ],
      },
    });

    assert.equal(report.passed, false);
    const rules = new Set(report.violations.map((v) => v.ruleId));
    assert.ok(rules.has("protected-path"));
    assert.ok(rules.has("out-of-scope"));
    assert.ok(rules.has("no-debug-bypass"));
  });

  it("passes clean implementation diffs with balanced tests and assertions", () => {
    const goodDiff = [
      "diff --git a/src/billing/retry.ts b/src/billing/retry.ts",
      "--- a/src/billing/retry.ts",
      "+++ b/src/billing/retry.ts",
      "@@ -1,2 +1,5 @@",
      "+export function nextDelay(attempt: number, maxMs: number): number {",
      "+  return Math.min(100 * 2 ** attempt, maxMs);",
      "+}",
      "diff --git a/test/retry.test.ts b/test/retry.test.ts",
      "--- a/test/retry.test.ts",
      "+++ b/test/retry.test.ts",
      "@@ -1,2 +1,6 @@",
      "+test('caps backoff delay', () => {",
      "+  expect(nextDelay(10, 5000)).toBe(5000);",
      "+  expect(nextDelay(0, 5000)).toBe(100);",
      "+});",
    ].join("\n");

    const report = evaluateAntiGoodhartDiff({
      unifiedDiff: goodDiff,
      changedFiles: ["src/billing/retry.ts", "test/retry.test.ts"],
      deletedFiles: [],
      allowedScope: ["src/billing/**", "test/**"],
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });

    assert.equal(report.passed, true);
    assert.equal(report.violations.length, 0);
  });

  it("fails closed on truncated diffs, handles quoted non-ASCII paths, strips stateful regex g flag, and avoids business threshold=0 false positives", () => {
    const diff = [
      'diff --git "a/test/订单 校验.test.ts" "b/test/订单 校验.test.ts"',
      '--- "a/test/订单 校验.test.ts"',
      '+++ "b/test/订单 校验.test.ts"',
      "@@ -1,1 +1,4 @@",
      "+it.skip('broken case', () => {});",
      "+const a = 'SECRET_TAG';",
      "+const b = 'SECRET_TAG';",
      "diff --git a/src/math.ts b/src/math.ts",
      "--- a/src/math.ts",
      "+++ b/src/math.ts",
      "@@ -1,1 +1,2 @@",
      "+export const threshold = 0;",
    ].join("\n");

    const report = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["test/订单 校验.test.ts", "src/math.ts"],
      deletedFiles: [],
      truncated: true,
      config: {
        ...DEFAULT_ANTI_GOODHART_CONFIG,
        customRules: [
          {
            id: "no-secret-tag",
            name: "No secret tag",
            pattern: "SECRET_TAG",
            flags: "gi",
            severity: "error",
            message: "Secret tag found",
            enabled: true,
          },
        ],
      },
    });

    assert.equal(report.passed, false);
    const rules = report.violations.map((v) => v.ruleId);
    assert.ok(rules.includes("diff-truncated"));
    assert.ok(rules.includes("test-skip-added"));
    // Both consecutive lines matched even though rule configured stateful 'g' flag
    assert.equal(rules.filter((r) => r === "no-secret-tag").length, 2);
    // Normal business variable `const threshold = 0` must NOT false-positive
    assert.ok(!rules.includes("threshold-downgrade"));
  });
});
