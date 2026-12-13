import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAutonomyAdmission,
  evaluateCommandApproval,
  isWithinQuietHours,
} from "../lib/domain/autonomy-policy.ts";
import {
  classifyLocalOnlyMemory,
  detectSensitiveContent,
} from "../lib/domain/sensitive-filter.ts";

test("detects overnight quiet hours accurately", () => {
  // 2026-12-03 23:30 UTC -> inside 23:00 (1380) .. 07:30 (450)
  const late = Date.UTC(2026, 11, 3, 23, 30, 0);
  const noon = Date.UTC(2026, 11, 3, 12, 0, 0);
  assert.equal(isWithinQuietHours(late, "UTC", 1380, 450), true);
  assert.equal(isWithinQuietHours(noon, "UTC", 1380, 450), false);
});

test("enforces L0-L3 level, global pause, quiet hours, and daily budget", () => {
  const noon = Date.UTC(2026, 11, 3, 12, 0, 0);
  const paused = checkAutonomyAdmission({
    level: "L3",
    requiredLevel: "L2",
    globalPaused: true,
    agentPaused: false,
    nowMs: noon,
    timezone: "UTC",
    respectQuietHours: true,
    quietStartMinute: 1380,
    quietEndMinute: 450,
    runsToday: 0,
    dailyBudget: 20,
  });
  assert.equal(paused.allowed, false);
  if (!paused.allowed) assert.equal(paused.reason, "global_emergency_pause");

  const allowed = checkAutonomyAdmission({
    level: "L2",
    requiredLevel: "L2",
    globalPaused: false,
    agentPaused: false,
    nowMs: noon,
    timezone: "UTC",
    respectQuietHours: true,
    quietStartMinute: 1380,
    quietEndMinute: 450,
    runsToday: 3,
    dailyBudget: 20,
  });
  assert.equal(allowed.allowed, true);
});

test("three-tier command approval catches chained commands and subshells", () => {
  const rules = {
    alwaysAllow: ["git status", "ls"],
    denyUnlessAsked: ["git push --force", "sudo"],
    alwaysDeny: ["rm -rf /"],
  };

  assert.equal(
    evaluateCommandApproval({ command: "git status && ls -la", rules }).verdict,
    "allow",
  );
  assert.equal(
    evaluateCommandApproval({
      command: "FOO=1 env git status; rm -rf /",
      rules,
    }).verdict,
    "deny",
  );
  assert.equal(
    evaluateCommandApproval({
      command: "git status && echo $(whoami)",
      rules,
    }).verdict,
    "ask",
  );
  assert.equal(
    evaluateCommandApproval({
      command: "git push --force origin main",
      rules,
      userExplicitlyAsked: false,
    }).verdict,
    "deny",
  );
  assert.equal(
    evaluateCommandApproval({
      command: "git push --force origin main",
      rules,
      userExplicitlyAsked: true,
    }).verdict,
    "ask",
  );
});

test("sensitive filter blocks tokens/keys and flags address/health notes local-only", () => {
  const sampleToken = ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_");
  const tokenHits = detectSensitiveContent(sampleToken);
  assert.equal(tokenHits.length > 0, true);
  assert.equal(tokenHits[0]?.kind, "api_token");

  assert.equal(classifyLocalOnlyMemory("家庭住址：示例路 88 号"), true);
  assert.equal(classifyLocalOnlyMemory("Prefer concise bullet points"), false);
});
