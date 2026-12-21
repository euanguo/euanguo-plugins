import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { BelaySessionDetailSchema } from "../lib/bb-domain.ts";
import {
  DEFAULT_BELAY_GLOBAL_POLICY,
  mergeBelayPoliciesMonotonic,
} from "../lib/bb-policy.ts";
import {
  createReviewSnapshotOutputSchema,
  readBoundedTextFileInputSchema,
  readBoundedTextFileOutputSchema,
} from "../lib/host-schemas.ts";
import { BELAY_ACTIONS } from "../lib/rpc-contracts.ts";
import { agentToolCaller, uiRpcCaller } from "../server/action-router.ts";
import {
  applyBelayMigrationsToLocalDb,
  BELAY_BB_META_STATEMENTS,
  BELAY_BB_MIGRATIONS,
  BELAY_BB_V1_FROZEN_STATEMENTS,
  BELAY_BB_V4_E2B_STATEMENTS,
  BELAY_BB_V5_E3_STATEMENTS,
  BELAY_BB_V6_E4_STATEMENTS,
  BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
} from "../server/bb-sqlite-migrations.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import {
  belayReviewToolSchema,
  belaySubmitReviewToolSchema,
} from "../server/tool-schemas.ts";
import {
  ALT_HASH,
  BASE_SHA,
  HEAD_SHA,
  REPO_PATH,
  ZERO_HASH,
  createFakeBb,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
} from "./wave-e1b-helpers.ts";

const FINDING_KEY = "auth-bypass:src_auth_ts:all_a1b2c3d4e5f6";

