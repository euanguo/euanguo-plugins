import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import hostEntry from "../host.ts";
import { gangwayHostContract, gangwayHostSignals } from "../src/shared/contract.ts";
import {
  buildGangwayRef,
  classifyPolicyTier,
  DEFAULT_MAX_FILE_MB,
  DEFAULT_WIRE_GUARD_MB,
  estimateWireBytes,
  FAST_LANE_BYTES,
  getWireGuardBytes,
  isIgnoredPath,
  isPathWithinAllowedRoots,
  isSecretPath,
  isValidGangwayRef,
  METERED_WIRE_GUARD_MB,
  MIB,
  normalizeRelativePosixPath,
  sanitizeRefSegment,
} from "../src/shared/policy-rules.ts";
import { gangwayUiContract } from "../src/shared/rpc-contract.ts";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(TEST_DIR, "..");

describe("M0 package & manifest invariants", () => {
  it("declares manifest in package.json[\"bb\"] and omits bb.plugin.json", () => {
    assert.equal(existsSync(path.join(PKG_ROOT, "bb.plugin.json")), false);
    const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
    assert.equal(pkg.bb?.name, "Gangway");
    assert.equal(pkg.bb?.server, "./server.ts");
    assert.equal(pkg.bb?.app, "./app.tsx");
    assert.equal(pkg.bb?.host, "./host.ts");
    assert.deepEqual(pkg.bb?.skills, ["skills"]);
    assert.equal(pkg.bb?.branding?.icon, "./assets/icon.svg");
    assert.equal(pkg.repository?.directory, "plugins/gangway");
  });

  it("keeps skills/gangway/SKILL.md within <= 60 lines and <= 3 KB", () => {
    const skillPath = path.join(PKG_ROOT, "skills", "gangway", "SKILL.md");
    const raw = readFileSync(skillPath, "utf8");
    const lineCount = raw.split(/\r?\n/).length;
    const byteLength = Buffer.byteLength(raw, "utf8");
    assert.ok(lineCount <= 60, `SKILL.md has ${lineCount} lines (max 60)`);
    assert.ok(byteLength <= 3072, `SKILL.md is ${byteLength} bytes (max 3072)`);
  });

  it("passes experimental_scanPublicSdkOnly with zero violations", () => {
    const scan = experimental_scanPublicSdkOnly(PKG_ROOT, {
      allow: [
        /^react$/,
        /^react-dom$/,
        /^@bb-ui\//,
        /^zod$/,
        /^@radix-ui\//,
        /^class-variance-authority$/,
        /^clsx$/,
        /^tailwind-merge$/,
      ],
    });
    assert.deepEqual(scan.privateDependencies, []);
    // Production files must have zero violations; allow better-sqlite3 strictly in test/*.test.ts.
    const unexpectedViolations = scan.violations.filter(
      (v) => !(v.file.startsWith("test/") && v.specifier === "better-sqlite3"),
    );
    assert.deepEqual(unexpectedViolations, []);
  });
});

