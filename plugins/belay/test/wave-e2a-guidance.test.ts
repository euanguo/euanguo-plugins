import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { BELAY_ACTIONS } from "../lib/rpc-contracts.ts";
import { ReviewSeatSpecInputSchema } from "../lib/rpc-schemas-ops.ts";
import { agentToolCaller } from "../server/action-router.ts";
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
  createFakeBb,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
} from "./wave-e1b-helpers.ts";

describe("Wave E2a BB review lens/guidance alignment", () => {
  it("persists lens and untrusted guidance, blocks unilateral historical P0 closure, and rejects forged trust fields", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2a-review-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier, spawns } = createFakeVerifier();
      const readCalls: Array<{ relPath: string; maxBytes?: number }> = [];
      const host = createFakeHost({
        readBoundedTextFile: async (input) => {
          readCalls.push({
            relPath: input.relPath,
            ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
          });
          const fileContent = "# Guidance\nCheck auth boundaries.\n";
          return {
            content: fileContent,
            truncated: false,
            bytes: Buffer.byteLength(fileContent),
            totalBytes: Buffer.byteLength(fileContent),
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
        {
          title: "E2a guidance",
          repoPath: REPO_PATH,
          threadId: "thr_parent001",
        },
        agentToolCaller({ threadId: "thr_parent001" }),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      const round1 = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      const token1 = spawns.at(-1)?.nonce ?? "";
      const firstSubmit = await runtime.reviews.submitSeat({
        token: token1,
        submission: {
          roundId: round1.round.roundId,
          seatKey: "seat-a",
          verdict: "fail",
          summary: "Critical auth issue",
          findings: [
            {
              defectClass: "auth-bypass",
              severity: "P0",
              title: "Auth bypass",
              detail: "Missing authorization check",
              file: "src/auth.ts",
              line: 10,
              evidence: "route skips guard",
            },
          ],
          closures: [],
        },
      });
      const historicalKey = firstSubmit.reduced.findings[0]?.findingKey ?? "";
      assert.ok(historicalKey.length > 0);
      assert.equal(
        runtime.stores.review.getFinding(sessionId, historicalKey)?.status,
        "open",
      );

      const reviewTool = fake.tools.get("belay_review");
      assert.ok(reviewTool);
      const startOut = await reviewTool.execute(
        {
          action: "start",
          sessionId,
          intent: "Audit auth boundary",
          diffBaseRef: BASE_SHA,
          seats: [
            {
              seatKey: "seat-a",
              providerId: "pi",
              model: "auto",
              lens: "security",
              instructions: "Focus on XSS and authorization.",
              instructionsFile: "docs/guidance.md",
            },
          ],
          isolationMode: "snapshot",
        },
        { threadId: "thr_parent001", projectId: "", signal: new AbortController().signal },
      );
      assert.match(startOut, /lens/u);
      assert.match(startOut, /trust/u);
      assert.match(startOut, /untrusted_agent/u);

      const round2 = runtime.stores.review.getLatestRound(sessionId);
      assert.ok(round2);
      assert.equal(round2.intent, "Audit auth boundary");
      const seat2 = runtime.stores.review.getSeat(round2.roundId, "seat-a");
      assert.ok(seat2);
      assert.equal(seat2.lens, "security");
      assert.equal(seat2.guidanceTrust, "untrusted_agent");
      assert.ok(typeof seat2.instructionsDigest === "string" && seat2.instructionsDigest.length === 64);
      assert.equal(readCalls.length, 1);
      assert.equal(readCalls[0]?.relPath, "docs/guidance.md");
      assert.equal(readCalls[0]?.maxBytes, 16_384);
      const prompt2 = spawns.at(-1)?.prompt ?? "";
      assert.match(prompt2, /lens: security/u);
      assert.match(prompt2, /trust="untrusted_agent"/u);
      assert.match(prompt2, /Audit auth boundary/u);
      assert.match(prompt2, /Check auth boundaries/u);

      const token2 = spawns.at(-1)?.nonce ?? "";
      const secondSubmit = await runtime.reviews.submitSeat({
        token: token2,
        submission: {
          roundId: round2.roundId,
          seatKey: "seat-a",
          verdict: "pass",
          summary: "Fixed with agent guidance",
          findings: [],
          closures: [
            {
              findingKey: historicalKey,
              proof: "Agent claims the auth guard was added and verified.",
            },
          ],
        },
      });
      assert.ok(
        secondSubmit.reduced.rejectedClosures.some(
          (item) =>
            item.findingKey === historicalKey && item.reason === "untrusted_seat_closure",
        ),
      );
      assert.equal(
        runtime.stores.review.getFinding(sessionId, historicalKey)?.status,
        "open",
      );

      // Forged vendorFamily / guidanceTrust are structurally rejected by strict schemas.
      for (const forged of [
        { seatKey: "seat-x", providerId: "pi", model: "auto", vendorFamily: "forged" },
        { seatKey: "seat-x", providerId: "pi", model: "auto", guidanceTrust: "trusted" },
      ]) {
        assert.equal(ReviewSeatSpecInputSchema.safeParse(forged).success, false);
        assert.equal(
          belayReviewToolSchema.safeParse({ action: "start", seats: [forged] }).success,
          false,
        );
        assert.equal(
          BELAY_ACTIONS["review.start"].input.safeParse({ seats: [forged] }).success,
          false,
        );
        await assert.rejects(
          () =>
            runtime.executeAction(
              "review.start",
              { sessionId, seats: [forged] },
              agentToolCaller({}),
            ),
          (err: { code?: string }) => err.code === "INVALID_INPUT",
        );
      }
      assert.equal(
        belaySubmitReviewToolSchema.safeParse({
          roundId: "rvr_sample0001",
          seatKey: "bad seat!",
          verdict: "pass",
          summary: "ok",
          findings: [],
          closures: [],
        }).success,
        false,
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("resolves diffBaseRef through inspectWorkspace to an exact commit SHA and fails closed on invalid refs", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e2a-diffref-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier, spawns } = createFakeVerifier();
      const inspectCalls: Array<{ repoPath: string; diffBaseRef?: string }> = [];
      const readDiffCalls: Array<{ base: unknown }> = [];
      const host = createFakeHost({
        inspectWorkspace: async (input) => {
          inspectCalls.push({
            repoPath: input.repoPath,
            ...(input.diffBaseRef !== undefined ? { diffBaseRef: input.diffBaseRef } : {}),
          });
          if (input.diffBaseRef === undefined || input.diffBaseRef === "main") {
            return {
              path: REPO_PATH,
              exists: true,
              isGitRepo: true,
              repositoryRoot: REPO_PATH,
              commonDir: `${REPO_PATH}/.git`,
              branch: "main",
              headSha: HEAD_SHA,
              remoteUrl: "https://github.com/example-org/acme-app.git",
              dirtyPaths: [],
              hasUnmergedPaths: false,
              ...(input.diffBaseRef === "main" ? { resolvedDiffBaseSha: BASE_SHA } : {}),
            };
          }
          throw new Error(`INVALID_DIFF_BASE_REF: ${input.diffBaseRef} is not a valid commit or ref`);
        },
        readDiff: async (input) => {
          readDiffCalls.push({ base: input.base });
          return {
            stat: "1 file changed",
            patch: "+added line\n",
            filesChanged: ["src/a.ts"],
            fileSummaries: [],
            truncated: false,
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
        { title: "E2a diffBaseRef", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;

      const started = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          diffBaseRef: "main",
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string; status: string } };
      assert.equal(started.round.status, "running");
      assert.ok(
        inspectCalls.some(
          (call) => call.repoPath === REPO_PATH && call.diffBaseRef === "main",
        ),
      );
      assert.equal(readDiffCalls.length, 1);
      assert.deepEqual(readDiffCalls[0]?.base, { kind: "commit", sha: BASE_SHA });
      const prompt = spawns.at(-1)?.prompt ?? "";
      assert.equal(prompt.includes("diff unavailable"), false);
      assert.match(prompt, /\+added line/u);

      await assert.rejects(
        () =>
          runtime.executeAction(
            "review.start",
            {
              sessionId,
              diffBaseRef: "missing-ref",
              seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
              isolationMode: "snapshot",
            },
            agentToolCaller({}),
          ),
        (err: { code?: string }) => err.code === "INVALID_DIFF_BASE_REF",
      );
      await runtime.executeAction(
        "review.cancel",
        { sessionId, roundId: started.round.roundId },
        agentToolCaller({}),
      );
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
