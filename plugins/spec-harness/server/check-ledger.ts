import { createHash } from "node:crypto";
import type {
  AntiGoodhartReport,
  CheckLedger,
  CheckLedgerEntry,
  CheckLedgerKind,
  GateCheckRequirement,
  GateCommand,
  GateCommandResult,
  GateObligation,
  GateObligationKind,
  GateRunSummary,
} from "../lib/schemas.ts";

/**
 * Durable per-check failure memory for Spec Harness gates & non-gate verification steps.
 *
 * Invariants:
 * - Every check has a stable ID (`<kind>:<gateId>#<hash>`, `<kind>:<ruleId>`, or reason kind).
 * - Failure increments only that check's strike count and retains its command for replay.
 * - Success clears only the checks that ran and passed; unrelated steps never clear Diff Guard.
 * - Zero executed checks is never positive evidence (`blocked_unconfigured` unless pre-declared N/A).
 */

export function emptyCheckLedger(): CheckLedger {
  return { entries: [] };
}

export function checkLedgerOf(ledger: CheckLedger | null | undefined): CheckLedger {
  return ledger ?? emptyCheckLedger();
}

export function checkIdForGate(
  kind: GateObligationKind,
  gateId: string,
  command?: string | null,
  cwdRelative?: string | null,
): string {
  const base = `${kind}:${gateId}`;
  const normalized = command?.trim();
  const normalizedCwd = (cwdRelative ?? "").trim().replace(/\\/g, "/");
  if (!normalized && !normalizedCwd) return base;
  // cwd-less gates keep historical hash layout so failure memory survives upgrades.
  const digest = createHash("sha256")
    .update(normalizedCwd ? `${normalized ?? ""}\0${normalizedCwd}` : (normalized ?? ""))
    .digest("hex")
    .slice(0, 8);
  return `${base}#${digest}`;
}

function diffGuardCheckId(ruleId: string): string {
  return `diff_guard:${ruleId}`;
}

function cloneEntries(ledger: CheckLedger | null | undefined): CheckLedgerEntry[] {
  return checkLedgerOf(ledger).entries.map((entry) => ({
    ...entry,
    scopeKey: entry.scopeKey ?? null,
  }));
}

