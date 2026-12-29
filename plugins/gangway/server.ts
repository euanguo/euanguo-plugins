import { randomUUID } from "node:crypto";
import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
import {
  DEFAULT_IGNORE_GLOBS,
  DEFAULT_MAX_FILE_MB,
  DEFAULT_WIRE_GUARD_MB,
  METERED_WIRE_GUARD_MB,
} from "./src/shared/policy-rules.ts";
import { gangwayUiContract } from "./src/shared/rpc-contract.ts";
import { formatCommitsAsPatch } from "./src/shared/runtime-utils.ts";
import type {
  GangwaySettingsSnapshot,
  MachineInfo,
  PeerRepoMatch,
  RepoInstance,
  ThrottleProfile,
  TrafficLedgerSummary,
} from "./src/shared/types.ts";
import { createGangwayCli } from "./src/server/aci/cli.ts";
import {
  type GangwaySdk,
  readDiffSummary,
  resolvePrimaryHostId,
  resolveThreadContext,
} from "./src/server/aci/context.ts";
import { createGangwayMentionProvider } from "./src/server/aci/mentions.ts";
import { OffloadManager } from "./src/server/aci/offload.ts";
import { registerGangwayTools } from "./src/server/aci/tools.ts";
import { ApprovalBridge } from "./src/server/policy/approval.ts";
import { PolicyGate } from "./src/server/policy/gate.ts";
import { GangwayStore, type SqliteDatabase } from "./src/server/storage.ts";
import {
  TopologyRegistry,
  type TopologySdkAdapter,
} from "./src/server/topology/registry.ts";
import {
  type ProjectsSourceAdapter,
  TransferCoordinator,
} from "./src/server/transfer/coordinator.ts";
import {
  BinaryRelayHub,
  RELAY_CHUNK_PATH,
  RELAY_PROBE_PATH,
} from "./src/server/transfer/binary-relay.ts";
import {
  selectTransport,
  type HostRpcClient,
} from "./src/server/transfer/transport.ts";

export { gangwayHostContract, gangwayHostSignals } from "./src/shared/contract.ts";
export { gangwayUiContract } from "./src/shared/rpc-contract.ts";

/** Safety cap for a single `experimental_whileWatched` lease so idle workers always exit < 5 min. */
const WATCH_MAX_LIFETIME_MS = 4 * 60_000;
const PRIMARY_HOST_CACHE_TTL_MS = 60_000;

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function safeGetSdk(bb: BbPluginApi): GangwaySdk | null {
  try {
    return bb.sdk;
  } catch {
    return null;
  }
}

function toMachineDto(m: MachineInfo) {
  return {
    ...m,
    allowedCloneRoots: [...m.allowedCloneRoots],
    capabilities: m.capabilities
      ? {
          ...m.capabilities,
          supportedEncodings: [...m.capabilities.supportedEncodings],
        }
      : null,
  };
}

function toInstanceDto(inst: RepoInstance) {
  return {
    ...inst,
    fingerprint: {
      ...inst.fingerprint,
      rootCommitShas: [...inst.fingerprint.rootCommitShas],
    },
  };
}

function toPeerGroupDto(group: PeerRepoMatch) {
  return {
    ...group,
    instances: group.instances.map(toInstanceDto),
  };
}

function toApprovalSummaryDto(
  summary: import("./src/server/policy/approval.ts").ApprovalPayload,
) {
  return {
    ...summary,
    samplePaths: [...summary.samplePaths],
    reasons: [...summary.reasons],
  };
}

function toTrafficDto(summary: TrafficLedgerSummary) {
  return {
    ...summary,
    byHostPair: summary.byHostPair.map((p) => ({ ...p })),
    recentEntries: [...summary.recentEntries],
  };
}

