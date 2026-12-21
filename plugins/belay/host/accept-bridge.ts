import path from "node:path";
import { execa } from "execa";
import {
  type ArtifactFingerprint,
  type BelayProducerConfig,
  type ExternalEvidenceReceipt,
  ExternalEvidenceReceiptSchema,
  extractCanonicalTreeAnchor,
} from "../belay-core/domain/index.ts";
import { verifyReceiptSignature } from "../belay-host/crypto/receipt-signing.ts";
import { captureArtifactFingerprint } from "../belay-host/git/fingerprint.ts";
import { readHeadSha } from "../belay-host/git/inspect.ts";
import { isInsideRoot } from "../belay-host/support/fs-safe.ts";
import { hashArtifactFingerprint, hashCanonicalJson } from "../belay-host/support/hash.ts";
import {
  AcceptError,
  type AcceptReport,
  assertNotTrackedAndCheckIgnored,
  hashRegularFileNoFollow,
  MAX_RECEIPT_BYTES,
  parseAcceptReport,
  readRegularFileNoFollow,
} from "./accept-helpers.ts";
import { isBelayConfigDirty, loadBelayConfig, loadTrustedKeys } from "./config-and-keys.ts";

export interface RunRegisteredProducerInput {
  readonly repoPath: string;
  readonly sessionBaseSha?: string | null;
  readonly producerId: string;
  readonly artifactPath?: string;
  readonly policyProducers?: Readonly<Record<string, BelayProducerConfig>>;
}

export interface RunRegisteredProducerResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly report: AcceptReport | null;
  readonly artifactDigest: string | null;
  readonly preFp: ArtifactFingerprint;
  readonly postFp: ArtifactFingerprint;
  readonly drifted: boolean;
  readonly malformedOutput?: boolean;
  readonly logPath?: string | null;
}

export interface VerifySignedReceiptInput {
  readonly repoPath: string;
  readonly receiptPath: string;
  readonly artifactPath?: string;
  readonly keysDir?: string;
}

export interface VerifySignedReceiptResult {
  readonly receipt: ExternalEvidenceReceipt;
  readonly receiptDigest: string;
  readonly signatureValid: boolean;
  readonly signatureReason: "MISSING_SIGNATURE" | "UNKNOWN_KEY_ID" | "INVALID_SIGNATURE" | null;
  readonly candidateSha: string | null;
  readonly treeFingerprintDigest: string;
  readonly treeContentDigest: string;
  readonly expectedArtifactDigest: string;
}

function buildScrubbedProducerEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (
      key === "BELAY_SEAT_TOKEN" ||
      key === "BELAY_SEAT_TOKEN_FILE" ||
      key === "BELAY_LEASE_TOKEN_FILE"
    ) {
      continue;
    }
    env[key] = value;
  }
  return env;
}

/**
 * Executes a registered `.belay/config.json#producers` command on the host
 * machine with strict config-dirtiness, path-confinement, token-scrubbing, and
 * pre/post fingerprint drift checks.
 */
