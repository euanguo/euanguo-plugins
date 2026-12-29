import { randomUUID } from "node:crypto";
import type { BbPluginApi, PluginThreadSettledEvent } from "@get-bb/plugin-sdk";
import type {
  ThrottleProfile,
  TransferMode,
  WorktreeInfo,
} from "../../shared/types.ts";
import type { PolicyCaller } from "../policy/gate.ts";
import type { GangwayStore } from "../storage.ts";
import type {
  TransferCoordinator,
  TransferExecutionResult,
} from "../transfer/coordinator.ts";
import type { HostRpcClient } from "../transfer/transport.ts";
import type { GangwaySdk } from "./context.ts";

const OFFLOAD_KV_KEY = "offload:active";

export interface TrackedOffloadRecord {
  readonly threadId: string;
  readonly worktreeId: string;
  readonly hostId: string;
  readonly repoPath: string;
  readonly worktreePath: string;
  readonly autoCleanup: boolean;
  readonly createdAtMs: number;
}

export interface OffloadVerifyRequest {
  readonly sourceHostId: string;
  readonly sourceRepoPath: string;
  readonly targetHostId: string;
  readonly targetRepoPath: string;
  readonly mode: TransferMode;
  readonly sourceBranch?: string | null;
  readonly targetBranch?: string | null;
  readonly paths?: readonly string[];
  readonly dryRun?: boolean;
  readonly caller: PolicyCaller;
  readonly parentThreadId?: string | null;
  readonly projectId?: string | null;
  readonly verifyPrompt?: string | null;
  readonly title?: string | null;
  readonly autoCleanup?: boolean;
  readonly profile?: ThrottleProfile;
  readonly approvalRequestId?: string | null;
  readonly approvalAlreadyGranted?: boolean;
  readonly signal?: AbortSignal;
}

export interface OffloadVerifyResult {
  readonly status: TransferExecutionResult["status"];
  readonly syncResult: TransferExecutionResult;
  readonly worktree: WorktreeInfo | null;
  readonly spawnedThreadId: string | null;
  readonly autoCleanup: boolean;
  readonly message: string;
}

function buildOffloadGuidancePrompt(
  verifyPrompt: string,
  worktreePath: string,
  sourceHostId: string,
): string {
  return [
    `[Gangway Offload Verification]`,
    `Isolated worktree path: ${JSON.stringify(worktreePath)} (delta from host ${JSON.stringify(sourceHostId)})`,
    `Stay inside this isolated worktree and respect this machine's configured permission mode.`,
    ``,
    verifyPrompt.trim(),
  ].join("\n");
}

/**
 * Coordinates M5 cross-machine offload verification:
 * 1. Sends minimal incremental delta (commits + files) to an isolated target worktree.
 * 2. Optionally spawns a linked verification child thread via `{ type: "host", hostId, workspace: { type: "unmanaged", path } }`.
 * 3. Cleans up (archive + stop + cwd-kill/worktree remove) when `experimental_thread.settled` fires.
 */
export class OffloadManager {
  private readonly store: GangwayStore;
  private readonly coordinator: TransferCoordinator;
  private readonly hostClient: HostRpcClient;
  private readonly getSdk: () => GangwaySdk | null;
  private readonly kv: BbPluginApi["storage"]["kv"] | null;
  private readonly onChanged: () => void;
  private readonly now: () => number;
  private readonly generateId: (prefix: string) => string;

  private readonly tracked = new Map<string, TrackedOffloadRecord>();
  private hydratePromise: Promise<void> | null = null;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(deps: {
    readonly store: GangwayStore;
    readonly coordinator: TransferCoordinator;
    readonly hostClient: HostRpcClient;
    readonly getSdk: () => GangwaySdk | null;
    readonly kv?: BbPluginApi["storage"]["kv"] | null;
    readonly onChanged?: () => void;
    readonly now?: () => number;
    readonly generateId?: (prefix: string) => string;
  }) {
    this.store = deps.store;
    this.coordinator = deps.coordinator;
    this.hostClient = deps.hostClient;
    this.getSdk = deps.getSdk;
    this.kv = deps.kv ?? null;
    this.onChanged = deps.onChanged ?? (() => {});
    this.now = deps.now ?? (() => Date.now());
    this.generateId = deps.generateId ?? ((prefix) => `${prefix}_${randomUUID().slice(0, 12)}`);
  }

