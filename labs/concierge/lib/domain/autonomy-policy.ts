import type { AutonomyLevel } from "../schemas/concierge.ts";

export const AUTONOMY_RANKS: Record<AutonomyLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
};

function wallClockMinutes(nowMs: number, timezone: string): number {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(nowMs);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

export function isWithinQuietHours(
  nowMs: number,
  timezone: string,
  quietStartMinute: number,
  quietEndMinute: number,
): boolean {
  if (quietStartMinute === quietEndMinute) return false;
  const current = wallClockMinutes(nowMs, timezone);
  if (quietStartMinute < quietEndMinute) {
    return current >= quietStartMinute && current < quietEndMinute;
  }
  return current >= quietStartMinute || current < quietEndMinute;
}

export function checkAutonomyAdmission(input: {
  readonly level: AutonomyLevel;
  readonly requiredLevel: AutonomyLevel;
  readonly globalPaused: boolean;
  readonly agentPaused: boolean;
  readonly nowMs: number;
  readonly timezone: string;
  readonly respectQuietHours: boolean;
  readonly quietStartMinute: number;
  readonly quietEndMinute: number;
  readonly runsToday: number;
  readonly dailyBudget: number;
}): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } {
  if (input.globalPaused) {
    return { allowed: false, reason: "global_emergency_pause" };
  }
  if (input.agentPaused) {
    return { allowed: false, reason: "agent_paused" };
  }
  if (AUTONOMY_RANKS[input.level] < AUTONOMY_RANKS[input.requiredLevel]) {
    return { allowed: false, reason: `level_${input.level}_below_${input.requiredLevel}` };
  }
  if (
    input.respectQuietHours &&
    isWithinQuietHours(
      input.nowMs,
      input.timezone,
      input.quietStartMinute,
      input.quietEndMinute,
    )
  ) {
    return { allowed: false, reason: "quiet_hours" };
  }
  if (input.runsToday >= input.dailyBudget) {
    return { allowed: false, reason: "daily_budget_exhausted" };
  }
  return { allowed: true };
}

export interface CommandApprovalRules {
  readonly alwaysDeny: readonly string[];
  readonly denyUnlessAsked: readonly string[];
  readonly alwaysAllow: readonly string[];
}

export type CommandVerdict = "allow" | "deny" | "ask";

const DEFAULT_ALWAYS_DENY = [
  "rm -rf /",
  "mkfs",
  "dd if=",
  "shutdown",
  "reboot",
];

function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];
    if (ch === "\\" && quote !== "'") {
      current += ch + (next ?? "");
      i += 1;
      continue;
    }
    if ((ch === "'" || ch === '"') && quote === null) {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === quote) {
      quote = null;
      current += ch;
      continue;
    }
    if (quote === null) {
      if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
        segments.push(current.trim());
        current = "";
        i += 1;
        continue;
      }
      if (ch === ";" || ch === "|" || ch === "\n") {
        segments.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments.filter(Boolean);
}

function unwrapPrefix(segment: string): string {
  let s = segment.trim();
  const envAssignRe = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/u;
  while (envAssignRe.test(s)) {
    s = s.replace(envAssignRe, "").trim();
  }
  for (const wrapper of ["env ", "nohup ", "command "]) {
    if (s.startsWith(wrapper)) {
      s = s.slice(wrapper.length).trim();
    }
  }
  return s;
}

function matchesPattern(segment: string, pattern: string): boolean {
  const normSeg = segment.trim();
  const normPat = pattern.trim();
  if (!normPat) return false;
  if (normPat.endsWith("*")) {
    return normSeg.startsWith(normPat.slice(0, -1));
  }
  return normSeg === normPat || normSeg.startsWith(`${normPat} `);
}

function hasUnsafeShellSyntax(segment: string): boolean {
  if (/`|\$\(|eval\s+/u.test(segment)) return true;
  const cleanedNull = segment.replace(/\b2>&1\b|\b\d?>\s*\/dev\/null\b/gu, "");
  return /(?:>>|>)/u.test(cleanedNull);
}

/**
 * Three-tier compound shell command reviewer inspired by approval-reviewer:
 * evaluates every chained segment and prevents subshell/redirect bypasses.
 */
export function evaluateCommandApproval(input: {
  readonly command: string;
  readonly rules?: Partial<CommandApprovalRules>;
  readonly userExplicitlyAsked?: boolean;
}): { readonly verdict: CommandVerdict; readonly reason: string } {
  const alwaysDeny = [
    ...DEFAULT_ALWAYS_DENY,
    ...(input.rules?.alwaysDeny ?? []),
  ];
  const denyUnlessAsked = input.rules?.denyUnlessAsked ?? [];
  const alwaysAllow = input.rules?.alwaysAllow ?? [];

  const segments = splitShellSegments(input.command);
  if (segments.length === 0) {
    return { verdict: "ask", reason: "empty_command" };
  }

  let allExplicitlyAllowed = true;

  for (const raw of segments) {
    const seg = unwrapPrefix(raw);
    if (alwaysDeny.some((pat) => matchesPattern(seg, pat) || seg.includes(pat))) {
      return { verdict: "deny", reason: `always_deny:${seg}` };
    }
    if (denyUnlessAsked.some((pat) => matchesPattern(seg, pat))) {
      if (!input.userExplicitlyAsked) {
        return { verdict: "deny", reason: `deny_unless_asked:${seg}` };
      }
      allExplicitlyAllowed = false;
      continue;
    }
    if (hasUnsafeShellSyntax(seg)) {
      allExplicitlyAllowed = false;
      continue;
    }
    if (!alwaysAllow.some((pat) => matchesPattern(seg, pat))) {
      allExplicitlyAllowed = false;
    }
  }

  return allExplicitlyAllowed
    ? { verdict: "allow", reason: "all_segments_allowed" }
    : { verdict: "ask", reason: "requires_human_or_model_review" };
}
