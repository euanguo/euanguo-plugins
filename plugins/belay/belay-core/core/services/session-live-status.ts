import {
  type AuditStatus,
  type BelayConfig,
  canonicalJson,
  DEFAULT_BELAY_CONFIG,
  type DebtRecord,
  type GateTier,
  type MinBlockingSeverity,
  MinBlockingSeveritySchema,
  type SessionRecord,
} from "../../domain/index.ts";
import {
  type CircuitBreakerState,
  isBlockingFinding,
  openDebtsForBranch,
  tightenMinBlockingSeverity,
} from "../../kernel/index.ts";
import { formatKv } from "../format/aci.ts";
import type { StoredReviewRound } from "../ledger/store-review.ts";
import type { StoredGateLedger, StoredWorktreeRecord } from "../ledger/store-workspace.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  loadTrustedConfigSafe,
  requireSession,
  resolveHost,
} from "./context.ts";
import { mapHostError } from "./errors.ts";
import { getActiveProtectedViolations } from "./protected-violation.ts";

export interface SessionScenarioCounts {
  readonly total: number;
  readonly pass: number;
  readonly stale: number;
  readonly fail: number;
  readonly blocked: number;
}

export interface SessionStatusInput {
  readonly repoPath?: string;
  readonly sessionId?: string;
  readonly minBlockingSeverity?: MinBlockingSeverity;
}

export interface SessionStatusResult {
  readonly session: SessionRecord;
  readonly scenarioCounts: SessionScenarioCounts;
  readonly staleScenarioIds: readonly string[];
  readonly staleGateTiers: readonly string[];
  readonly missingRequiredGateTiers: readonly GateTier[];
  readonly requireAcceptanceScenarios: boolean;
  readonly protectedViolations: readonly string[];
  readonly openBlockingFindings: number;
  readonly openDebts: readonly DebtRecord[];
  readonly activeRounds: readonly StoredReviewRound[];
  readonly activeWorktrees: readonly StoredWorktreeRecord[];
  readonly breaker: CircuitBreakerState | null;
  readonly auditStatus: AuditStatus;
}

export interface LiveSessionStatusInput {
  readonly repoPath?: string;
  readonly sessionId?: string;
  readonly hostId?: string;
  readonly minBlockingSeverity?: MinBlockingSeverity;
}

export interface LiveSessionStatusResult extends SessionStatusResult {
  readonly hostId: string;
  readonly liveHeadSha: string | null;
  readonly liveTreeContentDigest: string;
  readonly liveTreeFingerprintDigest: string;
  readonly effectiveMinBlockingSeverity: MinBlockingSeverity;
}

interface AuditStatusInput {
  readonly protectedViolationCount: number;
  readonly openBlockingFindings: number;
  readonly hasFailedTierGate: boolean;
  readonly staleGateTierCount: number;
  readonly missingRequiredGateCount: number;
  readonly staleScenarioCount: number;
  readonly openDebtCount: number;
  readonly totalScenarios: number;
  readonly nonPassScenarios: number;
  readonly requireAcceptanceScenarios: boolean;
}

export function computeAuditStatus(input: AuditStatusInput): AuditStatus {
  if (input.protectedViolationCount > 0) return "protected_violation";
  if (input.openBlockingFindings > 0) return "open_blocking_findings";
  if (input.hasFailedTierGate) return "gate_failed";
  if (input.staleGateTierCount > 0 || input.missingRequiredGateCount > 0) return "stale_gate";
  if (input.staleScenarioCount > 0) return "stale_scenario";
  if (input.openDebtCount > 0) return "verified_with_debt";
  if (input.nonPassScenarios > 0) return "unverified_commit";
  if (input.totalScenarios === 0 && input.requireAcceptanceScenarios) return "unverified_commit";
  return "verified";
}

