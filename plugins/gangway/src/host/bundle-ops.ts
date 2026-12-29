import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  ExperimentalHostRpcContext,
  ExperimentalHostWorkerLease,
} from "@get-bb/plugin-sdk/host";
import type { GangwayHostSignals } from "../shared/contract.ts";
import { isValidGangwayRef } from "../shared/policy-rules.ts";
import type { TransferJobPhase } from "../shared/types.ts";
import {
  assertSafeId,
  assertSafeRefArg,
  filterExistingCommitShas,
  GitExecError,
  isRealPathWithinAllowedRoots,
  makeTempSuffix,
  runGit,
  withRepoMutex,
} from "./git-exec.ts";
import {
  assembleVerifiedArtifact,
  atomicWriteFile,
  ensureTransfersDir,
  getJobTransferDir,
  getSourceArtifactPath,
  sha256FileHex,
} from "./transfer-store.ts";

interface BundleJobRecord {
  jobId: string;
  phase: TransferJobPhase;
  rawBytes: number;
  uncompressedBytes?: number;
  bundleSha256: string | null;
  empty: boolean;
  errorMessage: string | null;
  updatedAtMs: number;
}

interface ActiveBundleJob {
  controller: AbortController;
  lease: ExperimentalHostWorkerLease;
}

function getStatusPath(dataDir: string, jobId: string): string {
  return path.join(getJobTransferDir(dataDir, jobId), "bundle-status.json");
}

function rewriteCommitBuffer(raw: Buffer, remappedParents: ReadonlyMap<string, string>): Buffer {
  const separator = raw.indexOf("\n\n");
  const headerPart = (separator >= 0 ? raw.subarray(0, separator) : raw).toString("utf8");
  const bodyPart = separator >= 0 ? raw.subarray(separator) : Buffer.alloc(0);

  const outLines: string[] = [];
  let skipContinuation = false;
  for (const line of headerPart.split("\n")) {
    if (line.startsWith(" ")) {
      if (!skipContinuation) outLines.push(line);
      continue;
    }
    skipContinuation = false;
    if (line.startsWith("parent ")) {
      const oldParent = line.slice(7).trim().toLowerCase();
      const mapped = remappedParents.get(oldParent);
      if (mapped) {
        outLines.push(`parent ${mapped}`);
      }
      continue;
    }
    if (line.startsWith("gpgsig ") || line.startsWith("mergetag ")) {
      skipContinuation = true;
      continue;
    }
    outLines.push(line);
  }
  return Buffer.concat([Buffer.from(outLines.join("\n"), "utf8"), bodyPart]);
}