  hydrate(): Promise<void> {
    if (!this.kv) return Promise.resolve();
    if (!this.hydratePromise) {
      this.hydratePromise = (async () => {
        try {
          const saved = await this.kv!.get(OFFLOAD_KV_KEY);
          if (Array.isArray(saved)) {
            for (const item of saved) {
              if (item && typeof item === "object") {
                const rec = item as Partial<TrackedOffloadRecord>;
                if (
                  typeof rec.threadId === "string" &&
                  typeof rec.worktreeId === "string" &&
                  typeof rec.hostId === "string" &&
                  typeof rec.repoPath === "string" &&
                  typeof rec.worktreePath === "string"
                ) {
                  this.tracked.set(rec.threadId, {
                    threadId: rec.threadId,
                    worktreeId: rec.worktreeId,
                    hostId: rec.hostId,
                    repoPath: rec.repoPath,
                    worktreePath: rec.worktreePath,
                    autoCleanup: rec.autoCleanup !== false,
                    createdAtMs: typeof rec.createdAtMs === "number" ? rec.createdAtMs : this.now(),
                  });
                }
              }
            }
          }
        } catch {
          // Reset single-flight promise so subsequent calls can retry hydration.
          this.hydratePromise = null;
        }
      })();
    }
    return this.hydratePromise;
  }

  getTracked(threadId: string): TrackedOffloadRecord | null {
    return this.tracked.get(threadId) ?? null;
  }

  listTracked(): TrackedOffloadRecord[] {
    return [...this.tracked.values()];
  }

  async runOffloadVerify(req: OffloadVerifyRequest): Promise<OffloadVerifyResult> {
    await this.hydrate();
    const autoCleanup = req.autoCleanup !== false;

    const syncResult = await this.coordinator.executeSync({
      direction: "push",
      mode: req.mode,
      destination: "isolated_worktree",
      sourceHostId: req.sourceHostId,
      sourceRepoPath: req.sourceRepoPath,
      targetHostId: req.targetHostId,
      targetRepoPath: req.targetRepoPath,
      sourceBranch: req.sourceBranch,
      targetBranch: req.targetBranch,
      paths: req.paths,
      dryRun: req.dryRun,
      caller: req.caller,
      threadId: req.parentThreadId,
      profile: req.profile,
      approvalRequestId: req.approvalRequestId,
      approvalAlreadyGranted: req.approvalAlreadyGranted,
      signal: req.signal,
    });

    if (syncResult.status !== "completed" && syncResult.status !== "noop") {
      return {
        status: syncResult.status,
        syncResult,
        worktree: null,
        spawnedThreadId: null,
        autoCleanup,
        message: syncResult.message,
      };
    }

    // Ensure an isolated worktree exists even on commits-only or noop file deltas.
    let worktree: WorktreeInfo | null = null;
    if (syncResult.job?.worktreePath) {
      worktree =
        this.store
          .listWorktrees({ hostId: req.targetHostId, repoPath: req.targetRepoPath })
          .find((w) => w.jobId === syncResult.job!.jobId || w.worktreePath === syncResult.job!.worktreePath) ??
        null;
    }

    if (!worktree) {
      const worktreeId = this.generateId("wt");
      const baseRef = syncResult.job?.targetRef ?? "HEAD";
      const created = await this.hostClient.call(
        "createIsolatedWorktree",
        {
          worktreeId,
          jobId: syncResult.job?.jobId ?? null,
          repoPath: req.targetRepoPath,
          baseRef,
        },
        { hostId: req.targetHostId, signal: req.signal, timeoutMs: 120_000 },
      );
      worktree = {
        worktreeId: created.worktreeId,
        jobId: created.jobId,
        hostId: req.targetHostId,
        repoPath: created.repoPath,
        worktreePath: created.worktreePath,
        refName: created.refName,
        headSha: created.headSha,
        createdAtMs: created.createdAtMs,
        managedByGangway: true,
      };
      this.store.upsertWorktree(worktree);
    }

    let spawnedThreadId: string | null = null;
    const sdk = this.getSdk();
    const verifyPrompt = req.verifyPrompt?.trim() || "";

    if (verifyPrompt && sdk && req.projectId) {
      const spawned = await sdk.threads.spawn({
        projectId: req.projectId,
        environment: {
          type: "host",
          hostId: req.targetHostId,
          workspace: {
            type: "unmanaged",
            path: worktree.worktreePath,
          },
        },
        prompt: buildOffloadGuidancePrompt(
          verifyPrompt,
          worktree.worktreePath,
          req.sourceHostId,
        ),
        title: req.title ?? `Offload verify (${req.targetHostId})`,
        ...(req.parentThreadId
          ? {
              parentThreadId: req.parentThreadId,
              parentNotifications: "auto" as const,
            }
          : {}),
      });
      spawnedThreadId = spawned.id;

      // Record immediately before the next await so fast thread.settled events find it.
      if (autoCleanup) {
        this.tracked.set(spawned.id, {
          threadId: spawned.id,
          worktreeId: worktree.worktreeId,
          hostId: req.targetHostId,
          repoPath: worktree.repoPath,
          worktreePath: worktree.worktreePath,
          autoCleanup: true,
          createdAtMs: this.now(),
        });
        await this.persistTracked();
      }
    }

    this.onChanged();
    const message = spawnedThreadId
      ? `Offload prepared at ${worktree.worktreePath}; spawned verification thread ${spawnedThreadId}.`
      : verifyPrompt && !req.projectId
        ? `Offload prepared at ${worktree.worktreePath}; thread spawn skipped (no projectId available).`
        : `Offload prepared in isolated worktree ${worktree.worktreePath}.`;

    return {
      status: "completed",
      syncResult,
      worktree,
      spawnedThreadId,
      autoCleanup,
      message,
    };
  }

