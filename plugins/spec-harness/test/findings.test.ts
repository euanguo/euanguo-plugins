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

  it("merges cross-seat same-location findings even when titles differ by language, preserving both evidences", () => {
    const merged = applyReviewVerdict({
      runId: "run_loc_merge",
      reviewRound: 1,
      existing: [],
      verdict: {
        verdict: "fail",
        summary: "Heterogeneous blind review duplicate report",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src\\Parser.ts",
            line: 12,
            title: "Missing null guard before parsing payload",
            detail: "English seat: payload parser dereferences null",
            fix: "Add null guard before dereference",
          },
          {
            severity: "P2",
            dimension: "code",
            file: "src/parser.ts",
            line: 12,
            title: "解析载荷前缺少空值保护",
            detail: "中文席位证据：空载荷会触发异常",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW,
    });
    assert.equal(merged.upserts.length, 1, "same file/line/dimension must collapse to one finding");
    const finding = merged.upserts[0];
    assert.ok(finding);
    assert.equal(finding.severity, "P2");
    assert.equal(finding.title, "Missing null guard before parsing payload");
    assert.match(finding.detail, /English seat: payload parser dereferences null/);
    assert.match(finding.detail, /中文席位证据：空载荷会触发异常/);
    assert.equal(finding.fix, "Add null guard before dereference");

    // Higher severity wins while first substantive title/detail evidence stays intact.
    const escalated = applyReviewVerdict({
      runId: "run_loc_merge",
      reviewRound: 2,
      existing: merged.upserts,
      verdict: {
        verdict: "fail",
        summary: "Second seat escalated severity",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "SRC/PARSER.TS",
            line: 12,
            title: "Payload parser crashes on null input",
            detail: "Second seat: crash reachable from public route",
            fix: "Guard null input",
          },
        ],
        closures: [],
      },
      now: NOW + 1000,
    });
    assert.equal(escalated.upserts.length, 1);
    assert.equal(escalated.upserts[0]?.id, finding.id);
    assert.equal(escalated.upserts[0]?.severity, "P1");
    assert.equal(escalated.upserts[0]?.maxSeverity, "P1");
    assert.match(escalated.upserts[0]?.detail ?? "", /English seat/);
    assert.match(escalated.upserts[0]?.detail ?? "", /Second seat: crash reachable/);
  });

  it("dedupes nearby lines with high title similarity and does not over-merge unrelated lines or dimensions", () => {
    const base = applyReviewVerdict({
      runId: "run_loc_near",
      reviewRound: 1,
      existing: [],
      verdict: {
        verdict: "fail",
        summary: "Base finding",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/cache.ts",
            line: 20,
            title: "Missing null guard before parsing request payload",
            detail: "First evidence line",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW,
    });
    const baseFinding = base.upserts[0];
    assert.ok(baseFinding);

    const nearEnglish = applyReviewVerdict({
      runId: "run_loc_near",
      reviewRound: 2,
      existing: base.upserts,
      verdict: {
        verdict: "fail",
        summary: "Nearby reworded English duplicate",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/cache.ts",
            line: 23,
            title: "Missing null guard parsing request payload",
            detail: "Second evidence line",
            fix: "Guard null",
          },
        ],
        closures: [],
      },
      now: NOW + 1000,
    });
    assert.equal(nearEnglish.upserts.length, 1);
    assert.equal(nearEnglish.upserts[0]?.id, baseFinding.id);
    assert.match(nearEnglish.upserts[0]?.detail ?? "", /First evidence line/);
    assert.match(nearEnglish.upserts[0]?.detail ?? "", /Second evidence line/);
    assert.equal(nearEnglish.upserts[0]?.fix, "Guard null");

    const chineseBase = applyReviewVerdict({
      runId: "run_loc_cn",
      reviewRound: 1,
      existing: [],
      verdict: {
        verdict: "fail",
        summary: "Base Chinese finding",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/parse.ts",
            line: 30,
            title: "解析载荷前缺少空值保护",
            detail: "中文首条证据",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW,
    });
    const nearChinese = applyReviewVerdict({
      runId: "run_loc_cn",
      reviewRound: 2,
      existing: chineseBase.upserts,
      verdict: {
        verdict: "fail",
        summary: "Nearby reworded Chinese duplicate",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/parse.ts",
            line: 32,
            title: "解析载荷前缺少空值校验",
            detail: "中文第二条证据",
            fix: "补充校验",
          },
        ],
        closures: [],
      },
      now: NOW + 1000,
    });
    assert.equal(nearChinese.upserts.length, 1);
    assert.equal(nearChinese.upserts[0]?.id, chineseBase.upserts[0]?.id);
    assert.match(nearChinese.upserts[0]?.detail ?? "", /中文首条证据/);
    assert.match(nearChinese.upserts[0]?.detail ?? "", /中文第二条证据/);

    const farLine = applyReviewVerdict({
      runId: "run_loc_near",
      reviewRound: 3,
      existing: nearEnglish.upserts,
      verdict: {
        verdict: "fail",
        summary: "Far line unrelated defect",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/cache.ts",
            line: 45,
            title: "Eviction policy drops entries updated in the same tick",
            detail: "Unrelated cache eviction issue",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW + 2000,
    });
    assert.equal(farLine.upserts.length, 1);
    assert.notEqual(farLine.upserts[0]?.id, baseFinding.id);

    const nearUnrelatedTitle = applyReviewVerdict({
      runId: "run_loc_near",
      reviewRound: 4,
      existing: nearEnglish.upserts,
      verdict: {
        verdict: "fail",
        summary: "Nearby line but unrelated title",
        findings: [
          {
            severity: "P2",
            dimension: "code",
            file: "src/cache.ts",
            line: 21,
            title: "Cache statistics counter overflows under bursty traffic",
            detail: "Different failure mode at nearby line",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW + 3000,
    });
    assert.equal(nearUnrelatedTitle.upserts.length, 1);
    assert.notEqual(nearUnrelatedTitle.upserts[0]?.id, baseFinding.id);

    const differentDimension = applyReviewVerdict({
      runId: "run_loc_near",
      reviewRound: 5,
      existing: nearEnglish.upserts,
      verdict: {
        verdict: "fail",
        summary: "Same location but different dimension",
        findings: [
          {
            severity: "P2",
            dimension: "security",
            file: "src/cache.ts",
            line: 20,
            title: "Cache key allows untrusted tenant collision",
            detail: "Security dimension must not merge with code dimension",
            fix: "",
          },
        ],
        closures: [],
      },
      now: NOW + 4000,
    });
    assert.equal(differentDimension.upserts.length, 1);
    assert.notEqual(differentDimension.upserts[0]?.id, baseFinding.id);
    assert.equal(differentDimension.upserts[0]?.dimension, "security");
  });
});