function sameScope(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

function upsertEntry(
  entries: CheckLedgerEntry[],
  checkId: string,
  kind: CheckLedgerKind,
  label: string,
  scopeKey: string | null = null,
): CheckLedgerEntry {
  let entry = entries.find(
    (candidate) => candidate.checkId === checkId && sameScope(candidate.scopeKey, scopeKey),
  );
  if (!entry) {
    entry = {
      checkId,
      kind,
      label,
      scopeKey,
      strikes: 0,
      reasonKey: null,
      pending: false,
      pendingCommand: null,
      lastReason: null,
      lastFailedAt: null,
      lastPassedAt: null,
    };
    entries.push(entry);
  }
  if (label && entry.label !== label) entry.label = label;
  return entry;
}

function describeCommandFailure(result: GateCommandResult): string {
  if (result.timedOut) {
    return `${result.name} timed out after ${Math.round(result.durationMs / 1000)}s`;
  }
  return `${result.name} exit=${result.exitCode}`;
}

function commandForResult(
  result: GateCommandResult,
  commands: readonly GateCommand[] | undefined,
): GateCommand {
  const normalized = result.command.trim();
  const normalizedCwd = result.cwdRelative?.trim() ?? "";
  const configured = commands?.find(
    (command) =>
      command.id === result.id &&
      command.command.trim() === normalized &&
      (command.cwdRelative?.trim() ?? "") === normalizedCwd,
  );
  if (configured) return { ...configured, enabled: true };
  return {
    id: result.id,
    name: result.name,
    command: result.command,
    ...(result.cwdRelative ? { cwdRelative: result.cwdRelative } : {}),
    timeoutSec: result.timeoutSec ?? 180,
    required: result.required,
    enabled: true,
  };
}

function normalizeRequirementCwd(cwd: string | null | undefined): string | null {
  const normalized = (cwd ?? "").trim().replace(/\\/g, "/");
  return normalized.length > 0 ? normalized : null;
}

export function normalizeRequiredCheckRequirement(check: {
  readonly id?: string | null;
  readonly command?: string | null;
  readonly cwdRelative?: string | null;
}): GateCheckRequirement | null {
  const id = check.id?.trim() ?? "";
  const command = check.command?.trim() ?? "";
  if (!id || !command) return null;
  return { id, command, cwdRelative: normalizeRequirementCwd(check.cwdRelative) };
}

export function requiredCheckRequirementKey(req: GateCheckRequirement): string {
  return `${req.id}\0${req.command}\0${req.cwdRelative ?? ""}`;
}

export function normalizeRequiredCheckRequirements(
  checks: readonly GateCheckRequirement[],
): GateCheckRequirement[] {
  const byKey = new Map<string, GateCheckRequirement>();
  for (const check of checks) {
    const normalized = normalizeRequiredCheckRequirement(check);
    if (normalized) byKey.set(requiredCheckRequirementKey(normalized), normalized);
  }
  return Array.from(byKey.values()).sort((a, b) =>
    requiredCheckRequirementKey(a).localeCompare(requiredCheckRequirementKey(b)),
  );
}

export function requiredChecksFromGates(
  gates: ReadonlyArray<{
    readonly id: string;
    readonly command: string;
    readonly cwdRelative?: string | null;
    readonly required?: boolean;
  }>,
): GateCheckRequirement[] {
  return normalizeRequiredCheckRequirements(
    gates
      .filter((gate) => gate.required !== false)
      .map((gate) => ({
        id: gate.id,
        command: gate.command,
        cwdRelative: gate.cwdRelative ?? null,
      })),
  );
}

export function mergeRequiredCheckRequirements(
  existing: readonly GateCheckRequirement[] | null | undefined,
  incoming: readonly GateCheckRequirement[],
): GateCheckRequirement[] {
  return normalizeRequiredCheckRequirements([...(existing ?? []), ...incoming]);
}

export function augmentGateObligationRequiredChecks(params: {
  readonly obligation: GateObligation;
  readonly requiredChecks: readonly GateCheckRequirement[];
  readonly now: number;
}): { readonly obligation: GateObligation; readonly changed: boolean } {
  const existing = normalizeRequiredCheckRequirements(params.obligation.requiredChecks ?? []);
  const merged = mergeRequiredCheckRequirements(existing, params.requiredChecks);
  let required = params.obligation.required;
  let reason = params.obligation.reason;
  let changed = merged.length !== existing.length;
  if (params.obligation.source === "default" && !required && merged.length > 0) {
    required = true;
    reason = null;
    changed = true;
  }
  if (!changed) return { obligation: params.obligation, changed: false };
  return {
    obligation: {
      ...params.obligation,
      required,
      reason,
      requiredChecks: merged,
      updatedAt: params.now,
    },
    changed: true,
  };
}

export function maxLedgerStrikes(ledger: CheckLedger | null | undefined): number {
  return checkLedgerOf(ledger).entries.reduce(
    (max, entry) => (entry.retired === true ? max : Math.max(max, entry.strikes)),
    0,
  );
}

export function trippedCheckIds(
  ledger: CheckLedger | null | undefined,
  maxStrikes: number,
): string[] {
  return Array.from(
    new Set(
      checkLedgerOf(ledger)
        .entries.filter((entry) => entry.retired !== true && entry.strikes >= maxStrikes)
        .map((entry) => entry.checkId),
    ),
  );
}

function clearDiffGuardEntry(entry: CheckLedgerEntry, now: number): void {
  entry.strikes = 0;
  entry.pending = false;
  entry.pendingCommand = null;
  entry.lastReason = null;
  entry.lastPassedAt = now;
}

/** Retires a split slice's unresolved Diff Guard obligations onto replacement scopes. */
export function retireDiffGuardScopeForSplit(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly retiredScopeKey: string;
  readonly replacementScopeKeys: readonly string[];
  readonly now: number;
}): CheckLedger {
  const entries = cloneEntries(params.ledger);
  const retiredScopeKey = params.retiredScopeKey.trim();
  const replacementKeys = Array.from(
    new Set(params.replacementScopeKeys.map((key) => key.trim()).filter(Boolean)),
  )
    .filter((key) => key !== retiredScopeKey)
    .sort();
  if (!retiredScopeKey || replacementKeys.length === 0) return { entries };

  for (const entry of entries) {
    if (entry.kind !== "diff_guard") continue;
    if (entry.scopeKey === retiredScopeKey && entry.retired !== true) {
      if (entry.strikes === 0 && !entry.pending) continue;
      entry.retired = true;
      entry.replacedBy = [...replacementKeys];
      entry.resolvedReplacementScopes = [];
      continue;
    }
    if (entry.retired === true && (entry.replacedBy ?? []).includes(retiredScopeKey)) {
      const next = new Set<string>();
      for (const key of entry.replacedBy ?? []) {
        if (key === retiredScopeKey) {
          for (const rep of replacementKeys) next.add(rep);
        } else {
          next.add(key);
        }
      }
      const replacedBy = Array.from(next).sort();
      entry.replacedBy = replacedBy;
      const resolved = new Set(
        (entry.resolvedReplacementScopes ?? []).filter(
          (scope) => scope !== retiredScopeKey && replacedBy.includes(scope),
        ),
      );
      entry.resolvedReplacementScopes = Array.from(resolved);
      if (replacedBy.length > 0 && replacedBy.every((scope) => resolved.has(scope))) {
        clearDiffGuardEntry(entry, params.now);
      }
    }
  }
  return { entries };
}

