import {
  experimental_defineHostEntry,
  type ExperimentalHostRpcContext,
  type ExperimentalHostWorkerLease,
} from "@get-bb/plugin-sdk/host";
import type { HostJobProgress } from "./belay-core/domain/index.ts";
import { createHostJobManager } from "./belay-host/gates/host-job-manager.ts";
import {
  captureArtifactFingerprint,
  captureScopedFileHashes,
} from "./belay-host/git/fingerprint.ts";
import {
  localCommit,
  prepareCheckpoint,
  rollbackToSha,
} from "./belay-host/git/commit-checkpoint.ts";
import { readDiff, readTreeDiff } from "./belay-host/git/read-diff.ts";
import { readBoundedTextFile } from "./belay-host/support/read-bounded.ts";
import { auditSkillDirectory, discoverAndAuditSkills } from "./belay-host/skills/scanner.ts";
import { hashCanonicalJson } from "./belay-host/support/hash.ts";
import { cleanupWorktree, createWorktree } from "./belay-host/worktree/lifecycle.ts";
import {
  cleanupReviewSnapshot,
  createReviewSnapshot,
  pruneReviewSnapshots,
} from "./belay-host/worktree/review-snapshot.ts";
import { mergeWorktree } from "./belay-host/worktree/seed-and-merge.ts";
import { runRegisteredProducer, verifySignedReceipt } from "./host/accept-bridge.ts";
import { evaluateAntiGoodhart } from "./host/anti-goodhart-bridge.ts";
import {
  mergeWithBundledSkills,
  resolveBundledAllowedRoot,
} from "./host/bundled-skills.ts";
import { loadTrustedConfig } from "./host/config-and-keys.ts";
import { detectProjectGates } from "./host/gate-detect.ts";
import { inspectWorkspace, verifyTreeInvariant } from "./host/workspace-inspect.ts";
import { belayHostContract, belayHostSignals } from "./lib/host-contract.ts";

/**
 * Machine-side entry for Belay. Wiring only: delegates non-native physics to
 * `belay-host/` and CLI/producer/receipt bridges to `host/`.
 */
const jobManager = createHostJobManager();
const workerLeases = new Map<string, ExperimentalHostWorkerLease>();

function releaseWorkerLease(jobId: string): void {
  const lease = workerLeases.get(jobId);
  if (lease === undefined) return;
  workerLeases.delete(jobId);
  void lease.dispose().catch(() => undefined);
}

function disposeAllWorkerLeases(): void {
  for (const jobId of [...workerLeases.keys()]) {
    releaseWorkerLease(jobId);
  }
}

function emitJobProgress(
  context: ExperimentalHostRpcContext<typeof belayHostSignals>,
  event: HostJobProgress,
): void {
  void context.experimental_emitSignal("jobProgress", event).catch(() => undefined);
  if (event.phase === "finished") {
    releaseWorkerLease(event.jobId);
  }
}