async function createSelfContainedShallowBundle(input: {
  readonly repoPath: string;
  readonly tmpShallowDir: string;
  readonly tmpBundlePath: string;
  readonly primaryWantRef: string;
  readonly shallowDepth: number;
  readonly signal: AbortSignal;
}): Promise<void> {
  const branchName = input.primaryWantRef.startsWith("refs/heads/")
    ? input.primaryWantRef.slice("refs/heads/".length)
    : input.primaryWantRef.startsWith("refs/tags/")
      ? input.primaryWantRef.slice("refs/tags/".length)
      : null;

  const cloneArgs = ["clone", "--no-local", `--depth=${input.shallowDepth}`];
  if (branchName) {
    cloneArgs.push("--branch", assertSafeRefArg(branchName, "shallowBranch"));
  }
  cloneArgs.push(pathToFileURL(input.repoPath).href, input.tmpShallowDir);

  await runGit({
    cwd: path.dirname(input.tmpShallowDir),
    args: cloneArgs,
    allowLocalBundle: true,
    timeoutMs: 10 * 60 * 1000,
    signal: input.signal,
  });

  const shallowCheck = await runGit({
    cwd: input.tmpShallowDir,
    args: ["rev-parse", "--is-shallow-repository"],
    allowNonZeroExit: true,
    signal: input.signal,
  });
  const isShallow = shallowCheck.exitCode === 0 && shallowCheck.stdout.trim() === "true";

  const targetHeadRef =
    input.primaryWantRef.startsWith("refs/heads/") ? input.primaryWantRef : null;

  if (isShallow) {
    // Git refuses to clone a bundle containing raw shallow commits whose parents
    // are missing. Rewrite only the <= shallowDepth commits via hash-object so
    // the boundary commit(s) have zero parents and zero prerequisites.
    const oldHeadRes = await runGit({
      cwd: input.tmpShallowDir,
      args: ["rev-parse", "HEAD"],
      signal: input.signal,
    });
    const oldHeadSha = oldHeadRes.stdout.trim().toLowerCase();

    const listRes = await runGit({
      cwd: input.tmpShallowDir,
      args: ["rev-list", "--reverse", "--topo-order", "HEAD"],
      signal: input.signal,
    });
    const commitOrder = listRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim().toLowerCase())
      .filter((s) => /^[0-9a-f]{40,64}$/.test(s));

    const remapped = new Map<string, string>();
    for (const oldSha of commitOrder) {
      const catRes = await runGit({
        cwd: input.tmpShallowDir,
        args: ["cat-file", "commit", oldSha],
        signal: input.signal,
      });
      const rewritten = rewriteCommitBuffer(Buffer.from(catRes.stdout, "utf8"), remapped);
      const hashRes = await runGit({
        cwd: input.tmpShallowDir,
        args: ["hash-object", "-t", "commit", "-w", "--stdin"],
        stdin: rewritten,
        signal: input.signal,
      });
      remapped.set(oldSha, hashRes.stdout.trim().toLowerCase());
    }

    const newHeadSha = remapped.get(oldHeadSha);
    if (!newHeadSha) {
      throw new GitExecError("GIT_FAILED", "Failed to rewrite shallow HEAD commit.");
    }
    if (targetHeadRef) {
      await runGit({
        cwd: input.tmpShallowDir,
        args: ["update-ref", targetHeadRef, newHeadSha],
        signal: input.signal,
      });
    } else {
      await runGit({
        cwd: input.tmpShallowDir,
        args: ["update-ref", "--no-deref", "HEAD", newHeadSha],
        signal: input.signal,
      });
    }
  }

  const bundleRefs = targetHeadRef ? ["HEAD", targetHeadRef] : ["HEAD"];
  await runGit({
    cwd: input.tmpShallowDir,
    args: ["bundle", "create", input.tmpBundlePath, ...bundleRefs],
    timeoutMs: 10 * 60 * 1000,
    signal: input.signal,
  });
}