export function resolveRetiredDiffGuardScopesForWaves(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly waves: ReadonlyArray<{
    readonly waveKey?: string | null;
    readonly seq?: number;
    readonly status: string;
  }>;
  readonly now: number;
}): CheckLedger {
  const entries = cloneEntries(params.ledger);
  const passedScopes = new Set(
    params.waves
      .filter((wave) => wave.status === "passed")
      .map((wave) =>
        (wave.waveKey?.trim() || (wave.seq !== undefined ? `w${wave.seq}` : "")).trim(),
      )
      .filter(Boolean),
  );
  for (const entry of entries) {
    if (entry.kind !== "diff_guard" || entry.retired !== true) continue;
    const replacedBy = entry.replacedBy ?? [];
    if (replacedBy.length === 0) continue;
    const resolved = new Set(entry.resolvedReplacementScopes ?? []);
    for (const scope of replacedBy) {
      if (passedScopes.has(scope)) resolved.add(scope);
    }
    entry.resolvedReplacementScopes = Array.from(resolved);
    if (replacedBy.every((scope) => resolved.has(scope))) {
      clearDiffGuardEntry(entry, params.now);
    }
  }
  return { entries };
}

export function unresolvedRetiredDiffGuardEntries(
  ledger: CheckLedger | null | undefined,
): CheckLedgerEntry[] {
  return checkLedgerOf(ledger).entries.filter((entry) => {
    if (entry.kind !== "diff_guard" || entry.retired !== true || !entry.pending) return false;
    const replacedBy = entry.replacedBy ?? [];
    if (replacedBy.length === 0) return false;
    const resolved = new Set(entry.resolvedReplacementScopes ?? []);
    return !replacedBy.every((scope) => resolved.has(scope));
  });
}

export function pendingCommandsFor(
  ledger: CheckLedger | null | undefined,
  kind: GateObligationKind,
): GateCommand[] {
  return checkLedgerOf(ledger)
    .entries.filter(
      (entry) => entry.kind === kind && entry.pending && entry.pendingCommand !== null,
    )
    .map((entry) => ({ ...(entry.pendingCommand as GateCommand), enabled: true }));
}

function mergeCommandKey(command: Pick<GateCommand, "command" | "cwdRelative">): string {
  return `${command.command.trim()}\0${command.cwdRelative?.trim() ?? ""}`;
}

/** Places pending (previously failed) commands before newly configured base commands. */
export function mergePendingCommands(
  pending: readonly GateCommand[],
  base: readonly GateCommand[],
): GateCommand[] {
  const merged: GateCommand[] = [];
  const seen = new Set<string>();
  for (const command of pending) {
    const key = mergeCommandKey(command);
    if (!command.command.trim() || seen.has(key)) continue;
    seen.add(key);
    merged.push({ ...command, enabled: true });
  }
  for (const command of base) {
    if (seen.has(mergeCommandKey(command))) continue;
    merged.push(command);
  }
  return merged;
}