export async function runRegisteredProducer(
  input: RunRegisteredProducerInput,
): Promise<RunRegisteredProducerResult> {
  const headSha = await readHeadSha(input.repoPath);
  const configBase = input.sessionBaseSha ?? headSha;
  if (await isBelayConfigDirty(input.repoPath, configBase)) {
    throw new AcceptError(
      "PROTECTED_CONFIG_DIRTY",
      ".belay/config.json is untracked, ignored, symlinked, or modified since baseSha",
    );
  }

  const config = loadBelayConfig(input.repoPath);
  const producer = Object.hasOwn(config.producers, input.producerId)
    ? config.producers[input.producerId]
    : input.policyProducers !== undefined &&
        Object.hasOwn(input.policyProducers, input.producerId)
      ? input.policyProducers[input.producerId]
      : undefined;
  const cmdBin = producer?.command[0];
  if (!producer || !cmdBin) {
    throw new AcceptError(
      "PRODUCER_NOT_REGISTERED",
      `Producer '${input.producerId}' is not registered in .belay/config.json`,
    );
  }
  const producerCwd = producer.cwd ? path.resolve(input.repoPath, producer.cwd) : input.repoPath;
  if (!isInsideRoot(input.repoPath, producerCwd)) {
    throw new AcceptError("INVALID_PRODUCER_CWD", "Producer cwd escapes repository root");
  }
  if (input.artifactPath !== undefined && producer.artifactPath !== undefined) {
    throw new AcceptError(
      "ARTIFACT_OVERRIDE_FORBIDDEN",
      "Cannot override producer-configured artifactPath via artifactPath",
    );
  }

  const excludeIgnoredPaths: string[] = [];
  const rawArtifact = producer.artifactPath ?? input.artifactPath;
  let absArtifact: string | undefined;
  if (rawArtifact !== undefined) {
    const checked = await assertNotTrackedAndCheckIgnored(
      input.repoPath,
      rawArtifact,
      producer.artifactPath !== undefined ? "producer.artifactPath" : "artifactPath",
    );
    absArtifact = checked.absPath;
    if (checked.ignoredRel !== null) excludeIgnoredPaths.push(checked.ignoredRel);
  }
  let absReport: string | undefined;
  if (producer.reportPath !== undefined) {
    const checked = await assertNotTrackedAndCheckIgnored(
      input.repoPath,
      producer.reportPath,
      "producer.reportPath",
    );
    absReport = checked.absPath;
    if (checked.ignoredRel !== null) excludeIgnoredPaths.push(checked.ignoredRel);
  }

  const preFp = await captureArtifactFingerprint(input.repoPath, { excludeIgnoredPaths });
  if (preFp.headSha === null) {
    throw new AcceptError("UNBORN_HEAD", "Cannot run acceptance producer on an unborn repository");
  }

  const started = Date.now();
  const execResult = await execa(cmdBin, producer.command.slice(1), {
    cwd: producerCwd,
    env: buildScrubbedProducerEnv(),
    extendEnv: false,
    shell: false,
    reject: false,
    timeout: (producer.timeoutSec ?? 120) * 1000,
  });
  const durationMs = Math.max(0, Date.now() - started);
  const postFp = await captureArtifactFingerprint(input.repoPath, { excludeIgnoredPaths });
  const drifted = hashArtifactFingerprint(preFp) !== hashArtifactFingerprint(postFp);

  if (execResult.timedOut) {
    return {
      exitCode: null,
      timedOut: true,
      durationMs,
      report: null,
      artifactDigest: null,
      preFp,
      postFp,
      drifted,
      logPath: absReport ?? null,
    };
  }

  const exitCode = execResult.exitCode ?? 1;
  if (drifted) {
    return {
      exitCode,
      timedOut: false,
      durationMs,
      report: null,
      artifactDigest: null,
      preFp,
      postFp,
      drifted: true,
      logPath: absReport ?? null,
    };
  }

  const stdout = typeof execResult.stdout === "string" ? execResult.stdout : "";
  let report: AcceptReport;
  try {
    report = parseAcceptReport(absReport, stdout, [input.repoPath]);
  } catch (err) {
    if (exitCode !== 0) {
      return {
        exitCode,
        timedOut: false,
        durationMs,
        report: null,
        artifactDigest: null,
        preFp,
        postFp,
        drifted: false,
        malformedOutput: true,
        logPath: absReport ?? null,
      };
    }
    throw err;
  }

  const artifactDigest =
    absArtifact !== undefined
      ? hashRegularFileNoFollow(absArtifact, "ARTIFACT_MISSING", "Artifact file", [input.repoPath])
      : hashCanonicalJson(report);

  return {
    exitCode,
    timedOut: false,
    durationMs,
    report,
    artifactDigest,
    preFp,
    postFp,
    drifted: false,
    malformedOutput: false,
    logPath: absReport ?? null,
  };
}

/**
 * Verifies an Ed25519 acceptance receipt on the host machine strictly against
 * the out-of-repo `~/.config/belay/trusted-keys.json` keyring (or `keysDir`
 * outside `repoPath`).
 */
export async function verifySignedReceipt(
  input: VerifySignedReceiptInput,
): Promise<VerifySignedReceiptResult> {
  const receiptRaw = readRegularFileNoFollow(
    path.resolve(input.receiptPath),
    "RECEIPT_NOT_FOUND",
    "Receipt file",
    MAX_RECEIPT_BYTES,
    [input.repoPath],
  );
  const receipt = ExternalEvidenceReceiptSchema.parse(JSON.parse(receiptRaw) as unknown);
  const trustedKeys = loadTrustedKeys(input.keysDir, input.repoPath);
  const sigCheck = verifyReceiptSignature(receipt, trustedKeys);
  const fp = await captureArtifactFingerprint(input.repoPath);
  const candidateSha = await readHeadSha(input.repoPath);
  const treeFingerprintDigest = hashArtifactFingerprint(fp);
  const treeContentDigest = hashCanonicalJson(extractCanonicalTreeAnchor(fp));
  const expectedArtifactDigest =
    input.artifactPath !== undefined
      ? hashRegularFileNoFollow(
          path.resolve(input.artifactPath),
          "ARTIFACT_MISSING",
          "Artifact file",
          [input.repoPath],
        )
      : receipt.artifactDigest;

  return {
    receipt,
    receiptDigest: hashCanonicalJson(receipt),
    signatureValid: sigCheck.valid,
    signatureReason: sigCheck.valid ? null : (sigCheck.reason ?? "INVALID_SIGNATURE"),
    candidateSha,
    treeFingerprintDigest,
    treeContentDigest,
    expectedArtifactDigest,
  };
}
