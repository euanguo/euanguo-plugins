import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { WorkflowHostRouter } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Authoritative per-session host resolution with legacy backfill. */

interface EnvironmentLike {
  readonly hostId?: string | null;
}

interface EnvironmentSdk {
  readonly environments?: {
    readonly get?: (args: { readonly environmentId: string }) => Promise<EnvironmentLike | null | undefined>;
  };
}

function isResolvedHostId(value: string | null | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0 && value !== "host_unresolved";
}

export async function resolveSessionHostIdFor(
  deps: {
    readonly bb: BbPluginApi;
    readonly store: Pick<WorkflowSqliteStore, "updateSessionHostId">;
    readonly hosts: WorkflowHostRouter;
  },
  session: SessionRecord,
): Promise<string> {
  if (isResolvedHostId(session.hostId)) return session.hostId;
  if (session.environmentId) {
    const sdk = (deps.bb as unknown as { readonly sdk?: EnvironmentSdk }).sdk;
    try {
      const env = await sdk?.environments?.get?.({ environmentId: session.environmentId });
      const envHostId = env?.hostId;
      if (isResolvedHostId(envHostId)) {
        deps.store.updateSessionHostId(session.sessionId, envHostId);
        return envHostId;
      }
    } catch { /* fall through to router fail-closed resolution */ }
  }
  const resolved = await deps.hosts.resolveDefaultHostId();
  deps.store.updateSessionHostId(session.sessionId, resolved);
  return resolved;
}