export interface GateLedgerUpdate {
  readonly ledger: CheckLedger;
  readonly failingCheckIds: string[];
}

export function applyGateSummary(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly kind: GateObligationKind;
  readonly summary: GateRunSummary;
  readonly commands?: readonly GateCommand[];
  readonly now: number;
}): GateLedgerUpdate {
  const { ledger, kind, summary, commands, now } = params;
  if (summary.results.length === 0) {
    return { ledger: checkLedgerOf(ledger), failingCheckIds: [] };
  }
  const entries = cloneEntries(ledger);
  const failingCheckIds: string[] = [];

  for (const result of summary.results) {
    const checkId = checkIdForGate(kind, result.id, result.command, result.cwdRelative ?? null);
    if (result.required === false) {
      if (result.passed) {
        const entry = upsertEntry(entries, checkId, kind, result.name);
        entry.strikes = 0;
        entry.pending = false;
        entry.pendingCommand = null;
        entry.lastReason = null;
        entry.lastPassedAt = now;
      } else {
        const existing = entries.find(
          (candidate) => candidate.checkId === checkId && sameScope(candidate.scopeKey, null),
        );
        const warningReason = `可选检查未通过（仅警告）：${describeCommandFailure(result)}`;
        if (!existing) {
          const entry = upsertEntry(entries, checkId, kind, result.name);
          entry.lastReason = warningReason;
          entry.lastFailedAt = now;
        } else if (existing.strikes === 0 && !existing.pending) {
          existing.lastReason = warningReason;
          existing.lastFailedAt = now;
        }
      }
      continue;
    }

    const entry = upsertEntry(entries, checkId, kind, result.name);
    if (result.passed) {
      entry.strikes = 0;
      entry.pending = false;
      entry.pendingCommand = null;
      entry.lastReason = null;
      entry.lastPassedAt = now;
    } else {
      entry.strikes += 1;
      entry.pending = true;
      entry.pendingCommand = commandForResult(result, commands);
      entry.lastReason = describeCommandFailure(result);
      entry.lastFailedAt = now;
      failingCheckIds.push(checkId);
    }
  }
  return { ledger: { entries }, failingCheckIds };
}

export function applyDiffGuardReport(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly report: AntiGoodhartReport;
  readonly now: number;
  readonly scopeKey?: string | null;
}): GateLedgerUpdate {
  const { ledger, report, now } = params;
  const scopeKey = params.scopeKey ?? null;
  const entries = cloneEntries(ledger);

  if (report.passed) {
    for (const entry of entries) {
      if (entry.kind !== "diff_guard") continue;
      if (entry.retired === true) {
        const replacedBy = entry.replacedBy ?? [];
        if (replacedBy.length === 0) {
          if (scopeKey === null) clearDiffGuardEntry(entry, now);
          continue;
        }
        if (scopeKey !== null && !replacedBy.includes(scopeKey)) continue;
        const resolved = new Set(entry.resolvedReplacementScopes ?? []);
        if (scopeKey === null) {
          for (const scope of replacedBy) resolved.add(scope);
        } else {
          resolved.add(scopeKey);
        }
        entry.resolvedReplacementScopes = Array.from(resolved);
        if (replacedBy.every((scope) => resolved.has(scope))) {
          clearDiffGuardEntry(entry, now);
        }
        continue;
      }
      if (scopeKey !== null && !sameScope(entry.scopeKey, scopeKey)) continue;
      clearDiffGuardEntry(entry, now);
    }
    return { ledger: { entries }, failingCheckIds: [] };
  }

  const failingCheckIds = new Set<string>();
  for (const violation of report.violations) {
    if (violation.severity !== "error") continue;
    const checkId = diffGuardCheckId(violation.ruleId);
    if (failingCheckIds.has(checkId)) continue;
    failingCheckIds.add(checkId);
    const entry = upsertEntry(entries, checkId, "diff_guard", violation.ruleId, scopeKey);
    entry.strikes += 1;
    entry.pending = true;
    entry.pendingCommand = null;
    entry.lastReason = `${violation.ruleId}@${violation.file}`;
    entry.lastFailedAt = now;
  }
  return { ledger: { entries }, failingCheckIds: Array.from(failingCheckIds) };
}