describe("M0 frozen Zod contracts", () => {
  it("defines all 23 host methods with strict retryability discipline", () => {
    const expectedMethods = [
      "probeCapabilities",
      "scanRepos",
      "inspectRepo",
      "startBundleJob",
      "bundleJobStatus",
      "readChunk",
      "writeChunk",
      "probeHttpRelay",
      "pushChunkHttp",
      "pullChunkHttp",
      "applyBundle",
      "collectFileManifest",
      "packFileDelta",
      "applyFileDelta",
      "createIsolatedWorktree",
      "removeIsolatedWorktree",
      "listManagedWorktrees",
      "watchRepo",
      "unwatchRepo",
      "cleanupTransfers",
      "readDiff",
      "cloneFromBundle",
      "deleteRef",
    ] as const;

    assert.deepEqual(Object.keys(gangwayHostContract).sort(), [...expectedMethods].sort());

    const retryableMethods = new Set([
      "probeCapabilities",
      "scanRepos",
      "inspectRepo",
      "bundleJobStatus",
      "probeHttpRelay",
      "collectFileManifest",
      "listManagedWorktrees",
      "readDiff",
    ]);

    for (const [name, method] of Object.entries(gangwayHostContract)) {
      if (retryableMethods.has(name)) {
        assert.equal(method.experimental_retryable, true, `${name} should be retryable`);
      } else {
        assert.equal(
          method.experimental_retryable,
          false,
          `${name} (write/stateful/chunk) MUST NOT be retryable`,
        );
      }
      assert.ok(method.input, `${name} missing input schema`);
      assert.ok(method.output, `${name} missing output schema`);
    }

    assert.ok(gangwayHostSignals.repoChanged.payload);
    assert.ok(gangwayHostSignals.jobProgress.payload);
  });

  it("validates UI RPC contract schemas and rejects unknown keys", () => {
    assert.ok(Object.keys(gangwayUiContract).length >= 13);
    assert.equal(gangwayUiContract.topologyGet.input.safeParse({}).success, true);
    assert.equal(
      gangwayUiContract.topologyGet.input.safeParse({ extraField: true }).success,
      false,
    );
    assert.equal(
      gangwayUiContract.transferStart.input.safeParse({
        action: "pull",
        sourceHostId: "host_alpha",
        sourceRepoPath: "/repos/acme-app",
        targetHostId: "host_beta",
        targetRepoPath: "/repos/acme-app",
        mode: "commits",
        destination: "isolated_ref",
      }).success,
      true,
    );
  });
});

describe("M0 policy rules & boundary checks", () => {
  it("locks default threshold constants", () => {
    assert.equal(FAST_LANE_BYTES, 128 * 1024);
    assert.equal(DEFAULT_WIRE_GUARD_MB, 20);
    assert.equal(METERED_WIRE_GUARD_MB, 5);
    assert.equal(DEFAULT_MAX_FILE_MB, 10);
    assert.equal(getWireGuardBytes("auto"), 20 * MIB);
    assert.equal(getWireGuardBytes("metered-cellular"), 5 * MIB);
  });

  it("blocks secrets while allowing .env.example and .env.sample", () => {
    const blocked = [
      ".env",
      ".env.local",
      ".env.production",
      "apps/web/.env.staging",
      ".env.example.local",
      "certs/server.pem",
      "keys/private.key",
      "bundle.p12",
      "legacy.pfx",
      ".ssh/id_rsa",
      "id_rsa.pub",
      "id_ed25519",
      "id_ed25519_work",
      ".npmrc",
      ".pypirc",
      "credentials.json",
      "credentials-prod.json",
      ".aws/config",
      "nested/.aws/credentials",
    ];
    for (const file of blocked) {
      assert.equal(isSecretPath(file), true, `Expected secret path blocked: ${file}`);
    }

    const allowed = [
      ".env.example",
      ".env.sample",
      "apps/web/.env.example",
      ".env.local.sample",
      "src/credentials-helper.ts",
      "src/env.ts",
    ];
    for (const file of allowed) {
      assert.equal(isSecretPath(file), false, `Expected safe path allowed: ${file}`);
    }
  });

  it("filters default ignored directories and extra globs", () => {
    assert.equal(isIgnoredPath("node_modules/pkg/index.js"), true);
    assert.equal(isIgnoredPath("apps/web/.next/trace"), true);
    assert.equal(isIgnoredPath(".git/config"), true);
    assert.equal(isIgnoredPath("src/index.ts", ["**/*.snap"]), false);
    assert.equal(isIgnoredPath("src/__snapshots__/a.snap", ["**/*.snap"]), true);
  });

  it("rejects path traversal and enforces strict allowedCloneRoots boundaries", () => {
    assert.equal(normalizeRelativePosixPath("../escape").ok, false);
    assert.equal(normalizeRelativePosixPath("src/../../escape").ok, false);
    assert.equal(normalizeRelativePosixPath("/etc/passwd").ok, false);
    assert.equal(normalizeRelativePosixPath("C:\\Windows\\system32").ok, false);
    assert.equal(normalizeRelativePosixPath("src/a\0b.ts").ok, false);
    const ok = normalizeRelativePosixPath("./src\\nested//file.ts");
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.path, "src/nested/file.ts");

    const roots = ["/repos/acme", "/work/mirrors"];
    assert.equal(isPathWithinAllowedRoots("/repos/acme/app", roots), true);
    assert.equal(isPathWithinAllowedRoots("/repos/acme", roots), true);
    assert.equal(isPathWithinAllowedRoots("/repos/acme-evil/app", roots), false);
    assert.equal(isPathWithinAllowedRoots("/repos/acme/../other/app", roots), false);
    assert.equal(isPathWithinAllowedRoots("relative/app", roots), false);
    assert.equal(isPathWithinAllowedRoots("/repos/acme\0evil", roots), false);
  });

  it("sanitizes refs and maps detached HEAD cleanly", () => {
    assert.equal(sanitizeRefSegment(null, "ABCDEF1234567890"), "detached/abcdef123456");
    assert.equal(sanitizeRefSegment("HEAD", "1234567"), "detached/1234567");
    const ref = buildGangwayRef("host:alpha/01", "feat/my branch..test.lock", "1234567");
    assert.equal(isValidGangwayRef(ref), true, `Expected valid ref, got: ${ref}`);
    assert.equal(
      buildGangwayRef("host-a", null, "deadbeef"),
      "refs/gangway/host-a/detached/deadbeef",
    );
    assert.equal(isValidGangwayRef("refs/heads/main"), false);
    assert.equal(isValidGangwayRef("refs/gangway/host-a/bad..ref"), false);
  });

  it("estimates wire bytes and classifies policy tiers", () => {
    assert.equal(estimateWireBytes(0), 0);
    assert.equal(estimateWireBytes(300), 400);
    assert.equal(estimateWireBytes(300, { doubleHop: true }), 800);
    assert.equal(classifyPolicyTier({
      isReadOnly: true,
      estimatedWireBytes: 999_999_999,
      wireGuardBytes: 1,
    }).tier, "tier0_readonly");
    const isolated = classifyPolicyTier({
      isReadOnly: false,
      estimatedWireBytes: 1024,
      wireGuardBytes: 20 * MIB,
    });
    assert.equal(isolated.tier, "tier1_isolated");
    assert.equal(isolated.requiresHumanUiOnly, false);
    const overGuard = classifyPolicyTier({
      isReadOnly: false,
      estimatedWireBytes: 25 * MIB,
      wireGuardBytes: 20 * MIB,
    });
    assert.equal(overGuard.tier, "tier2_approval");
    assert.equal(overGuard.requiresHumanUiOnly, false);
    const secret = classifyPolicyTier({
      isReadOnly: false,
      includesSecrets: true,
      estimatedWireBytes: 100,
      wireGuardBytes: 20 * MIB,
    });
    assert.equal(secret.requiresHumanUiOnly, true);
  });
});

