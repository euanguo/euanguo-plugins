import { z } from "zod";
import {
  AntiGoodhartReportSchema,
  ArtifactFingerprintSchema,
  CheckpointRecordSchema,
  ExternalEvidenceReceiptSchema,
  GitCommitShaSchema,
  Sha256HexSchema,
  SkillAuditFindingSchema,
  VerifyTreeInvariantInputSchema,
  VerifyTreeInvariantResultSchema,
} from "../belay-core/domain/index.ts";
import * as hostSchemas from "./host-schemas.ts";
import type { HostMethodContract } from "./host-schemas.ts";

/**
 * Multi-host RPC contract for Belay: every filesystem, git, worktree, gate,
 * skill-audit, Anti-Goodhart CLI bridge, producer execution, and keyring
 * verification call the server may request from the machine owning a repo.
 */
export { belayHostSignals } from "./host-schemas.ts";
export type { BelayHostSignals, HostMethodContract } from "./host-schemas.ts";

export const auditSkillDirectoryOutputSchema = z.strictObject({
  findings: z.array(SkillAuditFindingSchema).max(1_000),
});

export const verifySignedReceiptOutputSchema = z.strictObject({
  receipt: ExternalEvidenceReceiptSchema,
  receiptDigest: Sha256HexSchema,
  signatureValid: z.boolean(),
  signatureReason: z
    .enum(["MISSING_SIGNATURE", "UNKNOWN_KEY_ID", "INVALID_SIGNATURE"])
    .nullable(),
  candidateSha: GitCommitShaSchema.nullable(),
  treeFingerprintDigest: Sha256HexSchema,
  treeContentDigest: Sha256HexSchema,
  expectedArtifactDigest: Sha256HexSchema,
});

