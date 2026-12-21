import { canonicalJson, utf8ByteLength } from "../belay-core/index.ts";
import { BelayServiceError } from "../belay-core/core/index.ts";
import {
  DecisionEvidenceRefSchema,
  DecisionIdSchema,
  DecisionInputSchema,
  DecisionKindSchema,
  DecisionOutcomeSchema,
  ReversibilitySchema,
  type DecisionActorKind,
  type SessionRecord,
} from "../belay-core/domain/index.ts";
import { MinBlockingSeveritySchema } from "../belay-core/domain/index.ts";
import { tightenBlockingSeverity } from "../lib/bb-policy.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-runtime-types.ts";
import { requireTargetSession, strArg } from "./action-runtime-types.ts";

function parseResumeFormat(input: Record<string, unknown>): "concise" | "detailed" {
  return input.format === "detailed" ? "detailed" : "concise";
}

/** Derives actorKind strictly server-side: verified BB UI -> ui_human, everyone else -> agent. */
function deriveActorKind(caller: BelayActionCaller): DecisionActorKind {
  return caller.kind === "ui_rpc" && caller.verifiedUiClient ? "ui_human" : "agent";
}

async function captureHeadShaBestEffort(
  runtime: BelayActionRuntime,
  session: SessionRecord,
  hostId?: string,
): Promise<string | null> {
  try {
    const meta = runtime.metaStore.getSessionMeta(session.sessionId);
    const resolvedHostId = await runtime.hosts.resolveDefaultHostId(
      hostId ?? meta?.hostId ?? null,
    );
    const host = runtime.hosts.forHost(resolvedHostId);
    const fingerprint = await host.captureFingerprint({ repoPath: session.repoPath });
    return fingerprint.headSha ?? null;
  } catch {
    return null;
  }
}

export async function handleSessionResume(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireTargetSession(runtime, input);
  const meta = runtime.metaStore.getSessionMeta(session.sessionId);
  const policy = runtime.getEffectivePolicy(meta?.projectId);
  const format = parseResumeFormat(input);
  const hostId = strArg(input, "hostId") ?? meta?.hostId;
  // A caller may only RAISE the blocking floor; the effective policy is the hard floor.
  const requestedSeverity = MinBlockingSeveritySchema.safeParse(input.minBlockingSeverity);
  const minBlockingSeverity = tightenBlockingSeverity(
    policy.minBlockingSeverity,
    requestedSeverity.success ? requestedSeverity.data : undefined,
  );
  const text = await runtime.decisions.buildResume({
    sessionId: session.sessionId,
    format,
    minBlockingSeverity,
    // Human delivery sign-off state is passed explicitly: Core never infers it from liveness.
    signoffStatus: meta?.signoff ? "approved" : "none",
    ...(hostId ? { hostId } : {}),
  });
  const spillMatch = /^spill:\s+(.+)$/mu.exec(text);
  const rawSpill = spillMatch?.[1]?.trim();
  const spillPath =
    rawSpill !== undefined && rawSpill.length > 0 && !rawSpill.startsWith("unavailable")
      ? rawSpill
      : null;
  return {
    sessionId: session.sessionId,
    format,
    text,
    byteLength: utf8ByteLength(text),
    folded: /^folded:\s+/mu.test(text),
    spillPath,
  };
}

export async function handleDecisionAdd(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
  caller: BelayActionCaller,
) {
  const session = requireTargetSession(runtime, input);
  const actorKind = deriveActorKind(caller);
  const parsed = DecisionInputSchema.parse(input.decision);
  if (actorKind === "ui_human" && parsed.supersedesId !== undefined && parsed.supersedesId !== null) {
    throw new BelayServiceError(
      "AUTHORITY_REQUIRED",
      "Verified UI must use 'decision.supersede' to supersede decisions.",
    );
  }
  const headSha = await captureHeadShaBestEffort(runtime, session, strArg(input, "hostId"));
  const res = runtime.decisions.add({
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    actorKind,
    decision: parsed,
    headSha,
  });
  runtime.notify(session.sessionId);
  return { decision: res.decision, warning: res.warning };
}

export async function handleDecisionList(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
) {
  const session = requireTargetSession(runtime, input);
  const kind = input.kind !== undefined ? DecisionKindSchema.parse(input.kind) : undefined;
  const outcome =
    input.outcome !== undefined ? DecisionOutcomeSchema.parse(input.outcome) : undefined;
  const reversibility =
    input.reversibility !== undefined
      ? ReversibilitySchema.parse(input.reversibility)
      : undefined;
  const limit =
    typeof input.limit === "number"
      ? Math.max(1, Math.min(500, Math.trunc(input.limit)))
      : undefined;
  const decisions = runtime.decisions.list({
    sessionId: session.sessionId,
    ...(kind !== undefined ? { kind } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(reversibility !== undefined ? { reversibility } : {}),
    ...(input.activeOnly === true ? { onlyActive: true } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  return { decisions };
}

export async function handleDecisionSupersede(
  runtime: BelayActionRuntime,
  input: Record<string, unknown>,
  caller: BelayActionCaller,
) {
  if (caller.kind !== "ui_rpc" || !caller.verifiedUiClient) {
    throw new BelayServiceError(
      "AUTHORITY_REQUIRED",
      "decision.supersede is UI-only and requires a verified BB UI client.",
    );
  }
  const session = requireTargetSession(runtime, input);
  const supersedesId = DecisionIdSchema.parse(input.supersedesId);
  const parsedDecision = DecisionInputSchema.parse({
    kind: DecisionKindSchema.parse(input.kind),
    outcome: DecisionOutcomeSchema.parse(input.outcome),
    reversibility: ReversibilitySchema.parse(input.reversibility),
    title: input.title,
    rationale: input.rationale,
    supersedesId,
    ...(input.evidenceRef !== undefined
      ? {
          evidenceRef:
            input.evidenceRef === null
              ? null
              : DecisionEvidenceRefSchema.parse(input.evidenceRef),
        }
      : {}),
  });
  // AuthorityActionKind is a frozen core union; reuse the human override gate.
  const authority = await runtime.authority.authorize("p0_waiver", {
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    scopeDigest: runtime.hash.sha256Hex(
      canonicalJson({
        action: "decision_supersede",
        sessionId: session.sessionId,
        supersedesId,
        kind: parsedDecision.kind,
        outcome: parsedDecision.outcome,
        reversibility: parsedDecision.reversibility,
        title: parsedDecision.title,
        rationale: parsedDecision.rationale,
        evidenceRef: parsedDecision.evidenceRef ?? null,
      }),
    ),
    nonce: runtime.hash.randomId("dsup"),
    trustedChannel: true,
  });
  if (!authority.granted) {
    throw new BelayServiceError(
      "AUTHORITY_REQUIRED",
      authority.reason ?? "Decision supersede denied by AuthorityPort.",
    );
  }
  const headSha = await captureHeadShaBestEffort(runtime, session, strArg(input, "hostId"));
  const res = runtime.decisions.add({
    sessionId: session.sessionId,
    repoPath: session.repoPath,
    actorKind: "ui_human",
    decision: parsedDecision,
    headSha,
  });
  runtime.notify(session.sessionId);
  return { decision: res.decision, warning: res.warning };
}
