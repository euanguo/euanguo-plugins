import type { SqlDatabaseLike } from "../ports/index.ts";
import { createBelayLedger } from "./ledger/store.ts";
import { createDecisionStore } from "./ledger/store-decision.ts";
import { createLoopStore } from "./ledger/store-loop.ts";
import { createReviewStore } from "./ledger/store-review.ts";
import { createWorkspaceStore } from "./ledger/store-workspace.ts";
import type { BelayStores } from "./services/context.ts";

export {
  type AciFormat,
  type AciScalar,
  DEFAULT_CONCISE_LIMIT,
  DEFAULT_DETAILED_SPILL_LIMIT,
  type FormatAciOutputInput,
  formatAciError,
  formatAciOutput,
  formatKv,
  formatToonTable,
  redactSecrets,
} from "./format/aci.ts";
export { formatResumeCapsule } from "./format/resume-capsule-format.ts";
export {
  applyBelaySchema,
  BELAY_LOCAL_SCHEMA_VERSION,
  BELAY_SCHEMA_V1_STATEMENTS,
} from "./ledger/schema.ts";
export {
  type BelayLedger,
  createBelayLedger,
  type StoredEventRecord,
  type StoredReceiptRecord,
} from "./ledger/store.ts";
export {
  createLoopStore,
  type LoopStore,
  type StoredLoopStateRow,
  type StoredRepoLeaseRow,
} from "./ledger/store-loop.ts";
export {
  type ConsumeSeatNonceInput,
  createReviewStore,
  type DisputeFindingResult,
  type ReviewStore,
  type StoredReviewFinding,
  type StoredReviewRound,
  type StoredReviewSeat,
} from "./ledger/store-review.ts";
export {
  createWorkspaceStore,
  type StoredCommitRecord,
  type StoredGateLedger,
  type StoredWorktreeRecord,
  type WorkspaceStore,
} from "./ledger/store-workspace.ts";
export type { BelayStores, CoreServiceContext } from "./services/context.ts";
export {
  createDecisionService,
  type DecisionService,
} from "./services/decision-service.ts";
export {
  BELAY_SERVICE_ERROR_CODES,
  BelayServiceError,
  type BelayServiceErrorCode,
} from "./services/errors.ts";
export {
  createGateService,
  type GateCancelInput,
  type GateRunInput,
  type GateRunResult,
  type GateService,
  type GateServiceDeps,
  type GateStatusInput,
} from "./services/gate-service.ts";
export {
  getActiveProtectedViolations,
  type ProtectedViolationSource,
  type RecordProtectedViolationClearedInput,
  type RecordProtectedViolationInput,
  recordProtectedViolation,
  recordProtectedViolationCleared,
} from "./services/protected-violation.ts";
export {
  type BuildReviewSeatPromptInput,
  type BuiltReviewSeatPrompt,
  buildReviewSeatPrompt,
} from "./services/review-prompt-builder.ts";
export {
  createReviewService,
  DEFAULT_RUBRIC_VERSION,
  type ReviewCancelInput,
  type ReviewDisputeInput,
  type ReviewFindingsInput,
  type ReviewSeatSpec,
  type ReviewSeatView,
  type ReviewService,
  type ReviewServiceDeps,
  type ReviewStartInput,
  type ReviewStartResult,
  type ReviewStatusInput,
  type ReviewSubmitSeatInput,
  type ReviewSubmitSeatResult,
} from "./services/review-service.ts";
export {
  formatSessionStatus,
  hasFailedLatestTierGate,
  type LiveSessionStatusInput,
  type LiveSessionStatusResult,
  type SessionScenarioCounts,
  type SessionStatusInput,
  type SessionStatusResult,
} from "./services/session-live-status.ts";
export {
  createSessionService,
  type SessionFinishInput,
  type SessionFinishResult,
  type SessionInitInput,
  type SessionListInput,
  type SessionService,
} from "./services/session-service.ts";
export {
  createWorkspaceService,
  type WorkspaceCommitInput,
  type WorkspaceDebtAddInput,
  type WorkspaceDebtResolveInput,
  type WorkspaceService,
} from "./services/workspace-service.ts";

export function createBelayStores(db: SqlDatabaseLike): BelayStores {
  const ledger = createBelayLedger(db);
  const review = createReviewStore(db);
  const workspace = createWorkspaceStore(db);
  const loop = createLoopStore(db);
  const decision = createDecisionStore(db);
  return {
    ledger,
    review,
    workspace,
    loop,
    decision,
    init: () => ledger.init(),
  };
}
