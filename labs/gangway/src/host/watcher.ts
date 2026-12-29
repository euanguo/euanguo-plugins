import type {
  ExperimentalHostRpcContext,
  ExperimentalHostWatchSubscription,
} from "@get-bb/plugin-sdk/host";
import type { GangwayHostSignals } from "../shared/contract.ts";
import { DEFAULT_IGNORED_DIRS } from "../shared/policy-rules.ts";

const DEFAULT_WATCH_IGNORES = DEFAULT_IGNORED_DIRS.filter((d) => d !== ".git");

export function createRepoWatcherManager() {
  const subscriptions = new Map<string, ExperimentalHostWatchSubscription>();

  async function watchRepo(
    input: {
      readonly watchId: string;
      readonly repoPath: string;
      readonly ignoredPaths?: readonly string[];
    },
    context: ExperimentalHostRpcContext<GangwayHostSignals>,
  ): Promise<{ watchId: string; active: boolean }> {
    const existing = subscriptions.get(input.watchId);
    if (existing) {
      subscriptions.delete(input.watchId);
      await existing.dispose().catch(() => undefined);
    }

    const sub = await context.experimental_watch(
      {
        rootPath: input.repoPath,
        ignoredPaths: input.ignoredPaths ?? DEFAULT_WATCH_IGNORES,
        debounceMs: 75,
        maxWaitMs: 500,
      },
      async (event) => {
        if (event.kind === "changed") {
          await context
            .experimental_emitSignal("repoChanged", {
              watchId: input.watchId,
              repoPath: input.repoPath,
              kind: "changed",
              changedPaths: event.changes.slice(0, 256).map((c) => c.path),
              atMs: Date.now(),
            })
            .catch(() => undefined);
        } else if (event.kind === "rescan-required") {
          await context
            .experimental_emitSignal("repoChanged", {
              watchId: input.watchId,
              repoPath: input.repoPath,
              kind: "rescan-required",
              atMs: Date.now(),
            })
            .catch(() => undefined);
        } else {
          await context
            .experimental_emitSignal("repoChanged", {
              watchId: input.watchId,
              repoPath: input.repoPath,
              kind: "watch-error",
              message: event.message.slice(0, 512),
              atMs: Date.now(),
            })
            .catch(() => undefined);
        }
      },
    );

    subscriptions.set(input.watchId, sub);
    return { watchId: input.watchId, active: true };
  }

  async function unwatchRepo(input: {
    readonly watchId: string;
  }): Promise<{ watchId: string; disposed: boolean }> {
    const sub = subscriptions.get(input.watchId);
    if (!sub) {
      return { watchId: input.watchId, disposed: false };
    }
    subscriptions.delete(input.watchId);
    await sub.dispose().catch(() => undefined);
    return { watchId: input.watchId, disposed: true };
  }

  async function disposeAll(): Promise<void> {
    const pending = [...subscriptions.values()];
    subscriptions.clear();
    await Promise.all(pending.map((sub) => sub.dispose().catch(() => undefined)));
  }

  return { watchRepo, unwatchRepo, disposeAll };
}