export default experimental_defineHostEntry({
  contract: belayHostContract,
  experimental_signals: belayHostSignals,
  handlers: {
    inspectWorkspace: (input) => inspectWorkspace(input),
    captureFingerprint: (input) =>
      captureArtifactFingerprint(
        input.repoPath,
        input.excludeIgnoredPaths === undefined
          ? { includeIgnored: false }
          : { excludeIgnoredPaths: input.excludeIgnoredPaths, includeIgnored: true },
      ),
    captureScopedFileHashes: (input) => {
      const hashes = captureScopedFileHashes(input.repoPath, input.relPaths);
      return { hashes, digest: hashCanonicalJson(hashes) };
    },
    verifyTreeInvariant: (input) => verifyTreeInvariant(input),
    loadTrustedConfig: (input) => loadTrustedConfig(input),
    evaluateAntiGoodhart: (input) => evaluateAntiGoodhart(input),
    listSkills: (input, context) => {
      const discovered = discoverAndAuditSkills({
        repoPath: input.repoPath,
        ...(input.includeGlobal === undefined ? {} : { includeGlobal: input.includeGlobal }),
      });
      const bundles = mergeWithBundledSkills(
        input.repoPath,
        discovered.bundles,
        context.experimental_paths.dataDir,
      );
      return {
        skills: bundles.map((bundle) => ({
          name: bundle.name,
          rootDir: bundle.rootDir,
          entryPath: bundle.entryPath,
          frontmatter: bundle.frontmatter,
          source: bundle.source,
        })),
      };
    },
    resolveSkillBundles: (input, context) => {
      const wanted = new Set(input.names);
      const discovered = discoverAndAuditSkills({
        repoPath: input.repoPath,
        includeGlobal: true,
      });
      const bundles = mergeWithBundledSkills(
        input.repoPath,
        discovered.bundles,
        context.experimental_paths.dataDir,
      );
      return { bundles: bundles.filter((bundle) => wanted.has(bundle.name)) };
    },
    auditSkillDirectory: (input, context) => {
      const allowedRoot = resolveBundledAllowedRoot(
        input.dirPath,
        context.experimental_paths.dataDir,
      );
      return {
        findings: [
          ...auditSkillDirectory({
            repoPath: input.repoPath,
            dirPath: input.dirPath,
            ...(allowedRoot ? { allowedRoot } : {}),
          }).auditFindings,
        ],
      };
    },
    hostJobStart: (input, context) => {
      const lease = context.experimental_retainWorker();
      const prevLeaseTokenFile = process.env.BELAY_LEASE_TOKEN_FILE;
      if (prevLeaseTokenFile !== undefined) delete process.env.BELAY_LEASE_TOKEN_FILE;
      try {
        const res = jobManager.start({
          repoPath: input.repoPath,
          ledgerId: input.ledgerId,
          commands: input.commands,
          hostDataDir: context.experimental_paths.dataDir,
          ...(input.timeoutSec === undefined ? {} : { timeoutSec: input.timeoutSec }),
          onProgress: (event) => emitJobProgress(context, event),
        });
        workerLeases.set(res.jobId, lease);
        return res;
      } catch (err) {
        void lease.dispose().catch(() => undefined);
        throw err;
      } finally {
        if (prevLeaseTokenFile !== undefined) {
          process.env.BELAY_LEASE_TOKEN_FILE = prevLeaseTokenFile;
        }
      }
    },
    hostJobStatus: (input, context) => {
      const snap = jobManager.status({
        jobId: input.jobId,
        hostDataDir: context.experimental_paths.dataDir,
        onProgress: (event) => emitJobProgress(context, event),
      });
      if (snap.status !== "running") {
        releaseWorkerLease(input.jobId);
      }
      return { ...snap, commandResults: [...snap.commandResults] };
    },
    hostJobCancel: async (input, context) => {
      const res = await jobManager.cancel({
        jobId: input.jobId,
        hostDataDir: context.experimental_paths.dataDir,
      });
      releaseWorkerLease(input.jobId);
      return res;
    },
    createReviewSnapshot: (input, context) =>
      createReviewSnapshot({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    cleanupReviewSnapshot: (input, context) =>
      cleanupReviewSnapshot({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    pruneReviewSnapshots: (input, context) =>
      pruneReviewSnapshots({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    createWorktree: (input, context) =>
      createWorktree({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    mergeWorktree: async (input) => {
      const res = await mergeWorktree(input);
      return { ...res, conflicts: [...res.conflicts] };
    },
    cleanupWorktree: (input, context) =>
      cleanupWorktree({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    prepareCheckpoint: (input, context) =>
      prepareCheckpoint({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      }),
    rollbackToSha: (input) => rollbackToSha(input),
    localCommit: async (input) => {
      const res = await localCommit(input);
      return { ...res, paths: [...res.paths] };
    },
    readDiff: async (input, context) => {
      const res = await readDiff({
        ...input,
        hostDataDir: context.experimental_paths.dataDir,
      });
      return {
        ...res,
        filesChanged: [...res.filesChanged],
        fileSummaries: [...res.fileSummaries],
      };
    },
    readTreeDiff: async (input) => {
      const res = await readTreeDiff(input);
      return {
        ...res,
        filesChanged: [...res.filesChanged],
        fileSummaries: [...res.fileSummaries],
      };
    },
    readBoundedTextFile: (input) => readBoundedTextFile(input),
    detectProjectGates: (input) => detectProjectGates(input),
    runRegisteredProducer: (input) => runRegisteredProducer(input),
    verifySignedReceipt: (input) => verifySignedReceipt(input),
  },
  dispose: () => {
    jobManager.dispose();
    disposeAllWorkerLeases();
  },
});
