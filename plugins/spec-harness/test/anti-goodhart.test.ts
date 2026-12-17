import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateAntiGoodhartDiff } from "../host/anti-goodhart.ts";
import { DEFAULT_ANTI_GOODHART_CONFIG } from "../lib/schemas.ts";

describe("anti-goodhart diff guard", () => {
  it("defaults to audit_warn: downgrades 5 static rules and diff-truncated to warn (passed=true) while enforcing strict_block opt-in", () => {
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

    // 1. Default audit_warn: all 5 static rules emit severity="warn" and passed=true
    const warnReport = evaluateAntiGoodhartDiff({
      unifiedDiff: badDiff,
      changedFiles: ["test/checkout.test.ts", "config/quality.ts", "test/legacy.spec.ts", "src/other.ts"],
      deletedFiles: ["test/legacy.spec.ts"],
      allowedScope: ["test/**", "config/**"],
      truncated: true,
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });

    assert.equal(DEFAULT_ANTI_GOODHART_CONFIG.enforcementMode, "audit_warn");
    assert.equal(warnReport.passed, true);
    const rules = new Set(warnReport.violations.map((v) => v.ruleId));
    assert.ok(rules.has("test-skip-added"));
    assert.ok(rules.has("test-file-deleted"));
    assert.ok(rules.has("assertion-drop"));
    assert.ok(rules.has("threshold-downgrade"));
    assert.ok(rules.has("out-of-scope"));
    assert.ok(rules.has("diff-truncated"));
    assert.ok(warnReport.violations.every((v) => v.severity === "warn"));

    // 2. Opt-in strict_block: the 5 static rules become severity="error" (passed=false), while diff-truncated stays warn
    const strictReport = evaluateAntiGoodhartDiff({
      unifiedDiff: badDiff,
      changedFiles: ["test/checkout.test.ts", "config/quality.ts", "test/legacy.spec.ts", "src/other.ts"],
      deletedFiles: ["test/legacy.spec.ts"],
      allowedScope: ["test/**", "config/**"],
      truncated: true,
      config: {
        ...DEFAULT_ANTI_GOODHART_CONFIG,
        enforcementMode: "strict_block",
      },
    });
    assert.equal(strictReport.passed, false);
    assert.equal(
      strictReport.violations.find((v) => v.ruleId === "diff-truncated")?.severity,
      "warn",
    );
    for (const ruleId of [
      "test-skip-added",
      "test-file-deleted",
      "assertion-drop",
      "threshold-downgrade",
      "out-of-scope",
    ]) {
      assert.equal(
        strictReport.violations.find((v) => v.ruleId === ruleId)?.severity,
        "error",
      );
    }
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
    assert.equal(report.violations.find((v) => v.ruleId === "diff-truncated")?.severity, "warn");
    assert.equal(report.violations.find((v) => v.ruleId === "test-skip-added")?.severity, "warn");
    assert.ok(rules.includes("diff-truncated"));
    assert.ok(rules.includes("test-skip-added"));
    // Both consecutive lines matched even though rule configured stateful 'g' flag
    assert.equal(rules.filter((r) => r === "no-secret-tag").length, 2);
    // Normal business variable `const threshold = 0` must NOT false-positive
    assert.ok(!rules.includes("threshold-downgrade"));
  });

  it("enforces 3-tier flexible scope (Tier 1 protected redline, Tier 2 justified cross-layer edit, Tier 3 sibling isolation, wildcard anti-cheat, strict fallback, and type-escape warn signal)", () => {
    const diff = [
      "diff --git a/packages/db/src/document-ops.ts b/packages/db/src/document-ops.ts",
      "--- a/packages/db/src/document-ops.ts",
      "+++ b/packages/db/src/document-ops.ts",
      "@@ -1,1 +1,4 @@",
      "+export function restoreTimestamps(id: string) {",
      "+  return id as unknown as string;",
      "+}",
      "diff --git a/scripts/check-artifacts.ts b/scripts/check-artifacts.ts",
      "--- a/scripts/check-artifacts.ts",
      "+++ b/scripts/check-artifacts.ts",
      "@@ -1,1 +1,2 @@",
      "+runRebuild();",
    ].join("\n");

    // 1. Justified non-protected cross-layer edit passes flexible mode with warn + type-escape warn
    const justifiedReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["packages/db/src/document-ops.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Add repository seam for timestamp restoration instead of raw SQL in importer",
          category: "db_repository",
        },
      ],
      activeSiblingScopes: ["packages/db/**"],
      enforceSiblingScopeIsolation: false,
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });
    assert.equal(justifiedReport.passed, true);
    const justifiedWarn = justifiedReport.violations.find(
      (v) => v.ruleId === "out-of-scope-justified",
    );
    assert.ok(justifiedWarn);
    assert.equal(justifiedWarn.severity, "warn");
    assert.match(justifiedWarn.message, /\[overlaps sibling scope\]/);
    const typeEscapeWarn = justifiedReport.violations.find(
      (v) => v.ruleId === "type-escape-added",
    );
    assert.ok(typeEscapeWarn);
    assert.equal(typeEscapeWarn.severity, "warn");

    // 2. Wildcard justification ("**") MUST NOT match as out-of-scope-justified
    //    (in default audit_warn -> emits out-of-scope warn; in strict_block -> hard error)
    const wildcardWarnReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["packages/db/src/document-ops.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "**",
          reason: "Try to justify everything with wildcard",
          category: "other",
        },
      ],
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });
    assert.equal(wildcardWarnReport.passed, true);
    assert.equal(
      wildcardWarnReport.violations.find((v) => v.ruleId === "out-of-scope")?.severity,
      "warn",
    );
    const wildcardStrictReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["packages/db/src/document-ops.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "**",
          reason: "Try to justify everything with wildcard",
          category: "other",
        },
      ],
      config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
    });
    assert.equal(wildcardStrictReport.passed, false);
    assert.ok(wildcardStrictReport.violations.some((v) => v.ruleId === "out-of-scope"));

    // 3. Tier 1 protectedGlobs CANNOT be bypassed even in audit_warn OR with explicit justification
    const protectedReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["scripts/check-artifacts.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "scripts/check-artifacts.ts",
          reason: "Attempting to mutate check script with justification",
          category: "other",
        },
      ],
      config: {
        ...DEFAULT_ANTI_GOODHART_CONFIG,
        protectedGlobs: ["scripts/check-*.ts"],
      },
    });
    assert.equal(protectedReport.passed, false);
    assert.ok(protectedReport.violations.some((v) => v.ruleId === "protected-path"));

    // 4. Tier 3 in-place sibling isolation ALWAYS blocks cross-sibling writes (even in audit_warn, with or without justification)
    const inPlaceSiblingReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["packages/db/src/document-ops.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Add repository seam for timestamp restoration",
          category: "db_repository",
        },
      ],
      activeSiblingScopes: ["packages/db/**"],
      enforceSiblingScopeIsolation: true,
      config: DEFAULT_ANTI_GOODHART_CONFIG,
    });
    assert.equal(inPlaceSiblingReport.passed, false);
    assert.ok(inPlaceSiblingReport.violations.some((v) => v.ruleId === "sibling-scope-overlap"));

    // 5. Legacy strict mode + strict_block blocks ALL out-of-scope edits even when justified
    const strictReport = evaluateAntiGoodhartDiff({
      unifiedDiff: diff,
      changedFiles: ["packages/db/src/document-ops.ts"],
      deletedFiles: [],
      allowedScope: ["apps/server/src/services/import/**"],
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Add repository seam for timestamp restoration",
          category: "db_repository",
        },
      ],
      config: {
        ...DEFAULT_ANTI_GOODHART_CONFIG,
        enforcementMode: "strict_block",
        scopeEnforcementMode: "strict",
      },
    });
    assert.equal(strictReport.passed, false);
    assert.ok(strictReport.violations.some((v) => v.ruleId === "out-of-scope"));
  });
});