export const belayHostContract = {
  inspectWorkspace: {
    input: hostSchemas.inspectWorkspaceInputSchema,
    output: hostSchemas.inspectWorkspaceOutputSchema,
    experimental_retryable: true,
    experimental_description: "Inspect repository identity, branch, HEAD, and dirtiness.",
  },
  captureFingerprint: {
    input: hostSchemas.captureFingerprintInputSchema,
    output: ArtifactFingerprintSchema,
    experimental_retryable: true,
    experimental_description:
      "Capture deterministic HEAD, tree, status, untracked, ignored, and git metadata fingerprint.",
  },
  captureScopedFileHashes: {
    input: hostSchemas.captureScopedFileHashesInputSchema,
    output: hostSchemas.captureScopedFileHashesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Hash targeted repo-relative files and compute combined digest.",
  },
  verifyTreeInvariant: {
    input: VerifyTreeInvariantInputSchema,
    output: VerifyTreeInvariantResultSchema,
    experimental_retryable: true,
    experimental_description:
      "Verify a clean working tree matches an expected tree SHA and optional canonical content digest.",
  },
  loadTrustedConfig: {
    input: hostSchemas.loadTrustedConfigInputSchema,
    output: hostSchemas.loadTrustedConfigOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Load .belay/config.json from working tree when clean, otherwise strictly from baseRef.",
  },
  evaluateAntiGoodhart: {
    input: hostSchemas.evaluateAntiGoodhartInputSchema,
    output: AntiGoodhartReportSchema,
    experimental_retryable: true,
    experimental_description:
      "Run Anti-Goodhart audit via local belay CLI (AST) with pure-JS fail-closed fallback.",
  },
  listSkills: {
    input: hostSchemas.listSkillsInputSchema,
    output: hostSchemas.listSkillsOutputSchema,
    experimental_retryable: true,
    experimental_description: "Discover agentskills.io L1-L3 skill bundles on the host.",
  },
  resolveSkillBundles: {
    input: hostSchemas.resolveSkillBundlesInputSchema,
    output: hostSchemas.resolveSkillBundlesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Resolve and audit named skill bundles on the host.",
  },
  auditSkillDirectory: {
    input: hostSchemas.auditSkillDirectoryInputSchema,
    output: auditSkillDirectoryOutputSchema,
    experimental_retryable: true,
    experimental_description: "Audit a single skill directory for safety and frontmatter rules.",
  },
  hostJobStart: {
    input: hostSchemas.hostJobStartInputSchema,
    output: hostSchemas.hostJobStartOutputSchema,
    experimental_retryable: false,
    experimental_description: "Start a detached gate command job that outlives one RPC.",
  },
  hostJobStatus: {
    input: hostSchemas.hostJobStatusInputSchema,
    output: hostSchemas.hostJobStatusOutputSchema,
    experimental_retryable: true,
    experimental_description: "Poll a detached host gate job.",
  },
  hostJobCancel: {
    input: hostSchemas.hostJobCancelInputSchema,
    output: hostSchemas.hostJobCancelOutputSchema,
    experimental_retryable: false,
    experimental_description: "Cancel a detached host gate job via sentinel and verified PID.",
  },
  createReviewSnapshot: {
    input: hostSchemas.createReviewSnapshotInputSchema,
    output: hostSchemas.createReviewSnapshotOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a detached read-only blind-review snapshot.",
  },
  cleanupReviewSnapshot: {
    input: hostSchemas.cleanupReviewSnapshotInputSchema,
    output: hostSchemas.cleanupReviewSnapshotOutputSchema,
    experimental_retryable: false,
    experimental_description: "Remove a blind-review snapshot directory and optional ref.",
  },
  pruneReviewSnapshots: {
    input: hostSchemas.pruneReviewSnapshotsInputSchema,
    output: hostSchemas.pruneReviewSnapshotsOutputSchema,
    experimental_retryable: false,
    experimental_description: "Prune stale orphan review snapshot directories.",
  },
  createWorktree: {
    input: hostSchemas.createWorktreeInputSchema,
    output: hostSchemas.createWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a managed sibling git worktree for a slice.",
  },
  mergeWorktree: {
    input: hostSchemas.mergeWorktreeInputSchema,
    output: hostSchemas.mergeWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Merge a clean managed slice worktree into HEAD.",
  },
  cleanupWorktree: {
    input: hostSchemas.cleanupWorktreeInputSchema,
    output: hostSchemas.cleanupWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Remove a managed slice worktree and optionally its branch.",
  },
  prepareCheckpoint: {
    input: hostSchemas.prepareCheckpointInputSchema,
    output: CheckpointRecordSchema,
    experimental_retryable: false,
    experimental_description: "Create a non-mutating checkpoint commit under refs/belay/checkpoints.",
  },
  rollbackToSha: {
    input: hostSchemas.rollbackToShaInputSchema,
    output: hostSchemas.rollbackToShaOutputSchema,
    experimental_retryable: false,
    experimental_description: "Hard-reset HEAD to an anchored checkpoint or ancestor commit.",
  },
  localCommit: {
    input: hostSchemas.localCommitInputSchema,
    output: hostSchemas.localCommitOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a local hook-free, no-push commit with optional scoped paths.",
  },
  readDiff: {
    input: hostSchemas.readDiffInputSchema,
    output: hostSchemas.readDiffOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read a bounded normalized diff from the repository.",
  },
  readTreeDiff: {
    input: hostSchemas.readTreeDiffInputSchema,
    output: hostSchemas.readDiffOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read a bounded diff between two tree or commit SHAs.",
  },
  readBoundedTextFile: {
    input: hostSchemas.readBoundedTextFileInputSchema,
    output: hostSchemas.readBoundedTextFileOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Read a bounded UTF-8 text file strictly inside the repository with path hardening and safe truncation.",
  },
  detectProjectGates: {
    input: hostSchemas.detectProjectGatesInputSchema,
    output: hostSchemas.detectProjectGatesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Suggest project gate commands from repository metadata.",
  },
  runRegisteredProducer: {
    input: hostSchemas.runRegisteredProducerInputSchema,
    output: hostSchemas.runRegisteredProducerOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Execute a registered .belay/config.json producer command on the host with drift checks.",
  },
  verifySignedReceipt: {
    input: hostSchemas.verifySignedReceiptInputSchema,
    output: verifySignedReceiptOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Verify an Ed25519 acceptance receipt against out-of-repo ~/.config/belay/trusted-keys.json.",
  },
} as const satisfies Readonly<Record<string, HostMethodContract>>;

export type BelayHostContract = typeof belayHostContract;
export type InspectWorkspaceOutput = z.infer<typeof hostSchemas.inspectWorkspaceOutputSchema>;
export type RunRegisteredProducerOutput = z.infer<
  typeof hostSchemas.runRegisteredProducerOutputSchema
>;
export type VerifySignedReceiptOutput = z.infer<typeof verifySignedReceiptOutputSchema>;
export type HostJobStatusOutput = z.infer<typeof hostSchemas.hostJobStatusOutputSchema>;