export function markReasonCheckPassed(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly kind: Extract<CheckLedgerKind, "spec_review" | "plan">;
  readonly now: number;
}): CheckLedger {
  const { ledger, kind, now } = params;
  const entries = cloneEntries(ledger);
  const entry = entries.find((candidate) => candidate.kind === kind && candidate.checkId === kind);
  if (!entry) return { entries };
  entry.strikes = 0;
  entry.reasonKey = null;
  entry.pending = false;
  entry.pendingCommand = null;
  entry.lastReason = null;
  entry.lastPassedAt = now;
  return { entries };
}

export function applyReasonStrike(params: {
  readonly ledger: CheckLedger | null | undefined;
  readonly kind: Extract<CheckLedgerKind, "spec_review" | "plan">;
  readonly label: string;
  readonly reasonKey: string;
  readonly reason: string;
  readonly now: number;
}): { readonly ledger: CheckLedger; readonly strikes: number } {
  const { ledger, kind, label, reasonKey, reason, now } = params;
  const entries = cloneEntries(ledger);
  const entry = upsertEntry(entries, kind, kind, label);
  entry.strikes = entry.reasonKey === reasonKey ? entry.strikes + 1 : 1;
  entry.reasonKey = reasonKey;
  entry.pending = true;
  entry.pendingCommand = null;
  entry.lastReason = reason;
  entry.lastFailedAt = now;
  return { ledger: { entries }, strikes: entry.strikes };
}

export function summarizeCheckLedger(ledger: CheckLedger | null | undefined): {
  readonly strikes: number;
  readonly pending: Array<{ checkId: string; kind: CheckLedgerKind; label: string; strikes: number }>;
} {
  const entries = checkLedgerOf(ledger).entries;
  return {
    strikes: maxLedgerStrikes(ledger),
    pending: entries
      .filter((entry) => entry.pending)
      .map((entry) => ({
        checkId: entry.checkId,
        kind: entry.kind,
        label: entry.label,
        strikes: entry.strikes,
      })),
  };
}

export type GateOutcome =
  | { readonly verdict: "passed"; readonly warnings?: readonly string[] }
  | { readonly verdict: "failed"; readonly reason: string; readonly warnings?: readonly string[] }
  | {
      readonly verdict: "blocked_unconfigured";
      readonly reason: string;
      readonly warnings?: readonly string[];
    }
  | {
      readonly verdict: "not_applicable";
      readonly reason: string;
      readonly warnings?: readonly string[];
    };

