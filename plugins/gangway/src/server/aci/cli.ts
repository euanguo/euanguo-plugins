import {
  cliCommand,
  defineCli,
  PluginCliError,
  type PluginCliContext,
  type PluginCliRegistration,
} from "@get-bb/plugin-sdk";
import type { GangwaySettingsSnapshot } from "../../shared/types.ts";
import type { GangwayStore } from "../storage.ts";
import type { TopologyRegistry } from "../topology/registry.ts";
import type { TransferCoordinator } from "../transfer/coordinator.ts";
import type { HostRpcClient } from "../transfer/transport.ts";
import {
  type GangwaySdk,
  readDiffSummary,
  resolvePeerTarget,
  resolveThreadContext,
} from "./context.ts";
import {
  formatDiffToon,
  formatJobsToon,
  formatJobToon,
  formatOffloadToon,
  formatSyncResultToon,
  formatTopologyToon,
  formatTrafficToon,
} from "./formatter.ts";
import type { OffloadManager } from "./offload.ts";

export interface GangwayCliDeps {
  readonly store: GangwayStore;
  readonly topology: TopologyRegistry;
  readonly coordinator: TransferCoordinator;
  readonly offloadManager: OffloadManager;
  readonly hostClient: HostRpcClient;
  readonly getSdk: () => GangwaySdk | null;
  readonly getSettings: () => Promise<GangwaySettingsSnapshot>;
  readonly onChanged?: () => void;
}

function jsonOut(payload: unknown): { exitCode: number; stdout: string } {
  return { exitCode: 0, stdout: JSON.stringify(payload, null, 2) };
}

/**
 * Resolve invoking host & repo via `ctx.threadId` -> `bb.sdk` (never reading
 * `ctx.cwd` with `node:fs` because CLI commands execute on the server).
 */
async function requireLocalCoords(
  deps: GangwayCliDeps,
  ctx: PluginCliContext,
  explicitHost?: string,
  explicitRepo?: string,
): Promise<{
  hostId: string;
  repoPath: string;
  projectId: string | null;
  threadId: string | null;
}> {
  const resolved = await resolveThreadContext(deps.getSdk, {
    threadId: ctx.threadId,
    projectId: ctx.projectId,
    explicitHostId: explicitHost,
    explicitRepoPath: explicitRepo,
    signal: ctx.signal,
  });
  if (!resolved.hostId || !resolved.repoPath) {
    throw new PluginCliError(
      "Could not determine invoking host and repository path.",
      {
        code: "missing_repo_context",
        hint: "Run inside a BB thread or pass --local-host <hostId> and --repo <absolutePath>.",
      },
    );
  }
  return {
    hostId: resolved.hostId,
    repoPath: resolved.repoPath,
    projectId: resolved.projectId,
    threadId: resolved.threadId,
  };
}

