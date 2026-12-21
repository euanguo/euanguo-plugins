import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  extractCanonicalTreeAnchor,
  type AcceptBenchmarkReport,
  type BenchmarkRequirement,
  type ExternalEvidenceReceipt,
} from "../belay-core/index.ts";
import { auditSkillDirectory } from "../belay-host/skills/scanner.ts";
import { hashArtifactFingerprint, hashCanonicalJson } from "../belay-host/support/hash.ts";
import { discoverBundledAtomicSkills } from "../host/bundled-skills.ts";
import { verifyTreeInvariant } from "../host/workspace-inspect.ts";
import { computeSdlcCoverage, parseSkillSdlcMetadata } from "../hooks/sdlc-coverage.ts";
import { evaluateRecipeReadiness } from "../hooks/recipe-readiness.ts";
import { BUILTIN_BELAY_RECIPES, findBuiltinRecipe } from "../lib/bb-policy.ts";
import { belayHostContract } from "../lib/host-contract.ts";
import { BELAY_ACTIONS } from "../lib/rpc-contracts.ts";
import { agentToolCaller, uiRpcCaller } from "../server/action-router.ts";
import { createBbHostRouter } from "../server/bb-adapters.ts";
import {
  applyBelayMigrationsToLocalDb,
  BELAY_BB_META_STATEMENTS,
  BELAY_BB_MIGRATIONS,
  BELAY_BB_V1_FROZEN_STATEMENTS,
  BELAY_BB_V2_STATEMENTS,
  BELAY_BB_V3_E2A_STATEMENTS,
  BELAY_BB_V4_E2B_STATEMENTS,
  BELAY_BB_V5_E3_STATEMENTS,
  BELAY_BB_V6_E4_STATEMENTS,
  BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
} from "../server/bb-sqlite-migrations.ts";
import {
  createBelayMentionProvider,
  formatSkillTriggerIndex,
  parseSkillIndexMentionId,
} from "../server/mention-provider.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  ALT_HASH,
  BASE_SHA,
  HEAD_SHA,
  REPO_PATH,
  ZERO_HASH,
  createFakeBb,
  createFakeHost,
  createFakeTimers,
  createMemorySqliteAdapter,
  makeFingerprint,
} from "./wave-e1b-helpers.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, "..");
const SKILLS_DIR = path.join(PLUGIN_ROOT, "skills");

const FROZEN_STATEMENT_HASHES = {
  v1: "a4debcd8179e68f761b016cc85e270a2acad9f02ae41120bb9ca1960df55243b",
  meta: "880a304f30d87235ec5787c1a335403cfe405d5c521edd4552cacda049641afc",
  v2: "d27987aec8d859139d7febacb5cf19a82f1b40330d85de2772dd3664723a9158",
  v3: "e960283acfd563804898f24c99e77196c7554a296f3a9c16b823451ac4b61637",
  v4: "8aa0cbb5cb7eda80e481f527ca52cdd74fa9b30d7cdde908c9b72b7a98d71b79",
  v5: "864598c25ea476b2adf73b9e10b4b4f5766108fbcdc61b2e2013802dcfb1e188",
} as const;

const BENCHMARK_REQUIREMENT: BenchmarkRequirement = {
  metric: "p95_ms",
  direction: "lower",
  minSamples: 5,
  maxSpreadPct: 10,
};

function statementHash(statements: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(statements)).digest("hex");
}

function columnNames(
  raw: ReturnType<typeof createMemorySqliteAdapter>["raw"],
  table: string,
): Set<string> {
  const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(cols.map((col) => col.name));
}