export function evaluateGateOutcome(params: {
  readonly summary: GateRunSummary;
  readonly obligation?: GateObligation | null;
}): GateOutcome {
  const { summary, obligation } = params;
  const executed = summary.executedCount ?? summary.results.length;
  const failing = summary.results.filter((result) => !result.passed);
  const failingRequired = failing.filter((result) => result.required);
  const failingOptional = failing.filter((result) => !result.required);
  const warnings =
    failingOptional.length > 0
      ? [
          `可选检查未通过（仅警告，不阻断）：${failingOptional
            .map((result) => describeCommandFailure(result))
            .join(", ")}`,
        ]
      : undefined;
  const withWarnings = warnings ? { warnings } : {};

  if (summary.treeTampered) {
    return {
      verdict: "failed",
      reason: "workspace tree mutated unexpectedly during gate execution",
      ...withWarnings,
    };
  }

  const expectedRequiredChecks = normalizeRequiredCheckRequirements(
    obligation?.requiredChecks ?? [],
  );
  const obligationRequired = obligation?.required !== false;

  if (executed === 0) {
    const notApplicableReason =
      obligation?.reason ?? summary.notApplicableReason ?? "未配置检查命令";
    if (obligation && obligation.required === false) {
      return { verdict: "not_applicable", reason: notApplicableReason };
    }
    const missingSuffix =
      obligationRequired && expectedRequiredChecks.length > 0
        ? `；未履行的必选检查：${expectedRequiredChecks
            .slice(0, 5)
            .map((req) => `${req.id} (${req.command})`)
            .join(", ")}`
        : "";
    return {
      verdict: "blocked_unconfigured",
      reason: `必选检查集合未执行任何检查（零项不计为通过）：${notApplicableReason}${missingSuffix}`,
    };
  }

  if (summary.unconfigured === true) {
    return {
      verdict: "blocked_unconfigured",
      reason: "检查集合被标记为未配置，不能记为通过。",
    };
  }

  if (failingRequired.length > 0) {
    return {
      verdict: "failed",
      reason:
        failingRequired.map((result) => describeCommandFailure(result)).join(", ") ||
        "check failed",
      ...withWarnings,
    };
  }

  if (obligationRequired && expectedRequiredChecks.length > 0) {
    const missingRequired = expectedRequiredChecks.filter(
      (expected) =>
        !summary.results.some(
          (result) =>
            result.required !== false &&
            result.id === expected.id &&
            result.command.trim() === expected.command &&
            normalizeRequirementCwd(result.cwdRelative) === expected.cwdRelative,
        ),
    );
    if (missingRequired.length > 0) {
      return {
        verdict: "blocked_unconfigured",
        reason: `必选检查缺失、被禁用或被其他检查替代（其他检查通过不可代替必选义务）：${missingRequired
          .slice(0, 5)
          .map((req) => `${req.id} (${req.command})`)
          .join(", ")}`,
        ...withWarnings,
      };
    }
  }

  if (
    summary.passed ||
    failingOptional.length > 0 ||
    (summary.results.length > 0 && summary.results.every((result) => result.required === false))
  ) {
    return { verdict: "passed", ...withWarnings };
  }

  return {
    verdict: "failed",
    reason: "check failed",
    ...withWarnings,
  };
}

export function resolveGateObligation(params: {
  readonly run: { readonly gateObligations?: readonly GateObligation[] | null };
  readonly kind: GateObligationKind;
  readonly configuredCount: number;
  readonly requiredChecks?: readonly GateCheckRequirement[];
  readonly forceRequired?: boolean;
  readonly now: number;
}): { readonly obligation: GateObligation; readonly created: boolean } {
  const existing = (params.run.gateObligations ?? []).find((entry) => entry.kind === params.kind);
  if (existing) {
    return {
      obligation: {
        ...existing,
        requiredChecks: normalizeRequiredCheckRequirements(existing.requiredChecks ?? []),
      },
      created: false,
    };
  }
  const normalizedRequiredChecks =
    params.requiredChecks === undefined
      ? null
      : normalizeRequiredCheckRequirements(params.requiredChecks);
  const configured = params.configuredCount > 0;
  const required =
    params.forceRequired === true ||
    (normalizedRequiredChecks !== null ? normalizedRequiredChecks.length > 0 : configured);
  const reason = required
    ? null
    : normalizedRequiredChecks !== null && configured
      ? "仅配置可选检查（不含必选项）；零项必选不计为通过"
      : "未配置检查命令（零项不计为通过）";
  return {
    obligation: {
      kind: params.kind,
      required,
      reason,
      source: "default",
      requiredChecks: normalizedRequiredChecks ?? [],
      updatedAt: params.now,
    },
    created: true,
  };
}

export function upsertGateObligation(
  obligations: readonly GateObligation[] | null | undefined,
  next: GateObligation,
): GateObligation[] {
  const list = (obligations ?? []).filter((entry) => entry.kind !== next.kind);
  list.push(next);
  return list.sort((a, b) => a.kind.localeCompare(b.kind));
}

export function declaredGateObligations(params: {
  readonly declarations: readonly { readonly kind: GateObligationKind; readonly reason: string }[];
  readonly now: number;
}): GateObligation[] {
  return params.declarations.map((declaration) => ({
    kind: declaration.kind,
    required: false,
    reason: declaration.reason,
    source: "declared" as const,
    requiredChecks: [],
    updatedAt: params.now,
  }));
}