export function createBundleJobManager() {
  const jobs = new Map<string, BundleJobRecord>();
  const active = new Map<string, ActiveBundleJob>();

  async function persistStatus(dataDir: string, record: BundleJobRecord): Promise<void> {
    jobs.set(record.jobId, record);
    await atomicWriteFile(getStatusPath(dataDir, record.jobId), JSON.stringify(record));
  }

  async function emitProgress(
    context: ExperimentalHostRpcContext<GangwayHostSignals>,
    record: BundleJobRecord,
    message?: string,
  ): Promise<void> {
    await context
      .experimental_emitSignal("jobProgress", {
        jobId: record.jobId,
        phase: record.phase,
        completedBytes: record.phase === "completed" ? record.rawBytes : 0,
        totalBytes: record.phase === "completed" ? record.rawBytes : null,
        ...(message ? { message: message.slice(0, 512) } : {}),
        atMs: record.updatedAtMs,
      })
      .catch(() => undefined);
  }

  function getActiveJobIds(): string[] {
    return [...active.keys()];
  }

  async function startBundleJob(
    input: {
      readonly jobId: string;
      readonly repoPath: string;
      readonly wantRefs: readonly string[];
      readonly haveShas: readonly string[];
      readonly shallowDepth?: number;
    },
    context: ExperimentalHostRpcContext<GangwayHostSignals>,
  ): Promise<{
    jobId: string;
    phase: TransferJobPhase;
    bundlePath: string | null;
    rawBytes: number;
    empty: boolean;
  }> {
    const jobId = assertSafeId(input.jobId, "jobId");
    const repoPath = path.resolve(input.repoPath);
    const dataDir = context.experimental_paths.dataDir;
    const validWantRefs = input.wantRefs.map((ref) => assertSafeRefArg(ref, "wantRef"));

    if (active.has(jobId)) {
      throw new GitExecError("GIT_INVALID_ARG", `Bundle job ${jobId} is already running.`);
    }

    ensureTransfersDir(dataDir, jobId);
    const artifactPath = getSourceArtifactPath(dataDir, jobId, "bundle");
    const tmpBundlePath = `${artifactPath}.${makeTempSuffix()}.tmp`;

    const lease = context.experimental_retainWorker();
    const controller = new AbortController();
    const onLifecycleAbort = () => controller.abort();
    context.lifecycle.signal.addEventListener("abort", onLifecycleAbort, { once: true });
    if (context.lifecycle.signal.aborted) {
      controller.abort();
    }
    active.set(jobId, { controller, lease });

    const initial: BundleJobRecord = {
      jobId,
      phase: "packing",
      rawBytes: 0,
      bundleSha256: null,
      empty: false,
      errorMessage: null,
      updatedAtMs: Date.now(),
    };
    await persistStatus(dataDir, initial);
    await emitProgress(context, initial, "Packing git bundle");

    const runJob = async () => {
      try {
        const verifiedWantRefs: string[] = [];
        for (const ref of validWantRefs) {
          const check = await runGit({
            cwd: repoPath,
            args: ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
            allowNonZeroExit: true,
            signal: controller.signal,
          });
          if (check.exitCode === 0) {
            verifiedWantRefs.push(ref);
          }
        }
        if (verifiedWantRefs.length === 0) {
          throw new GitExecError(
            "GIT_FAILED",
            `No requested wantRefs exist as commits in ${repoPath}.`,
          );
        }

        const validHaveShas = await filterExistingCommitShas(
          repoPath,
          input.haveShas,
          controller.signal,
        );

        if (input.shallowDepth !== undefined && validHaveShas.length === 0) {
          const tmpShallowDir = path.join(
            getJobTransferDir(dataDir, jobId),
            `shallow-${makeTempSuffix()}`,
          );
          try {
            await createSelfContainedShallowBundle({
              repoPath,
              tmpShallowDir,
              tmpBundlePath,
              primaryWantRef: verifiedWantRefs[0]!,
              shallowDepth: input.shallowDepth,
              signal: controller.signal,
            });
          } finally {
            await fs.rm(tmpShallowDir, { recursive: true, force: true }).catch(() => undefined);
          }
        } else {
          const stdinLines = [
            ...verifiedWantRefs,
            ...validHaveShas.map((sha) => `^${sha}`),
          ];

          const bundleArgs = ["bundle", "create", tmpBundlePath];
          if (input.shallowDepth !== undefined) {
            bundleArgs.push(`--max-count=${input.shallowDepth}`);
          }
          bundleArgs.push("--stdin");

          const res = await runGit({
            cwd: repoPath,
            args: bundleArgs,
            stdin: `${stdinLines.join("\n")}\n`,
            allowNonZeroExit: true,
            timeoutMs: 10 * 60 * 1000,
            signal: controller.signal,
          });

          if (res.exitCode !== 0) {
            await fs.rm(tmpBundlePath, { force: true }).catch(() => undefined);
            if (/empty bundle/i.test(res.stderr) || /refusing to create empty/i.test(res.stderr)) {
              const emptyRec: BundleJobRecord = {
                jobId,
                phase: "completed",
                rawBytes: 0,
                bundleSha256: null,
                empty: true,
                errorMessage: null,
                updatedAtMs: Date.now(),
              };
              await persistStatus(dataDir, emptyRec);
              await emitProgress(context, emptyRec, "Bundle empty (target up to date)");
              return;
            }
            throw new GitExecError(
              "GIT_FAILED",
              `git bundle create failed (exit ${res.exitCode}): ${res.stderr.trim()}`,
              res.exitCode,
              res.stderr,
            );
          }
        }

        const fh = await fs.open(tmpBundlePath, "r+");
        try {
          await fh.sync();
        } finally {
          await fh.close();
        }
        await fs.rename(tmpBundlePath, artifactPath);

        const stat = await fs.stat(artifactPath);
        const digest = await sha256FileHex(artifactPath);
        // Best-effort uncompressed object byte sum so traffic ledger reports true Git savings.
        let uncompressedBytes = stat.size;
        try {
          const objArgs = ["rev-list", "--objects"];
          if (input.shallowDepth !== undefined) objArgs.push(`--max-count=${input.shallowDepth}`);
          objArgs.push("--stdin");
          const objStdin = `${[...verifiedWantRefs, ...validHaveShas.map((sha) => `^${sha}`)].join("\n")}\n`;
          const objRes = await runGit({
            cwd: repoPath,
            args: objArgs,
            stdin: objStdin,
            allowNonZeroExit: true,
            timeoutMs: 5_000,
            signal: controller.signal,
          });
          if (objRes.exitCode === 0 && objRes.stdout.trim()) {
            const uniqueOids = [
              ...new Set(
                objRes.stdout
                  .split(/\r?\n/)
                  .map((line) => line.split(" ")[0]?.trim() ?? "")
                  .filter((oid) => /^[0-9a-f]{40,64}$/i.test(oid)),
              ),
            ];
            if (uniqueOids.length > 0) {
              const szRes = await runGit({
                cwd: repoPath,
                args: ["cat-file", "--batch-check=%(objectsize)"],
                stdin: `${uniqueOids.join("\n")}\n`,
                allowNonZeroExit: true,
                timeoutMs: 5_000,
                signal: controller.signal,
              });
              if (szRes.exitCode === 0) {
                let sum = 0;
                for (const line of szRes.stdout.split(/\r?\n/)) {
                  const n = Number.parseInt(line.trim(), 10);
                  if (Number.isFinite(n) && n > 0) sum += n;
                }
                if (sum > 0) uncompressedBytes = sum;
              }
            }
          }
        } catch {
          // Non-fatal: fall back to bundle size.
        }
        const doneRec: BundleJobRecord = {
          jobId,
          phase: "completed",
          rawBytes: stat.size,
          uncompressedBytes,
          bundleSha256: digest,
          empty: false,
          errorMessage: null,
          updatedAtMs: Date.now(),
        };
        await persistStatus(dataDir, doneRec);
        await emitProgress(context, doneRec, "Bundle ready");
      } catch (err) {
        await fs.rm(tmpBundlePath, { force: true }).catch(() => undefined);
        const cancelled =
          controller.signal.aborted ||
          (err instanceof GitExecError && err.code === "GIT_ABORTED");
        const message = err instanceof Error ? err.message : String(err);
        const failRec: BundleJobRecord = {
          jobId,
          phase: cancelled ? "cancelled" : "failed",
          rawBytes: 0,
          bundleSha256: null,
          empty: false,
          errorMessage: message.slice(0, 1024),
          updatedAtMs: Date.now(),
        };
        await persistStatus(dataDir, failRec).catch(() => undefined);
        await emitProgress(context, failRec, message);
      } finally {
        context.lifecycle.signal.removeEventListener("abort", onLifecycleAbort);
        active.delete(jobId);
        await lease.dispose().catch(() => undefined);
      }
    };

    void runJob();

    return {
      jobId,
      phase: "packing",
      bundlePath: artifactPath,
      rawBytes: 0,
      empty: false,
    };
  }

  async function bundleJobStatus(
    dataDir: string,
    input: { readonly jobId: string },
  ): Promise<BundleJobRecord> {
    const jobId = assertSafeId(input.jobId, "jobId");
    const mem = jobs.get(jobId);
    if (mem) return { ...mem };

    const statusPath = getStatusPath(dataDir, jobId);
    try {
      const raw = await fs.readFile(statusPath, "utf8");
      const parsed = JSON.parse(raw) as BundleJobRecord;
      if (parsed && parsed.jobId === jobId) {
        jobs.set(jobId, parsed);
        return { ...parsed };
      }
    } catch {
      /* fall through */
    }
    throw new GitExecError("GIT_FAILED", `JOB_NOT_FOUND: bundle job ${jobId} does not exist.`);
  }

  async function disposeAll(): Promise<void> {
    const entries = [...active.values()];
    active.clear();
    for (const entry of entries) {
      entry.controller.abort();
      await entry.lease.dispose().catch(() => undefined);
    }
  }

  return { startBundleJob, bundleJobStatus, getActiveJobIds, disposeAll };
}