describe("M0 host probeCapabilities", () => {
  it("reports real local runtime capabilities conforming to contract schema", async () => {
    const controller = new AbortController();
    const result = await hostEntry.handlers.probeCapabilities({}, {
      signal: controller.signal,
      lifecycle: { signal: controller.signal },
      experimental_paths: {
        dataDir: "/Users/example/.bb/plugins/gangway",
        tempDir: "/Users/example/.bb/tmp/gangway",
      },
      experimental_emitSignal: async () => {},
      experimental_watch: async () => ({ dispose: async () => {} }),
      experimental_retainWorker: () => ({ dispose: async () => {} }),
    });
    const parsed = gangwayHostContract.probeCapabilities.output.parse(result);
    assert.equal(parsed.nodeVersion, process.version);
    assert.ok(parsed.supportedEncodings.includes("gzip"));
    assert.ok(parsed.supportedEncodings.includes("identity"));
    const scanResult = await hostEntry.handlers.scanRepos(
      { searchRoots: ["/nonexistent/gangway-empty-probe-dir"] },
      {
        signal: controller.signal,
        lifecycle: { signal: controller.signal },
        experimental_paths: {
          dataDir: "/Users/example/.bb/plugins/gangway",
          tempDir: "/Users/example/.bb/tmp/gangway",
        },
        experimental_emitSignal: async () => {},
        experimental_watch: async () => ({ dispose: async () => {} }),
        experimental_retainWorker: () => ({ dispose: async () => {} }),
      },
    );
    assert.deepEqual(scanResult, { repos: [], truncated: false });
  });
});