export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    throttleProfile: {
      type: "select",
      label: "Transfer throttle profile",
      description:
        "Adaptive speed control preset. `auto` runs full speed on LAN and backs off on relayed/WAN links.",
      options: ["auto", "lan-fast", "metered-cellular", "relay-safe"],
      experimental_optionLabels: {
        auto: "Auto (adaptive)",
        "lan-fast": "LAN Fast (unthrottled)",
        "metered-cellular": "Metered Cellular (5 MiB guard)",
        "relay-safe": "Relay Safe (low bufferbloat)",
      },
      default: "auto",
    },
    wireGuardMb: {
      type: "number",
      label: "Wire guard threshold (MiB)",
      description:
        "Soft confirmation threshold for estimated total wire bytes on normal links.",
      default: DEFAULT_WIRE_GUARD_MB,
    },
    meteredWireGuardMb: {
      type: "number",
      label: "Metered wire guard threshold (MiB)",
      description:
        "Soft confirmation threshold when using metered-cellular mode.",
      default: METERED_WIRE_GUARD_MB,
    },
    maxFileMb: {
      type: "number",
      label: "Max single file size (MiB)",
      description: "Safety ceiling for individual working-tree delta files.",
      default: DEFAULT_MAX_FILE_MB,
    },
    defaultIgnoreGlobs: {
      type: "string",
      label: "Extra ignore globs",
      description: "Newline-separated globs excluded from working-tree deltas.",
      experimental_multiline: true,
      default: DEFAULT_IGNORE_GLOBS.join("\n"),
    },
    allowedCloneRoots: {
      type: "string",
      label: "Allowed clone roots",
      description:
        "Newline-separated absolute directories permitted as migration/clone targets.",
      experimental_multiline: true,
      default: "",
    },
  });

  const initialSettingsRaw = await settings.get();
  const toSnapshot = (raw: typeof initialSettingsRaw): GangwaySettingsSnapshot => ({
    throttleProfile: raw.throttleProfile as ThrottleProfile,
    wireGuardMb: raw.wireGuardMb,
    meteredWireGuardMb: raw.meteredWireGuardMb,
    maxFileMb: raw.maxFileMb,
    defaultIgnoreGlobs: splitLines(raw.defaultIgnoreGlobs),
    allowedCloneRoots: splitLines(raw.allowedCloneRoots),
  });

  let cachedSnapshot = toSnapshot(initialSettingsRaw);
  const getSettings = async (): Promise<GangwaySettingsSnapshot> => {
    try {
      cachedSnapshot = toSnapshot(await settings.get());
    } catch {
      // Keep last known snapshot if settings read fails transiently.
    }
    return cachedSnapshot;
  };

  let cachedPrimaryHostId: string | null = null;
  let primaryHostFetchedAtMs = 0;
  const getPrimaryHostId = async (): Promise<string | null> => {
    const nowMs = Date.now();
    if (cachedPrimaryHostId && nowMs - primaryHostFetchedAtMs < PRIMARY_HOST_CACHE_TTL_MS) {
      return cachedPrimaryHostId;
    }
    const resolved = await resolvePrimaryHostId(() => safeGetSdk(bb));
    if (resolved) {
      cachedPrimaryHostId = resolved;
      primaryHostFetchedAtMs = nowMs;
    }
    return cachedPrimaryHostId;
  };

  const invalidateAll = () => {
    try {
      bb.rpc.experimental_invalidateAll();
    } catch {
      // Ignore if called during teardown.
    }
  };

  // Authoritative SQLite store via bb.storage.
  const rawDb = bb.storage.database();
  const store = new GangwayStore(rawDb as unknown as SqliteDatabase, {
    migrate: (db, statements) => {
      bb.storage.migrate(db as unknown as typeof rawDb, statements);
    },
  });

  const hostClient = bb.hosts.experimental_client({
    contract: gangwayHostContract,
    experimental_signals: gangwayHostSignals,
  });

  const rpcClient: HostRpcClient = {
    call: (method, input, options) =>
      hostClient.call(method as never, input as never, options as never) as Promise<never>,
  };

  // Register authenticated zero-Base64 binary relay routes (`auth: "none"` with
  // strict per-chunk 256-bit Bearer tickets verified via `timingSafeEqual`).
  const relayHub = new BinaryRelayHub();
  bb.http.route("GET", RELAY_PROBE_PATH, (c) => relayHub.handleProbe(c), { auth: "none" });
  bb.http.route("PUT", RELAY_CHUNK_PATH, (c) => relayHub.handleUploadChunk(c), { auth: "none" });
  bb.http.route("GET", RELAY_CHUNK_PATH, (c) => relayHub.handleDownloadChunk(c), { auth: "none" });

  let cachedRelayRoutes: {
    readonly routes: readonly { readonly providerId: string; readonly kind: string; readonly url: string }[];
    readonly effectiveUrl: string | null;
    readonly expiresAtMs: number;
  } | null = null;

  const ROUTE_KIND_RANK: Readonly<Record<string, number>> = {
    "local-network": 0,
    "private-overlay": 1,
    custom: 2,
    relay: 9,
  };

  const resolveHostBaseUrl = async (
    hostId: string,
    signal?: AbortSignal,
  ): Promise<readonly string[]> => {
    const primaryId = await getPrimaryHostId();
    if (primaryId && hostId === primaryId) {
      try {
        if (bb.server.loopbackBaseUrl) {
          return [bb.server.loopbackBaseUrl];
        }
      } catch {
        // Bind-gated before server is listening; fall through to public routes.
      }
    }

    const sdk = safeGetSdk(bb);
    const nowMs = Date.now();
    if (sdk && (!cachedRelayRoutes || cachedRelayRoutes.expiresAtMs <= nowMs)) {
      try {
        const cfg = await sdk.system.config({ signal });
        cachedRelayRoutes = {
          routes: (cfg.routes ?? []).map((r) => ({
            providerId: r.providerId,
            kind: r.kind,
            url: r.url,
          })),
          effectiveUrl: cfg.serverAccess?.effectiveUrl ?? null,
          expiresAtMs: nowMs + PRIMARY_HOST_CACHE_TTL_MS,
        };
      } catch {
        // Fall through to experimental_appUrl if config fetch fails transiently.
      }
    }

    let preferredProviderId: string | null = null;
    if (sdk) {
      try {
        const hosts = await sdk.hosts.list({ signal });
        const matchedHost = hosts.find((h) => h.id === hostId);
        if (matchedHost?.route && matchedHost.route.kind !== "relay") {
          preferredProviderId = matchedHost.route.providerId;
        }
      } catch {
        // Non-fatal; rank available server routes below.
      }
    }

    const candidates: string[] = [];
    const routes = cachedRelayRoutes?.routes ?? [];
    if (preferredProviderId) {
      const exact = routes.find(
        (r) => r.providerId === preferredProviderId && r.kind !== "relay" && r.url.trim().length > 0,
      );
      if (exact) candidates.push(exact.url.trim());
    }

    const directCandidates = routes
      .filter((r) => r.kind !== "relay" && r.url.trim().length > 0)
      .sort((a, b) => (ROUTE_KIND_RANK[a.kind] ?? 5) - (ROUTE_KIND_RANK[b.kind] ?? 5));
    for (const r of directCandidates) {
      candidates.push(r.url.trim());
    }

    if (cachedRelayRoutes?.effectiveUrl && cachedRelayRoutes.effectiveUrl.trim().length > 0) {
      candidates.push(cachedRelayRoutes.effectiveUrl.trim());
    }
    if (bb.server.experimental_appUrl && bb.server.experimental_appUrl.trim().length > 0) {
      candidates.push(bb.server.experimental_appUrl.trim());
    }
    return candidates;
  };

  const { transport } = selectTransport({
    rpcClient,
    relayHub,
    pluginId: bb.pluginId,
    resolveHostBaseUrl,
    preferBinaryRelay: true,
    binaryRelayReady: true,
  });
  const policyGate = new PolicyGate();
  const approvalBridge = new ApprovalBridge({
    store,
    ui: {
      requestInput: (req, options) =>
        bb.ui.requestInput(
          {
            ...req,
            payload: req.payload as unknown as JsonValue,
          },
          options,
        ),
    },
  });

  const topologySdk: TopologySdkAdapter = {
    async listHosts({ signal } = {}) {
      const sdk = safeGetSdk(bb);
      if (!sdk) return [];
      const hosts = await sdk.hosts.list({ signal });
      return hosts.map((h) => ({
        id: h.id,
        name: h.name,
        connected: h.status === "connected",
      }));
    },
    async listProjects({ includePersonal, signal }) {
      const sdk = safeGetSdk(bb);
      if (!sdk) return [];
      const projects = await sdk.projects.list({ includePersonal, signal });
      return projects.map((p) => ({
        id: p.id,
        name: p.name,
        gitRemoteUrl: p.gitRemoteUrl,
        sources: p.sources.map((s) => ({
          id: s.id,
          hostId: s.hostId,
          path: s.path,
          type: s.type,
        })),
      }));
    },
    async discoverRepos({ hostId, signal }) {
      const sdk = safeGetSdk(bb);
      if (!sdk) return { repos: [] };
      const res = await sdk.hosts.experimental_discoverRepos({ hostId, signal });
      return {
        repos: res.repos.map((r) => ({
          path: r.path,
          name: r.name,
          originUrl: r.originUrl,
          projectId: r.projectId,
        })),
      };
    },
  };

  const topology = new TopologyRegistry({
    store,
    hostClient: rpcClient,
    sdk: topologySdk,
    options: {
      defaultSearchRoots: (hostId) => {
        const machine = store.getMachine(hostId);
        if (machine && machine.allowedCloneRoots.length > 0) {
          return machine.allowedCloneRoots;
        }
        return cachedSnapshot.allowedCloneRoots;
      },
    },
  });

  const projectsAdapter: ProjectsSourceAdapter = {
    async listSources(projectId, signal) {
      const sdk = safeGetSdk(bb);
      if (!sdk) return [];
      const project = await sdk.projects.get({ projectId, signal });
      return project.sources.map((s) => ({
        hostId: s.hostId,
        path: s.path,
        type: s.type,
      }));
    },
    async addLocalPathSource({ projectId, hostId, path: repoPath }) {
      const sdk = safeGetSdk(bb);
      if (!sdk) return { added: false };
      const created = await sdk.projects.sources.add({
        projectId,
        type: "local_path",
        hostId,
        path: repoPath,
      });
      return { sourceId: created.id, added: true };
    },
  };

  const coordinator = new TransferCoordinator({
    store,
    transport,
    hostClient: rpcClient,
    policyGate,
    approvalBridge,
    projectsAdapter,
    settingsProvider: getSettings,
    isDoubleHop: (src, dst) => {
      if (src === dst) return false;
      if (cachedPrimaryHostId && (src === cachedPrimaryHostId || dst === cachedPrimaryHostId)) {
        return false;
      }
      return true;
    },
  });

  const offloadManager = new OffloadManager({
    store,
    coordinator,
    hostClient: rpcClient,
    getSdk: () => safeGetSdk(bb),
    kv: bb.storage.kv,
    onChanged: invalidateAll,
  });

  // Best-effort hydration of tracked offload verification threads across reloads.
  void offloadManager.hydrate();

  // Warm primary host id lazily once handlers run; do not block startup if unbound.
  const ensurePrimaryHostWarm = async () => {
    await getPrimaryHostId();
  };

  // Register all 15 UI RPC handlers (zero NOT_IMPLEMENTED_YET placeholders).
  bb.rpc.register(gangwayUiContract, {
    async topologyGet(input, ctx) {
      await ensurePrimaryHostWarm();
      const latest = await getSettings();
      const snapshot = await topology.getTopology({
        forceRefresh: input.forceRefresh,
        hostId: input.hostId,
        signal: ctx.experimental_signal,
      });
      return {
        machines: snapshot.machines.map(toMachineDto),
        repos: snapshot.repos.map(toPeerGroupDto),
        defaultAllowedCloneRoots: [...latest.allowedCloneRoots],
        scannedAtMs: snapshot.scannedAtMs,
        stale: snapshot.stale,
      };
    },

    async threadRepoSummary(input, ctx) {
      await ensurePrimaryHostWarm();
      const binding = store.getThreadPeerBinding(input.threadId);
      const threadCtx = await resolveThreadContext(() => safeGetSdk(bb), {
        threadId: input.threadId,
        signal: ctx.experimental_signal,
      });
      if (!threadCtx.hostId || !threadCtx.repoPath) {
        return {
          repoKey: binding?.repoKey ?? null,
          localInstance: null,
          peers: [],
          binding,
          stale: true,
        };
      }
      const summary = await topology.getThreadRepoSummary({
        threadId: input.threadId,
        localHostId: threadCtx.hostId,
        localRepoPath: threadCtx.repoPath,
        forceRefresh: input.forceRefresh,
        signal: ctx.experimental_signal,
      });
      return {
        repoKey: summary.repoKey,
        localInstance: summary.localInstance ? toInstanceDto(summary.localInstance) : null,
        peers: summary.peers.map(toInstanceDto),
        binding: summary.binding,
        stale: summary.stale,
      };
    },

    threadPeerBindingGet(input) {
      return { binding: store.getThreadPeerBinding(input.threadId) };
    },

    threadPeerBindingSet(input) {
      if (input.binding === null) {
        store.deleteThreadPeerBinding(input.threadId);
        invalidateAll();
        return { binding: null };
      }
      const saved = store.setThreadPeerBinding({
        threadId: input.threadId,
        repoKey: input.binding.repoKey,
        peerHostId: input.binding.peerHostId,
        peerRepoPath: input.binding.peerRepoPath,
        peerBranch: input.binding.peerBranch,
        sticky: input.binding.sticky,
      });
      invalidateAll();
      return { binding: saved };
    },

    async diffGet(input, ctx) {
      await ensurePrimaryHostWarm();
      const latest = await getSettings();
      const diff = await readDiffSummary({
        hostClient: rpcClient,
        ignoreGlobs: latest.defaultIgnoreGlobs,
        localHostId: input.localHostId,
        localRepoPath: input.localRepoPath,
        peerHostId: input.peerHostId,
        peerRepoPath: input.peerRepoPath,
        target: input.target,
        sourceBranch: input.sourceBranch,
        filePath: input.filePath,
        statOnly: input.statOnly,
        offset: input.offset,
        limit: input.limit,
        maxPatchBytes: 200_000,
        signal: ctx.experimental_signal,
      });
      const formattedCommits =
        diff.target === "commits" && !diff.patch && !input.statOnly
          ? formatCommitsAsPatch(diff.commits)
          : null;
      return {
        target: diff.target,
        aheadCount: diff.aheadCount,
        behindCount: diff.behindCount,
        files: [...diff.files],
        patch: formattedCommits ? formattedCommits.patch : diff.patch,
        isBinary: diff.isBinary,
        truncated: diff.truncated || Boolean(formattedCommits?.truncated),
      };
    },

    async transferStart(input, ctx) {
      await ensurePrimaryHostWarm();
      if (input.action === "migrate") {
        const res = await coordinator.executeMigration({
          strategy: input.migrationStrategy ?? "shallow",
          sourceHostId: input.sourceHostId,
          sourceRepoPath: input.sourceRepoPath,
          targetHostId: input.targetHostId,
          targetRepoPath: input.targetRepoPath,
          sourceBranch: input.sourceBranch,
          projectId: input.projectId,
          dryRun: input.dryRun,
          threadId: input.threadId,
          approvalRequestId: input.approvalRequestId,
          caller: "ui",
          signal: ctx.experimental_signal,
        });
        if (!input.dryRun && res.status !== "requires_ui_dialog") invalidateAll();
        return {
          job: res.job,
          estimatedWireBytes:
            res.estimate?.estimatedWireBytes ??
            res.decision?.estimatedWireBytes ??
            res.job?.wireBytesTransferred ??
            0,
          requiresApproval: res.status === "requires_ui_dialog",
          approval:
            res.status === "requires_ui_dialog" && res.approval
              ? {
                  requestId: res.approval.requestId,
                  summary: toApprovalSummaryDto(res.approval.payload),
                }
              : null,
          message: res.message.slice(0, 512),
        };
      }

      if (input.action === "offload") {
        const offload = await offloadManager.runOffloadVerify({
          sourceHostId: input.sourceHostId,
          sourceRepoPath: input.sourceRepoPath,
          targetHostId: input.targetHostId,
          targetRepoPath: input.targetRepoPath,
          mode: input.mode,
          sourceBranch: input.sourceBranch,
          targetBranch: input.targetBranch,
          paths: input.paths,
          dryRun: input.dryRun,
          parentThreadId: input.threadId,
          projectId: input.projectId,
          verifyPrompt: input.verifyPrompt,
          approvalRequestId: input.approvalRequestId,
          caller: "ui",
          signal: ctx.experimental_signal,
        });
        if (!input.dryRun && offload.status !== "requires_ui_dialog") invalidateAll();
        return {
          job: offload.syncResult.job,
          estimatedWireBytes:
            offload.syncResult.estimate?.estimatedWireBytes ??
            offload.syncResult.decision?.estimatedWireBytes ??
            offload.syncResult.job?.wireBytesTransferred ??
            0,
          requiresApproval: offload.status === "requires_ui_dialog",
          approval:
            offload.status === "requires_ui_dialog" && offload.syncResult.approval
              ? {
                  requestId: offload.syncResult.approval.requestId,
                  summary: toApprovalSummaryDto(offload.syncResult.approval.payload),
                }
              : null,
          message: offload.message.slice(0, 512),
        };
      }

      const res = await coordinator.executeSync({
        direction: input.action,
        mode: input.mode,
        destination: input.destination,
        sourceHostId: input.sourceHostId,
        sourceRepoPath: input.sourceRepoPath,
        targetHostId: input.targetHostId,
        targetRepoPath: input.targetRepoPath,
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        paths: input.paths,
        dryRun: input.dryRun,
        threadId: input.threadId,
        approvalRequestId: input.approvalRequestId,
        caller: "ui",
        signal: ctx.experimental_signal,
      });
      if (!input.dryRun && res.status !== "requires_ui_dialog") invalidateAll();
      return {
        job: res.job,
        estimatedWireBytes:
          res.estimate?.estimatedWireBytes ??
          res.decision?.estimatedWireBytes ??
          res.job?.wireBytesTransferred ??
          0,
        requiresApproval: res.status === "requires_ui_dialog",
        approval:
          res.status === "requires_ui_dialog" && res.approval
            ? {
                requestId: res.approval.requestId,
                summary: toApprovalSummaryDto(res.approval.payload),
              }
            : null,
        message: res.message.slice(0, 512),
      };
    },

    approvalResolve(input) {
      const resolved = approvalBridge.resolvePendingApproval({
        requestId: input.requestId,
        decision: input.decision,
      });
      if (!resolved.ok) {
        return {
          requestId: input.requestId,
          outcome: "cancelled" as const,
          fallbackIsolated: false,
          message: resolved.message.slice(0, 512),
        };
      }
      invalidateAll();
      return {
        requestId: resolved.requestId,
        outcome: resolved.outcome,
        fallbackIsolated: resolved.fallbackIsolated,
        message: resolved.message.slice(0, 512),
      };
    },

    manualRepoLinkSet(input) {
      if (input.action === "unlink") {
        const removed = store.removeManualRepoLink(input.linkId);
        topology.clearCache();
        invalidateAll();
        return {
          linked: false,
          linkId: input.linkId,
          repoKey: null,
          message: removed
            ? `Removed manual link ${input.linkId}.`
            : `Manual link ${input.linkId} was not found.`,
        };
      }
      const pairKey = [input.instanceAId, input.instanceBId].sort().join("|");
      const defaultKey = `repo:manual-${pairKey.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 48)}`;
      const saved = store.addManualRepoLink({
        instanceAId: input.instanceAId,
        instanceBId: input.instanceBId,
        repoKey: input.repoKey ?? defaultKey,
      });
      topology.clearCache();
      invalidateAll();
      return {
        linked: true,
        linkId: saved.linkId,
        repoKey: saved.repoKey,
        message: `Linked ${saved.instanceAId} with ${saved.instanceBId}.`,
      };
    },

    jobsList(input) {
      return {
        jobs: store.listSyncJobs({ phase: input.phase, limit: input.limit }),
      };
    },

    async jobControl(input, ctx) {
      if (input.action === "cancel") {
        const job = coordinator.cancelJob(input.jobId);
        invalidateAll();
        return {
          job,
          message: job ? `Job ${job.jobId} is now ${job.phase}.` : `Job ${input.jobId} not found.`,
        };
      }
      const res = await coordinator.resumeJob(input.jobId, { signal: ctx.experimental_signal });
      invalidateAll();
      return {
        job: res.job,
        message: res.message.slice(0, 512),
      };
    },

    worktreesList(input) {
      return {
        worktrees: store.listWorktrees({
          hostId: input.hostId,
          repoPath: input.repoPath,
        }),
      };
    },

    async worktreeCleanup(input, ctx) {
      const res = await coordinator.cleanupWorktree({
        hostId: input.hostId,
        worktreeId: input.worktreeId,
        repoPath: input.repoPath,
        worktreePath: input.worktreePath,
        force: input.force ?? true,
        signal: ctx.experimental_signal,
      });
      invalidateAll();
      return {
        removed: res.removed,
        message: res.removed
          ? `Removed worktree ${input.worktreeId} (pruned=${res.pruned}).`
          : `Worktree ${input.worktreeId} was already removed.`,
      };
    },

    trafficLedgerGet(input) {
      return toTrafficDto(
        store.getTrafficLedgerSummary(input.windowDays ?? 30, input.limit ?? 50),
      );
    },

    async machineConfigGet(input) {
      const latest = await getSettings();
      return {
        machines: store.listMachines(input.hostId).map(toMachineDto),
        defaultAllowedCloneRoots: [...latest.allowedCloneRoots],
      };
    },

    machineConfigSet(input) {
      const machine = store.updateMachineConfig({
        hostId: input.hostId,
        role: input.role,
        allowedCloneRoots: input.allowedCloneRoots,
        metered: input.metered,
      });
      topology.invalidateHost(input.hostId);
      invalidateAll();
      return { machine: toMachineDto(machine) };
    },
  });

  // Track active `whileWatched` repo watches so idle workers always exit < 5 min.
  const activeWatches = new Map<string, { readonly hostId: string; readonly release: () => Promise<void> }>();

  const registerActiveWatch = async (
    hostId: string,
    repoPath: string,
    signal: AbortSignal,
  ): Promise<void> => {
    const watchId = `w_${randomUUID().slice(0, 10)}`;
    const release = async () => {
      if (!activeWatches.has(watchId)) return;
      activeWatches.delete(watchId);
      try {
        await rpcClient.call("unwatchRepo", { watchId }, { hostId, timeoutMs: 10_000 });
      } catch {
        // Host may already be offline or idle-exited.
      }
    };

    try {
      const res = await rpcClient.call(
        "watchRepo",
        {
          watchId,
          repoPath,
          ignoredPaths: [...cachedSnapshot.defaultIgnoreGlobs],
        },
        { hostId, signal, timeoutMs: 15_000 },
      );
      if (!res.active || signal.aborted) {
        if (res.active) await release();
        return;
      }
      activeWatches.set(watchId, { hostId, release });
    } catch {
      return;
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, WATCH_MAX_LIFETIME_MS);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });

    await release();
  };

  if (typeof bb.rpc.experimental_whileWatched === "function") {
    bb.rpc.experimental_whileWatched("threadRepoSummary", async (read, signal) => {
      if (!("input" in read) || !read.input || typeof read.input !== "object") return;
      const threadId = (read.input as { threadId?: unknown }).threadId;
      if (typeof threadId !== "string" || !threadId) return;

      const threadCtx = await resolveThreadContext(() => safeGetSdk(bb), {
        threadId,
        signal,
      });
      if (signal.aborted || !threadCtx.hostId || !threadCtx.repoPath) return;

      const targets: Array<{ hostId: string; repoPath: string }> = [
        { hostId: threadCtx.hostId, repoPath: threadCtx.repoPath },
      ];
      const binding = store.getThreadPeerBinding(threadId);
      if (
        binding &&
        !(binding.peerHostId === threadCtx.hostId && binding.peerRepoPath === threadCtx.repoPath)
      ) {
        targets.push({ hostId: binding.peerHostId, repoPath: binding.peerRepoPath });
      }
      await Promise.all(targets.map((t) => registerActiveWatch(t.hostId, t.repoPath, signal)));
    });
  }

  // Register Mention Provider, 5 ACI tools (+ static configure), and `bb gangway` CLI.
  bb.ui.registerMentionProvider(
    createGangwayMentionProvider({
      store,
      topology,
      getSdk: () => safeGetSdk(bb),
    }),
  );

  registerGangwayTools(bb, {
    store,
    topology,
    coordinator,
    offloadManager,
    hostClient: rpcClient,
    getSdk: () => safeGetSdk(bb),
    getSettings,
    getStorageDir: () => bb.storage.experimental_directory(),
    onChanged: invalidateAll,
  });

  bb.cli.register(
    createGangwayCli({
      store,
      topology,
      coordinator,
      offloadManager,
      hostClient: rpcClient,
      getSdk: () => safeGetSdk(bb),
      getSettings,
      onChanged: invalidateAll,
    }),
  );

  // Wire host signals and worker lifecycle events.
  const disposeRepoChanged = hostClient.experimental_onSignal("repoChanged", (event) => {
    topology.handleRepoChanged(event.hostId, event.payload.repoPath);
    invalidateAll();
  });

  const disposeJobProgress = hostClient.experimental_onSignal("jobProgress", (event) => {
    const existing = store.getSyncJob(event.payload.jobId);
    if (!existing) return;
    if (
      existing.phase === "completed" ||
      existing.phase === "failed" ||
      existing.phase === "cancelled"
    ) {
      return;
    }
    store.updateSyncJob(event.payload.jobId, {
      phase: event.payload.phase,
      ...(event.payload.completedChunks !== undefined
        ? { completedChunks: event.payload.completedChunks }
        : {}),
      ...(event.payload.totalChunks !== undefined
        ? { totalChunks: event.payload.totalChunks }
        : {}),
      ...(event.payload.message ? { errorMessage: event.payload.message } : {}),
    });
    invalidateAll();
  });

  const disposeWorkerExit = hostClient.experimental_onWorkerExit(({ hostId }) => {
    topology.invalidateHost(hostId);
    const activeIds = store.listActiveOrPausedJobIds();
    let changed = false;
    for (const jobId of activeIds) {
      const job = store.getSyncJob(jobId);
      if (!job) continue;
      if (job.sourceHostId !== hostId && job.targetHostId !== hostId) continue;
      if (
        job.phase !== "probing" &&
        job.phase !== "packing" &&
        job.phase !== "transferring" &&
        job.phase !== "applying"
      ) {
        continue;
      }
      const hasResumeState = Boolean(
        store.getJobResumeState(jobId)?.bundleSha256 ||
          store.getJobResumeState(jobId)?.deltaSha256,
      );
      store.updateSyncJob(jobId, {
        phase: hasResumeState ? "paused" : "failed",
        errorCategory: "offline",
        errorMessage: `Host worker "${hostId}" exited while job was ${job.phase}.`,
      });
      changed = true;
    }
    if (changed) invalidateAll();
  });

  bb.events.on("experimental_thread.settled", (event) => {
    return offloadManager.handleThreadSettled(event).then(() => undefined);
  });

  bb.onDispose(async () => {
    disposeRepoChanged();
    disposeJobProgress();
    disposeWorkerExit();
    relayHub.dispose();
    const pendingReleases = [...activeWatches.values()].map((entry) => entry.release());
    await Promise.allSettled(pendingReleases);
    activeWatches.clear();
  });

  bb.log.info("Gangway server loaded");
}