function parseBreakerRow(row: { readonly stateJson: string } | null): CircuitBreakerState | null {
  if (row === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.stateJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const status = (parsed as { readonly status?: unknown }).status;
  if (status !== "CLOSED" && status !== "HALF_OPEN" && status !== "TRIPPED") return null;
  return parsed as CircuitBreakerState;
}

export function parseBreakerState(
  ctx: CoreServiceContext,
  sessionId: string,
): CircuitBreakerState | null {
  const loop = parseBreakerRow(ctx.stores.loop.getLoopState(sessionId, "loop"));
  const interactive = parseBreakerRow(ctx.stores.loop.getLoopState(sessionId, "interactive"));
  if (loop?.status === "TRIPPED") return loop;
  if (interactive?.status === "TRIPPED") return interactive;
  return loop ?? interactive;
}

function isNonTerminalGateStatus(status: string): boolean {
  return status === "cancelled" || status === "running";
}

function latestTierGateLedgers(ledgers: readonly StoredGateLedger[]): readonly StoredGateLedger[] {
  const seen = new Set<string>();
  const out: StoredGateLedger[] = [];
  for (const ledger of ledgers) {
    if (isNonTerminalGateStatus(ledger.status)) continue;
    if (seen.has(ledger.tier)) continue;
    seen.add(ledger.tier);
    out.push(ledger);
  }
  return out;
}

export function hasFailedLatestTierGate(
  ledgers: readonly { readonly tier: string; readonly status: string }[],
): boolean {
  const seen = new Set<string>();
  for (const ledger of ledgers) {
    if (isNonTerminalGateStatus(ledger.status)) continue;
    if (seen.has(ledger.tier)) continue;
    seen.add(ledger.tier);
    if (ledger.status === "failed" || ledger.status === "timed_out") {
      return true;
    }
  }
  return false;
}

function receiptIsStale(
  receipt: {
    readonly treeContentDigest: string | null;
    readonly treeFingerprintDigest: string;
  } | null,
  liveTreeContentDigest: string,
  liveTreeFingerprintDigest: string,
): boolean {
  if (receipt === null) return true;
  if (receipt.treeContentDigest !== null) {
    return receipt.treeContentDigest.toLowerCase() !== liveTreeContentDigest;
  }
  return receipt.treeFingerprintDigest.toLowerCase() !== liveTreeFingerprintDigest;
}

function gateIsStale(
  ledger: StoredGateLedger,
  liveTreeContentDigest: string,
  liveTreeFingerprintDigest: string,
): boolean {
  if (ledger.status !== "passed") return false;
  if (ledger.treeContentDigest !== null) {
    return ledger.treeContentDigest.toLowerCase() !== liveTreeContentDigest;
  }
  return (
    ledger.treeFingerprintDigest !== null &&
    ledger.treeFingerprintDigest.toLowerCase() !== liveTreeFingerprintDigest
  );
}

async function readConfigPolicy(
  host: Awaited<ReturnType<typeof resolveHost>>["host"],
  repoPath: string,
  baseRef: string | null,
): Promise<{
  readonly minBlockingSeverity: MinBlockingSeverity;
  readonly dirty: boolean;
  readonly configError: boolean;
  readonly config: BelayConfig;
}> {
  const loaded = await loadTrustedConfigSafe(host, { repoPath, baseRef });
  if (loaded.kind === "unavailable") {
    return {
      minBlockingSeverity: "P1",
      dirty: false,
      configError: false,
      config: DEFAULT_BELAY_CONFIG,
    };
  }
  if (loaded.kind === "error") {
    return {
      minBlockingSeverity: "P2",
      dirty: false,
      configError: true,
      config: DEFAULT_BELAY_CONFIG,
    };
  }
  const config = loaded.trusted.config ?? DEFAULT_BELAY_CONFIG;
  const parsed = MinBlockingSeveritySchema.safeParse(config.minBlockingSeverity);
  const configured: MinBlockingSeverity = parsed.success ? parsed.data : "P1";
  if (loaded.trusted.dirty) {
    return {
      minBlockingSeverity: tightenMinBlockingSeverity(configured, "P2"),
      dirty: true,
      configError: false,
      config,
    };
  }
  return { minBlockingSeverity: configured, dirty: false, configError: false, config };
}

function requiredTierGateCommands(
  config: BelayConfig,
): readonly (readonly [GateTier, readonly string[]])[] {
  const out: (readonly [GateTier, readonly string[]])[] = [];
  const finishTier = config.finishGateTier;
  if (finishTier !== "none") {
    const commands = config.gates[finishTier] ?? [];
    if (commands.length > 0) out.push([finishTier, commands]);
  }
  return out;
}

export async function inspectLiveSessionStatus(
  ctx: CoreServiceContext,
  input: LiveSessionStatusInput,
): Promise<LiveSessionStatusResult> {
  const session = requireSession(ctx.stores, {
    ...(input.repoPath !== undefined ? { repoPath: input.repoPath } : {}),
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
  });
  const { hostId, host } = await resolveHost(ctx.hostRouter, input.hostId);
  let fp: Awaited<ReturnType<typeof host.captureFingerprint>>;
  try {
    fp = await host.captureFingerprint({ repoPath: session.repoPath });
  } catch (error) {
    throw mapHostError(error);
  }
  const liveTreeContentDigest = digestCanonicalTreeContent(ctx.hash, fp);
  const liveTreeFingerprintDigest = digestFingerprint(ctx.hash, fp);
  const configPolicy = await readConfigPolicy(
    host,
    session.repoPath,
    session.baseSha ?? fp.headSha,
  );
  const effectiveMinBlockingSeverity: MinBlockingSeverity =
    input.minBlockingSeverity !== undefined
      ? tightenMinBlockingSeverity(configPolicy.minBlockingSeverity, input.minBlockingSeverity)
      : configPolicy.minBlockingSeverity;

  const scenarios = ctx.stores.ledger.listScenarios(session.sessionId);
  let pass = 0;
  let stale = 0;
  let fail = 0;
  let blocked = 0;
  const staleScenarioIds: string[] = [];
  for (const scenario of scenarios) {
    if (scenario.verdict === "PASS") {
      const receipt =
        scenario.lastReceiptDigest !== null
          ? ctx.stores.ledger.getReceiptByDigest(scenario.lastReceiptDigest)
          : null;
      if (receiptIsStale(receipt, liveTreeContentDigest, liveTreeFingerprintDigest)) {
        stale += 1;
        staleScenarioIds.push(scenario.scenarioId);
      } else {
        pass += 1;
      }
    } else if (scenario.verdict === "FAIL") {
      fail += 1;
    } else {
      blocked += 1;
    }
  }
  const scenarioCounts: SessionScenarioCounts = {
    total: scenarios.length,
    pass,
    stale,
    fail,
    blocked,
  };

  const gateLedgers = ctx.stores.workspace.listGateLedgers(session.sessionId);
  const latestByTier = latestTierGateLedgers(gateLedgers);
  const staleGateTiers: string[] = [];
  for (const ledger of latestByTier) {
    if (gateIsStale(ledger, liveTreeContentDigest, liveTreeFingerprintDigest)) {
      staleGateTiers.push(ledger.tier);
    }
  }
  const hasFailedTierGate = hasFailedLatestTierGate(gateLedgers);

  const activeProtectedViolations = getActiveProtectedViolations(ctx.stores, session.sessionId);
  const protectedViolations =
    configPolicy.dirty || configPolicy.configError
      ? [...new Set([...activeProtectedViolations, ".belay/config.json"])].sort()
      : activeProtectedViolations;
  const missingRequiredGateTiers: GateTier[] = [];
  for (const [tier, commands] of requiredTierGateCommands(configPolicy.config)) {
    const commandsDigest = ctx.hash.sha256Hex(canonicalJson(commands)).toLowerCase();
    const fresh = ctx.stores.workspace.findFreshPassedGate({
      repoPath: session.repoPath,
      tier,
      headSha: fp.headSha,
      treeFingerprintDigest: liveTreeFingerprintDigest,
      treeContentDigest: liveTreeContentDigest,
      commandsDigest,
    });
    if (fresh === null) missingRequiredGateTiers.push(tier);
  }
  const findings = ctx.stores.review.listUnresolvedFindings(session.sessionId);
  const openBlockingFindings = findings.filter((finding) =>
    isBlockingFinding(finding, effectiveMinBlockingSeverity),
  ).length;
  const allDebts = ctx.stores.ledger.listDebts({
    repoPath: session.repoPath,
    targetBranch: session.targetBranch,
    onlyOpen: true,
  });
  const openDebts = openDebtsForBranch(allDebts, session.repoPath, session.targetBranch);
  const activeRounds = ctx.stores.review.listRounds(session.sessionId, "running");
  const activeWorktrees = ctx.stores.workspace.listWorktrees(session.sessionId, "active");
  const auditStatus = computeAuditStatus({
    protectedViolationCount: protectedViolations.length,
    openBlockingFindings,
    hasFailedTierGate,
    staleGateTierCount: staleGateTiers.length,
    missingRequiredGateCount: missingRequiredGateTiers.length,
    staleScenarioCount: staleScenarioIds.length,
    openDebtCount: openDebts.length,
    totalScenarios: scenarios.length,
    nonPassScenarios: fail + blocked,
    requireAcceptanceScenarios: configPolicy.config.requireAcceptanceScenarios,
  });
  return {
    session,
    scenarioCounts,
    staleScenarioIds,
    staleGateTiers,
    missingRequiredGateTiers,
    requireAcceptanceScenarios: configPolicy.config.requireAcceptanceScenarios,
    protectedViolations,
    openBlockingFindings,
    openDebts,
    activeRounds,
    activeWorktrees,
    breaker: parseBreakerState(ctx, session.sessionId),
    auditStatus,
    hostId,
    liveHeadSha: fp.headSha,
    liveTreeContentDigest,
    liveTreeFingerprintDigest,
    effectiveMinBlockingSeverity,
  };
}

/** Shared compact status text used by CLI `status`, MCP `session(status)`, and `belay://status`. */
export function formatSessionStatus(status: SessionStatusResult): string {
  return formatKv([
    ["session", status.session.sessionId],
    ["status", status.session.status],
    ["audit", status.auditStatus],
    ["branch", status.session.targetBranch],
    ["base_sha", status.session.baseSha ?? "unborn"],
    [
      "scenarios",
      `PASS=${status.scenarioCounts.pass} STALE=${status.scenarioCounts.stale} FAIL=${status.scenarioCounts.fail} BLOCKED=${status.scenarioCounts.blocked} (total=${status.scenarioCounts.total})`,
    ],
    ["stale_gates", status.staleGateTiers.length > 0 ? status.staleGateTiers.join(",") : "none"],
    [
      "missing_gates",
      status.missingRequiredGateTiers.length > 0
        ? status.missingRequiredGateTiers.join(",")
        : "none",
    ],
    ["require_scenarios", status.requireAcceptanceScenarios ? "true" : "false"],
    [
      "protected_violations",
      status.protectedViolations.length > 0 ? status.protectedViolations.join(",") : "none",
    ],
    ["blocking_findings", status.openBlockingFindings],
    ["open_debts", status.openDebts.length],
    ["active_rounds", status.activeRounds.length],
    ["active_worktrees", status.activeWorktrees.length],
    ["breaker", status.breaker?.status ?? "none"],
  ]);
}