export function createGangwayCli(deps: GangwayCliDeps): PluginCliRegistration {
  const notifyChanged = deps.onChanged ?? (() => {});

  const syncOptions = {
    peer: { type: "string", description: "Target peer host ID or label" },
    "local-host": { type: "string", description: "Explicit local host ID when running outside a thread" },
    repo: { type: "string", description: "Explicit local repo absolute path when running outside a thread" },
    "peer-repo": { type: "string", description: "Explicit peer repo absolute path" },
    mode: {
      type: "enum",
      values: ["commits", "files", "both"],
      default: "both",
      description: "Delta layers to transfer",
    },
    branch: { type: "string", description: "Source branch name" },
    "target-branch": { type: "string", description: "Optional target branch label" },
    destination: {
      type: "enum",
      values: ["isolated_ref", "isolated_worktree", "staging_patch"],
      default: "isolated_worktree",
      description: "Safe destination for transferred changes",
    },
    path: {
      type: "string",
      repeatable: true,
      split: ",",
      description: "Repo-relative file path(s) to sync (comma-separated or repeatable)",
    },
    "dry-run": { type: "boolean", description: "Estimate bytes without writing" },
    "direct-overwrite": {
      type: "boolean",
      description: "Request explicit human-confirmed direct working-tree overwrite (CLI/UI only)",
    },
    yes: {
      type: "boolean",
      description: "Explicitly confirm actions above the wire-guard threshold when running outside a thread",
    },
    json: { type: "boolean", description: "Emit JSON output" },
  } as const;

  const makeSyncHandler = (direction: "pull" | "push") =>
    cliCommand({
      summary: `${direction === "pull" ? "Pull" : "Push"} minimal commit/file deltas with a peer host`,
      options: syncOptions,
      async run(input, ctx) {
        const local = await requireLocalCoords(
          deps,
          ctx,
          input.options["local-host"],
          input.options.repo,
        );

        let peerHostId: string;
        let peerRepoPath: string;
        if (input.options.peer && input.options["peer-repo"]) {
          peerHostId = input.options.peer;
          peerRepoPath = input.options["peer-repo"];
        } else {
          const peerRes = await resolvePeerTarget({
            store: deps.store,
            topology: deps.topology,
            localHostId: local.hostId,
            localRepoPath: local.repoPath,
            threadId: local.threadId,
            peerHost: input.options.peer,
            sourceBranch: direction === "pull" ? input.options.branch : undefined,
            signal: ctx.signal,
          });
          if (!peerRes.ok) {
            throw new PluginCliError(peerRes.message, {
              code: peerRes.code.toLowerCase(),
              hint: peerRes.hint,
            });
          }
          peerHostId = peerRes.target.peerInstance.hostId;
          peerRepoPath = peerRes.target.peerInstance.repoPath;
        }

        const isPull = direction === "pull";
        const result = await deps.coordinator.executeSync({
          direction,
          mode: input.options.mode,
          destination: input.options.destination,
          sourceHostId: isPull ? peerHostId : local.hostId,
          sourceRepoPath: isPull ? peerRepoPath : local.repoPath,
          targetHostId: isPull ? local.hostId : peerHostId,
          targetRepoPath: isPull ? local.repoPath : peerRepoPath,
          sourceBranch: input.options.branch,
          targetBranch: input.options["target-branch"],
          paths: input.options.path.length > 0 ? input.options.path : undefined,
          dryRun: input.options["dry-run"],
          directOverwrite: input.options["direct-overwrite"],
          approvalAlreadyGranted: Boolean(input.options.yes),
          caller: "cli",
          threadId: local.threadId,
          signal: ctx.signal,
        });
        if (!input.options["dry-run"]) notifyChanged();

        if (input.options.json) {
          return jsonOut(result);
        }
        const ok =
          result.status === "completed" ||
          result.status === "noop" ||
          result.status === "dry_run";
        if (!ok) {
          throw new PluginCliError(result.message, {
            code: result.error?.category ?? result.status,
            hint:
              result.status === "requires_ui_dialog"
                ? "Re-run with --yes to confirm this transfer outside a thread, or confirm inside a BB thread."
                : result.status === "paused" && result.job
                  ? `Run \`bb gangway jobs --action resume --job ${result.job.jobId}\`.`
                  : result.error?.primaryActionLabel ?? "Inspect `bb gangway jobs` or retry with --dry-run.",
          });
        }
        return { exitCode: 0, stdout: formatSyncResultToon(result) };
      },
    });

  return defineCli({
    name: "gangway",
    summary: "Multi-machine repo topology, incremental sync, and migration",
    commands: {
      status: cliCommand({
        summary: "Show Gangway status, active settings, and job counts",
        options: {
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input) {
          const latest = await deps.getSettings();
          const machines = deps.store.listMachines();
          const activeJobs = deps.store.listActiveOrPausedJobIds();
          const worktrees = deps.store.listWorktrees();
          const payload = {
            plugin: "gangway",
            ready: true,
            hostClientReady: typeof deps.hostClient.call === "function",
            throttleProfile: latest.throttleProfile,
            wireGuardMb: latest.wireGuardMb,
            meteredWireGuardMb: latest.meteredWireGuardMb,
            maxFileMb: latest.maxFileMb,
            machines: machines.length,
            activeJobs: activeJobs.length,
            managedWorktrees: worktrees.length,
          };
          if (input.options.json) return jsonOut(payload);
          return {
            exitCode: 0,
            stdout: [
              `gangway: ready`,
              `throttleProfile: ${payload.throttleProfile} | wireGuardMb: ${payload.wireGuardMb} (metered: ${payload.meteredWireGuardMb})`,
              `machines: ${payload.machines} | activeJobs: ${payload.activeJobs} | worktrees: ${payload.managedWorktrees}`,
            ].join("\n"),
          };
        },
      }),

      topology: cliCommand({
        summary: "Show multi-machine repository topology and peer pairing",
        options: {
          host: { type: "string", description: "Filter to a specific host ID" },
          refresh: { type: "boolean", description: "Force refresh ignoring 15s SWR cache" },
          limit: { type: "integer", min: 1, max: 200, default: 20, description: "Max rows to show" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input, ctx) {
          const snapshot = await deps.topology.getTopology({
            hostId: input.options.host,
            forceRefresh: input.options.refresh,
            signal: ctx.signal,
          });
          if (input.options.json) return jsonOut(snapshot);
          return {
            exitCode: 0,
            stdout: formatTopologyToon(snapshot, { detailed: true, limit: input.options.limit }),
          };
        },
      }),

      diff: cliCommand({
        summary: "Compare commits, working tree, or a single file against a peer",
        options: {
          peer: { type: "string", description: "Target peer host ID or label" },
          "local-host": { type: "string", description: "Explicit local host ID" },
          repo: { type: "string", description: "Explicit local repo path" },
          "peer-repo": { type: "string", description: "Explicit peer repo path" },
          target: {
            type: "enum",
            values: ["commits", "working_tree", "file"],
            default: "working_tree",
            description: "Diff layer",
          },
          branch: { type: "string", description: "Source branch name" },
          path: {
            type: "string",
            repeatable: true,
            split: ",",
            description: "Repo-relative file path(s)",
          },
          glob: { type: "string", description: "Optional glob filter" },
          stat: { type: "boolean", description: "Omit patch bodies" },
          offset: { type: "integer", min: 0, max: 10000, default: 0, description: "Pagination offset" },
          limit: { type: "integer", min: 1, max: 200, default: 20, description: "Page size" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input, ctx) {
          const local = await requireLocalCoords(
            deps,
            ctx,
            input.options["local-host"],
            input.options.repo,
          );
          let peerHostId: string;
          let peerRepoPath: string;
          if (input.options.peer && input.options["peer-repo"]) {
            peerHostId = input.options.peer;
            peerRepoPath = input.options["peer-repo"];
          } else {
            const peerRes = await resolvePeerTarget({
              store: deps.store,
              topology: deps.topology,
              localHostId: local.hostId,
              localRepoPath: local.repoPath,
              threadId: local.threadId,
              peerHost: input.options.peer,
              sourceBranch: input.options.branch,
              signal: ctx.signal,
            });
            if (!peerRes.ok) {
              throw new PluginCliError(peerRes.message, {
                code: peerRes.code.toLowerCase(),
                hint: peerRes.hint,
              });
            }
            peerHostId = peerRes.target.peerInstance.hostId;
            peerRepoPath = peerRes.target.peerInstance.repoPath;
          }

          if (input.options.target === "file" && input.options.path.length === 0) {
            throw new PluginCliError('target "file" requires --path <relPath>.', {
              code: "missing_path",
              hint: "Pass --path src/index.ts or switch to --target working_tree.",
            });
          }

          const settings = await deps.getSettings();
          const diff = await readDiffSummary({
            hostClient: deps.hostClient,
            ignoreGlobs: settings.defaultIgnoreGlobs,
            localHostId: local.hostId,
            localRepoPath: local.repoPath,
            peerHostId,
            peerRepoPath,
            target: input.options.target,
            sourceBranch: input.options.branch,
            paths: input.options.path.length > 0 ? input.options.path : undefined,
            glob: input.options.glob,
            filePath: input.options.target === "file" ? input.options.path[0]! : null,
            statOnly: input.options.stat,
            offset: input.options.offset,
            limit: input.options.limit,
            signal: ctx.signal,
          });
          if (input.options.json) return jsonOut(diff);
          return { exitCode: 0, stdout: formatDiffToon(diff, { detailed: true, limit: input.options.limit }) };
        },
      }),

      pull: makeSyncHandler("pull"),
      push: makeSyncHandler("push"),

      migrate: cliCommand({
        summary: "Migrate a local repository to another host inside allowedCloneRoots",
        options: {
          "source-host": { type: "string", description: "Source host ID (defaults to invoking thread host)" },
          "source-repo": { type: "string", description: "Source repo absolute path (defaults to invoking thread repo)" },
          "target-host": { type: "string", required: true, description: "Target host ID" },
          "target-repo": { type: "string", required: true, description: "Target absolute path inside allowedCloneRoots" },
          strategy: {
            type: "enum",
            values: ["full", "shallow", "code_only"],
            default: "shallow",
            description: "Migration strategy",
          },
          branch: { type: "string", description: "Optional source branch" },
          depth: { type: "integer", min: 1, max: 1000, description: "Shallow clone depth" },
          project: { type: "string", description: "Project ID to register the new local_path source under" },
          yes: { type: "boolean", description: "Explicitly confirm migration above the wire-guard threshold when running outside a thread" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input, ctx) {
          const local = await requireLocalCoords(
            deps,
            ctx,
            input.options["source-host"],
            input.options["source-repo"],
          );
          const explicitSourceOverride = Boolean(
            input.options["source-repo"] || input.options["source-host"],
          );
          const result = await deps.coordinator.executeMigration({
            strategy: input.options.strategy,
            sourceHostId: local.hostId,
            sourceRepoPath: local.repoPath,
            targetHostId: input.options["target-host"],
            targetRepoPath: input.options["target-repo"],
            sourceBranch: input.options.branch,
            shallowDepth: input.options.depth,
            projectId:
              input.options.project ?? (explicitSourceOverride ? null : local.projectId),
            approvalAlreadyGranted: Boolean(input.options.yes),
            caller: "cli",
            threadId: local.threadId,
            signal: ctx.signal,
          });
          notifyChanged();
          if (input.options.json) return jsonOut(result);
          if (result.status !== "completed" && result.status !== "noop") {
            throw new PluginCliError(result.message, {
              code: result.error?.category ?? result.status,
              hint:
                result.status === "requires_ui_dialog"
                  ? "Re-run with --yes to confirm this migration outside a thread, or confirm inside a BB thread."
                  : result.error?.primaryActionLabel ??
                    "Ensure --target-repo is within the target machine's allowedCloneRoots.",
            });
          }
          return {
            exitCode: 0,
            stdout: formatOffloadToon({
              action: "migrate_repo",
              status: result.status,
              message: result.message,
              sourceRegistered: result.sourceRegistered,
              syncResult: result,
            }),
          };
        },
      }),

      offload: cliCommand({
        summary: "Offload incremental changes to an isolated target worktree for verification",
        options: {
          "target-host": { type: "string", required: true, description: "Target host ID" },
          "target-repo": { type: "string", description: "Target repo path (auto-resolved from matched peer if omitted)" },
          "source-host": { type: "string", description: "Source host ID" },
          "source-repo": { type: "string", description: "Source repo path" },
          mode: {
            type: "enum",
            values: ["commits", "files", "both"],
            default: "both",
            description: "Delta layers to push",
          },
          branch: { type: "string", description: "Source branch" },
          path: {
            type: "string",
            repeatable: true,
            split: ",",
            description: "Repo-relative file path(s)",
          },
          prompt: { type: "string", description: "Optional prompt for spawned verification child thread" },
          "no-cleanup": { type: "boolean", description: "Keep isolated worktree after thread settles" },
          "dry-run": { type: "boolean", description: "Estimate only without creating worktree" },
          yes: { type: "boolean", description: "Explicitly confirm offload above the wire-guard threshold when running outside a thread" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input, ctx) {
          const local = await requireLocalCoords(
            deps,
            ctx,
            input.options["source-host"],
            input.options["source-repo"],
          );
          let targetRepoPath = input.options["target-repo"];
          if (!targetRepoPath) {
            const peerRes = await resolvePeerTarget({
              store: deps.store,
              topology: deps.topology,
              localHostId: local.hostId,
              localRepoPath: local.repoPath,
              threadId: local.threadId,
              peerHost: input.options["target-host"],
              sourceBranch: input.options.branch,
              signal: ctx.signal,
            });
            if (!peerRes.ok) {
              throw new PluginCliError(peerRes.message, {
                code: peerRes.code.toLowerCase(),
                hint: peerRes.hint,
              });
            }
            targetRepoPath = peerRes.target.peerInstance.repoPath;
          }

          const offload = await deps.offloadManager.runOffloadVerify({
            sourceHostId: local.hostId,
            sourceRepoPath: local.repoPath,
            targetHostId: input.options["target-host"],
            targetRepoPath,
            mode: input.options.mode,
            sourceBranch: input.options.branch,
            paths: input.options.path.length > 0 ? input.options.path : undefined,
            dryRun: input.options["dry-run"],
            approvalAlreadyGranted: Boolean(input.options.yes),
            caller: "cli",
            parentThreadId: local.threadId,
            projectId: local.projectId,
            verifyPrompt: input.options.prompt,
            autoCleanup: !input.options["no-cleanup"],
            signal: ctx.signal,
          });
          if (!input.options["dry-run"]) notifyChanged();
          if (input.options.json) return jsonOut(offload);
          if (
            offload.status !== "completed" &&
            offload.status !== "noop" &&
            offload.status !== "dry_run"
          ) {
            throw new PluginCliError(offload.message, {
              code: offload.syncResult.error?.category ?? offload.status,
              hint:
                offload.status === "requires_ui_dialog"
                  ? "Re-run with --yes to confirm this offload outside a thread, or confirm inside a BB thread."
                  : offload.syncResult.error?.primaryActionLabel ?? "Retry with --dry-run.",
            });
          }
          return {
            exitCode: 0,
            stdout: formatOffloadToon({
              action: "offload_verify",
              status: offload.status,
              message: offload.message,
              offload,
            }),
          };
        },
      }),

      jobs: cliCommand({
        summary: "List, resume, or cancel Gangway transfer jobs",
        options: {
          action: {
            type: "enum",
            values: ["list", "resume", "cancel"],
            default: "list",
            description: "Job operation",
          },
          job: { type: "string", description: "Job ID (required for resume/cancel)" },
          phase: {
            type: "enum",
            values: [
              "queued",
              "probing",
              "packing",
              "transferring",
              "applying",
              "paused",
              "completed",
              "failed",
              "cancelled",
            ],
            description: "Optional phase filter when listing",
          },
          limit: { type: "integer", min: 1, max: 200, default: 20, description: "Max jobs to list" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input, ctx) {
          if (input.options.action === "list") {
            const jobs = deps.store.listSyncJobs({
              phase: input.options.phase,
              limit: input.options.limit,
            });
            if (input.options.json) return jsonOut({ jobs });
            return { exitCode: 0, stdout: formatJobsToon(jobs, { detailed: true, limit: input.options.limit }) };
          }
          if (!input.options.job) {
            throw new PluginCliError(`--job <jobId> is required for --action ${input.options.action}.`, {
              code: "missing_job_id",
              hint: "Run `bb gangway jobs` to list job IDs.",
            });
          }
          if (input.options.action === "cancel") {
            const job = deps.coordinator.cancelJob(input.options.job);
            notifyChanged();
            if (!job) {
              throw new PluginCliError(`Job "${input.options.job}" not found.`, {
                code: "job_not_found",
                hint: "Run `bb gangway jobs` to list available job IDs.",
              });
            }
            if (input.options.json) return jsonOut({ job });
            return {
              exitCode: 0,
              stdout: formatJobToon({
                action: "cancel",
                status: job.phase,
                jobId: job.jobId,
                message: `Job ${job.jobId} is now ${job.phase}.`,
                job,
              }),
            };
          }
          const res = await deps.coordinator.resumeJob(input.options.job, { signal: ctx.signal });
          notifyChanged();
          if (input.options.json) return jsonOut(res);
          if (res.status !== "completed" && res.status !== "noop") {
            throw new PluginCliError(res.message, {
              code: res.error?.category ?? res.status,
              hint: res.error?.primaryActionLabel ?? "Check peer connectivity and retry.",
            });
          }
          return {
            exitCode: 0,
            stdout: formatJobToon({
              action: "resume",
              status: res.status,
              jobId: input.options.job,
              message: res.message,
              job: res.job,
            }),
          };
        },
      }),

      cleanup: cliCommand({
        summary: "Clean up a managed isolated worktree or refs/gangway/* reference",
        options: {
          worktree: { type: "string", description: "Managed worktree ID to remove" },
          ref: { type: "string", description: "refs/gangway/* reference name to delete" },
          host: { type: "string", description: "Host ID (optional when worktree ID is known or inside a thread)" },
          repo: { type: "string", description: "Repository path" },
          "worktree-path": { type: "string", description: "Explicit worktree path" },
          force: { type: "boolean", description: "Force remove worktree" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        constraints: [{ kind: "exactly-one", options: ["worktree", "ref"] }],
        async run(input, ctx) {
          if (input.options.worktree) {
            const record = deps.store.getWorktree(input.options.worktree);
            const fallback = !record
              ? await resolveThreadContext(deps.getSdk, {
                  threadId: ctx.threadId,
                  projectId: ctx.projectId,
                  explicitHostId: input.options.host,
                  explicitRepoPath: input.options.repo,
                  signal: ctx.signal,
                })
              : null;
            const hostId = input.options.host ?? record?.hostId ?? fallback?.hostId;
            if (!hostId) {
              throw new PluginCliError("Could not determine hostId for worktree cleanup.", {
                code: "missing_host",
                hint: "Pass --host <hostId>.",
              });
            }
            const res = await deps.coordinator.cleanupWorktree({
              hostId,
              worktreeId: input.options.worktree,
              repoPath: input.options.repo ?? record?.repoPath ?? fallback?.repoPath ?? undefined,
              worktreePath: input.options["worktree-path"] ?? record?.worktreePath ?? undefined,
              force: Boolean(input.options.force),
              signal: ctx.signal,
            });
            notifyChanged();
            if (input.options.json) return jsonOut(res);
            return {
              exitCode: 0,
              stdout: formatJobToon({
                action: "cleanup_worktree",
                status: res.removed ? "removed" : "unchanged",
                worktreeId: input.options.worktree,
                message: `removed=${res.removed} pruned=${res.pruned}`,
              }),
            };
          }

          const local = await requireLocalCoords(
            deps,
            ctx,
            input.options.host,
            input.options.repo,
          );
          const res = await deps.coordinator.cleanupRef({
            hostId: local.hostId,
            repoPath: local.repoPath,
            refName: input.options.ref!,
            signal: ctx.signal,
          });
          notifyChanged();
          if (input.options.json) return jsonOut(res);
          return {
            exitCode: 0,
            stdout: formatJobToon({
              action: "cleanup_ref",
              status: res.deleted ? "deleted" : "absent",
              refName: res.refName,
              message: `deleted=${res.deleted}`,
            }),
          };
        },
      }),

      traffic: cliCommand({
        summary: "Show Gangway rolling wire-traffic ledger",
        options: {
          days: { type: "integer", min: 1, max: 365, default: 30, description: "Window in days" },
          limit: { type: "integer", min: 1, max: 200, default: 20, description: "Recent entries limit" },
          json: { type: "boolean", description: "Emit JSON output" },
        },
        async run(input) {
          const summary = deps.store.getTrafficLedgerSummary(
            input.options.days,
            input.options.limit,
          );
          if (input.options.json) return jsonOut(summary);
          return {
            exitCode: 0,
            stdout: formatTrafficToon(summary, { detailed: true, limit: input.options.limit }),
          };
        },
      }),
    },
  });
}
