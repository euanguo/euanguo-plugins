import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { assessExternalReceipt } from "../belay-core/kernel/index.ts";
import {
  generateEd25519KeyPair,
  signReceipt,
} from "../belay-host/crypto/receipt-signing.ts";
import { captureArtifactFingerprint } from "../belay-host/git/fingerprint.ts";
import { auditSkillDirectory } from "../belay-host/skills/scanner.ts";
import { hashArtifactFingerprint, hashCanonicalJson } from "../belay-host/support/hash.ts";
import { assertNotTrackedAndCheckIgnored } from "../host/accept-helpers.ts";
import { runRegisteredProducer, verifySignedReceipt } from "../host/accept-bridge.ts";
import { evaluateAntiGoodhart } from "../host/anti-goodhart-bridge.ts";
import {
  discoverBundledAtomicSkills,
  mergeWithBundledSkills,
  resolveBundledAllowedRoot,
} from "../host/bundled-skills.ts";
import { BUNDLED_ATOMIC_SKILL_SPECS } from "../host/bundled-skills-data.ts";
import { isBelayConfigDirty } from "../host/config-and-keys.ts";
import { detectProjectGates } from "../host/gate-detect.ts";
import { inspectWorkspace } from "../host/workspace-inspect.ts";
import { spawnSync } from "node:child_process";
import { BUILTIN_BELAY_RECIPES, BelayRecipeSchema } from "../lib/bb-policy.ts";
import { belayHostContract } from "../lib/host-contract.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(TEST_DIR, "..");

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function initGitRepo(dir: string): string {
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Belay Test"]);
  git(dir, ["config", "user.email", "belay-test@example.invalid"]);
  writeFileSync(path.join(dir, "README.md"), "# sample-repo\n");
  writeFileSync(path.join(dir, "src.test.ts"), "export const ok = true;\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "init"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function writeExecutableScript(filePath: string, body: string): void {
  writeFileSync(filePath, body, { encoding: "utf8", mode: 0o755 });
  chmodSync(filePath, 0o755);
}

describe("anti-goodhart-bridge", () => {
  it("parses AntiGoodhartReport JSON from BELAY_BIN even when exit code is 1", async () => {
    const tmp = makeTempDir("belay-ag-cli-");
    const repo = path.join(tmp, "repo");
    const mockBin = path.join(tmp, "mock-belay");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    const expectedReport = {
      baseRef: "HEAD",
      findings: [
        {
          ruleId: "test_skipped",
          severity: "P0",
          path: "src.test.ts",
          line: 1,
          evidence: "Found skipped test",
          suggestion: "Restore active test execution",
        },
      ],
      hasBlocking: true,
      degradedLanguages: [],
    };
    writeExecutableScript(
      mockBin,
      [
        "#!/usr/bin/env node",
        `const args = process.argv.slice(2);`,
        `if (!args.includes("audit") || !args.includes("--json")) process.exit(2);`,
        `console.log(JSON.stringify(${JSON.stringify(expectedReport)}));`,
        `process.exit(1);`,
      ].join("\n"),
    );

    const prevBin = process.env.BELAY_BIN;
    process.env.BELAY_BIN = mockBin;
    try {
      const report = await evaluateAntiGoodhart({ repoPath: repo, strictLangs: true });
      assert.deepEqual(report, expectedReport);
    } finally {
      if (prevBin === undefined) delete process.env.BELAY_BIN;
      else process.env.BELAY_BIN = prevBin;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed with fallback rules + language_parser_unavailable when BELAY_BIN is missing", async () => {
    const tmp = makeTempDir("belay-ag-fallback-");
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    // Trigger protected_path (.belay/config.json), test_deleted (rename), and scope_violation.
    mkdirSync(path.join(repo, ".belay"), { recursive: true });
    writeFileSync(path.join(repo, ".belay", "config.json"), "{}\n");
    git(repo, ["mv", "src.test.ts", "renamed.txt"]);
    writeFileSync(path.join(repo, "outside.ts"), "export const x = 1;\n");

    const prevBin = process.env.BELAY_BIN;
    process.env.BELAY_BIN = path.join(tmp, "does-not-exist-belay");
    try {
      const report = await evaluateAntiGoodhart({
        repoPath: repo,
        scopeGlobs: ["src/**"],
        strictLangs: false,
      });
      assert.equal(report.hasBlocking, true);
      assert.ok(report.degradedLanguages.includes("ast-cli"));
      const rules = new Set(report.findings.map((f) => f.ruleId));
      assert.ok(rules.has("protected_path"), `missing protected_path: ${[...rules].join(",")}`);
      assert.ok(rules.has("test_deleted"), `missing test_deleted: ${[...rules].join(",")}`);
      assert.ok(rules.has("scope_violation"), `missing scope_violation: ${[...rules].join(",")}`);
      assert.ok(
        rules.has("language_parser_unavailable"),
        `missing language_parser_unavailable: ${[...rules].join(",")}`,
      );
      const degraded = report.findings.find((f) => f.ruleId === "language_parser_unavailable");
      assert.equal(degraded?.severity, "P1");
      assert.equal(degraded?.path, ".");
    } finally {
      if (prevBin === undefined) delete process.env.BELAY_BIN;
      else process.env.BELAY_BIN = prevBin;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("fails closed with hasBlocking=true on clean diff while CLI is missing", async () => {
    const tmp = makeTempDir("belay-ag-strict-");
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    const prevBin = process.env.BELAY_BIN;
    process.env.BELAY_BIN = path.join(tmp, "missing-belay");
    try {
      const lenient = await evaluateAntiGoodhart({ repoPath: repo, strictLangs: false });
      assert.equal(lenient.hasBlocking, true);
      assert.ok(lenient.findings.some((f) => f.ruleId === "language_parser_unavailable"));

      const strict = await evaluateAntiGoodhart({ repoPath: repo, strictLangs: true });
      assert.equal(strict.hasBlocking, true);
    } finally {
      if (prevBin === undefined) delete process.env.BELAY_BIN;
      else process.env.BELAY_BIN = prevBin;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects flag-like or NUL-containing scopeGlobs (P2-1)", async () => {
    const tmp = makeTempDir("belay-ag-scope-");
    const repo = path.join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);
    try {
      for (const bad of ["--strict-langs", "-x", "src/\u0000bad", "   "]) {
        await assert.rejects(
          () => evaluateAntiGoodhart({ repoPath: repo, scopeGlobs: [bad] }),
          /INVALID_SCOPE_GLOB/u,
        );
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("gate-detect", () => {
  it("detects Node (pnpm), Cargo, Go, and Python gate commands", () => {
    const tmp = makeTempDir("belay-gates-");
    try {
      const nodeRepo = path.join(tmp, "node-repo");
      mkdirSync(nodeRepo, { recursive: true });
      writeFileSync(path.join(nodeRepo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      writeFileSync(
        path.join(nodeRepo, "package.json"),
        JSON.stringify({ scripts: { typecheck: "tsc", lint: "biome lint", test: "node --test" } }),
      );
      const nodeGates = detectProjectGates({ repoPath: nodeRepo }).gates;
      assert.deepEqual(
        nodeGates.find((g) => g.tier === "fast")?.commands,
        ["pnpm run typecheck", "pnpm run lint"],
      );
      assert.deepEqual(nodeGates.find((g) => g.tier === "milestone")?.commands, ["pnpm run test"]);

      const cargoRepo = path.join(tmp, "cargo-repo");
      mkdirSync(cargoRepo, { recursive: true });
      writeFileSync(path.join(cargoRepo, "Cargo.toml"), "[package]\nname = \"sample\"\n");
      assert.ok(detectProjectGates({ repoPath: cargoRepo }).gates.some((g) => g.commands.includes("cargo test")));

      const goRepo = path.join(tmp, "go-repo");
      mkdirSync(goRepo, { recursive: true });
      writeFileSync(path.join(goRepo, "go.mod"), "module example.com/sample\n");
      assert.ok(detectProjectGates({ repoPath: goRepo }).gates.some((g) => g.commands.includes("go test ./...")));

      const pyRepo = path.join(tmp, "py-repo");
      mkdirSync(pyRepo, { recursive: true });
      writeFileSync(path.join(pyRepo, "pyproject.toml"), "[tool.ruff]\n[tool.pytest.ini_options]\n");
      const pyGates = detectProjectGates({ repoPath: pyRepo }).gates;
      assert.ok(pyGates.some((g) => g.commands.includes("ruff check .")));
      assert.ok(pyGates.some((g) => g.commands.includes("pytest")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("accept-bridge & inspectWorkspace", () => {
  it("rejects dirty .belay/config.json and runs committed producer with token scrubbing", async () => {
    const tmp = makeTempDir("belay-accept-");
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, ".belay"), { recursive: true });
    initGitRepo(repo);

    // Dirty/untracked .belay/config.json must fail closed.
    const configPath = path.join(repo, ".belay", "config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        producers: {
          smoke: {
            command: [
              process.execPath,
              "-e",
              "const leaked = Boolean(process.env.BELAY_SEAT_TOKEN || process.env.BELAY_SEAT_TOKEN_FILE); console.log(JSON.stringify({ controlPassed: !leaked, checks: { scrubbed: !leaked } }));",
            ],
          },
        },
      }),
    );

    await assert.rejects(
      () => runRegisteredProducer({ repoPath: repo, producerId: "smoke" }),
      /PROTECTED_CONFIG_DIRTY/u,
    );

    git(repo, ["add", ".belay/config.json"]);
    git(repo, ["commit", "-m", "track config"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);

    const prevToken = process.env.BELAY_SEAT_TOKEN;
    const prevTokenFile = process.env.BELAY_SEAT_TOKEN_FILE;
    process.env.BELAY_SEAT_TOKEN = "synthetic-secret";
    process.env.BELAY_SEAT_TOKEN_FILE = "/tmp/synthetic-token";
    try {
      const inspected = await inspectWorkspace({ repoPath: repo });
      assert.equal(inspected.isGitRepo, true);
      assert.equal(inspected.branch, "main");
      assert.equal(inspected.headSha, baseSha);

      const res = await runRegisteredProducer({
        repoPath: repo,
        sessionBaseSha: baseSha,
        producerId: "smoke",
      });
      assert.equal(res.exitCode, 0);
      assert.equal(res.timedOut, false);
      assert.equal(res.drifted, false);
      assert.deepEqual(res.report, { controlPassed: true, checks: { scrubbed: true } });
      assert.equal(res.artifactDigest, hashCanonicalJson(res.report));
    } finally {
      if (prevToken === undefined) delete process.env.BELAY_SEAT_TOKEN;
      else process.env.BELAY_SEAT_TOKEN = prevToken;
      if (prevTokenFile === undefined) delete process.env.BELAY_SEAT_TOKEN_FILE;
      else process.env.BELAY_SEAT_TOKEN_FILE = prevTokenFile;
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("reports drifted=true when a producer mutates repository files", async () => {
    const tmp = makeTempDir("belay-drift-");
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, ".belay"), { recursive: true });
    initGitRepo(repo);
    writeFileSync(
      path.join(repo, ".belay", "config.json"),
      JSON.stringify({
        producers: {
          mutator: {
            command: [
              process.execPath,
              "-e",
              "require('node:fs').writeFileSync('dirty.txt', 'x'); console.log(JSON.stringify({ controlPassed: true, checks: { ok: true } }));",
            ],
          },
        },
      }),
    );
    git(repo, ["add", ".belay/config.json"]);
    git(repo, ["commit", "-m", "track mutator"]);
    const baseSha = git(repo, ["rev-parse", "HEAD"]);
    try {
      const res = await runRegisteredProducer({
        repoPath: repo,
        sessionBaseSha: baseSha,
        producerId: "mutator",
      });
      assert.equal(res.drifted, true);
      assert.equal(res.report, null);
      assert.equal(res.artifactDigest, null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("verifies Ed25519 receipts against out-of-repo keysDir and rejects inside-repo keysDir", async () => {
    const tmp = makeTempDir("belay-sig-");
    const repo = path.join(tmp, "repo");
    const keysDir = path.join(tmp, "keys");
    mkdirSync(repo, { recursive: true });
    mkdirSync(keysDir, { recursive: true, mode: 0o700 });
    const headSha = initGitRepo(repo);

    const pair = generateEd25519KeyPair();
    const trustedKeysPath = path.join(keysDir, "trusted-keys.json");
    writeFileSync(
      trustedKeysPath,
      JSON.stringify({ keys: { "ci-key": pair.publicKeyPem } }),
      { mode: 0o600 },
    );
    chmodSync(trustedKeysPath, 0o600);

    const fp = await captureArtifactFingerprint(repo);
    const fpDigest = hashArtifactFingerprint(fp);
    const unsigned = {
      scenarioId: "scn-smoke",
      producer: "ci",
      candidateSha: headSha,
      treeFingerprintDigest: fpDigest,
      artifactDigest: hashCanonicalJson({ ok: true }),
      controlPassed: true,
      checks: { smoke: true },
      durationMs: 12,
    };
    const signed = signReceipt(unsigned, { keyId: "ci-key", privateKeyPem: pair.privateKeyPem });
    const receiptPath = path.join(tmp, "receipt.json");
    writeFileSync(receiptPath, JSON.stringify(signed));

    const tamperedPath = path.join(tmp, "tampered.json");
    writeFileSync(tamperedPath, JSON.stringify({ ...signed, controlPassed: false }));

    try {
      const verified = await verifySignedReceipt({ repoPath: repo, receiptPath, keysDir });
      assert.equal(verified.signatureValid, true);
      assert.equal(verified.signatureReason, null);
      const assessment = assessExternalReceipt(verified.receipt, {
        scenarioId: "scn-smoke",
        expectedProducer: "ci",
        candidateSha: verified.candidateSha ?? "",
        treeFingerprintDigest: verified.treeFingerprintDigest,
        artifactDigest: verified.expectedArtifactDigest,
        requiredChecks: ["smoke"],
        trustVerified: verified.signatureValid,
      });
      assert.equal(assessment.verdict, "PASS");

      const tampered = await verifySignedReceipt({ repoPath: repo, receiptPath: tamperedPath, keysDir });
      assert.equal(tampered.signatureValid, false);
      assert.equal(tampered.signatureReason, "INVALID_SIGNATURE");

      const insideKeysDir = path.join(repo, ".keys");
      mkdirSync(insideKeysDir, { recursive: true });
      await assert.rejects(
        () => verifySignedReceipt({ repoPath: repo, receiptPath, keysDir: insideKeysDir }),
        /UNTRUSTED_KEYS_DIR/u,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects .git and .belay metadata paths and symlinked .belay dir (P2-2, P3-1)", async () => {
    const tmp = makeTempDir("belay-meta-paths-");
    const repo = path.join(tmp, "repo");
    const extBelay = path.join(tmp, "ext-belay");
    mkdirSync(repo, { recursive: true });
    mkdirSync(extBelay, { recursive: true });
    const baseSha = initGitRepo(repo);
    const { symlinkSync } = await import("node:fs");
    try {
      for (const badPath of [".git", ".git/HEAD", ".git/config", ".belay", ".belay/config.json"]) {
        await assert.rejects(
          () => assertNotTrackedAndCheckIgnored(repo, badPath, "artifactPath"),
          /\.git or \.belay/u,
        );
      }
      symlinkSync(extBelay, path.join(repo, ".belay"));
      assert.equal(await isBelayConfigDirty(repo, baseSha), true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("contract, boundaries, and structure", () => {
  it("exposes expected host contract methods and passes boundary/structure gates", () => {
    const required = [
      "inspectWorkspace",
      "captureFingerprint",
      "captureScopedFileHashes",
      "loadTrustedConfig",
      "evaluateAntiGoodhart",
      "listSkills",
      "resolveSkillBundles",
      "auditSkillDirectory",
      "hostJobStart",
      "hostJobStatus",
      "hostJobCancel",
      "createReviewSnapshot",
      "cleanupReviewSnapshot",
      "pruneReviewSnapshots",
      "createWorktree",
      "mergeWorktree",
      "cleanupWorktree",
      "prepareCheckpoint",
      "rollbackToSha",
      "localCommit",
      "readDiff",
      "readTreeDiff",
      "readBoundedTextFile",
      "detectProjectGates",
      "runRegisteredProducer",
      "verifySignedReceipt",
    ];
    for (const method of required) {
      assert.ok(Object.hasOwn(belayHostContract, method), `missing contract method ${method}`);
    }

    const boundaryRes = spawnSync(
      process.execPath,
      [path.join(PLUGIN_ROOT, "scripts", "check-boundaries.mjs"), "--root", PLUGIN_ROOT],
      { encoding: "utf8" },
    );
    assert.equal(boundaryRes.status, 0, boundaryRes.stderr);
    const structureRes = spawnSync(
      process.execPath,
      [path.join(PLUGIN_ROOT, "scripts", "check-structure.mjs"), "--root", PLUGIN_ROOT],
      { encoding: "utf8" },
    );
    assert.equal(structureRes.status, 0, structureRes.stderr);

    const tmpStruct = makeTempDir("belay-struct-soft-");
    try {
      mkdirSync(path.join(tmpStruct, "server"), { recursive: true });
      writeFileSync(path.join(tmpStruct, "server", "cohesive.ts"), "export const x = 1;\n".repeat(1001));
      const softRes = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, "scripts", "check-structure.mjs"), "--root", tmpStruct],
        { encoding: "utf8" },
      );
      assert.equal(softRes.status, 0, softRes.stderr);
      assert.match(softRes.stderr, /soft warning/i);

      mkdirSync(path.join(tmpStruct, ".belay"), { recursive: true });
      writeFileSync(
        path.join(tmpStruct, ".belay", "structure.json"),
        JSON.stringify({ softLimit: 1000, overrides: { "server/cohesive.ts": 1500 } }),
      );
      const overrideRes = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, "scripts", "check-structure.mjs"), "--root", tmpStruct],
        { encoding: "utf8" },
      );
      assert.equal(overrideRes.status, 0, overrideRes.stderr);
      assert.doesNotMatch(overrideRes.stderr, /soft warning/i);

      const hardRes = spawnSync(
        process.execPath,
        [
          path.join(PLUGIN_ROOT, "scripts", "check-structure.mjs"),
          "--root",
          tmpStruct,
          "--hard-limit",
          "1000",
        ],
        { encoding: "utf8" },
      );
      assert.equal(hardRes.status, 1);
    } finally {
      rmSync(tmpStruct, { recursive: true, force: true });
    }
  });

  it("boundary checker rejects synthetic @ast-grep, node:sqlite, and server->belay-host leaks", () => {
    const tmp = makeTempDir("belay-boundary-neg-");
    try {
      mkdirSync(path.join(tmp, "server"), { recursive: true });
      mkdirSync(path.join(tmp, "belay-core"), { recursive: true });
      writeFileSync(
        path.join(tmp, "server", "bad.ts"),
        'import { DatabaseSync } from "node:sqlite";\nimport { runGit } from "../belay-host/git/run-git.ts";\nexport { DatabaseSync, runGit };\n',
      );
      writeFileSync(
        path.join(tmp, "belay-core", "bad.ts"),
        'import { parse } from "@ast-grep/napi";\nexport { parse };\n',
      );
      const res = spawnSync(
        process.execPath,
        [path.join(PLUGIN_ROOT, "scripts", "check-boundaries.mjs"), "--root", tmp],
        { encoding: "utf8" },
      );
      assert.equal(res.status, 1);
      assert.match(res.stderr, /node:sqlite/u);
      assert.match(res.stderr, /belay-host/u);
      assert.match(res.stderr, /@ast-grep\/napi/u);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("bundled atomic skills & built-in recipes", () => {
  it("keeps embedded skills byte-identical to skills/, materializes cleanly with 0 audit findings, and respects repo precedence", () => {
    const tmp = makeTempDir("belay-bundled-skills-");
    const repo = path.join(tmp, "repo");
    const hostDataDir = path.join(tmp, "host-data");
    mkdirSync(repo, { recursive: true });
    mkdirSync(hostDataDir, { recursive: true });
    try {
      // Enforce 100% parity between plugins/belay/skills/* (excluding operator guide "belay") and bundled-skills-data.ts
      const skillsRoot = path.join(PLUGIN_ROOT, "skills");
      const diskSpecs: { name: string; files: Record<string, string> }[] = [];
      for (const name of readdirSync(skillsRoot).sort()) {
        if (name.startsWith(".") || name === "belay") continue;
        const skillDir = path.join(skillsRoot, name);
        if (!statSync(skillDir).isDirectory()) continue;
        const files: Record<string, string> = {};
        const walk = (cur: string, prefix: string) => {
          for (const entry of readdirSync(cur).sort()) {
            if (entry.startsWith(".")) continue;
            const full = path.join(cur, entry);
            const rel = prefix ? `${prefix}/${entry}` : entry;
            if (statSync(full).isDirectory()) walk(full, rel);
            else files[rel] = readFileSync(full, "utf8");
          }
        };
        walk(skillDir, "");
        diskSpecs.push({ name, files });
      }
      assert.deepEqual(BUNDLED_ATOMIC_SKILL_SPECS, diskSpecs);

      const bundled = discoverBundledAtomicSkills(repo, hostDataDir);
      const names = bundled.map((b) => b.name).sort();
      assert.deepEqual(names, [
        "poteto-daily-build",
        "poteto-daily-frame",
        "poteto-daily-review",
        "story-path-hunt",
      ]);
      for (const bundle of bundled) {
        assert.equal(bundle.source, "builtin");
        assert.deepEqual(
          bundle.auditFindings,
          [],
          `Expected 0 audit findings for bundled skill ${bundle.name}, got: ${JSON.stringify(bundle.auditFindings)}`,
        );
        const allowedRoot = resolveBundledAllowedRoot(bundle.rootDir, hostDataDir);
        assert.ok(allowedRoot, `Expected allowedRoot for ${bundle.name}`);
        const directAudit = auditSkillDirectory({
          repoPath: repo,
          dirPath: bundle.rootDir,
          allowedRoot,
        });
        assert.deepEqual(directAudit.auditFindings, []);
      }

      // Escaping paths never receive bundled allowedRoot
      assert.equal(resolveBundledAllowedRoot(tmp, hostDataDir), undefined);
      assert.equal(
        resolveBundledAllowedRoot(path.join(hostDataDir, "builtin-skills", "..", "other"), hostDataDir),
        undefined,
      );

      // Repo skill with same name overrides builtin copy
      const first = bundled[0];
      assert.ok(first);
      const repoOverride = {
        ...first,
        source: "repo_agents" as const,
        rootDir: path.join(repo, ".agents", "skills", first.name),
      };
      const merged = mergeWithBundledSkills(repo, [repoOverride], hostDataDir);
      const chosen = merged.find((b) => b.name === repoOverride.name);
      assert.equal(chosen?.source, "repo_agents");
      assert.equal(merged.length, bundled.length);

      // All built-in recipes conform strictly to BelayRecipeSchema
      const recipeIds = BUILTIN_BELAY_RECIPES.map((r) => BelayRecipeSchema.parse(r).id);
      assert.ok(recipeIds.includes("poteto-flow"));
      assert.ok(recipeIds.includes("release-story-hunt"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