function insertLegacySession(raw: ReturnType<typeof createMemorySqliteAdapter>["raw"]): void {
  raw
    .prepare(
      `INSERT INTO belay_sessions
         (session_id, repo_path, target_branch, title, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("ses_sample0001", REPO_PATH, "main", "Legacy session", "active", 100, 100);
}

function insertLegacyRound(raw: ReturnType<typeof createMemorySqliteAdapter>["raw"]): void {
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
}

function insertLegacyFinding(
  raw: ReturnType<typeof createMemorySqliteAdapter>["raw"],
  key: string,
  status: "open" | "closed",
): void {
  raw
    .prepare(
      `INSERT INTO belay_findings
         (finding_key, session_id, round_id, defect_class, severity, status, title, detail,
          summary, evidence_json, reported_by_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      key,
      "ses_sample0001",
      "rvr_sample0001",
      "logic",
      "P1",
      status,
      `Legacy ${key}`,
      "Legacy detail",
      "Legacy summary",
      JSON.stringify([]),
      JSON.stringify(["seat-a"]),
      100,
      100,
    );
}

function columnNames(
  raw: ReturnType<typeof createMemorySqliteAdapter>["raw"],
  table: string,
): Set<string> {
  const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(cols.map((col) => col.name));
}

describe("Wave E2b SQLite v4 migrations", () => {
  it("upgrades frozen v1 -> v4 and backfills closed finding resolution_kind", () => {
    assert.equal(BELAY_BB_V4_E2B_STATEMENTS.length, 9);
    assert.equal(BELAY_BB_V5_E3_STATEMENTS.length, 7);
    assert.equal(BELAY_BB_V6_E4_STATEMENTS.length, 5);
    assert.equal(BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length, 8);
    const v7 = BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length;
    const v6 = BELAY_BB_V6_E4_STATEMENTS.length;
    const v5 = BELAY_BB_V5_E3_STATEMENTS.length;
    const v4 = BELAY_BB_V4_E2B_STATEMENTS.length;
    const total = BELAY_BB_MIGRATIONS.length;
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7), [
      ...BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
    ]);
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7 - v6, total - v7), [
      ...BELAY_BB_V6_E4_STATEMENTS,
    ]);
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7 - v6 - v5, total - v7 - v6), [
      ...BELAY_BB_V5_E3_STATEMENTS,
    ]);
    assert.deepEqual(
      BELAY_BB_MIGRATIONS.slice(total - v7 - v6 - v5 - v4, total - v7 - v6 - v5),
      [...BELAY_BB_V4_E2B_STATEMENTS],
    );

    const { raw, db } = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        raw.exec(statement);
      }
      insertLegacySession(raw);
      insertLegacyRound(raw);
      insertLegacyFinding(raw, "legacy:waived", "closed");
      insertLegacyFinding(raw, "legacy:closure", "closed");
      insertLegacyFinding(raw, "legacy:open", "open");
      raw
        .prepare(
          `INSERT INTO belay_bb_finding_waivers
             (session_id, finding_key, waived_severity, reason, waived_by, waived_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "ses_sample0001",
          "legacy:waived",
          "P1",
          "Legacy verified waiver",
          "authority:ui",
          100,
        );

      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);

      const roundRow = raw
        .prepare(
          `SELECT mode, target_finding_keys_json, allow_auto_close_disproved_p1
           FROM belay_review_rounds WHERE round_id = ?`,
        )
        .get("rvr_sample0001") as {
        mode: string;
        target_finding_keys_json: string | null;
        allow_auto_close_disproved_p1: number;
      };
      assert.equal(roundRow.mode, "review");
      assert.equal(roundRow.target_finding_keys_json, null);
      assert.equal(roundRow.allow_auto_close_disproved_p1, 0);

      const seatRow = raw
        .prepare(`SELECT disproofs_json FROM belay_review_seats WHERE round_id = ? AND seat_key = ?`)
        .get("rvr_sample0001", "seat-a") as { disproofs_json: string | null };
      assert.equal(seatRow.disproofs_json, null);

      const resolutions = Object.fromEntries(
        (
          raw
            .prepare(`SELECT finding_key, resolution_kind, disprove_attempts FROM belay_findings`)
            .all() as Array<{
            finding_key: string;
            resolution_kind: string | null;
            disprove_attempts: number;
          }>
        ).map((row) => [row.finding_key, row]),
      );
      assert.equal(resolutions["legacy:waived"]?.resolution_kind, "ui_waiver");
      assert.equal(resolutions["legacy:closure"]?.resolution_kind, "fixed_closure");
      assert.equal(resolutions["legacy:open"]?.resolution_kind, null);
      assert.equal(resolutions["legacy:waived"]?.disprove_attempts, 0);
    } finally {
      raw.close();
    }
  });

  it("installs cleanly on a fresh database and stays idempotent across options.db restarts", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2b-mig-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);
      assert.deepEqual(
        [...columnNames(raw, "belay_review_rounds")].filter((name) =>
          ["mode", "target_finding_keys_json", "allow_auto_close_disproved_p1"].includes(name),
        ),
        ["mode", "target_finding_keys_json", "allow_auto_close_disproved_p1"],
      );
      assert.ok(columnNames(raw, "belay_review_seats").has("disproofs_json"));
      for (const col of [
        "resolution_kind",
        "disproof_evidence_json",
        "disproved_by_json",
        "disprove_attempts",
      ]) {
        assert.ok(columnNames(raw, "belay_findings").has(col), `belay_findings missing ${col}`);
      }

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
        { title: "E2b migration restart", repoPath: REPO_PATH },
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

describe("Wave E2b policy, host schemas, and strict tool schemas", () => {
  it("merges disprove policy monotonically", () => {
    const global = {
      ...DEFAULT_BELAY_GLOBAL_POLICY,
      maxDisproveRoundsPerFinding: 3,
      allowAutoCloseDisprovedP1: true,
    };
    const merged = mergeBelayPoliciesMonotonic(global, {
      maxDisproveRoundsPerFinding: 5,
      allowAutoCloseDisprovedP1: true,
    });
    assert.equal(merged.maxDisproveRoundsPerFinding, 3);
    assert.equal(merged.allowAutoCloseDisprovedP1, true);

    const projectDisables = mergeBelayPoliciesMonotonic(global, {
      allowAutoCloseDisprovedP1: false,
    });
    assert.equal(projectDisables.allowAutoCloseDisprovedP1, false);

    const globalOff = mergeBelayPoliciesMonotonic(
      { ...DEFAULT_BELAY_GLOBAL_POLICY, allowAutoCloseDisprovedP1: false },
      { allowAutoCloseDisprovedP1: true },
    );
    assert.equal(globalOff.allowAutoCloseDisprovedP1, false);

    const noProject = mergeBelayPoliciesMonotonic(global, null);
    assert.equal(noProject.maxDisproveRoundsPerFinding, 3);
    assert.equal(noProject.allowAutoCloseDisprovedP1, true);
  });

  it("bounds source-text reads and accepts optional snapshot tree content digests", () => {
    const base = { repoPath: "/repos/acme-app", relPath: "src/auth.ts" };
    assert.equal(
      readBoundedTextFileInputSchema.safeParse({
        ...base,
        maxBytes: 262_144,
        allowSourceText: true,
      }).success,
      true,
    );
    assert.equal(
      readBoundedTextFileInputSchema.safeParse({ ...base, maxBytes: 262_144 }).success,
      false,
    );
    assert.equal(
      readBoundedTextFileInputSchema.safeParse({
        ...base,
        maxBytes: 16_384,
        allowSourceText: true,
      }).success,
      true,
    );
    assert.equal(
      readBoundedTextFileInputSchema.safeParse({
        ...base,
        maxBytes: 262_145,
        allowSourceText: true,
      }).success,
      false,
    );
    assert.equal(
      readBoundedTextFileOutputSchema.safeParse({
        content: "x".repeat(262_144),
        truncated: false,
        bytes: 262_144,
        totalBytes: 262_144,
        contentSha256: ZERO_HASH,
      }).success,
      true,
    );
    assert.equal(
      createReviewSnapshotOutputSchema.safeParse({
        snapshotPath: "/repos/acme-app/.git/belay/review-snapshots/rvr_sample0001",
        headSha: HEAD_SHA,
        snapshotTreeSha: BASE_SHA,
        snapshotDigest: ALT_HASH,
        snapshotTreeContentDigest: ALT_HASH,
        skippedUntrackedCount: 0,
      }).success,
      true,
    );
  });

  it("accepts mode/targets/disproofs and rejects forged submit fields", () => {
    assert.equal(
      belayReviewToolSchema.safeParse({
        action: "start",
        mode: "disprove",
        targetFindingKeys: [FINDING_KEY],
      }).success,
      true,
    );
    assert.equal(
      belayReviewToolSchema.safeParse({
        action: "findings",
        statusFilter: "disproved_candidate",
      }).success,
      true,
    );
    assert.equal(belayReviewToolSchema.safeParse({ action: "start", mode: "forged" }).success, false);
    assert.equal(
      belayReviewToolSchema.safeParse({ action: "start", targetFindingKeys: [] }).success,
      false,
    );
    assert.equal(
      BELAY_ACTIONS["review.start"].input.safeParse({
        mode: "disprove",
        targetFindingKeys: [FINDING_KEY],
      }).success,
      true,
    );

    const baseSubmit = {
      roundId: "rvr_sample0001",
      seatKey: "seat-alpha",
      verdict: "pass",
      summary: "Snapshot evidence disproves the finding",
      findings: [],
      closures: [],
    };
    assert.equal(belaySubmitReviewToolSchema.safeParse(baseSubmit).success, true);
    for (const [field, value] of [
      ["mode", "disprove"],
      ["lens", "security"],
      ["vendorFamily", "openai"],
      ["guidanceTrust", "trusted"],
    ] as const) {
      assert.equal(
        belaySubmitReviewToolSchema.safeParse({ ...baseSubmit, [field]: value }).success,
        false,
        `forged ${field} must be rejected`,
      );
    }
    assert.equal(
      belaySubmitReviewToolSchema.safeParse({
        ...baseSubmit,
        disproofs: [{ findingKey: FINDING_KEY, verdict: "disproved" }],
      }).success,
      false,
    );
  });
});

describe("Wave E2b disprove round end-to-end", () => {
  it("lands P0 disproofs as disproved_candidate, blocks commit/finish, then closes via UI-only review.waive", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2b-disprove-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier, spawns } = createFakeVerifier();
      const snapshotContent = [
        "export function requireAuth() {",
        "  return true;",
        "}",
        "",
      ].join("\n");
      const readCalls: Array<{ repoPath: string; relPath: string; maxBytes?: number; allowSourceText?: boolean }> = [];
      const host = createFakeHost({
        readBoundedTextFile: async (input) => {
          readCalls.push({
            repoPath: input.repoPath,
            relPath: input.relPath,
            ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
            ...(input.allowSourceText !== undefined ? { allowSourceText: input.allowSourceText } : {}),
          });
          return {
            content: snapshotContent,
            truncated: false,
            bytes: Buffer.byteLength(snapshotContent),
            totalBytes: Buffer.byteLength(snapshotContent),
            contentSha256: ALT_HASH,
          };
        },
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        verifier,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E2b disprove", repoPath: REPO_PATH, threadId: "thr_parent001" },
        agentToolCaller({ threadId: "thr_parent001" }),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      for (const profile of [
        {
          id: "dp-origin",
          label: "Origin Reviewer",
          description: "Synthetic origin seat profile.",
          seatKey: "seat-origin",
          providerId: "pi",
          model: "model-origin",
          vendorFamily: "openai",
          enabled: true,
        },
        {
          id: "dp-alpha",
          label: "Disproof Alpha",
          description: "Synthetic heterogeneous disproof seat profile.",
          seatKey: "seat-alpha",
          providerId: "codex",
          model: "model-alpha",
          vendorFamily: "anthropic",
          enabled: true,
        },
        {
          id: "dp-beta",
          label: "Disproof Beta",
          description: "Synthetic second heterogeneous disproof seat profile.",
          seatKey: "seat-beta",
          providerId: "gemini",
          model: "model-beta",
          vendorFamily: "google",
          enabled: true,
        },
      ]) {
        await runtime.executeAction("profile.upsert", { profile }, uiRpcCaller(true));
      }

      const origin = (await runtime.executeAction(
        "review.start",
        { sessionId, profileIds: ["dp-origin"], isolationMode: "snapshot" },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      await runtime.reviews.submitSeat({
        token: spawns.at(-1)?.nonce ?? "",
        submission: {
          roundId: origin.round.roundId,
          seatKey: "seat-origin",
          verdict: "fail",
          summary: "Auth bypass confirmed",
          findings: [
            {
              defectClass: "auth-bypass",
              severity: "P0",
              title: "Auth bypass",
              detail: "The route skips the authorization guard.",
              file: "src/auth.ts",
              line: 10,
              symbol: "requireAuth",
              evidence: "route skips guard",
            },
          ],
          closures: [],
        },
      });
      const target = runtime.stores.review
        .listFindings({ sessionId })
        .find((finding) => finding.title === "Auth bypass");
      assert.ok(target);
      const findingKey = target.findingKey;
      assert.notEqual(findingKey, FINDING_KEY);
      assert.equal(target.status, "open");

      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              mode: "disprove",
              targetFindingKeys: [findingKey],
              isolationMode: "snapshot",
              seats: [
                {
                  seatKey: "seat-free",
                  providerId: "pi",
                  model: "model-origin",
                  instructions: "Please disprove the finding freely.",
                },
              ],
            },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "DISPROVE_FREE_GUIDANCE_FORBIDDEN",
      );

      const reviewTool = fake.tools.get("belay_review");
      assert.ok(reviewTool);
      const startOut = await reviewTool.execute(
        {
          action: "start",
          sessionId,
          mode: "disprove",
          targetFindingKeys: [findingKey],
          profileIds: ["dp-alpha", "dp-beta"],
          isolationMode: "snapshot",
        },
        { threadId: "thr_parent001", projectId: "", signal: new AbortController().signal },
      );
      assert.match(startOut, /mode=disprove/u);
      assert.match(startOut, new RegExp(findingKey, "u"));

      const disproofRound = runtime.stores.review.getLatestRound(sessionId);
      assert.ok(disproofRound);
      assert.equal(disproofRound.mode, "disprove");
      assert.deepEqual(disproofRound.targetFindingKeys, [findingKey]);
      assert.equal(disproofRound.allowAutoCloseDisprovedP1, false);
      const seats = runtime.stores.review.listSeats(disproofRound.roundId);
      assert.deepEqual(
        seats.map((seat) => seat.seatKey).sort(),
        ["seat-alpha", "seat-beta"],
      );

      const submitTool = fake.tools.get("belay_submit_review");
      assert.ok(submitTool);
      const evidence = {
        kind: "guard_exists" as const,
        file: "src/auth.ts",
        quote: "export function requireAuth() {",
        rationale:
          "The snapshot contains an explicit authorization guard exported before the route handler, so the reported bypass is unreachable.",
      };
      for (const seat of seats) {
        assert.ok(seat.actorId);
        const submitOut = await submitTool.execute(
          {
            roundId: disproofRound.roundId,
            seatKey: seat.seatKey,
            verdict: "pass",
            summary: "Verified snapshot evidence disproves the finding",
            findings: [],
            closures: [],
            disproofs: [
              {
                findingKey,
                verdict: "disproved",
                evidence,
                note: "Verified against the read-only snapshot",
              },
            ],
          },
          {
            threadId: seat.actorId ?? "",
            projectId: "",
            signal: new AbortController().signal,
          },
        );
        assert.match(submitOut, /submitted/u);
      }
      assert.ok(
        readCalls.some(
          (call) =>
            call.relPath === "src/auth.ts" &&
            call.maxBytes === 262_144 &&
            call.allowSourceText === true,
        ),
      );
      assert.equal(runtime.stores.review.getRound(disproofRound.roundId)?.status, "failed");

      const detail = await runtime.buildSessionDetail(sessionId);
      const parsed = BelaySessionDetailSchema.safeParse(detail);
      assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
      const candidate = detail.findings.find((finding) => finding.findingKey === findingKey);
      assert.ok(candidate);
      assert.equal(candidate.status, "disproved_candidate");
      assert.equal(candidate.resolutionKind ?? null, null);
      assert.equal(candidate.disproofEvidence?.length, 1);
      assert.equal(candidate.disproofEvidence?.[0]?.kind, "guard_exists");
      assert.deepEqual(candidate.disprovedBy?.slice().sort(), ["seat-alpha", "seat-beta"]);
      assert.equal(candidate.disproveAttempts, 1);
      assert.equal(detail.audit.openBlockingFindings, 1);

      const roundDetail = detail.reviewRounds.find(
        (round) => round.roundId === disproofRound.roundId,
      );
      assert.ok(roundDetail);
      assert.equal(roundDetail.mode, "disprove");
      assert.deepEqual(roundDetail.targetFindingKeys, [findingKey]);
      assert.equal(roundDetail.allowAutoCloseDisprovedP1, false);
      assert.ok(roundDetail.seats.every((seat) => (seat.disproofs?.length ?? 0) === 1));

      await assert.rejects(
        () =>
          runtime.executeAction(
            "session.finish",
            { sessionId, status: "completed" },
            uiRpcCaller(true),
          ),
        (err: { code?: string }) => err.code === "OPEN_BLOCKING_FINDINGS",
      );
      await assert.rejects(
        () =>
          runtime.workspace.commit({
            sessionId,
            repoPath: REPO_PATH,
            message: "feat: should be blocked by disproved candidate",
          }),
        (err: { code?: string }) => err.code === "OPEN_BLOCKING_FINDINGS",
      );

      const waived = (await runtime.executeAction(
        "review.waive",
        {
          sessionId,
          findingKey,
          reason: "Operator verified the heterogeneous disproof evidence",
        },
        uiRpcCaller(true),
      )) as {
        finding: {
          status: string;
          resolutionKind?: string | null;
          disproofEvidence?: readonly { kind: string }[];
        };
      };
      assert.equal(waived.finding.status, "closed");
      assert.equal(waived.finding.resolutionKind, "ui_waiver");
      assert.equal(waived.finding.disproofEvidence?.[0]?.kind, "guard_exists");

      const afterWaive = await runtime.buildSessionDetail(sessionId);
      const closed = afterWaive.findings.find((finding) => finding.findingKey === findingKey);
      assert.ok(closed);
      assert.equal(closed.status, "closed");
      assert.equal(closed.resolutionKind, "ui_waiver");
      assert.equal(closed.disproofEvidence?.length, 1);
      assert.deepEqual(closed.disprovedBy?.slice().sort(), ["seat-alpha", "seat-beta"]);
      assert.equal(afterWaive.audit.openBlockingFindings, 0);

      const waiverTime = runtime.metaStore.listWaivers(sessionId)[0]?.waivedAt ?? 0;
      assert.ok(waiverTime > 0);
      runtime.stores.review.upsertFindings(
        [
          {
            ...closed,
            status: "disproved_candidate",
            resolutionKind: null,
            updatedAt: waiverTime + 1,
          },
        ],
        waiverTime + 1,
      );
      const revoked = runtime.metaStore.revokeEscalatedWaivers(
        sessionId,
        runtime.stores.review.listFindings({ sessionId }),
      );
      assert.equal(revoked.length, 1);
      assert.equal(revoked[0]?.reason, "reopened_after_waiver");
      assert.equal(runtime.metaStore.listWaivers(sessionId).length, 0);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