export async function applyBundle(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly repoPath: string;
    readonly expectedBundleSha256: string;
    readonly refUpdates: readonly {
      readonly sourceRef: string;
      readonly targetRef: string;
      readonly expectedOldSha: string | null;
    }[];
  },
  signal?: AbortSignal,
): Promise<{
  jobId: string;
  appliedRefs: Array<{ targetRef: string; newSha: string }>;
  empty: boolean;
}> {
  const jobId = assertSafeId(input.jobId, "jobId");
  const repoPath = path.resolve(input.repoPath);

  for (const update of input.refUpdates) {
    if (!isValidGangwayRef(update.targetRef)) {
      throw new GitExecError(
        "GIT_INVALID_ARG",
        `POLICY_DENIED: targetRef must be a valid refs/gangway/* ref (got ${update.targetRef}).`,
      );
    }
    assertSafeRefArg(update.sourceRef, "sourceRef");
  }

  const bundlePath = await assembleVerifiedArtifact(
    dataDir,
    jobId,
    "bundle",
    input.expectedBundleSha256,
  );

  await runGit({
    cwd: repoPath,
    args: ["bundle", "verify", bundlePath],
    allowLocalBundle: true,
    timeoutMs: 120_000,
    ...(signal ? { signal } : {}),
  });

  return withRepoMutex(repoPath, async () => {
    const tmpRefs: Array<{ tmpRef: string; targetRef: string; expectedOldSha: string | null }> =
      input.refUpdates.map((u, idx) => ({
        tmpRef: `refs/gangway-tmp/${jobId}/${idx}`,
        targetRef: u.targetRef,
        expectedOldSha: u.expectedOldSha,
      }));

    try {
      const refSpecs = input.refUpdates.map(
        (u, idx) => `+${u.sourceRef}:${tmpRefs[idx]!.tmpRef}`,
      );
      await runGit({
        cwd: repoPath,
        args: ["fetch", "--no-tags", "--no-recurse-submodules", bundlePath, ...refSpecs],
        allowLocalBundle: true,
        timeoutMs: 5 * 60 * 1000,
        retryIndexLock: true,
        ...(signal ? { signal } : {}),
      });

      const resolved: Array<{
        targetRef: string;
        newSha: string;
        expectedOldSha: string;
      }> = [];

      for (const item of tmpRefs) {
        const oidRes = await runGit({
          cwd: repoPath,
          args: ["rev-parse", "--verify", `${item.tmpRef}^{commit}`],
          ...(signal ? { signal } : {}),
        });
        const newSha = oidRes.stdout.trim();
        const zeroSha = "0".repeat(newSha.length);
        let expectedOld = item.expectedOldSha ? item.expectedOldSha.toLowerCase() : zeroSha;

        // Expand short expectedOldSha if supplied and verify exact match via current ref OID.
        if (item.expectedOldSha && item.expectedOldSha.length < newSha.length) {
          const curRes = await runGit({
            cwd: repoPath,
            args: ["rev-parse", "--verify", "--quiet", item.targetRef],
            allowNonZeroExit: true,
            ...(signal ? { signal } : {}),
          });
          const curSha = curRes.exitCode === 0 ? curRes.stdout.trim().toLowerCase() : "";
          if (!curSha.startsWith(expectedOld)) {
            throw new GitExecError(
              "GIT_FAILED",
              `CONFLICT_CAS: ref ${item.targetRef} expected prefix ${item.expectedOldSha}, found ${curSha || "absent"}.`,
            );
          }
          expectedOld = curSha;
        }
        resolved.push({ targetRef: item.targetRef, newSha, expectedOldSha: expectedOld });
      }

      const txnLines = [
        "start",
        ...resolved.map((r) => `update ${r.targetRef} ${r.newSha} ${r.expectedOldSha}`),
        "prepare",
        "commit",
        "",
      ];
      const updRes = await runGit({
        cwd: repoPath,
        args: ["update-ref", "--stdin"],
        stdin: txnLines.join("\n"),
        allowNonZeroExit: true,
        retryIndexLock: true,
        ...(signal ? { signal } : {}),
      });
      if (updRes.exitCode !== 0) {
        const isCas = /cannot lock ref|is at .* but expected|already exists|reference already exists/i.test(
          updRes.stderr,
        );
        throw new GitExecError(
          "GIT_FAILED",
          `${isCas ? "CONFLICT_CAS: " : ""}git update-ref failed: ${updRes.stderr.trim()}`,
          updRes.exitCode,
          updRes.stderr,
        );
      }

      return {
        jobId,
        appliedRefs: resolved.map((r) => ({ targetRef: r.targetRef, newSha: r.newSha })),
        empty: false,
      };
    } finally {
      const deleteLines = tmpRefs.map((item) => `delete ${item.tmpRef}`);
      if (deleteLines.length > 0) {
        await runGit({
          cwd: repoPath,
          args: ["update-ref", "--stdin"],
          stdin: `${deleteLines.join("\n")}\n`,
          allowNonZeroExit: true,
        }).catch(() => undefined);
      }
    }
  });
}