function benchmark(
  overrides: Partial<AcceptBenchmarkReport> = {},
): AcceptBenchmarkReport {
  return {
    status: "faster",
    samples: 5,
    medianMs: 100,
    spreadPct: 2,
    metric: "p95_ms",
    direction: "lower",
    ...overrides,
  };
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function initGitRepo(dir: string): string {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Belay Test"]);
  git(dir, ["config", "user.email", "belay-test@example.invalid"]);
  writeFileSync(path.join(dir, "README.md"), "# sample repo\n");
  writeFileSync(path.join(dir, "src.test.ts"), "export const ok = true;\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "init"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function listedSkill(
  name: string,
  rootDir: string,
  metadata?: Record<string, string>,
): {
  name: string;
  rootDir: string;
  entryPath: string;
  frontmatter: { name: string; description: string; metadata?: Record<string, string> };
  source: "builtin";
} {
  return {
    name,
    rootDir,
    entryPath: `${rootDir}/SKILL.md`,
    frontmatter: {
      name,
      description: `Description for ${name}`,
      ...(metadata !== undefined ? { metadata } : {}),
    },
    source: "builtin",
  };
}

function recipe(requiredSkills?: readonly string[], recommendedSkills?: readonly string[]) {
  return {
    ...(requiredSkills !== undefined ? { requiredSkills: [...requiredSkills] } : {}),
    ...(recommendedSkills !== undefined ? { recommendedSkills: [...recommendedSkills] } : {}),
  };
}

describe("Wave E4 SQLite v6 migrations", () => {
  it("supports legacy v1 -> v6, fresh v6, repeated options.db restarts, and frozen v1-v5 statement hashes", async () => {
    assert.equal(statementHash(BELAY_BB_V1_FROZEN_STATEMENTS), FROZEN_STATEMENT_HASHES.v1);
    assert.equal(statementHash(BELAY_BB_META_STATEMENTS), FROZEN_STATEMENT_HASHES.meta);
    assert.equal(statementHash(BELAY_BB_V2_STATEMENTS), FROZEN_STATEMENT_HASHES.v2);
    assert.equal(statementHash(BELAY_BB_V3_E2A_STATEMENTS), FROZEN_STATEMENT_HASHES.v3);
    assert.equal(statementHash(BELAY_BB_V4_E2B_STATEMENTS), FROZEN_STATEMENT_HASHES.v4);
    assert.equal(statementHash(BELAY_BB_V5_E3_STATEMENTS), FROZEN_STATEMENT_HASHES.v5);
    assert.equal(BELAY_BB_V6_E4_STATEMENTS.length, 5);
    assert.equal(BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length, 8);
    const v7 = BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length;
    const v6 = BELAY_BB_V6_E4_STATEMENTS.length;
    const total = BELAY_BB_MIGRATIONS.length;
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7), [
      ...BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
    ]);
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7 - v6, total - v7), [
      ...BELAY_BB_V6_E4_STATEMENTS,
    ]);

    const legacy = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        legacy.raw.exec(statement);
      }
      legacy.raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0001", REPO_PATH, "main", "Legacy session", "active", 100, 100);
      legacy.raw
        .prepare(
          `INSERT INTO belay_acceptance_scenarios
             (session_id, scenario_id, repo_path, title, expected_producer, required_checks_json,
              verdict, last_receipt_digest, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "ses_sample0001",
          "scn-legacy",
          REPO_PATH,
          "Legacy scenario",
          "e2e-smoke",
          JSON.stringify(["smoke-ok"]),
          "BLOCKED",
          null,
          100,
        );
      legacy.raw
        .prepare(
          `INSERT INTO belay_commits
             (commit_id, session_id, repo_path, branch, commit_sha, parent_sha, message, paths_json,
              gate_ledger_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "cmt_sample0001",
          "ses_sample0001",
          REPO_PATH,
          "main",
          HEAD_SHA,
          BASE_SHA,
          "legacy commit",
          JSON.stringify(["src/index.ts"]),
          null,
          100,
        );

      applyBelayMigrationsToLocalDb(legacy.db, BELAY_BB_MIGRATIONS);
      for (const col of ["seam", "catches_json", "misses_json", "benchmark_requirement_json"]) {
        assert.ok(columnNames(legacy.raw, "belay_acceptance_scenarios").has(col), `missing ${col}`);
      }
      assert.ok(columnNames(legacy.raw, "belay_commits").has("reversibility"));
      const scenarioRow = legacy.raw
        .prepare(
          `SELECT seam, catches_json, misses_json, benchmark_requirement_json
           FROM belay_acceptance_scenarios WHERE scenario_id = ?`,
        )
        .get("scn-legacy") as {
        seam: string | null;
        catches_json: string | null;
        misses_json: string | null;
        benchmark_requirement_json: string | null;
      };
      assert.equal(scenarioRow.seam, null);
      assert.equal(scenarioRow.catches_json, null);
      assert.equal(scenarioRow.misses_json, null);
      assert.equal(scenarioRow.benchmark_requirement_json, null);
      const commitRow = legacy.raw
        .prepare(`SELECT reversibility FROM belay_commits WHERE commit_id = ?`)
        .get("cmt_sample0001") as { reversibility: string | null };
      assert.equal(commitRow.reversibility, null);
      const migrationCount = legacy.raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(migrationCount.count), BELAY_BB_MIGRATIONS.length);
    } finally {
      legacy.raw.close();
    }

    const fresh = createMemorySqliteAdapter();
    try {
      applyBelayMigrationsToLocalDb(fresh.db, BELAY_BB_MIGRATIONS);
      assert.ok(columnNames(fresh.raw, "belay_acceptance_scenarios").has("benchmark_requirement_json"));
      assert.ok(columnNames(fresh.raw, "belay_commits").has("reversibility"));
      const count = fresh.raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
    } finally {
      fresh.raw.close();
    }

    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e4-mig-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime1 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime1.executeAction(
        "session.init",
        { title: "E4 restart", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      await runtime1.executeAction(
        "scenario.add",
        {
          sessionId: initRes.session.sessionId,
          scenarioId: "scn-restart",
          title: "Restart scenario",
          expectedProducer: "e2e-smoke",
          requiredChecks: ["smoke-ok"],
          seam: "restart-seam",
          catches: ["resumes cleanly"],
          misses: ["ignores stale receipts"],
          benchmarkRequirement: BENCHMARK_REQUIREMENT,
        },
        agentToolCaller({}),
      );
      runtime1.dispose();

      const runtime2 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
        timers: createFakeTimers().timers,
      });
      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);
      const persisted = runtime2.stores.ledger.getScenario(
        initRes.session.sessionId,
        "scn-restart",
      );
      assert.equal(persisted?.seam, "restart-seam");
      assert.deepEqual(persisted?.catches, ["resumes cleanly"]);
      assert.deepEqual(persisted?.benchmarkRequirement, BENCHMARK_REQUIREMENT);
      const count = raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
      runtime2.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E4 scenario contract and benchmark parity", () => {
  it("persists seam/catches/misses/benchmarkRequirement and rejects contract mutation", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e4-scenario-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E4 scenario", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const payload = {
        sessionId,
        scenarioId: "scn-contract",
        title: "Checkout contract",
        expectedProducer: "e2e-smoke",
        requiredChecks: ["smoke-ok", "no-drift"],
        seam: "checkout-boundary",
        catches: ["stale receipt", "partial write"],
        misses: ["offline replay"],
        benchmarkRequirement: BENCHMARK_REQUIREMENT,
      };
      const res = (await runtime.executeAction(
        "scenario.add",
        payload,
        agentToolCaller({}),
      )) as { scenario: Record<string, unknown> };
      assert.equal(res.scenario.seam, "checkout-boundary");
      assert.deepEqual(res.scenario.catches, ["stale receipt", "partial write"]);
      assert.deepEqual(res.scenario.misses, ["offline replay"]);
      assert.deepEqual(res.scenario.benchmarkRequirement, BENCHMARK_REQUIREMENT);

      const row = raw
        .prepare(
          `SELECT seam, catches_json, misses_json, benchmark_requirement_json
           FROM belay_acceptance_scenarios WHERE session_id = ? AND scenario_id = ?`,
        )
        .get(sessionId, "scn-contract") as {
        seam: string;
        catches_json: string;
        misses_json: string;
        benchmark_requirement_json: string;
      };
      assert.equal(row.seam, "checkout-boundary");
      assert.deepEqual(JSON.parse(row.catches_json), ["stale receipt", "partial write"]);
      assert.deepEqual(JSON.parse(row.misses_json), ["offline replay"]);
      assert.deepEqual(JSON.parse(row.benchmark_requirement_json), BENCHMARK_REQUIREMENT);

      for (const mutation of [
        { seam: "changed-seam" },
        { benchmarkRequirement: { ...BENCHMARK_REQUIREMENT, minSamples: 1 } },
        { requiredChecks: ["smoke-ok"] },
        { catches: ["stale receipt"] },
      ]) {
        await assert.rejects(
          () =>
            runtime.executeAction(
              "scenario.add",
              { ...payload, ...mutation },
              agentToolCaller({}),
            ),
          (err: { code?: string; message?: string }) =>
            err.code === "AUTHORITY_REQUIRED" &&
            /SCENARIO_CONTRACT_LOCKED/u.test(err.message ?? ""),
          `expected contract lock for ${JSON.stringify(mutation)}`,
        );
      }
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("fails closed for accept.run and signed accept.verify benchmark evidence", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e4-bench-"));
    const { raw, db } = createMemorySqliteAdapter();
    const fp = makeFingerprint();
    let nextRunBenchmark: AcceptBenchmarkReport | undefined;
    let nextVerifyBenchmark: AcceptBenchmarkReport | undefined;
    let nextVerifySignatureValid = true;
    let runCounter = 0;

    const buildReceipt = (scenarioId: string): ExternalEvidenceReceipt => ({
      scenarioId,
      producer: "e2e-smoke",
      candidateSha: HEAD_SHA,
      treeFingerprintDigest: hashArtifactFingerprint(fp),
      artifactDigest: ALT_HASH,
      controlPassed: true,
      checks: { "smoke-ok": true },
      durationMs: 5,
      ...(nextVerifyBenchmark !== undefined ? { benchmark: nextVerifyBenchmark } : {}),
    });
    const buildVerified = (scenarioId: string) => {
      const receipt = buildReceipt(scenarioId);
      return {
        receipt,
        receiptDigest: hashCanonicalJson(receipt),
        signatureValid: nextVerifySignatureValid,
        signatureReason: nextVerifySignatureValid ? null : ("INVALID_SIGNATURE" as const),
        candidateSha: HEAD_SHA,
        treeFingerprintDigest: receipt.treeFingerprintDigest,
        treeContentDigest: hashCanonicalJson(extractCanonicalTreeAnchor(fp)),
        expectedArtifactDigest: ALT_HASH,
      };
    };

    try {
      const fake = createFakeBb(dataDir);
      const host = createFakeHost({
        runRegisteredProducer: async () => {
          runCounter += 1;
          return {
            exitCode: 0,
            timedOut: false,
            durationMs: runCounter,
            report: {
              controlPassed: true,
              checks: { "smoke-ok": true },
              ...(nextRunBenchmark !== undefined ? { benchmark: nextRunBenchmark } : {}),
            },
            artifactDigest: ALT_HASH,
            preFp: fp,
            postFp: fp,
            drifted: false,
          };
        },
        verifySignedReceipt: async () => buildVerified("scn-bench-verify"),
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        registerSurfaces: false,
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E4 benchmark", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      for (const scenarioId of ["scn-bench-run", "scn-bench-verify"]) {
        await runtime.executeAction(
          "scenario.add",
          {
            sessionId,
            scenarioId,
            title: `Benchmark ${scenarioId}`,
            expectedProducer: "e2e-smoke",
            requiredChecks: ["smoke-ok"],
            benchmarkRequirement: BENCHMARK_REQUIREMENT,
          },
          agentToolCaller({}),
        );
      }

      const cases: readonly {
        readonly name: string;
        readonly report?: AcceptBenchmarkReport;
        readonly expected: "PASS" | "FAIL" | "BLOCKED";
      }[] = [
        { name: "missing", expected: "BLOCKED" },
        { name: "under-sampled", report: benchmark({ samples: 3 }), expected: "BLOCKED" },
        { name: "inconclusive", report: benchmark({ status: "inconclusive" }), expected: "BLOCKED" },
        { name: "spread-too-wide", report: benchmark({ spreadPct: 25 }), expected: "BLOCKED" },
        { name: "slower", report: benchmark({ status: "slower" }), expected: "FAIL" },
        { name: "unchanged-disallowed", report: benchmark({ status: "unchanged" }), expected: "FAIL" },
        { name: "faster", report: benchmark({ status: "faster" }), expected: "PASS" },
      ];

      let lastRunReceipt: string | null = null;
      for (const entry of cases) {
        nextRunBenchmark = entry.report;
        const res = (await runtime.executeAction(
          "accept.run",
          { sessionId, scenarioId: "scn-bench-run" },
          agentToolCaller({}),
        )) as { verdict: string; reasons: string[]; receiptDigest: string | null };
        assert.equal(res.verdict, entry.expected, `accept.run ${entry.name}: ${res.reasons.join(",")}`);
        if (entry.expected !== "PASS") {
          assert.ok(res.reasons.length > 0, `accept.run ${entry.name} must explain failure`);
          await runtime.executeAction("loop.reset_breaker", { sessionId }, uiRpcCaller(true));
        }
        lastRunReceipt = res.receiptDigest;
      }
      assert.ok(lastRunReceipt);
      const payloadRow = raw
        .prepare(`SELECT payload_json FROM belay_evidence_receipts WHERE receipt_digest = ?`)
        .get(lastRunReceipt) as { payload_json: string };
      const storedReceipt = JSON.parse(payloadRow.payload_json) as ExternalEvidenceReceipt;
      assert.equal(storedReceipt.benchmark?.status, "faster");
      assert.equal(storedReceipt.benchmark?.samples, 5);

      for (const entry of cases) {
        nextVerifyBenchmark = entry.report;
        const res = (await runtime.executeAction(
          "accept.verify",
          {
            sessionId,
            scenarioId: "scn-bench-verify",
            receiptPath: "/Users/example/receipt.json",
          },
          agentToolCaller({}),
        )) as { verdict: string; reasons: string[] };
        assert.equal(
          res.verdict,
          entry.expected,
          `accept.verify ${entry.name}: ${res.reasons.join(",")}`,
        );
      }

      nextVerifyBenchmark = benchmark({ status: "faster" });
      nextVerifySignatureValid = false;
      const unsigned = (await runtime.executeAction(
        "accept.verify",
        { sessionId, scenarioId: "scn-bench-verify", receiptPath: "/Users/example/receipt.json" },
        agentToolCaller({}),
      )) as { verdict: string };
      assert.equal(unsigned.verdict, "BLOCKED");
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E4 verifyTreeInvariant, reversibility, tools, and CLI", () => {
  it("proves clean/dirty real trees and preserves the mirrored host delegation", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-e4-tree-"));
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);
    const treeSha = git(repo, ["rev-parse", "HEAD^{tree}"]);
    try {
      const clean = await verifyTreeInvariant({ repoPath: repo, expectedTreeSha: treeSha });
      assert.equal(clean.ok, true);
      assert.equal(clean.dirty, false);
      assert.equal(clean.untrackedCount, 0);
      assert.equal(clean.actualTreeSha, treeSha);
      const anchored = await verifyTreeInvariant({
        repoPath: repo,
        expectedTreeSha: treeSha,
        expectedTreeContentDigest: clean.actualTreeContentDigest,
      });
      assert.equal(anchored.ok, true);

      writeFileSync(path.join(repo, "dirty.txt"), "untracked\n");
      const dirty = await verifyTreeInvariant({ repoPath: repo, expectedTreeSha: treeSha });
      assert.equal(dirty.ok, false);
      assert.equal(dirty.dirty, true);
      assert.equal(dirty.untrackedCount, 1);
      assert.ok(dirty.reasons.some((reason) => reason.includes("dirty")));

      rmSync(path.join(repo, "dirty.txt"));
      const wrongDigest = await verifyTreeInvariant({
        repoPath: repo,
        expectedTreeSha: treeSha,
        expectedTreeContentDigest: "f".repeat(64),
      });
      assert.equal(wrongDigest.ok, false);
      assert.ok(wrongDigest.reasons.some((reason) => reason.includes("treeContentDigest")));

      assert.ok(Object.hasOwn(belayHostContract, "verifyTreeInvariant"));
      assert.equal(
        belayHostContract.verifyTreeInvariant.input.safeParse({
          repoPath: REPO_PATH,
          expectedTreeSha: BASE_SHA,
        }).success,
        true,
      );
      const calls: Array<{ method: string; input: unknown }> = [];
      const fakeBb = {
        hosts: {
          experimental_client: () => ({
            call: async (method: string, input: unknown) => {
              calls.push({ method, input });
              return clean;
            },
          }),
        },
      } as never;
      const router = createBbHostRouter(fakeBb, "host_local");
      const forwarded = await router.forHost("host_local").verifyTreeInvariant({
        repoPath: REPO_PATH,
        expectedTreeSha: BASE_SHA,
      });
      assert.equal(forwarded.ok, true);
      assert.equal(calls[0]?.method, "verifyTreeInvariant");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("wires belay_workspace(verify_tree), commit/signoff reversibility, and bb belay verify-tree", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e4-tool-"));
    const { raw, db } = createMemorySqliteAdapter();
    let verifyOk = true;
    const verifyCalls: Array<{ expectedTreeSha: string; expectedTreeContentDigest?: string }> = [];
    try {
      const fake = createFakeBb(dataDir);
      const host = createFakeHost({
        verifyTreeInvariant: async (input) => {
          verifyCalls.push(input);
          return {
            ok: verifyOk,
            expectedTreeSha: input.expectedTreeSha,
            actualTreeSha: verifyOk ? input.expectedTreeSha : HEAD_SHA,
            dirty: !verifyOk,
            untrackedCount: verifyOk ? 0 : 2,
            actualTreeContentDigest: verifyOk ? ZERO_HASH : ALT_HASH,
            reasons: verifyOk ? [] : ["working tree is dirty (staged, unstaged, or untracked changes present)"],
          };
        },
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E4 workspace", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const workspaceTool = fake.tools.get("belay_workspace");
      assert.ok(workspaceTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };

      const cleanOut = await workspaceTool.execute(
        {
          action: "verify_tree",
          sessionId,
          expectedTreeSha: BASE_SHA,
          expectedTreeContentDigest: ZERO_HASH,
        },
        ctx,
      );
      assert.match(cleanOut, /ok: true/u);
      assert.match(cleanOut, /dirty: false/u);
      assert.match(cleanOut, /untrackedCount: 0/u);
      assert.match(cleanOut, new RegExp(`actualTreeContentDigest: ${ZERO_HASH}`, "u"));
      assert.equal(verifyCalls[0]?.expectedTreeContentDigest, ZERO_HASH);

      verifyOk = false;
      const dirtyOut = await workspaceTool.execute(
        { action: "verify_tree", sessionId, expectedTreeSha: BASE_SHA },
        ctx,
      );
      assert.match(dirtyOut, /ok: false/u);
      assert.match(dirtyOut, /dirty: true/u);
      assert.match(dirtyOut, /untrackedCount: 2/u);
      assert.match(dirtyOut, /reasons: .*dirty/u);

      // The guarded commit requires a fresh passed gate at the effective commit tier (default `fast`).
      const gateOut = (await runtime.executeAction(
        "gate.run",
        { sessionId, tier: "fast", waitSec: 2 },
        agentToolCaller({}),
      )) as { ledger: { status: string } };
      assert.equal(gateOut.ledger.status, "passed");

      const commitOut = await workspaceTool.execute(
        {
          action: "commit",
          sessionId,
          message: "feat: Wave E4 local commit",
          reversibility: "one_way",
        },
        ctx,
      );
      assert.match(commitOut, /commit: 22222222/u);
      assert.match(commitOut, /reversibility: one_way/u);
      const commits = runtime.stores.workspace.listCommits(sessionId);
      assert.equal(commits[0]?.reversibility, "one_way");

      const signoff = (await runtime.executeAction(
        "session.approve_signoff",
        { sessionId, note: "Verified Wave E4", reversibility: "two_way" },
        uiRpcCaller(true),
      )) as { meta: { signoff: { reversibility?: string } | null } };
      assert.equal(signoff.meta.signoff?.reversibility, "two_way");
      assert.equal(runtime.metaStore.getSessionMeta(sessionId)?.signoff?.reversibility, "two_way");
      const aliasSignoff = (await runtime.executeAction(
        "session.signoff",
        { sessionId, note: "Alias signoff", reversibility: "one_way" },
        uiRpcCaller(true),
      )) as { meta: { signoff: { reversibility?: string } | null } };
      assert.equal(aliasSignoff.meta.signoff?.reversibility, "one_way");
      assert.equal(runtime.metaStore.getSessionMeta(sessionId)?.signoff?.reversibility, "one_way");
      assert.equal(BELAY_ACTIONS["session.signoff"].access, "ui_only_high_authority");
      await assert.rejects(
        () =>
          runtime.executeAction(
            "session.signoff",
            { sessionId, note: "Agent must not sign off" },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
      );
      await assert.rejects(
        () =>
          runtime.executeAction(
            "session.approve_signoff",
            { sessionId, note: "Invalid", reversibility: "sometimes" },
            uiRpcCaller(true),
          ),
        (err: { code?: string }) => err.code === "INVALID_INPUT",
      );

      const cli = fake.cliCommands.find((command) => command.name === "belay");
      assert.ok(cli);
      const cliCtx = { cwd: REPO_PATH };
      verifyOk = true;
      const passRes = await cli.run(
        ["verify-tree", "--session", sessionId, "--expected-tree", BASE_SHA, "--json"],
        cliCtx,
      );
      assert.equal(passRes.exitCode, 0, passRes.stderr);
      const passed = JSON.parse(passRes.stdout ?? "{}") as { ok: boolean; expectedTreeSha: string };
      assert.equal(passed.ok, true);
      assert.equal(passed.expectedTreeSha, BASE_SHA);

      verifyOk = false;
      const failRes = await cli.run(
        ["verify-tree", "--session", sessionId, "--expected-tree", BASE_SHA],
        cliCtx,
      );
      assert.equal(failRes.exitCode, 1);
      assert.match(failRes.stdout ?? "", /ok: false/u);
      assert.match(failRes.stdout ?? "", /dirty: true/u);

      const unknownFlag = await cli.run(
        ["verify-tree", "--expected-tree", BASE_SHA, "--bogus"],
        cliCtx,
      );
      assert.equal(unknownFlag.exitCode, 1);
      assert.match(unknownFlag.stderr ?? "", /Unknown option/u);
      const missingTree = await cli.run(["verify-tree", "--session", sessionId], cliCtx);
      assert.equal(missingTree.exitCode, 1);
      assert.match(missingTree.stderr ?? "", /requires --expected-tree/u);

      raw
        .prepare(
          `INSERT INTO belay_review_rounds
             (round_id, session_id, repo_path, status, isolation_mode, required_seats_json,
              rubric_version, soft_timeout_min, hard_timeout_min, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "rvr_seat0001",
          sessionId,
          REPO_PATH,
          "running",
          "snapshot",
          JSON.stringify(["seat-a"]),
          "v1",
          10,
          30,
          100,
          100,
        );
      raw
        .prepare(
          `INSERT INTO belay_review_seats
             (round_id, seat_key, status, actor_id, provider_id, model, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("rvr_seat0001", "seat-a", "running", "thr_seat001", "pi", "auto", 100);
      const seatRes = await cli.run(
        ["verify-tree", "--session", sessionId, "--expected-tree", BASE_SHA],
        { cwd: REPO_PATH, threadId: "thr_seat001" },
      );
      assert.equal(seatRes.exitCode, 1);
      assert.match(seatRes.stderr ?? "", /ROLE_FORBIDDEN/u);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E4 recipe readiness gate", () => {
  it("blocks missing/errored/pending required skills, keeps recommended advisories soft, and passes release-story-hunt", () => {
    const cleanSkill = listedSkill("story-path-hunt", "/repos/acme-app/skills/story-path-hunt");
    const erroredSkill = listedSkill("errored-skill", "/repos/acme-app/skills/errored-skill");
    const pendingSkill = listedSkill("pending-skill", "/repos/acme-app/skills/pending-skill");
    const skills = [cleanSkill, erroredSkill, pendingSkill];

    const ready = evaluateRecipeReadiness({
      recipe: recipe(["story-path-hunt"]),
      skills,
      auditBySkillDir: { [cleanSkill.rootDir]: [] },
    });
    assert.equal(ready.status, "ready");
    assert.deepEqual(ready.missingSkills, []);
    assert.deepEqual(ready.pendingSkills, []);

    const missing = evaluateRecipeReadiness({
      recipe: recipe(["missing-skill"]),
      skills,
      auditBySkillDir: {},
    });
    assert.equal(missing.status, "blocked");
    assert.deepEqual(missing.missingSkills, ["missing-skill"]);

    const errored = evaluateRecipeReadiness({
      recipe: recipe(["errored-skill"]),
      skills,
      auditBySkillDir: {
        [erroredSkill.rootDir]: [
          {
            ruleId: "prompt_injection_pattern",
            severity: "error",
            file: "SKILL.md",
            evidence: "synthetic",
            suggestion: "remove",
          },
        ],
      },
    });
    assert.equal(errored.status, "blocked");
    assert.deepEqual(errored.erroredSkills, [{ name: "errored-skill", errorCount: 1 }]);

    const pending = evaluateRecipeReadiness({
      recipe: recipe(["pending-skill"]),
      skills,
      auditBySkillDir: {},
    });
    assert.equal(pending.status, "checking");
    assert.deepEqual(pending.pendingSkills, ["pending-skill"]);

    const advisory = evaluateRecipeReadiness({
      recipe: recipe(["story-path-hunt"], ["missing-recommended"]),
      skills,
      auditBySkillDir: { [cleanSkill.rootDir]: [] },
    });
    assert.equal(advisory.status, "ready");
    assert.deepEqual(advisory.missingRecommended, ["missing-recommended"]);

    const release = findBuiltinRecipe("release-story-hunt");
    assert.ok(release);
    assert.deepEqual(release.requiredSkills, ["story-path-hunt"]);
    assert.deepEqual(release.defaultSeatLenses, ["runtime-qa", "adversarial-data"]);

    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-e4-bundled-"));
    const repo = path.join(tmp, "repo");
    const hostDataDir = path.join(tmp, "host-data");
    mkdirSync(repo, { recursive: true });
    mkdirSync(hostDataDir, { recursive: true });
    try {
      const bundles = discoverBundledAtomicSkills(repo, hostDataDir);
      assert.deepEqual(
        bundles.map((bundle) => bundle.name).sort(),
        ["poteto-daily-build", "poteto-daily-frame", "poteto-daily-review", "story-path-hunt"],
      );
      for (const bundle of bundles) {
        assert.deepEqual(
          bundle.auditFindings,
          [],
          `bundled skill ${bundle.name} must audit clean: ${JSON.stringify(bundle.auditFindings)}`,
        );
      }
      const releaseReadiness = evaluateRecipeReadiness({
        recipe: release,
        skills: bundles.map((bundle) => ({
          name: bundle.name,
          rootDir: bundle.rootDir,
          entryPath: bundle.entryPath,
          frontmatter: bundle.frontmatter,
        })),
        auditBySkillDir: Object.fromEntries(
          bundles.map((bundle) => [bundle.rootDir, bundle.auditFindings]),
        ),
      });
      assert.equal(releaseReadiness.status, "ready");
      assert.deepEqual(releaseReadiness.missingSkills, []);
      assert.deepEqual(releaseReadiness.erroredSkills, []);

      for (const name of readdirSync(SKILLS_DIR).sort()) {
        if (name.startsWith(".")) continue;
        const dirPath = path.join(SKILLS_DIR, name);
        if (!statSync(dirPath).isDirectory()) continue;
        const audited = auditSkillDirectory({
          repoPath: PLUGIN_ROOT,
          dirPath,
          allowedRoot: SKILLS_DIR,
          expectedName: name,
        });
        const errors = audited.auditFindings.filter((finding) => finding.severity === "error");
        assert.deepEqual(errors, [], `skill ${name} must have 0 audit errors`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Wave E4 dual-layer mention and SDLC coverage", () => {
  it("serves a compact skills-index trigger catalog beside the full skills mention", async () => {
    const alpha = listedSkill("alpha", "/repos/acme-app/skills/alpha", {
      sdlcStage: "plan",
      invocation: "auto",
      strictness: "advisory",
    });
    const beta = listedSkill("beta", "/repos/acme-app/skills/beta", {
      sdlcStage: "review,release",
      invocation: "explicit",
      strictness: "strict",
    });
    const host = createFakeHost({
      listSkills: async () => [alpha, beta],
      resolveSkillBundles: async ({ names }) =>
        names.map((name) => ({
          name,
          rootDir: `${REPO_PATH}/skills/${name}`,
          entryPath: `${REPO_PATH}/skills/${name}/SKILL.md`,
          frontmatter: { name, description: `Description for ${name}` },
          body: `Body for ${name}. `.repeat(40),
          assets: [],
          contentSha256: ALT_HASH,
          source: "builtin" as const,
          auditFindings: [],
        })),
    });
    const fake = createFakeBb(os.tmpdir());
    (fake.bb as unknown as { sdk: Record<string, unknown> }).sdk = {
      threads: {
        get: async () => ({ projectId: "proj_sample0001", environmentId: "env_sample0001" }),
      },
      environments: {
        get: async () => ({
          id: "env_sample0001",
          hostId: "host_local",
          path: REPO_PATH,
          status: "ready",
        }),
        list: async () => [
          {
            id: "env_sample0001",
            hostId: "host_local",
            path: REPO_PATH,
            status: "ready",
          },
        ],
      },
      projects: {
        get: async () => ({
          sources: [{ hostId: "host_local", path: REPO_PATH, isDefault: true }],
        }),
      },
    };
    const provider = createBelayMentionProvider({
      bb: fake.bb,
      hosts: {
        forHost: () => host,
        resolveDefaultHostId: async () => "host_local",
        onSignal: () => () => undefined,
        onWorkerExit: () => () => undefined,
      },
    });
    const baseCtx = {
      trigger: "@" as const,
      projectId: "proj_sample0001",
      threadId: null,
      experimental_signal: new AbortController().signal,
    };
    const indexed = await provider.search({ ...baseCtx, query: "index" });
    const indexItem = indexed.find((item) => item.id === "skills-index:proj_sample0001");
    assert.ok(indexItem);
    assert.equal(indexItem.title, "技能触发索引（全部已发现技能）");
    assert.match(indexItem.subtitle ?? "", /Trigger Index · 2 skills · advisory read_file/u);
    const emptyQuery = await provider.search({ ...baseCtx, query: "" });
    assert.ok(emptyQuery.some((item) => item.id === "skills-index:proj_sample0001"));
    const unrelated = await provider.search({ ...baseCtx, query: "zzz-unrelated" });
    assert.equal(unrelated.some((item) => item.id === "skills-index:proj_sample0001"), false);

    const all = await provider.resolve("skills-index:proj_sample0001");
    assert.match(all.context, /# Belay Skill Trigger Index \(advisory\)/u);
    assert.match(all.context, /read_file on a skill's SKILL\.md/u);
    assert.match(all.context, /- name: alpha .*sdlc: plan/u);
    assert.match(all.context, /- name: beta .*sdlc: review,release/u);
    assert.match(all.context, new RegExp(`read_file: ${alpha.entryPath}`, "u"));
    assert.match(all.context, new RegExp(`read_file: ${beta.entryPath}`, "u"));

    const subset = await provider.resolve("skills-index:proj_sample0001:alpha");
    assert.match(subset.context, /name: alpha/u);
    assert.equal(subset.context.includes("name: beta"), false);

    const full = await provider.resolve("skills:proj_sample0001:alpha");
    assert.match(full.context, /## Skill: alpha/u);
    assert.match(full.context, /Body for alpha\./u);

    assert.deepEqual(parseSkillIndexMentionId("skills-index:proj_sample0001"), {
      projectId: "proj_sample0001",
      names: [],
    });
    assert.deepEqual(parseSkillIndexMentionId("skills-index:poteto-daily-frame"), {
      names: ["poteto-daily-frame"],
    });
    assert.deepEqual(parseSkillIndexMentionId("skills-index:alpha,beta"), {
      names: ["alpha", "beta"],
    });

    const pureIndex = formatSkillTriggerIndex([
      listedSkill("gamma", "/repos/acme-app/skills/gamma"),
    ]);
    assert.match(pureIndex, /sdlc: anytime/u);
    assert.match(pureIndex, /read_file: \/repos\/acme-app\/skills\/gamma\/SKILL\.md/u);
    const boundedIndex = formatSkillTriggerIndex([alpha, beta], 20);
    assert.match(boundedIndex, /2 more skill\(s\) omitted \(budget 20 chars\)/u);
  });

  it("parses whitelist SDLC metadata with graceful fallback and computes 6-stage coverage", () => {
    const valid = parseSkillSdlcMetadata({
      sdlcStage: "plan",
      invocation: "auto",
      strictness: "guarded",
    });
    assert.deepEqual(valid.stages, ["plan"]);
    assert.equal(valid.displayStage, "plan");
    assert.equal(valid.invocation, "auto");
    assert.equal(valid.strictness, "guarded");

    const multi = parseSkillSdlcMetadata({ sdlcStage: " plan , review " });
    assert.deepEqual(multi.stages, ["plan", "review"]);
    assert.equal(multi.displayStage, "plan,review");

    const malformedInputs: readonly unknown[] = [
      null,
      undefined,
      "plan",
      [],
      { sdlcStage: 42 },
      { sdlcStage: "deploy" },
      { sdlcStage: "plan,deploy" },
      { sdlcStage: ["plan"] },
      { sdlcStage: "PLAN" },
      { invocation: "always", strictness: "lenient" },
      { sdlcStage: "plan", strictness: 7 },
    ];
    for (const input of malformedInputs) {
      let parsed: ReturnType<typeof parseSkillSdlcMetadata> | null = null;
      assert.doesNotThrow(() => {
        parsed = parseSkillSdlcMetadata(input);
      }, `must not throw for ${JSON.stringify(input)}`);
      assert.ok(parsed);
      const result = parsed as ReturnType<typeof parseSkillSdlcMetadata>;
      assert.deepEqual(result.stages, []);
      assert.equal(result.displayStage, "anytime");
      assert.equal(result.strictness, "unknown");
    }
    const hostile = {
      get sdlcStage(): string {
        throw new Error("boom");
      },
    };
    assert.doesNotThrow(() => parseSkillSdlcMetadata(hostile));
    assert.equal(parseSkillSdlcMetadata(hostile).displayStage, "anytime");

    const coverage = computeSdlcCoverage([
      { name: "a", frontmatter: { metadata: { sdlcStage: "plan" } } },
      { name: "b", frontmatter: { metadata: { sdlcStage: "implement,verify" } } },
      { name: "c", frontmatter: { metadata: {} } },
      { name: "d", frontmatter: { metadata: { sdlcStage: "deploy" } } },
    ]);
    assert.equal(coverage.coveredCount, 3);
    assert.deepEqual(coverage.gapStages, ["review", "release", "retro"]);
    assert.equal(coverage.anytimeCount, 2);
    const plan = coverage.stages.find((stage) => stage.stage === "plan");
    const verify = coverage.stages.find((stage) => stage.stage === "verify");
    assert.deepEqual(plan?.skills, ["a"]);
    assert.equal(plan?.label, "规划");
    assert.deepEqual(verify?.skills, ["b"]);
    assert.equal(verify?.covered, true);
    assert.equal(BUILTIN_BELAY_RECIPES.length, 9);
    assert.ok(BUILTIN_BELAY_RECIPES.some((entry) => entry.id === "architect-arena"));
    assert.ok(BUILTIN_BELAY_RECIPES.some((entry) => entry.id === "hillclimb-perf"));
    assert.ok(BUILTIN_BELAY_RECIPES.some((entry) => entry.id === "post-session-retro"));
    const poteto = findBuiltinRecipe("poteto-flow");
    assert.ok(poteto);
    const potetoText = JSON.stringify(poteto);
    assert.match(potetoText, /belay_session\(resume\/decision_add\)/u);
    assert.match(potetoText, /belay_review\(mode=\\"disprove\\"\)/u);
    assert.match(potetoText, /belay_workspace\(verify_tree\)/u);
    assert.deepEqual(poteto.recommendedSkills, [
      "poteto-daily-frame",
      "poteto-daily-build",
      "poteto-daily-review",
    ]);
    assert.deepEqual(poteto.defaultSeatLenses, ["general", "security"]);
    assert.equal(BELAY_ACTIONS["workspace.verify_tree"].access, "standard");
  });
});
