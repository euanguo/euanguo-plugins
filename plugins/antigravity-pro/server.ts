import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { BoundedMap } from "./runtime-primitives.ts";
import { registerAntigravityAuthReload } from "./auth-reload.ts";
import { ANTIGRAVITY_ACP_DIALECT_ID } from "./dialect.ts";
import { emptySwarmBoardSnapshot, hostContract, swarmRpcContract } from "./swarm-contract.ts";
import { telemetryHostContract, telemetryRpcContract } from "./telemetry-contract.ts";
import { createTelemetryService, type HostTelemetryBridge } from "./telemetry-db.ts";
import { registerAntigravityUsageSource } from "./usage.ts";

export { swarmRpcContract, telemetryRpcContract };

const PROVIDER_ID = "antigravity-pro";
const MAX_THREAD_IDENTITY_CACHE = 256;
const AUTH_STAMP_RPC_TIMEOUT_MS = 1_500;
const DEFAULT_AGENT_TURN_QUIET_SECONDS = 30;
const MIN_AGENT_TURN_QUIET_SECONDS = 5;
const MAX_AGENT_TURN_QUIET_SECONDS = 300;

function normalizeQuietSeconds(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_AGENT_TURN_QUIET_SECONDS;
  }
  return Math.min(MAX_AGENT_TURN_QUIET_SECONDS, Math.max(MIN_AGENT_TURN_QUIET_SECONDS, Math.round(value)));
}

const launchSpec = {
  displayName: "Antigravity Pro",
  command: "agy",
  args: ["acp", "--disable-telemetry"],
  env: {},
  permissionCli: {
    full: ["--dangerously-skip-permissions"],
    insertAfterArgs: 1,
  },
};

interface CachedThreadTarget {
  providerThreadId: string;
  hostId: string;
}

