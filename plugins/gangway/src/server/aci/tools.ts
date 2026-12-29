import { z } from "zod";
import type {
  BbPluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
  PluginAgentToolResult,
} from "@get-bb/plugin-sdk";
import { isSecretPath } from "../../shared/policy-rules.ts";
import type { GangwaySettingsSnapshot } from "../../shared/types.ts";
import type { GangwayStore } from "../storage.ts";
import type { TopologyRegistry } from "../topology/registry.ts";
import type { TransferCoordinator } from "../transfer/coordinator.ts";
import type { HostRpcClient } from "../transfer/transport.ts";
import {
  type GangwaySdk,
  matchesPathFilters,
  readDiffSummary,
  resolvePeerTarget,
  resolvePrimaryHostId,
  resolveThreadContext,
} from "./context.ts";
import {
  formatCurrentRepoToon,
  formatDiffToon,
  formatErrorHint,
  formatJobsToon,
  formatJobToon,
  formatOffloadToon,
  formatSyncResultToon,
  formatTopologyToon,
  formatTrafficToon,
  formatWorktreesToon,
  spillOversizedOutput,
} from "./formatter.ts";
import type { OffloadManager } from "./offload.ts";

export const GANGWAY_TOOL_NAMES = [
  "gangway_inspect",
  "gangway_diff",
  "gangway_sync",
  "gangway_job",
  "gangway_offload",
] as const;

export const GangwayInspectInputSchema = z.strictObject({
  scope: z
    .enum(["current_repo", "topology", "jobs", "worktrees", "traffic"])
    .default("current_repo"),
  peerHost: z.string().trim().min(1).max(128).optional(),
  format: z.enum(["concise", "detailed"]).default("concise"),
  limit: z.number().int().min(1).max(100).default(20),
});