export async function cloneFromBundle(
  dataDir: string,
  input: {
    readonly jobId: string;
    readonly targetRepoPath: string;
    readonly allowedCloneRoots: readonly string[];
    readonly expectedBundleSha256: string;
    readonly initialBranch?: string;
    readonly dietMode?: boolean;
  },
  signal?: AbortSignal,
): Promise<{
  jobId: string;
  targetRepoPath: string;
  headSha: string | null;
  currentBranch: string | null;
  dietMode: boolean;
}> {
  const jobId = assertSafeId(input.jobId, "jobId");
  if (!isRealPathWithinAllowedRoots(input.targetRepoPath, input.allowedCloneRoots)) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `PATH_OUTSIDE_ROOT: ${input.targetRepoPath} is outside allowedCloneRoots (or escapes via symlink).`,
    );
  }

  const targetAbs = path.resolve(input.targetRepoPath);
  if (existsSync(targetAbs)) {
    const existing = await fs.readdir(targetAbs);
    if (existing.length > 0) {
      throw new GitExecError(
        "GIT_FAILED",
        `TARGET_NOT_EMPTY: clone destination ${targetAbs} already exists and is non-empty.`,
      );
    }
  }

  const bundlePath = await assembleVerifiedArtifact(
    dataDir,
    jobId,
    "bundle",
    input.expectedBundleSha256,
  );

  await fs.mkdir(path.dirname(targetAbs), { recursive: true });
  let selectedBranch = input.initialBranch;
  if (!selectedBranch) {
    const headsRes = await runGit({
      cwd: path.dirname(targetAbs),
      args: ["bundle", "list-heads", bundlePath],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (headsRes.exitCode === 0) {
      let hasHead = false;
      const branches: string[] = [];
      for (const line of headsRes.stdout.split(/\r?\n/)) {
        const match = /^[0-9a-f]{40,64}\s+(\S+)$/i.exec(line.trim());
        if (!match) continue;
        const ref = match[1]!;
        if (ref === "HEAD") hasHead = true;
        else if (ref.startsWith("refs/heads/")) {
          branches.push(ref.slice("refs/heads/".length));
        }
      }
      if (!hasHead && branches.length > 0) {
        selectedBranch = branches.includes("main")
          ? "main"
          : branches.includes("master")
            ? "master"
            : branches[0];
      }
    }
  }

  const cloneArgs = ["clone", "--no-hardlinks"];
  if (selectedBranch) {
    cloneArgs.push("--branch", assertSafeRefArg(selectedBranch, "initialBranch"));
  }
  cloneArgs.push(bundlePath, targetAbs);

  await runGit({
    cwd: path.dirname(targetAbs),
    args: cloneArgs,
    allowLocalBundle: true,
    timeoutMs: 10 * 60 * 1000,
    ...(signal ? { signal } : {}),
  });

  const dietMode = Boolean(input.dietMode);
  if (dietMode) {
    await runGit({
      cwd: targetAbs,
      args: ["config", "gangway.diet", "true"],
      ...(signal ? { signal } : {}),
    });
  }

  const [headRes, branchRes] = await Promise.all([
    runGit({
      cwd: targetAbs,
      args: ["rev-parse", "--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    }),
    runGit({
      cwd: targetAbs,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    }),
  ]);

  return {
    jobId,
    targetRepoPath: targetAbs,
    headSha: headRes.exitCode === 0 ? headRes.stdout.trim() || null : null,
    currentBranch: branchRes.exitCode === 0 ? branchRes.stdout.trim() || null : null,
    dietMode,
  };
}

export async function deleteRef(
  input: {
    readonly repoPath: string;
    readonly refName: string;
  },
  signal?: AbortSignal,
): Promise<{ refName: string; deleted: boolean }> {
  if (!isValidGangwayRef(input.refName)) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `POLICY_DENIED: refusing to delete non-gangway ref ${input.refName}.`,
    );
  }
  const repoPath = path.resolve(input.repoPath);
  return withRepoMutex(repoPath, async () => {
    const check = await runGit({
      cwd: repoPath,
      args: ["rev-parse", "--verify", "--quiet", input.refName],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });
    if (check.exitCode !== 0) {
      return { refName: input.refName, deleted: false };
    }
    await runGit({
      cwd: repoPath,
      args: ["update-ref", "-d", input.refName],
      retryIndexLock: true,
      ...(signal ? { signal } : {}),
    });
    return { refName: input.refName, deleted: true };
  });
}
