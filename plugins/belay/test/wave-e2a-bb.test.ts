import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_BELAY_CONFIG } from "../belay-core/domain/index.ts";
import { readBoundedTextFile } from "../belay-host/support/read-bounded.ts";
import { BelaySessionDetailSchema } from "../lib/bb-domain.ts";
import { belayHostContract } from "../lib/host-contract.ts";
import { agentToolCaller } from "../server/action-router.ts";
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
} from "../server/bb-sqlite-migrations.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  HEAD_SHA,
  REPO_PATH,
  createFakeBb,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
} from "./wave-e1b-helpers.ts";

describe("Wave E2a SQLite v3 migrations", () => {
  it("upgrades frozen v1 -> v4 with defaults and appends v2/v3/v4 statements in order", () => {
    assert.equal(BELAY_BB_V3_E2A_STATEMENTS.length, 7);
    assert.equal(BELAY_BB_V4_E2B_STATEMENTS.length, 9);
    assert.equal(BELAY_BB_V5_E3_STATEMENTS.length, 7);
    assert.equal(BELAY_BB_V6_E4_STATEMENTS.length, 5);
    assert.deepEqual(
      BELAY_BB_MIGRATIONS.slice(-BELAY_BB_V6_E4_STATEMENTS.length),
      [...BELAY_BB_V6_E4_STATEMENTS],
    );
    assert.deepEqual(
      BELAY_BB_MIGRATIONS.slice(
        -(BELAY_BB_V6_E4_STATEMENTS.length + BELAY_BB_V5_E3_STATEMENTS.length),
        -BELAY_BB_V6_E4_STATEMENTS.length,
      ),
      [...BELAY_BB_V5_E3_STATEMENTS],
    );
    assert.deepEqual(
      BELAY_BB_MIGRATIONS.slice(
        -(BELAY_BB_V6_E4_STATEMENTS.length +
          BELAY_BB_V5_E3_STATEMENTS.length +
          BELAY_BB_V4_E2B_STATEMENTS.length),
        -(BELAY_BB_V6_E4_STATEMENTS.length + BELAY_BB_V5_E3_STATEMENTS.length),
      ),
      [...BELAY_BB_V4_E2B_STATEMENTS],
    );
    assert.deepEqual(
      BELAY_BB_MIGRATIONS.slice(
        -(BELAY_BB_V6_E4_STATEMENTS.length +
          BELAY_BB_V5_E3_STATEMENTS.length +
          BELAY_BB_V4_E2B_STATEMENTS.length +
          BELAY_BB_V3_E2A_STATEMENTS.length),
        -(BELAY_BB_V6_E4_STATEMENTS.length +
          BELAY_BB_V5_E3_STATEMENTS.length +
          BELAY_BB_V4_E2B_STATEMENTS.length),
      ),
      [...BELAY_BB_V3_E2A_STATEMENTS],
    );
    assert.equal(
      BELAY_BB_MIGRATIONS.length,
      BELAY_BB_V1_FROZEN_STATEMENTS.length +
        BELAY_BB_META_STATEMENTS.length +
        BELAY_BB_V2_STATEMENTS.length +
        BELAY_BB_V3_E2A_STATEMENTS.length +
        BELAY_BB_V4_E2B_STATEMENTS.length +
        BELAY_BB_V5_E3_STATEMENTS.length +
        BELAY_BB_V6_E4_STATEMENTS.length,
    );

    const { raw, db } = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        raw.exec(statement);
      }
      raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0001", REPO_PATH, "main", "Legacy session", "active", 100, 100);
      raw
        .prepare(
          `INSERT INTO belay_review_rounds
             (round_id, session_id, repo_path, status, isolation_mode, required_seats_json,
              rubric_version, soft_timeout_min, hard_timeout_min, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "rvr_sample0001",
          "ses_sample0001",
          REPO_PATH,
          "failed",
          "snapshot",
          JSON.stringify(["seat-a"]),
          "v1-5class",
          10,
          30,
          100,
          100,
        );
      raw
        .prepare(
          `INSERT INTO belay_review_seats
             (round_id, seat_key, status, provider_id, model, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run("rvr_sample0001", "seat-a", "submitted", "pi", "auto", 100);
      raw
        .prepare(
          `INSERT INTO belay_findings
             (finding_key, session_id, round_id, defect_class, severity, status, title, detail,
              summary, evidence_json, reported_by_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "logic:src_a_all",
          "ses_sample0001",
          "rvr_sample0001",
          "logic",
          "P1",
          "open",
          "Legacy finding",
          "Legacy detail",
          "Legacy summary",
          JSON.stringify([]),
          JSON.stringify(["seat-a"]),
          100,
          100,
        );

      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);

      const roundRow = raw
        .prepare(`SELECT intent FROM belay_review_rounds WHERE round_id = ?`)
        .get("rvr_sample0001") as { intent: string | null };
      assert.equal(roundRow.intent, null);
      const seatRow = raw
        .prepare(
          `SELECT lens, guidance_trust, instructions_digest, skill_names_json
           FROM belay_review_seats WHERE round_id = ? AND seat_key = ?`,
        )
        .get("rvr_sample0001", "seat-a") as {
        lens: string;
        guidance_trust: string;
        instructions_digest: string | null;
        skill_names_json: string | null;
      };
      assert.equal(seatRow.lens, "general");
      assert.equal(seatRow.guidance_trust, "trusted");
      assert.equal(seatRow.instructions_digest, null);
      assert.equal(seatRow.skill_names_json, null);
      const findingRow = raw
        .prepare(
          `SELECT raised_by_lenses_json, corroborated_count FROM belay_findings WHERE finding_key = ?`,
        )
        .get("logic:src_a_all") as { raised_by_lenses_json: string; corroborated_count: number };
      assert.equal(findingRow.raised_by_lenses_json, '["general"]');
      assert.equal(findingRow.corroborated_count, 1);
    } finally {
      raw.close();
    }
  });

  it("installs cleanly on a fresh database and stays idempotent across options.db restarts", async () => {
    const fresh = createMemorySqliteAdapter();
    try {
      applyBelayMigrationsToLocalDb(fresh.db, BELAY_BB_MIGRATIONS);
      for (const table of ["belay_review_rounds", "belay_review_seats", "belay_findings"]) {
        const cols = fresh.raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{
          name: string;
        }>;
        const names = new Set(cols.map((c) => c.name));
        if (table === "belay_review_rounds") assert.ok(names.has("intent"));
        if (table === "belay_review_seats") {
          for (const col of ["lens", "guidance_trust", "instructions_digest", "skill_names_json"]) {
            assert.ok(names.has(col), `${table} missing ${col}`);
          }
        }
        if (table === "belay_findings") {
          assert.ok(names.has("raised_by_lenses_json"));
          assert.ok(names.has("corroborated_count"));
        }
      }
    } finally {
      fresh.raw.close();
    }

    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2a-mig-"));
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
      });
      const initRes = (await runtime1.executeAction(
        "session.init",
        { title: "Migration restart", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      runtime1.dispose();

      const runtime2 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      applyBelayMigrationsToLocalDb(db);
      assert.equal(
        runtime2.stores.ledger.getSessionById(initRes.session.sessionId)?.sessionId,
        initRes.session.sessionId,
      );
      const count = raw.prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`).get() as {
        count: number;
      };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
      runtime2.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E2a readBoundedTextFile host support", () => {
  it("reads .md safely, truncates at UTF-8 boundaries, and rejects traversal/hidden/symlink/extensions", () => {
    assert.ok(Object.hasOwn(belayHostContract, "readBoundedTextFile"));
    assert.equal(belayHostContract.readBoundedTextFile.experimental_retryable, true);

    const tmp = mkdtempSync(path.join(os.tmpdir(), "belay-e2a-read-"));
    const repo = path.join(tmp, "repo");
    mkdirSync(path.join(repo, "docs"), { recursive: true });
    try {
      const content = "hello bounded world\n";
      writeFileSync(path.join(repo, "README.md"), content);
      writeFileSync(path.join(repo, "data.json"), '{"ok":true}\n');
      writeFileSync(path.join(repo, ".env"), "SECRET=1\n");
      writeFileSync(path.join(tmp, "outside.md"), "outside\n");
      writeFileSync(path.join(repo, "docs", "utf8.md"), "aaaaé");
      symlinkSync(path.join(repo, "README.md"), path.join(repo, "link.md"));

      const ok = readBoundedTextFile({ repoPath: repo, relPath: "README.md" });
      assert.equal(ok.content, content);
      assert.equal(ok.truncated, false);
      assert.equal(ok.bytes, Buffer.byteLength(content));
      assert.equal(ok.totalBytes, Buffer.byteLength(content));
      assert.equal(ok.contentSha256, createHash("sha256").update(content).digest("hex"));

      const truncated = readBoundedTextFile({
        repoPath: repo,
        relPath: "docs/utf8.md",
        maxBytes: 5,
      });
      assert.equal(truncated.truncated, true);
      assert.equal(truncated.content, "aaaa");
      assert.equal(truncated.bytes, 4);
      assert.equal(truncated.totalBytes, 6);

      const extAllowed = readBoundedTextFile({
        repoPath: repo,
        relPath: "data.json",
        allowedExtensions: [".json"],
      });
      assert.equal(extAllowed.content, '{"ok":true}\n');

      assert.throws(
        () => readBoundedTextFile({ repoPath: repo, relPath: "../outside.md" }),
        /INVALID_PATH/u,
      );
      assert.throws(
        () => readBoundedTextFile({ repoPath: repo, relPath: ".env" }),
        /UNSAFE_PATH/u,
      );
      assert.throws(
        () => readBoundedTextFile({ repoPath: repo, relPath: "data.json" }),
        /INVALID_EXTENSION/u,
      );
      assert.throws(
        () => readBoundedTextFile({ repoPath: repo, relPath: "link.md" }),
        /NOT_REGULAR_FILE/u,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("Wave E2a BB review lens/guidance alignment", () => {
  it("filters findings by lens, projects corrob/lenses in TOON, and validates BelaySessionDetailSchema", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2a-lens-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier, spawns } = createFakeVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost({
          loadTrustedConfig: async () => ({
            dirty: false,
            config: { ...DEFAULT_BELAY_CONFIG, gates: {} },
          }),
        }),
        verifier,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E2a lens filter", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      const round1 = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-sec", providerId: "pi", model: "auto", lens: "security" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      await runtime.reviews.submitSeat({
        token: spawns.at(-1)?.nonce ?? "",
        submission: {
          roundId: round1.round.roundId,
          seatKey: "seat-sec",
          verdict: "fail",
          summary: "Security findings",
          findings: [
            {
              defectClass: "auth-bypass",
              severity: "P1",
              title: "Auth bypass",
              detail: "Missing authorization check",
              file: "src/auth.ts",
              line: 10,
              evidence: "route skips guard",
            },
            {
              defectClass: "secret-leak",
              severity: "P2",
              title: "Secret leak",
              detail: "Token logged",
              file: "src/log.ts",
              line: 20,
              evidence: "log prints token",
            },
          ],
          closures: [],
        },
      });

      const round2 = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-perf", providerId: "codex", model: "auto", lens: "performance" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      await runtime.reviews.submitSeat({
        token: spawns.at(-1)?.nonce ?? "",
        submission: {
          roundId: round2.round.roundId,
          seatKey: "seat-perf",
          verdict: "fail",
          summary: "Performance findings",
          findings: [
            {
              defectClass: "auth-bypass",
              severity: "P1",
              title: "Auth bypass",
              detail: "Missing authorization check (corroborated)",
              file: "src/auth.ts",
              line: 10,
              evidence: "second seat confirms",
            },
            {
              defectClass: "quadratic-loop",
              severity: "P2",
              title: "Quadratic loop",
              detail: "Nested iteration",
              file: "src/perf.ts",
              line: 30,
              evidence: "O(n^2)",
            },
          ],
          closures: [],
        },
      });

      const reviewTool = fake.tools.get("belay_review");
      assert.ok(reviewTool);
      const secOut = await reviewTool.execute(
        { action: "findings", sessionId, lensFilter: "security" },
        { threadId: "thr_parent001", projectId: "", signal: new AbortController().signal },
      );
      assert.match(secOut, /corrob/u);
      assert.match(secOut, /lenses/u);
      assert.match(secOut, /security/u);
      assert.match(secOut, /Auth bypass/u);
      assert.match(secOut, /Secret leak/u);
      assert.equal(secOut.includes("Quadratic loop"), false);

      const perfOut = await reviewTool.execute(
        { action: "findings", sessionId, lensFilter: "performance" },
        { threadId: "thr_parent001", projectId: "", signal: new AbortController().signal },
      );
      assert.match(perfOut, /performance;security|security;performance/u);
      assert.match(perfOut, /Quadratic loop/u);
      assert.equal(perfOut.includes("Secret leak"), false);

      const detail = await runtime.buildSessionDetail(sessionId);
      const parsed = BelaySessionDetailSchema.safeParse(detail);
      assert.equal(
        parsed.success,
        true,
        parsed.success ? "" : JSON.stringify(parsed.error.issues),
      );
      const corroborated = detail.findings.find((f) => f.title === "Auth bypass");
      assert.ok(corroborated);
      assert.deepEqual(corroborated.raisedByLenses, ["performance", "security"]);
      assert.equal(corroborated.corroboratedCount, 2);
      assert.equal(corroborated.corroboratedLensCount, 2);
      const round1Detail = detail.reviewRounds.find(
        (round) => round.roundId === round1.round.roundId,
      );
      assert.ok(round1Detail);
      assert.equal(round1Detail.seats[0]?.lens, "security");
      assert.equal(round1Detail.seats[0]?.guidanceTrust, "trusted");
      assert.equal(
        BelaySessionDetailSchema.safeParse({ ...detail, unexpectedField: true }).success,
        false,
      );
      assert.equal(HEAD_SHA.length, 40);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