export const GangwayDiffInputSchema = z.strictObject({
  peerHost: z.string().trim().min(1).max(128).optional(),
  target: z.enum(["commits", "working_tree", "file"]).default("working_tree"),
  sourceBranch: z.string().trim().min(1).max(256).optional(),
  paths: z.array(z.string().trim().min(1).max(512)).max(100).optional(),
  glob: z.string().trim().min(1).max(256).optional(),
  statOnly: z.boolean().default(false),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(200).optional(),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

/**
 * Poka-Yoke: `directOverwrite`, `includeSecrets`, and unknown keys are
 * structurally forbidden by `z.strictObject`.
 */
export const GangwaySyncInputSchema = z.strictObject({
  direction: z.enum(["pull", "push"]),
  peerHost: z.string().trim().min(1).max(128).optional(),
  mode: z.enum(["commits", "files", "both"]).default("both"),
  sourceBranch: z.string().trim().min(1).max(256).optional(),
  targetBranch: z.string().trim().min(1).max(256).optional(),
  paths: z.array(z.string().trim().min(1).max(512)).max(200).optional(),
  glob: z.string().trim().min(1).max(256).optional(),
  destination: z
    .enum(["isolated_ref", "isolated_worktree", "staging_patch"])
    .default("isolated_worktree"),
  dryRun: z.boolean().default(false),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

export const GangwayJobInputSchema = z.strictObject({
  action: z.enum(["resume", "cancel", "cleanup_worktree", "cleanup_ref"]),
  jobId: z.string().trim().min(1).max(128).optional(),
  worktreeId: z.string().trim().min(1).max(128).optional(),
  refName: z.string().trim().min(1).max(512).optional(),
  hostId: z.string().trim().min(1).max(128).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  worktreePath: z.string().trim().min(1).max(4096).optional(),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

const MigrateRepoArmSchema = z.strictObject({
  action: z.literal("migrate_repo"),
  targetHost: z.string().trim().min(1).max(128),
  targetRepoPath: z.string().trim().min(1).max(4096),
  strategy: z.enum(["full", "shallow", "code_only"]).default("shallow"),
  sourceBranch: z.string().trim().min(1).max(256).optional(),
  shallowDepth: z.number().int().min(1).max(1000).optional(),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

const OffloadVerifyArmSchema = z.strictObject({
  action: z.literal("offload_verify"),
  targetHost: z.string().trim().min(1).max(128),
  targetRepoPath: z.string().trim().min(1).max(4096).optional(),
  mode: z.enum(["commits", "files", "both"]).default("both"),
  sourceBranch: z.string().trim().min(1).max(256).optional(),
  paths: z.array(z.string().trim().min(1).max(512)).max(200).optional(),
  verifyPrompt: z.string().trim().min(1).max(4000).optional(),
  autoCleanup: z.boolean().default(true),
  dryRun: z.boolean().default(false),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

/**
 * Poka-Yoke: neither arm accepts `includeSecrets`, `direct_apply`,
 * `directOverwrite`, or raw unapproved shell `verifyCommand`.
 */
export const GangwayOffloadInputSchema = z.discriminatedUnion("action", [
  MigrateRepoArmSchema,
  OffloadVerifyArmSchema,
]);

export interface GangwayToolsDeps {
  readonly store: GangwayStore;
  readonly topology: TopologyRegistry;
  readonly coordinator: TransferCoordinator;
  readonly offloadManager: OffloadManager;
  readonly hostClient: HostRpcClient;
  readonly getSdk: () => GangwaySdk | null;
  readonly getSettings: () => Promise<GangwaySettingsSnapshot>;
  readonly getStorageDir: () => string;
  readonly onChanged?: () => void;
}

function okText(text: string): PluginAgentToolResult {
  return { content: [{ type: "text", text }] };
}

function errText(code: string, message: string, hint: string): PluginAgentToolResult {
  return {
    content: [{ type: "text", text: formatErrorHint(code, message, hint) }],
    isError: true,
  };
}

export function isGitProjectContext(context: PluginAgentConfigurationContext): boolean {
  return (
    context.project.kind === "standard" ||
    Boolean(context.project.gitRemoteUrl) ||
    Boolean(context.environment?.branchName)
  );
}

/**
 * Pure static configuration callback:
 * - Mounts all 5 compact tools + `gangway` skill on Git project threads.
 * - Injects zero instructions by default (dynamic context comes from Mention Chips at send time).
 * - Never reads or trusts `context.pluginMetadata`.
 */
export function resolveGangwayAgentConfig(
  context: PluginAgentConfigurationContext,
): PluginAgentConfiguration {
  if (!isGitProjectContext(context)) {
    return { tools: [], skills: [] };
  }
  return {
    tools: [...GANGWAY_TOOL_NAMES],
    skills: ["gangway"],
  };
}

async function resolveGlobFilteredPaths(deps: {
  readonly hostClient: HostRpcClient;
  readonly hostId: string;
  readonly repoPath: string;
  readonly paths?: readonly string[];
  readonly glob?: string;
  readonly ignoreGlobs: readonly string[];
  readonly signal?: AbortSignal;
}): Promise<string[] | undefined> {
  if (!deps.glob || deps.glob.trim().length === 0) {
    return deps.paths ? [...deps.paths] : undefined;
  }
  const manifest = await deps.hostClient.call(
    "collectFileManifest",
    {
      repoPath: deps.repoPath,
      ...(deps.paths && deps.paths.length > 0 ? { paths: [...deps.paths] } : {}),
      extraIgnoreGlobs: [...deps.ignoreGlobs],
      includeUntracked: true,
    },
    { hostId: deps.hostId, signal: deps.signal, timeoutMs: 120_000 },
  );
  return manifest.entries
    .filter(
      (entry) =>
        !entry.isSubmodule &&
        !isSecretPath(entry.relativePathNfc) &&
        matchesPathFilters(entry.relativePathNfc, deps.paths, deps.glob),
    )
    .map((entry) => entry.relativePathNfc);
}

async function maybeSpillDetailed(
  deps: GangwayToolsDeps,
  input: {
    readonly prefix: string;
    readonly text: string;
    readonly summaryLines: readonly string[];
    readonly threadHostId: string | null;
    readonly detailed: boolean;
    readonly extension?: string;
    readonly forceSpill?: boolean;
  },
): Promise<string> {
  if (!input.detailed && !input.prefix.startsWith("diff") && !input.forceSpill) {
    return input.text;
  }
  const primaryHostId = await resolvePrimaryHostId(deps.getSdk);
  const sdk = deps.getSdk();
  const outcome = await spillOversizedOutput({
    prefix: input.prefix,
    summaryLines: input.summaryLines,
    content: input.text,
    extension: input.extension ?? "txt",
    threadHostId: input.threadHostId,
    primaryHostId,
    getStorageDir: deps.getStorageDir,
    filesApi: sdk?.files ?? null,
    ...(input.forceSpill ? { forceSpill: true } : {}),
  });
  return outcome.text;
}

export function registerGangwayTools(bb: BbPluginApi, deps: GangwayToolsDeps): void {
  const notifyChanged = deps.onChanged ?? (() => {});

  // 1. gangway_inspect (alwaysListed for Antigravity)
  bb.agents.registerTool({
    name: "gangway_inspect",
    description:
      "Inspect cross-machine repository peers, topology, transfer jobs, managed worktrees, or traffic ledger. Use this first when checking peer divergence or active sync state.",
    experimental_alwaysListed: true,
    presentation: {
      label: { pending: "Inspecting Gangway state", completed: "Inspected Gangway state" },
    },
    parameters: GangwayInspectInputSchema,
    async execute(params, ctx) {
      const detailed = params.format === "detailed";
      const threadCtx = await resolveThreadContext(deps.getSdk, {
        threadId: ctx.threadId,
        projectId: ctx.projectId,
        signal: ctx.signal,
      });

      try {
        if (params.scope === "topology") {
          const snapshot = await deps.topology.getTopology({ signal: ctx.signal });
          const text = formatTopologyToon(snapshot, { detailed, limit: params.limit });
          return okText(
            await maybeSpillDetailed(deps, {
              prefix: "topology",
              text,
              summaryLines: [
                `scope: topology (${snapshot.stale ? "stale" : "fresh"})`,
                `summary: machines=${snapshot.machines.length} repos=${snapshot.repos.length}`,
              ],
              threadHostId: threadCtx.hostId,
              detailed,
            }),
          );
        }

        if (params.scope === "jobs") {
          const jobs = deps.store.listSyncJobs({ limit: params.limit });
          const text = formatJobsToon(jobs, { detailed, limit: params.limit });
          return okText(
            await maybeSpillDetailed(deps, {
              prefix: "jobs",
              text,
              summaryLines: [`scope: jobs`, `summary: count=${jobs.length}`],
              threadHostId: threadCtx.hostId,
              detailed,
            }),
          );
        }

        if (params.scope === "worktrees") {
          const worktrees = deps.store.listWorktrees(
            params.peerHost ? { hostId: params.peerHost } : {},
          );
          const text = formatWorktreesToon(worktrees, { detailed, limit: params.limit });
          return okText(
            await maybeSpillDetailed(deps, {
              prefix: "worktrees",
              text,
              summaryLines: [`scope: worktrees`, `summary: count=${worktrees.length}`],
              threadHostId: threadCtx.hostId,
              detailed,
            }),
          );
        }

        if (params.scope === "traffic") {
          const ledger = deps.store.getTrafficLedgerSummary(30, params.limit);
          const text = formatTrafficToon(ledger, { detailed, limit: params.limit });
          return okText(
            await maybeSpillDetailed(deps, {
              prefix: "traffic",
              text,
              summaryLines: [
                `scope: traffic (30d)`,
                `summary: jobs=${ledger.totalJobs} wire=${ledger.totalWireBytes} B`,
              ],
              threadHostId: threadCtx.hostId,
              detailed,
            }),
          );
        }

        // Default scope: "current_repo"
        if (!threadCtx.hostId || !threadCtx.repoPath) {
          return errText(
            "CONTEXT_UNAVAILABLE",
            "Could not resolve the current thread's host and repository path.",
            'Call gangway_inspect({ scope: "topology" }) to see known machines and repositories.',
          );
        }

        const summary = await deps.topology.getThreadRepoSummary({
          threadId: ctx.threadId,
          localHostId: threadCtx.hostId,
          localRepoPath: threadCtx.repoPath,
          signal: ctx.signal,
        });
        const filteredSummary = params.peerHost
          ? {
              ...summary,
              peers: summary.peers.filter(
                (p) => p.hostId.toLowerCase() === params.peerHost!.toLowerCase(),
              ),
            }
          : summary;

        const text = formatCurrentRepoToon(filteredSummary, { detailed, limit: params.limit });
        return okText(
          await maybeSpillDetailed(deps, {
            prefix: "current-repo",
            text,
            summaryLines: [
              `scope: current_repo (${filteredSummary.stale ? "stale" : "fresh"})`,
              `summary: peers=${filteredSummary.peers.length}`,
            ],
            threadHostId: threadCtx.hostId,
            detailed,
          }),
        );
      } catch (err) {
        return errText(
          "INSPECT_FAILED",
          err instanceof Error ? err.message : String(err),
          'Retry with scope: "topology" or check that the host is online.',
        );
      }
    },
  });

  // 2. gangway_diff
  bb.agents.registerTool({
    name: "gangway_diff",
    description:
      "Compare commits, working-tree deltas, or a single file between the current repo and a peer host. Large diffs spill to a readable file handle on the calling thread's host.",
    presentation: {
      label: { pending: "Diffing peer repository", completed: "Diffed peer repository" },
    },
    parameters: GangwayDiffInputSchema,
    async execute(params, ctx) {
      const detailed = params.format === "detailed";
      const threadCtx = await resolveThreadContext(deps.getSdk, {
        threadId: ctx.threadId,
        projectId: ctx.projectId,
        signal: ctx.signal,
      });
      if (!threadCtx.hostId || !threadCtx.repoPath) {
        return errText(
          "CONTEXT_UNAVAILABLE",
          "Could not resolve the current thread's host and repository path.",
          'Ensure this tool runs inside a Git project thread or use `bb gangway diff --local-host ... --repo ...`.',
        );
      }

      const peerRes = await resolvePeerTarget({
        store: deps.store,
        topology: deps.topology,
        localHostId: threadCtx.hostId,
        localRepoPath: threadCtx.repoPath,
        threadId: ctx.threadId,
        peerHost: params.peerHost,
        sourceBranch: params.sourceBranch,
        signal: ctx.signal,
      });
      if (!peerRes.ok) {
        return errText(peerRes.code, peerRes.message, peerRes.hint);
      }

      if (params.target === "file" && (!params.paths || params.paths.length === 0)) {
        return errText(
          "FILE_PATH_REQUIRED",
          'target="file" requires at least one entry in paths.',
          'Call gangway_diff({ target: "file", paths: ["src/index.ts"] }) or switch target to "working_tree".',
        );
      }

      try {
        const settings = await deps.getSettings();
        const effectiveLimit = params.limit ?? (detailed ? 100 : 20);
        const diff = await readDiffSummary({
          hostClient: deps.hostClient,
          ignoreGlobs: settings.defaultIgnoreGlobs,
          localHostId: threadCtx.hostId,
          localRepoPath: threadCtx.repoPath,
          peerHostId: peerRes.target.peerInstance.hostId,
          peerRepoPath: peerRes.target.peerInstance.repoPath,
          target: params.target,
          sourceBranch: params.sourceBranch ?? peerRes.target.peerBranch,
          paths: params.paths,
          glob: params.glob,
          filePath: params.target === "file" ? params.paths![0]! : null,
          statOnly: params.statOnly,
          offset: params.offset,
          limit: effectiveLimit,
          maxPatchBytes: detailed ? 512_000 : 16_384,
          signal: ctx.signal,
        });

        const formatted = formatDiffToon(diff, { detailed, limit: effectiveLimit });
        const manyCommits = detailed && diff.target === "commits" && diff.commits.length > 25;
        const previewCommitLines = manyCommits
          ? diff.commits
              .slice(0, 8)
              .map((c) => `  ${c.sha.slice(0, 8)} | ${c.subject.replace(/\s+/g, " ").slice(0, 80)}`)
          : [];
        const summaryLines = [
          `target: ${diff.target} | peer: ${diff.peerHostId} -> ${diff.localHostId}`,
          `summary: ahead=${diff.aheadCount} behind=${diff.behindCount} items=${diff.totalFiles}`,
          ...(previewCommitLines.length > 0
            ? [`recent_commits:\n${previewCommitLines.join("\n")}`]
            : []),
        ];
        const text = await maybeSpillDetailed(deps, {
          prefix: `diff-${diff.target}`,
          text: formatted,
          summaryLines,
          threadHostId: threadCtx.hostId,
          detailed,
          extension: "diff",
          forceSpill: manyCommits,
        });
        return okText(text);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("SECRET_BLOCKED")) {
          return errText(
            "SECRET_BLOCKED",
            msg,
            "Secret and credential files are blocked from automated agent diffs.",
          );
        }
        return errText(
          "DIFF_FAILED",
          msg,
          'Check that the peer is online or try target: "working_tree" with statOnly: true.',
        );
      }
    },
  });

  // 3. gangway_sync (Poka-Yoke: strictly isolated destinations, no secrets/overwrite)
  bb.agents.registerTool({
    name: "gangway_sync",
    description:
      "Pull or push minimal commit bundles and working-tree deltas into isolated refs/gangway/*, an isolated worktree, or a staging patch. Never overwrites active branches or moves secrets.",
    presentation: {
      label: { pending: "Syncing isolated delta", completed: "Synced isolated delta" },
    },
    parameters: GangwaySyncInputSchema,
    async execute(params, ctx) {
      const detailed = params.format === "detailed";
      const threadCtx = await resolveThreadContext(deps.getSdk, {
        threadId: ctx.threadId,
        projectId: ctx.projectId,
        signal: ctx.signal,
      });
      if (!threadCtx.hostId || !threadCtx.repoPath) {
        return errText(
          "CONTEXT_UNAVAILABLE",
          "Could not resolve the current thread's host and repository path.",
          "Run inside a Git project thread or use `bb gangway pull/push` with explicit host and repo flags.",
        );
      }

      const peerRes = await resolvePeerTarget({
        store: deps.store,
        topology: deps.topology,
        localHostId: threadCtx.hostId,
        localRepoPath: threadCtx.repoPath,
        threadId: ctx.threadId,
        peerHost: params.peerHost,
        sourceBranch: params.direction === "pull" ? params.sourceBranch : undefined,
        signal: ctx.signal,
      });
      if (!peerRes.ok) {
        return errText(peerRes.code, peerRes.message, peerRes.hint);
      }

      const isPull = params.direction === "pull";
      const sourceHostId = isPull ? peerRes.target.peerInstance.hostId : threadCtx.hostId;
      const sourceRepoPath = isPull ? peerRes.target.peerInstance.repoPath : threadCtx.repoPath;
      const targetHostId = isPull ? threadCtx.hostId : peerRes.target.peerInstance.hostId;
      const targetRepoPath = isPull ? threadCtx.repoPath : peerRes.target.peerInstance.repoPath;

      try {
        const settings = await deps.getSettings();
        let filteredPaths = await resolveGlobFilteredPaths({
          hostClient: deps.hostClient,
          hostId: sourceHostId,
          repoPath: sourceRepoPath,
          paths: params.paths,
          glob: params.glob,
          ignoreGlobs: settings.defaultIgnoreGlobs,
          signal: ctx.signal,
        });

        let effectiveMode = params.mode;
        let globMatchedNoFiles = false;
        if (params.glob && filteredPaths && filteredPaths.length === 0) {
          if (params.mode === "files") {
            return okText(
              `status: noop\nmessage: No working-tree files matched glob "${params.glob}".\nnext: Adjust glob or switch mode to "commits".`,
            );
          }
          if (params.mode === "both") {
            effectiveMode = "commits";
            filteredPaths = undefined;
            globMatchedNoFiles = true;
          }
        }

        const result = await deps.coordinator.executeSync({
          direction: params.direction,
          mode: effectiveMode,
          destination: params.destination,
          sourceHostId,
          sourceRepoPath,
          targetHostId,
          targetRepoPath,
          sourceBranch: params.sourceBranch ?? (isPull ? peerRes.target.peerBranch : undefined),
          targetBranch: params.targetBranch,
          paths: filteredPaths,
          dryRun: params.dryRun,
          caller: "agent",
          threadId: ctx.threadId,
          signal: ctx.signal,
        });

        if (result.status !== "dry_run") {
          notifyChanged();
        }

        if (
          result.status === "denied" ||
          result.status === "rejected" ||
          result.status === "failed" ||
          result.status === "paused" ||
          result.status === "requires_ui_dialog"
        ) {
          const hint =
            result.status === "paused" && result.job
              ? `Resume later with gangway_job({ action: "resume", jobId: "${result.job.jobId}" }).`
              : result.error?.primaryActionLabel ??
                'Retry with dryRun: true or adjust destination/paths.';
          return errText(
            result.error?.category ?? result.status.toUpperCase(),
            result.message,
            hint,
          );
        }

        const formattedSync = formatSyncResultToon(result, { detailed });
        return okText(
          globMatchedNoFiles
            ? `${formattedSync}\nnote: glob matched 0 working-tree files; synced commits only.`
            : formattedSync,
        );
      } catch (err) {
        return errText(
          "SYNC_FAILED",
          err instanceof Error ? err.message : String(err),
          'Inspect jobs with gangway_inspect({ scope: "jobs" }) or retry with dryRun: true.',
        );
      }
    },
  });

  // 4. gangway_job
  bb.agents.registerTool({
    name: "gangway_job",
    description:
      "Resume or cancel an interrupted transfer job, or clean up a Gangway-managed isolated worktree or refs/gangway/* reference.",
    presentation: {
      label: { pending: "Managing Gangway job", completed: "Updated Gangway job" },
    },
    parameters: GangwayJobInputSchema,
    async execute(params, ctx) {
      const detailed = params.format === "detailed";
      try {
        if (params.action === "resume") {
          if (!params.jobId) {
            return errText(
              "JOB_ID_REQUIRED",
              'action="resume" requires jobId.',
              'Call gangway_inspect({ scope: "jobs" }) to list resumable job IDs.',
            );
          }
          const res = await deps.coordinator.resumeJob(params.jobId, { signal: ctx.signal });
          notifyChanged();
          if (res.status !== "completed" && res.status !== "noop") {
            return errText(
              res.error?.category ?? res.status.toUpperCase(),
              res.message,
              'Check peer connectivity before resuming again.',
            );
          }
          return okText(
            formatJobToon(
              {
                action: "resume",
                status: res.status,
                jobId: params.jobId,
                message: res.message,
                job: res.job,
              },
              { detailed },
            ),
          );
        }

        if (params.action === "cancel") {
          if (!params.jobId) {
            return errText(
              "JOB_ID_REQUIRED",
              'action="cancel" requires jobId.',
              'Call gangway_inspect({ scope: "jobs" }) to list active job IDs.',
            );
          }
          const job = deps.coordinator.cancelJob(params.jobId);
          notifyChanged();
          if (!job) {
            return errText(
              "JOB_NOT_FOUND",
              `Transfer job "${params.jobId}" was not found.`,
              'Call gangway_inspect({ scope: "jobs" }) to verify the jobId.',
            );
          }
          return okText(
            formatJobToon(
              {
                action: "cancel",
                status: job.phase,
                jobId: job.jobId,
                message: `Job ${job.jobId} is now ${job.phase}.`,
                job,
              },
              { detailed },
            ),
          );
        }

        if (params.action === "cleanup_worktree") {
          if (!params.worktreeId) {
            return errText(
              "WORKTREE_ID_REQUIRED",
              'action="cleanup_worktree" requires worktreeId.',
              'Call gangway_inspect({ scope: "worktrees" }) to list managed worktrees.',
            );
          }
          const record = deps.store.getWorktree(params.worktreeId);
          const threadCtx = !record
            ? await resolveThreadContext(deps.getSdk, {
                threadId: ctx.threadId,
                projectId: ctx.projectId,
                explicitHostId: params.hostId,
                explicitRepoPath: params.repoPath,
                signal: ctx.signal,
              })
            : null;
          const hostId = params.hostId ?? record?.hostId ?? threadCtx?.hostId ?? null;
          if (!hostId) {
            return errText(
              "HOST_ID_REQUIRED",
              `Could not determine hostId for worktree "${params.worktreeId}".`,
              'Pass hostId explicitly or inspect worktrees via gangway_inspect({ scope: "worktrees" }).',
            );
          }
          const res = await deps.coordinator.cleanupWorktree({
            hostId,
            worktreeId: params.worktreeId,
            repoPath: params.repoPath ?? record?.repoPath ?? threadCtx?.repoPath ?? undefined,
            worktreePath: params.worktreePath ?? record?.worktreePath ?? undefined,
            force: true,
            signal: ctx.signal,
          });
          notifyChanged();
          return okText(
            formatJobToon(
              {
                action: "cleanup_worktree",
                status: res.removed ? "removed" : "unchanged",
                worktreeId: params.worktreeId,
                message: res.removed
                  ? `Worktree ${params.worktreeId} removed (pruned=${res.pruned}).`
                  : `Worktree ${params.worktreeId} was already absent.`,
              },
              { detailed },
            ),
          );
        }

        // cleanup_ref
        if (!params.refName) {
          return errText(
            "REF_NAME_REQUIRED",
            'action="cleanup_ref" requires refName starting with refs/gangway/.',
            'Example: gangway_job({ action: "cleanup_ref", refName: "refs/gangway/host_beta/dev" }).',
          );
        }
        const threadCtx = await resolveThreadContext(deps.getSdk, {
          threadId: ctx.threadId,
          projectId: ctx.projectId,
          explicitHostId: params.hostId,
          explicitRepoPath: params.repoPath,
          signal: ctx.signal,
        });
        const hostId = params.hostId ?? threadCtx.hostId;
        const repoPath = params.repoPath ?? threadCtx.repoPath;
        if (!hostId || !repoPath) {
          return errText(
            "CONTEXT_UNAVAILABLE",
            "Could not resolve hostId and repoPath for ref cleanup.",
            "Pass hostId and repoPath explicitly.",
          );
        }
        const res = await deps.coordinator.cleanupRef({
          hostId,
          repoPath,
          refName: params.refName,
          signal: ctx.signal,
        });
        notifyChanged();
        return okText(
          formatJobToon(
            {
              action: "cleanup_ref",
              status: res.deleted ? "deleted" : "absent",
              refName: res.refName,
              message: res.deleted
                ? `Deleted ${res.refName}.`
                : `Reference ${res.refName} was not present.`,
            },
            { detailed },
          ),
        );
      } catch (err) {
        return errText(
          "JOB_ACTION_FAILED",
          err instanceof Error ? err.message : String(err),
          'Verify IDs via gangway_inspect({ scope: "jobs" }) or gangway_inspect({ scope: "worktrees" }).',
        );
      }
    },
  });

  // 5. gangway_offload (discriminated union: migrate_repo | offload_verify)
  bb.agents.registerTool({
    name: "gangway_offload",
    description:
      "Migrate a repository into a target machine's allowedCloneRoots or offload incremental changes into an isolated target worktree for verification.",
    presentation: {
      label: { pending: "Running Gangway offload", completed: "Completed Gangway offload" },
    },
    parameters: GangwayOffloadInputSchema,
    async execute(params, ctx) {
      const detailed = params.format === "detailed";
      const threadCtx = await resolveThreadContext(deps.getSdk, {
        threadId: ctx.threadId,
        projectId: ctx.projectId,
        signal: ctx.signal,
      });
      if (!threadCtx.hostId || !threadCtx.repoPath) {
        return errText(
          "CONTEXT_UNAVAILABLE",
          "Could not resolve the current thread's source host and repository path.",
          "Run inside a Git project thread or use `bb gangway migrate/offload` with explicit source flags.",
        );
      }

      try {
        if (params.action === "migrate_repo") {
          const result = await deps.coordinator.executeMigration({
            strategy: params.strategy,
            sourceHostId: threadCtx.hostId,
            sourceRepoPath: threadCtx.repoPath,
            targetHostId: params.targetHost,
            targetRepoPath: params.targetRepoPath,
            sourceBranch: params.sourceBranch,
            projectId: threadCtx.projectId,
            shallowDepth: params.shallowDepth,
            caller: "agent",
            threadId: ctx.threadId,
            signal: ctx.signal,
          });
          notifyChanged();
          if (result.status !== "completed" && result.status !== "noop") {
            return errText(
              result.error?.category ?? result.status.toUpperCase(),
              result.message,
              result.error?.primaryActionLabel ??
                "Confirm targetRepoPath is inside targetHost's configured allowedCloneRoots.",
            );
          }
          return okText(
            formatOffloadToon(
              {
                action: "migrate_repo",
                status: result.status,
                message: result.message,
                sourceRegistered: result.sourceRegistered,
                syncResult: result,
              },
              { detailed },
            ),
          );
        }

        // action === "offload_verify"
        let targetRepoPath = params.targetRepoPath ?? null;
        if (!targetRepoPath) {
          const peerRes = await resolvePeerTarget({
            store: deps.store,
            topology: deps.topology,
            localHostId: threadCtx.hostId,
            localRepoPath: threadCtx.repoPath,
            threadId: ctx.threadId,
            peerHost: params.targetHost,
            sourceBranch: params.sourceBranch,
            signal: ctx.signal,
          });
          if (!peerRes.ok) {
            return errText(peerRes.code, peerRes.message, peerRes.hint);
          }
          targetRepoPath = peerRes.target.peerInstance.repoPath;
        }

        const offload = await deps.offloadManager.runOffloadVerify({
          sourceHostId: threadCtx.hostId,
          sourceRepoPath: threadCtx.repoPath,
          targetHostId: params.targetHost,
          targetRepoPath,
          mode: params.mode,
          sourceBranch: params.sourceBranch,
          paths: params.paths,
          dryRun: params.dryRun,
          caller: "agent",
          parentThreadId: ctx.threadId,
          projectId: threadCtx.projectId,
          verifyPrompt: params.verifyPrompt,
          autoCleanup: params.autoCleanup,
          signal: ctx.signal,
        });

        if (
          offload.status !== "completed" &&
          offload.status !== "noop" &&
          offload.status !== "dry_run"
        ) {
          return errText(
            offload.syncResult.error?.category ?? offload.status.toUpperCase(),
            offload.message,
            offload.syncResult.error?.primaryActionLabel ??
              "Retry with dryRun: true or check peer connectivity.",
          );
        }

        return okText(
          formatOffloadToon(
            {
              action: "offload_verify",
              status: offload.status,
              message: offload.message,
              offload,
            },
            { detailed },
          ),
        );
      } catch (err) {
        return errText(
          "OFFLOAD_FAILED",
          err instanceof Error ? err.message : String(err),
          'Verify targetHost and paths with gangway_inspect({ scope: "topology" }).',
        );
      }
    },
  });

  // Static tool mounting with 0-token default instructions (no pluginMetadata trust).
  bb.agents.configure((context) => resolveGangwayAgentConfig(context));
}