  /**
   * Lifecycle hook wired to `bb.events.on("experimental_thread.settled", ...)`.
   * Archives + stops the finished verification child and removes its temp worktree.
   */
  async handleThreadSettled(event: PluginThreadSettledEvent): Promise<boolean> {
    if (event.outcome === "cancelled") {
      // `cancelled` on experimental_thread.settled means a queued message was removed, not the thread ending.
      return false;
    }
    await this.hydrate();
    const record = this.tracked.get(event.thread.id);
    if (!record || !record.autoCleanup) {
      return false;
    }

    // Remove before awaiting so duplicate settled signals cannot double-clean.
    this.tracked.delete(event.thread.id);
    await this.persistTracked();

    const sdk = this.getSdk();
    if (sdk) {
      if (event.outcome !== "archived" && event.outcome !== "deleted") {
        try {
          await sdk.threads.archive({ threadId: record.threadId });
        } catch {
          // Best-effort archive; proceed to stop and worktree removal.
        }
      }
      if (event.outcome !== "deleted") {
        try {
          await sdk.threads.stop({ threadId: record.threadId });
        } catch {
          // Best-effort stop; proceed to worktree removal.
        }
      }
    }

    try {
      await this.coordinator.cleanupWorktree({
        hostId: record.hostId,
        worktreeId: record.worktreeId,
        repoPath: record.repoPath,
        worktreePath: record.worktreePath,
        force: true,
      });
    } catch {
      // Leave record out of active thread map; manual cleanup remains available via gangway_job.
    }

    this.onChanged();
    return true;
  }

  private persistTracked(): Promise<void> {
    if (!this.kv) return Promise.resolve();
    const next = this.persistChain.then(async () => {
      const snapshot = [...this.tracked.values()];
      try {
        await this.kv!.set(OFFLOAD_KV_KEY, snapshot);
      } catch {
        // Best-effort persistence.
      }
    });
    this.persistChain = next;
    return next;
  }
}