export default async function antigravity(bb: BbPluginApi) {
  const combinedHostContract = {
    ...hostContract,
    ...telemetryHostContract,
  } as const;
  const hostClient = bb.hosts?.experimental_client
    ? bb.hosts.experimental_client({ contract: combinedHostContract })
    : null;
  const usageSource = registerAntigravityUsageSource(bb, {
    readHostAuthStamp: hostClient
      ? async (hostId) => {
          try {
            const response = await hostClient.call(
              "readAuthStateStamp",
              {},
              { hostId, signal: AbortSignal.timeout(AUTH_STAMP_RPC_TIMEOUT_MS) },
            );
            return response.stamp;
          } catch {
            return null;
          }
        }
      : undefined,
  });
  registerAntigravityAuthReload(bb, {
    providerId: PROVIDER_ID,
    onReload: usageSource.clearCache,
  });

  if (bb.rpc?.register) {
    const threadIdentityCache = new BoundedMap<string, CachedThreadTarget>(MAX_THREAD_IDENTITY_CACHE);
    let threadEventsRevision = 0;

    function invalidateThreadTarget(threadId: string): void {
      threadEventsRevision += 1;
      threadIdentityCache.delete(threadId);
    }

    async function resolveThreadTarget(
      threadId: string,
      signal: AbortSignal,
    ): Promise<CachedThreadTarget | null> {
      const cached = threadIdentityCache.get(threadId);
      if (cached) {
        threadIdentityCache.touch(threadId);
        return cached;
      }

      const revision = threadEventsRevision;
      let detail: any;
      try {
        detail = await bb.sdk.threads.get({ threadId, include: "environment", signal });
      } catch {
        return null;
      }

      const thread = detail?.thread ?? detail;
      if (!thread || thread.providerId !== PROVIDER_ID) {
        return null;
      }

      let hostId: string | null =
        typeof detail?.environment?.hostId === "string" && detail.environment.hostId.length > 0
          ? detail.environment.hostId
          : null;

      if (!hostId && typeof thread.environmentId === "string" && thread.environmentId.length > 0) {
        try {
          const envDetail: any = await bb.sdk.environments.get({
            environmentId: thread.environmentId,
            signal,
          });
          const envObj = envDetail?.environment ?? envDetail;
          if (typeof envObj?.hostId === "string" && envObj.hostId.length > 0) {
            hostId = envObj.hostId;
          }
        } catch {
          return null;
        }
      }

      if (!hostId) return null;

      let providerThreadId: string | null = null;
      try {
        const identityEvents = await bb.sdk.threads.events.list({
          threadId,
          types: ["thread/identity"],
          order: "desc",
          limit: "1",
          signal,
        });
        const first = identityEvents[0] as { data?: { providerThreadId?: unknown } } | undefined;
        if (typeof first?.data?.providerThreadId === "string" && first.data.providerThreadId.length > 0) {
          providerThreadId = first.data.providerThreadId;
        }
      } catch {
        return null;
      }

      if (!providerThreadId) return null;
      const target = { providerThreadId, hostId };
      if (revision === threadEventsRevision) threadIdentityCache.set(threadId, target);
      return target;
    }

    if (hostClient) {
      bb.rpc.register(swarmRpcContract, {
        async getSwarmBoard({ threadId }, context) {
          const target = await resolveThreadTarget(threadId, context.experimental_signal);
          if (!target) return emptySwarmBoardSnapshot(null);
          try {
            return await hostClient.call(
              "readSwarmBoard",
              { providerThreadId: target.providerThreadId },
              { hostId: target.hostId, signal: context.experimental_signal },
            );
          } catch (error) {
            bb.log?.debug?.(
              `readSwarmBoard failed for ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
            );
            return emptySwarmBoardSnapshot(target.providerThreadId);
          }
        },
      });
    }

    let telemetry: ReturnType<typeof createTelemetryService> | null = null;
    if (bb.sdk?.threads) {
      const hostBridge: HostTelemetryBridge | null = hostClient
        ? {
            readThreadLocalTelemetry: ({ providerThreadId, hostId, signal }) =>
              hostClient.call(
                "readThreadLocalTelemetry",
                { providerThreadId },
                { hostId, signal },
              ),
            readThreadArtifactPreview: ({
              providerThreadId,
              hostId,
              relativePath,
              mode,
              signal,
            }) =>
              hostClient.call(
                "readThreadArtifactPreview",
                { providerThreadId, relativePath, mode },
                { hostId, signal },
              ),
          }
        : null;

      telemetry = createTelemetryService({
        bb,
        providerId: PROVIDER_ID,
        hostBridge,
      });

      bb.rpc.register(telemetryRpcContract, {
        getThreadTelemetry: ({ threadId }, context) =>
          telemetry!.getThreadTelemetry(threadId, context?.experimental_signal),
        listThreadsBadgeTelemetry: ({ keys }, context) =>
          telemetry!.listThreadsBadgeTelemetry(keys, context?.experimental_signal),
        getArtifactPreview: (input, context) =>
          telemetry!.getArtifactPreview(input, context?.experimental_signal),
      });
    }

    const pendingTelemetryInvalidate = new Map<string, ReturnType<typeof setTimeout>>();
    const scheduleTelemetryInvalidate = (threadId: string) => {
      if (!telemetry || pendingTelemetryInvalidate.has(threadId)) return;
      const timer = setTimeout(() => {
        pendingTelemetryInvalidate.delete(threadId);
        telemetry?.invalidateThread(threadId);
        bb.rpc?.experimental_invalidate([`telemetry:${threadId}`]);
      }, 280);
      pendingTelemetryInvalidate.set(threadId, timer);
    };

    bb.events?.on?.("experimental_thread.events", ({ thread }) => {
      if (thread.providerId === PROVIDER_ID) {
        invalidateThreadTarget(thread.id);
        bb.rpc?.experimental_invalidate([`swarm:${thread.id}`]);
        scheduleTelemetryInvalidate(thread.id);
      }
    });
    bb.events?.on?.("thread.active", ({ thread }) => {
      if (thread.providerId === PROVIDER_ID) {
        scheduleTelemetryInvalidate(thread.id);
      }
    });
    bb.events?.on?.("thread.idle", ({ thread }) => {
      if (thread.providerId === PROVIDER_ID) {
        scheduleTelemetryInvalidate(thread.id);
      }
    });
    bb.events?.on?.("thread.failed", ({ thread }) => {
      if (thread.providerId === PROVIDER_ID) {
        scheduleTelemetryInvalidate(thread.id);
      }
    });
    bb.events?.on?.("thread.deleted", ({ thread }) => {
      invalidateThreadTarget(thread.id);
      const pending = pendingTelemetryInvalidate.get(thread.id);
      if (pending) {
        clearTimeout(pending);
        pendingTelemetryInvalidate.delete(thread.id);
      }
      telemetry?.deleteThread(thread.id);
    });
    bb.onDispose?.(() => {
      threadEventsRevision += 1;
      threadIdentityCache.clear();
      for (const timer of pendingTelemetryInvalidate.values()) {
        clearTimeout(timer);
      }
      pendingTelemetryInvalidate.clear();
      telemetry?.clear();
    });
  }

  const settings = bb.settings.define({
    command: {
      type: "string",
      label: "Antigravity CLI command",
      description: "Executable name or path for Antigravity CLI.",
      default: "agy",
    },
    processPerSession: {
      type: "boolean",
      label: "Run one CLI process per session",
      description: "Pass --process-per-session to isolate each session in its own agy process.",
      default: true,
    },
    agentTurnQuietSeconds: {
      type: "number",
      label: "Async agent turn quiet timeout (seconds)",
      description:
        "Keep Antigravity threads active for up to this many seconds while background commands, timers, or subagents are running (5-300).",
      default: DEFAULT_AGENT_TURN_QUIET_SECONDS,
    },
    autoOpenSwarmBoard: {
      type: "boolean",
      label: "Auto-open the Swarm tab when a swarm starts",
      description:
        "Open the Swarm side-panel tab once when /swarm starts on a thread. Does not reopen if you close it or revisit older threads.",
      default: true,
    },
    commandDescriptionsEnabled: {
      type: "boolean",
      label: "Show plain-English command summaries",
      description:
        "Use Antigravity's short description as each command card's title and show the raw shell command underneath.",
      default: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Use BB child threads instead of CLI subagents",
      description:
        "Disable Antigravity's built-in subagent tools so agents delegate through visible BB child threads instead. Does not affect /swarm.",
      default: false,
    },
    acceptEditsApproval: {
      type: "select",
      label: "Accept edits approval policy",
      description:
        "Choose how Antigravity tool and command prompts are handled on new turns in Accept edits mode. Full access always approves all requests.",
      options: ["ask", "auto-in-sandbox", "auto-all"],
      experimental_optionLabels: {
        ask: "Ask for each request",
        "auto-in-sandbox": "Auto-approve in sandbox, ask on escape",
        "auto-all": "Auto-approve all requests",
      },
      default: "ask",
    },
    sandbox: {
      type: "boolean",
      label: "Force CLI terminal sandbox on new threads",
      description:
        "Pass --sandbox to agy on new threads instead of inheriting your CLI default. Requires a supported OS; Full access can still approve commands outside the sandbox.",
      default: false,
    },
    showPlanProgressCard: {
      type: "boolean",
      label: "Show plan progress card above composer",
      description:
        "Display a collapsible task-step progress card above the composer when Antigravity threads report update_steps or plan documents.",
      default: true,
    },
    showSidebarTelemetryBadges: {
      type: "boolean",
      label: "Show telemetry badges in sidebar rows",
      description:
        "Show compact plan progress, active background task, and retry status pills under Antigravity thread titles when sidebar metadata is enabled.",
      default: true,
    },
    enrichNativeBridgeDeltas: {
      type: "boolean",
      label: "Experimental: write parsed telemetry into BB native deltas",
      description:
        "Keep false for 100% read-only thread observation. Enable to also emit standard BB planSteps, tokenUsage, and retry warning deltas during live turns.",
      default: false,
    },
    enabled: {
      type: "boolean",
      label: "Enable Antigravity Pro provider",
      description: "Expose Antigravity Pro as a provider in BB.",
      default: true,
    },
  });

  const register = () =>
    bb.providers.register({
      id: PROVIDER_ID,
      displayName: "Antigravity Pro",
      icon: "./assets/provider.svg",
      family: "antigravity",
      strings: {
        signInHint: "Run `agy acp --login` on this machine, then retry.",
        expiredHint: "Run `agy acp --login` on this machine to refresh your sign-in.",
        installUrl: "https://antigravity.google/docs/getting-started?tab=cli",
        planModeCopy: "Antigravity will research and plan before editing files.",
      },
      experimental_bridgeOptions: {
        acpLaunchSpec: launchSpec,
        acpDialect: ANTIGRAVITY_ACP_DIALECT_ID,
      },
      deriveProviderOptions({ settings: current }) {
        const command =
          typeof current.command === "string" && current.command.trim() ? current.command.trim() : "agy";
        const approval =
          typeof current.acceptEditsApproval === "string"
            ? current.acceptEditsApproval
            : current.autoApprove === true
              ? "auto-in-sandbox"
              : "ask";
        const autoApprove = approval === "auto-in-sandbox" || approval === "auto-all";
        const promptOnSandboxEscape = approval !== "auto-all";
        return {
          autoApprove,
          promptOnSandboxEscape,
          providerSubagentsEnabled: current.subagentsDisabled !== true,
          commandDescriptionsEnabled: current.commandDescriptionsEnabled !== false,
          enrichNativeBridgeDeltas: current.enrichNativeBridgeDeltas === true,
          agentTurnQuietSeconds: normalizeQuietSeconds(current.agentTurnQuietSeconds),
          acpDialect: ANTIGRAVITY_ACP_DIALECT_ID,
          acpLaunchSpec: {
            ...launchSpec,
            command,
            args: [
              ...launchSpec.args,
              ...(current.processPerSession !== false ? ["--process-per-session"] : []),
              ...(current.sandbox === true ? ["--sandbox"] : []),
            ],
          },
        };
      },
      experimental_nativeSkillRoots: {
        user: [
          ".gemini/antigravity-cli/skills",
          ".gemini/skills",
          ".gemini/config/skills",
          ".agents/skills",
        ],
        project: [
          { path: ".agents/skills", ancestors: true },
          ".agent/skills",
        ],
      },
      experimental_resolvesNativeRoots: true,
      experimental_visibility: "always",
      maintenance: { health: true, usage: true, installation: true },
      capabilities: {
        supportsServiceTier: false,
        supportsNativeUserQuestion: true,
        fork: "tip",
        supportsManualCompaction: true,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["accept-edits", "auto", "full"],
        reasoningLevels: ["low", "medium", "high", "xhigh", "max"],
      },
      composerActions: ["plan"],
      completedTurnDisplay: "flat",
      models: { fallback: [], scope: "host" },
      env: {
        passthrough: [
          "BB_ANTIGRAVITY_GEMINI_DIR",
          "BB_ANTIGRAVITY_APP_DATA_DIR",
          "BB_AGY_ACP_PROXY",
          "AGY_CLI_AUTO_COMPACT_OVERRIDE",
        ],
      },
    });

  const initial = await settings.get();
  let registration = initial.enabled !== false ? register() : undefined;
  settings.onChange(({ enabled }) => {
    const shouldEnable = enabled !== false;
    if (Boolean(registration) === shouldEnable) return;
    registration?.dispose();
    registration = shouldEnable ? register() : undefined;
  });
}
