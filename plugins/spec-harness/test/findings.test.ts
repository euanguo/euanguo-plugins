import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyReviewVerdict,
  parseReviewVerdictText,
  strongerSeverity,
} from "../server/findings.ts";

const NOW = 1_700_000_300_000;

describe("findings ledger (Fail-Closed)", () => {
  it("tracks multiple findings simultaneously and never closes open findings by silence", () => {
    const round1 = applyReviewVerdict({
      runId: "run_1",
      reviewRound: 1,
      existing: [],
      verdict: {
        verdict: "fail",
        summary: "Found two blocking defects",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/auth.ts",
            line: 22,
            title: "Missing token signature verification",
            detail: "Accepts unsigned JWT payload",
            fix: "Verify HMAC signature before decoding",
          },
          {
            severity: "P1",
            dimension: "spec",
            file: "src/retry.ts",
            line: 45,
            title: "Retry ignores backoff cap",
            detail: "Delay grows unbounded",
            fix: "Clamp delay to maxDelayMs",
          },
        ],
        closures: [],
      },
      now: NOW,
    });

    assert.equal(round1.upserts.length, 2);
    assert.equal(round1.openBlockingCount, 2);
    assert.equal(round1.effectivePassed, false);

    // Round 2 reviewer claims verdict="pass" WITHOUT closing either finding -> MUST FAIL CLOSED!
    const round2 = applyReviewVerdict({
      runId: "run_1",
      reviewRound: 2,
      existing: round1.upserts,
      verdict: {
        verdict: "pass",
        summary: "Looks good",
        findings: [],
        closures: [],
      },
      now: NOW + 1000,
    });
    assert.equal(round2.openBlockingCount, 2);
    assert.equal(round2.effectivePassed, false);
  });

  it("prevents severity downgrade on re-raised chainKey and requires substantive proof to close", () => {
    const round1 = applyReviewVerdict({
      runId: "run_1",
      reviewRound: 1,
      existing: [],
      verdict: {
        verdict: "fail",
        summary: "Blocking bug",
        findings: [
          {
            chainKey: "auth-sig-check",
            severity: "P0",
            dimension: "security",
            file: "src/auth.ts",
            line: 10,
            title: "Unsigned token accepted",
            detail: "Signature check skipped",
            fix: "Enforce signature validation",
          },
        ],
        closures: [],
      },
      now: NOW,
    });

    const f0 = round1.upserts[0];
    assert.ok(f0);

    // Reviewer attempts to soften same chainKey to P2 and pass short closure proof
    const round2 = applyReviewVerdict({
      runId: "run_1",
      reviewRound: 2,
      existing: round1.upserts,
      verdict: {
        verdict: "fail",
        summary: "Still weak",
        findings: [
          {
            chainKey: "auth-sig-check",
            severity: "P2",
            dimension: "security",
            file: "src/auth.ts",
            line: 10,
            title: "Minor auth concern",
            detail: "Still incomplete",
            fix: "Finish check",
          },
        ],
        closures: [{ findingId: f0.id, proof: "fixed" }],
      },
      now: NOW + 1000,
    });
    assert.equal(round2.rejectedClosures.length, 1);
    assert.equal(round2.upserts[0]?.severity, "P0");
    assert.equal(round2.upserts[0]?.maxSeverity, "P0");
    assert.equal(round2.upserts[0]?.status, "open");

    // Substantive closure proof closes the finding cleanly
    const round3 = applyReviewVerdict({
      runId: "run_1",
      reviewRound: 3,
      existing: round2.upserts,
      verdict: {
        verdict: "pass",
        summary: "Verified fixed",
        findings: [],
        closures: [
          {
            findingId: f0.id,
            proof: "Verified HMAC check at src/auth.ts:14 and negative test in test/auth.test.ts",
          },
        ],
      },
      now: NOW + 2000,
    });
    assert.equal(round3.openBlockingCount, 0);
    assert.equal(round3.effectivePassed, true);
    assert.equal(round3.upserts[0]?.status, "fixed");
    assert.equal(strongerSeverity("P2", "P1"), "P1");
  });

  it("parses strict fenced JSON review verdicts and fails closed on ambiguous prose or multiple verdicts", () => {
    assert.equal(parseReviewVerdictText("LGTM! Everything looks clean."), null);
    const parsed = parseReviewVerdictText(
      "Summary:\n```json\n{\"verdict\":\"pass\",\"summary\":\"All checks verified\",\"findings\":[],\"closures\":[]}\n```",
    );
    assert.equal(parsed?.verdict, "pass");

    // Two valid verdict blocks in one reply -> ambiguous -> Fail-Closed null
    const ambiguous = parseReviewVerdictText(
      "```json\n{\"verdict\":\"fail\",\"summary\":\"first\",\"findings\":[],\"closures\":[]}\n```\n```json\n{\"verdict\":\"pass\",\"summary\":\"second\",\"findings\":[],\"closures\":[]}\n```",
    );
    assert.equal(ambiguous, null);
  });
});
