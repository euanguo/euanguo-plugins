import {
  experimental_machineIconName,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { shouldRollContext } from "../lib/domain/context-seed.ts";
import { resolveLocale } from "../lib/domain/i18n.ts";
import {
  formatHostRouteLabel,
  isHostOnline,
  resolveTargetHost,
} from "../lib/domain/machines.ts";
import {
  type ModelRef,
  type ResolvedModelSelection,
  type SessionOptionLike,
  type WorkerTaskKind,
  resolvePermissionMode,
  resolveWorkerModel,
} from "../lib/domain/permission-routing.ts";
import { detectSensitiveContent } from "../lib/domain/sensitive-filter.ts";
import {
  CONCIERGE_BRIEFING_CHANNEL,
  CONCIERGE_CHANNEL_CHANNEL,
  CONCIERGE_CHAT_CHANNEL,
  CONCIERGE_STATE_CHANNEL,
  CONCIERGE_TODAY_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  AgentSummaryDto,
  HostSummaryDto,
  PermissionMode,
  ProviderCatalogItemDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeStore } from "./store.ts";

export type DispatchTargetResult =
  | {
      readonly ok: true;
      readonly hostId: string | null;
      readonly projectId: string;
      readonly projectKind: "personal" | "standard";
      readonly selection: ResolvedModelSelection;
      readonly permissionMode: PermissionMode;
      readonly sessionOptions: Record<string, string> | null;
      readonly catalog: ProviderCatalogItemDto[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly catalog: ProviderCatalogItemDto[];
    };

export function createConciergeService(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
}) {
  const { bb, store } = args;

  const HOSTS_CACHE_TTL_MS = 4_000;
  let cachedHosts: HostSummaryDto[] = [];
  let cachedHostsAt = 0;

  function publishAll(): void {
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_TODAY_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_CHAT_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_BRIEFING_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_CHANNEL_CHANNEL, { at: Date.now() });
  }

  function publishWorkspace(): void {
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
  }

  function publishToday(): void {
    bb.realtime.publish(CONCIERGE_TODAY_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
  }

  function publishBriefings(): void {
    bb.realtime.publish(CONCIERGE_BRIEFING_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
  }

  function publishChat(): void {
    bb.realtime.publish(CONCIERGE_CHAT_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
  }

  function publishChannel(): void {
    bb.realtime.publish(CONCIERGE_CHANNEL_CHANNEL, { at: Date.now() });
    bb.realtime.publish(CONCIERGE_STATE_CHANNEL, { at: Date.now() });
  }

  async function listEnrolledHosts(forceRefresh = false): Promise<HostSummaryDto[]> {
    if (
      !forceRefresh &&
      cachedHosts.length > 0 &&
      Date.now() - cachedHostsAt < HOSTS_CACHE_TTL_MS
    ) {
      return cachedHosts;
    }
    try {
      const raw = await bb.sdk.hosts.list();
      const mapped = (raw ?? []).map((h) => {
        const record = h as unknown as Record<string, unknown>;
        const lifecycle = (record.lifecycle as { phase?: string } | undefined) ?? {};
        const phase = String(lifecycle.phase ?? "active");
        const status =
          typeof record.status === "string"
            ? record.status
            : phase === "active"
              ? "connected"
              : "disconnected";
        const route = record.route as
          | { kind?: string | null; displayName?: string | null }
          | null
          | undefined;
        const kindRaw = record.kind;
        const kind =
          kindRaw === "cloud" ||
          kindRaw === "desktop" ||
          kindRaw === "laptop" ||
          kindRaw === "server"
            ? kindRaw
            : null;
        const osRaw = record.os as
          | {
              family?: unknown;
              id?: unknown;
              idLike?: unknown;
            }
          | null
          | undefined;
        const osFamily: "linux" | "macos" | "other" | "windows" | null =
          osRaw?.family === "linux" ||
          osRaw?.family === "macos" ||
          osRaw?.family === "other" ||
          osRaw?.family === "windows"
            ? osRaw.family
            : null;
        const os =
          osFamily !== null
            ? {
                family: osFamily,
                id: typeof osRaw?.id === "string" ? osRaw.id : null,
                idLike: Array.isArray(osRaw?.idLike)
                  ? osRaw.idLike.filter(
                      (item): item is string => typeof item === "string",
                    )
                  : [],
              }
            : null;
        return {
          id: String(record.id ?? h.id),
          name: String(record.name ?? record.id ?? h.id),
          status,
          phase,
          routeLabel: formatHostRouteLabel(route),
          isLocal: !route,
          icon: experimental_machineIconName({ kind, os }),
        } satisfies HostSummaryDto;
      });
      cachedHosts = mapped;
      cachedHostsAt = Date.now();
      return mapped;
    } catch {
      return cachedHosts;
    }
  }

  function getCachedHosts(): HostSummaryDto[] {
    if (
      cachedHosts.length === 0 ||
      Date.now() - cachedHostsAt >= HOSTS_CACHE_TTL_MS
    ) {
      void listEnrolledHosts(false).catch(() => {});
    }
    return cachedHosts;
  }

  function hydrateAgentsWithHosts(
    agents: readonly AgentSummaryDto[],
    hosts: readonly HostSummaryDto[],
  ): AgentSummaryDto[] {
    const map = new Map(hosts.map((h) => [h.id, h]));
    return agents.map((agent) => {
      if (!agent.hostId) {
        return { ...agent, hostName: null, hostOnline: null };
      }
      const host = map.get(agent.hostId);
      return {
        ...agent,
        hostName: host?.name ?? agent.hostId,
        hostOnline: host ? isHostOnline(host) : false,
      };
    });
  }

  async function resolveHostAndPersonalProject(options?: {
    readonly explicitHostId?: string | null;
    readonly agentHostId?: string | null;
    readonly allowOfflineFallback?: boolean;
  }): Promise<{
    ok: boolean;
    hostId: string | null;
    hostName: string | null;
    projectId: string | null;
    projectKind: "personal" | "standard";
    reason?: string;
  }> {
    const hosts = await listEnrolledHosts();
    const settings = store.getGlobalSettings();
    const hostResult = resolveTargetHost({
      explicitHostId: options?.explicitHostId,
      agentHostId: options?.agentHostId,
      defaultHostId: settings.defaultHostId,
      hosts,
      allowOfflineFallback: options?.allowOfflineFallback,
    });

    let projectId: string | null = null;
    let projectKind: "personal" | "standard" = "standard";
    try {
      const projects = await bb.sdk.projects.list({ includePersonal: true });
      const personal =
        projects.find((p) => p.kind === "personal") ?? projects[0];
      projectId = personal?.id ?? null;
      projectKind = personal?.kind === "personal" ? "personal" : "standard";
    } catch {
      projectId = null;
    }

    if (!hostResult.ok) {
      return {
        ok: false,
        hostId: null,
        hostName: hostResult.pinnedHostName,
        projectId,
        projectKind,
        reason: hostResult.reason,
      };
    }

    return {
      ok: true,
      hostId: hostResult.hostId,
      hostName: hostResult.hostName,
      projectId,
      projectKind,
    };
  }

  async function listProvidersCatalog(
    preferredHostId?: string | null,
  ): Promise<ProviderCatalogItemDto[]> {
    const rawProviders = await bb.sdk.providers.list();
    const hostInfo = await resolveHostAndPersonalProject({
      explicitHostId: preferredHostId ?? null,
      allowOfflineFallback: true,
    });
    const hostId = hostInfo.hostId;

    const items = await Promise.all(
      rawProviders.map(async (p): Promise<ProviderCatalogItemDto> => {
        const modes = (p.capabilities?.permissionModes ?? []).filter(
          (m): m is PermissionMode =>
            m === "accept-edits" || m === "auto" || m === "full",
        );
        const reasoningLevels = (p.reasoningLevels ?? []).map((r) => ({
          id: r.id,
          label: r.label,
        }));

        let models: ProviderCatalogItemDto["models"] = [];
        let modelLoadError: string | null = null;
        try {
          const res = await bb.sdk.providers.models(
            hostId
              ? { hostId, providerId: p.id, preferCached: true }
              : { providerId: p.id, preferCached: true },
          );
          models = (res.models ?? []).map((m) => ({
            id: m.id,
            model: m.model,
            displayName: m.displayName,
            description: m.description,
            isDefault: m.isDefault,
            defaultReasoningEffort: m.defaultReasoningEffort,
          }));
          if (res.modelLoadError) {
            modelLoadError = res.modelLoadError.detail
              ? `${res.modelLoadError.code}: ${res.modelLoadError.detail}`
              : res.modelLoadError.code;
          }
        } catch (err) {
          modelLoadError =
            err instanceof Error ? err.message : "Failed to load models";
        }

        return {
          id: p.id,
          displayName: p.displayName,
          available: p.available,
          permissionModes: modes,
          reasoningLevels,
          models,
          modelLoadError,
        };
      }),
    );

    return items;
  }

  async function findRawSessionOptions(
    providerId: string,
    model: string | null,
    hostId: string | null,
  ): Promise<readonly SessionOptionLike[] | null> {
    try {
      const res = await bb.sdk.providers.models(
        hostId
          ? { hostId, providerId, preferCached: true }
          : { providerId, preferCached: true },
      );
      const found =
        (model ? res.models.find((m) => m.model === model) : null) ??
        res.models.find((m) => m.isDefault) ??
        res.models[0];
      return (
        (found?.sessionOptions as readonly SessionOptionLike[] | undefined) ??
        null
      );
    } catch {
      return null;
    }
  }

  async function resolveDispatchTarget(options: {
    taskKind: WorkerTaskKind;
    explicit?: ModelRef | null;
    agentDefault?: ModelRef | null;
    globalDefault?: ModelRef | null;
    explicitHostId?: string | null;
    agentHostId?: string | null;
    allowOfflineFallback?: boolean;
    wantedPermission?: PermissionMode;
    catalogOverride?: ProviderCatalogItemDto[];
  }): Promise<DispatchTargetResult> {
    const hostResolution = await resolveHostAndPersonalProject({
      explicitHostId: options.explicitHostId,
      agentHostId: options.agentHostId,
      allowOfflineFallback: options.allowOfflineFallback,
    });
    if (!hostResolution.ok) {
      return {
        ok: false,
        reason:
          hostResolution.reason ??
          "Pinned machine is currently offline and cannot accept new turns.",
        catalog: options.catalogOverride ?? [],
      };
    }

    const catalog =
      options.catalogOverride ?? (await listProvidersCatalog(hostResolution.hostId));
    const selection = resolveWorkerModel({
      taskKind: options.taskKind,
      explicit: options.explicit ?? null,
      agentDefault: options.agentDefault ?? null,
      globalDefault: options.globalDefault ?? null,
      catalog,
      costGuardedProviders: store.getGlobalSettings().costGuardedProviders,
    });
    const { hostId, projectId, projectKind } = hostResolution;

    if (!projectId) {
      return {
        ok: false,
        reason: "No BB project available to spawn hidden thread.",
        catalog,
      };
    }
    if (!selection) {
      return {
        ok: false,
        reason: "No active BB provider available.",
        catalog,
      };
    }

    const providerInfo = catalog.find((p) => p.id === selection.providerId);
    const sessionOptions = await findRawSessionOptions(
      selection.providerId,
      selection.model,
      hostId,
    );
    const perm = resolvePermissionMode({
      providerId: selection.providerId,
      wanted: options.wantedPermission ?? "auto",
      supportedModes: providerInfo?.permissionModes ?? null,
      sessionOptions,
      allowFull: true,
    });

    if (!perm.ok) {
      return { ok: false, reason: perm.error, catalog };
    }

    return {
      ok: true,
      hostId,
      projectId,
      projectKind,
      selection,
      permissionMode: perm.permissionMode,
      sessionOptions: perm.sessionOptions,
      catalog,
    };
  }

  async function spawnHiddenThread(options: {
    projectId: string;
    projectKind?: "personal" | "standard";
    hostId: string | null;
    cwd?: string | null;
    providerId: string;
    model?: string | null;
    reasoning?: string | null;
    permissionMode: PermissionMode;
    sessionOptions?: Record<string, string> | null;
    title: string;
    prompt: string;
    pluginMetadata: Record<string, string>;
  }) {
    const trimmedCwd = options.cwd?.trim();
    const environment = options.hostId
      ? trimmedCwd
        ? {
            type: "host" as const,
            hostId: options.hostId,
            workspace: { type: "unmanaged" as const, path: trimmedCwd },
          }
        : options.projectKind !== "standard"
          ? {
              type: "host" as const,
              hostId: options.hostId,
              workspace: { type: "personal" as const },
            }
          : { type: "project-default" as const }
      : { type: "project-default" as const };

    return bb.sdk.threads.spawn({
      projectId: options.projectId,
      environment,
      providerId: options.providerId,
      ...(options.model ? { model: options.model } : {}),
      ...(options.reasoning ? { reasoningLevel: options.reasoning } : {}),
      permissionMode: options.permissionMode,
      ...(options.sessionOptions
        ? { sessionOptions: options.sessionOptions }
        : {}),
      visibility: "hidden",
      title: options.title,
      prompt: options.prompt,
      pluginMetadata: options.pluginMetadata,
    });
  }

  async function rollAgentRootContext(
    agentId: string,
    reason?: "manual" | "auto_context_limit" | "machine_switch",
    machineLabel?: string | null,
  ): Promise<{ ok: true; previousThreadId: string | null }> {
    const agent = store.getAgentSummary(agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${agentId}`);
    }
    const previousThreadId = agent.rootThreadId;
    store.updateAgent(agent.id, {
      rootThreadId: null,
      activity: agent.paused ? "paused" : "idle",
    });

    if (previousThreadId) {
      await bb.sdk.threads.archive({ threadId: previousThreadId }).catch(() => {});
    }

    const locale = resolveLocale(store.getGlobalSettings().locale);
    const noticeBody =
      locale === "zh"
        ? reason === "machine_switch"
          ? `已切换运行机器至「${machineLabel ?? "自动在线机器"}」：已保留人设与近期摘要，下条消息将在新机器开启全新隐藏线程。`
          : reason === "auto_context_limit"
            ? "前台上下文达到阈值，已自动滚动至全新轻量根线程。"
            : "前台上下文已滚动切换至全新轻量根线程。"
        : reason === "machine_switch"
          ? `Switched execution machine to "${machineLabel ?? "Auto online machine"}": Soul, memories & recent summary preserved; next message starts a fresh hidden thread there.`
          : reason === "auto_context_limit"
            ? "Front-desk context reached reset threshold; rolled cleanly to a fresh lightweight thread seed."
            : "Front-desk context rolled cleanly to a fresh lightweight thread seed.";

    store.appendChatEntry({
      agentId: agent.id,
      kind: "system_notice",
      senderLabel: "Concierge",
      body: noticeBody,
      linkedThreadId: previousThreadId,
      incrementUnread: false,
    });
    publishChat();
    return { ok: true as const, previousThreadId };
  }

  async function maybeAutoRollRootContext(
    agentId: string,
    threadId: string,
  ): Promise<boolean> {
    const settings = store.getGlobalSettings();
    try {
      const head = await bb.sdk.threads.experimental_headState({ threadId });
      const usedTokens = head?.contextWindowUsage?.usedTokens ?? 0;
      if (
        shouldRollContext({
          estimatedTokens: usedTokens,
          resetAtTokens: settings.resetAtTokens,
        })
      ) {
        await rollAgentRootContext(agentId, "auto_context_limit");
        return true;
      }
    } catch {
      // Ignore if provider does not emit contextWindowUsage on this turn
    }
    return false;
  }

  async function sendChatMessage(input: {
    agentId: string;
    text: string;
    providerId?: string | null;
    model?: string | null;
    reasoning?: string | null;
  }) {
    const agent = store.getAgentSummary(input.agentId);
    if (!agent) {
      throw new Error(`Agent not found: ${input.agentId}`);
    }
    const settings = store.getGlobalSettings();
    const userLabel = settings.ownerName.trim() || "You";

    const entry = store.appendChatEntry({
      agentId: agent.id,
      kind: "user",
      senderLabel: userLabel,
      body: input.text.trim(),
      incrementUnread: false,
    });
    store.updateAgent(agent.id, { activity: "working" });
    publishChat();

    let dispatchNote: string | null = null;
    let activeThreadId = agent.rootThreadId;

    try {
      const target = await resolveDispatchTarget({
        taskKind: "general",
        explicit: input.providerId
          ? {
              providerId: input.providerId,
              model: input.model ?? null,
              reasoning: input.reasoning ?? null,
            }
          : null,
        agentDefault: agent.frontDeskProvider
          ? {
              providerId: agent.frontDeskProvider,
              model: agent.frontDeskModel,
              reasoning: agent.frontDeskReasoning,
            }
          : null,
        globalDefault: settings.defaultFrontDeskProvider
          ? {
              providerId: settings.defaultFrontDeskProvider,
              model: settings.defaultFrontDeskModel,
              reasoning: settings.defaultFrontDeskReasoning,
            }
          : null,
        agentHostId: agent.hostId,
        wantedPermission: "auto",
      });

      if (!target.ok) {
        dispatchNote = `Saved locally: ${target.reason}`;
        store.updateAgent(agent.id, { activity: "idle" });
        publishChat();
        return { entry, rootThreadId: activeThreadId, dispatchNote };
      }

      if (activeThreadId) {
        try {
          await bb.sdk.threads.get({ threadId: activeThreadId });
        } catch {
          activeThreadId = null;
          store.updateAgent(agent.id, { rootThreadId: null });
        }
      }

      if (!activeThreadId) {
        // Ensure latest front-desk seed is cached BEFORE spawn calls configure()
        store.refreshContextCacheForAgent(agent.id);
        const spawned = await spawnHiddenThread({
          projectId: target.projectId,
          projectKind: target.projectKind,
          hostId: target.hostId,
          providerId: target.selection.providerId,
          model: target.selection.model,
          reasoning: target.selection.reasoning ?? null,
          permissionMode: target.permissionMode,
          sessionOptions: target.sessionOptions,
          title: `Concierge · ${agent.name}`,
          prompt: input.text.trim(),
          pluginMetadata: {
            conciergeAgentId: agent.id,
            conciergeRole: "front_desk",
          },
        });
        activeThreadId = spawned.id;
        // Record rootThreadId synchronously before any subsequent await
        store.updateAgent(agent.id, { rootThreadId: spawned.id });
        publishChat();
      } else {
        await bb.sdk.threads.send({
          threadId: activeThreadId,
          mode: "queue-if-active",
          ...(input.model && target.selection.model
            ? { model: target.selection.model }
            : {}),
          ...(input.reasoning && target.selection.reasoning
            ? { reasoningLevel: target.selection.reasoning }
            : {}),
          permissionMode: target.permissionMode,
          input: [{ type: "text", text: input.text.trim(), mentions: [] }],
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      dispatchNote = msg;
      store.appendChatEntry({
        agentId: agent.id,
        kind: "system_notice",
        senderLabel: "Concierge",
        body: `Dispatch failed: ${msg}`,
        linkedThreadId: activeThreadId,
        incrementUnread: true,
      });
      store.updateAgent(agent.id, { activity: "error" });
      publishChat();
    }

    return {
      entry,
      rootThreadId: activeThreadId,
      dispatchNote,
    };
  }

  function handleThreadIdle(
    threadId: string,
    lastAssistantText: string | null,
  ): void {
    const agent = store.findAgentByRootThreadId(threadId);
    if (!agent) return;
    const text = lastAssistantText?.trim();
    if (text) {
      store.appendChatEntry({
        agentId: agent.id,
        kind: "assistant",
        senderLabel: agent.name,
        body: text,
        linkedThreadId: threadId,
        incrementUnread: true,
      });
    }
    store.updateAgent(agent.id, {
      activity: agent.paused ? "paused" : "idle",
    });
    publishChat();
    void maybeAutoRollRootContext(agent.id, threadId).catch(() => {});
  }

  function handleThreadFailed(
    threadId: string,
    errorText: string | null,
  ): void {
    const agent = store.findAgentByRootThreadId(threadId);
    if (!agent) return;
    store.appendChatEntry({
      agentId: agent.id,
      kind: "system_notice",
      senderLabel: agent.name,
      body: errorText?.trim() || "Thread run failed.",
      linkedThreadId: threadId,
      incrementUnread: true,
    });
    store.updateAgent(agent.id, { activity: "error" });
    publishChat();
  }

  async function switchAgentHost(input: {
    agentId: string;
    hostId: string | null;
    carrySummary?: boolean;
  }): Promise<{
    agent: AgentSummaryDto;
    rolledThreadId: string | null;
    carrySummarySaved: boolean;
  }> {
    const existing = store.getAgentSummary(input.agentId);
    if (!existing) {
      throw new Error(`Agent not found: ${input.agentId}`);
    }
    const hosts = await listEnrolledHosts(true);
    const chosenHost = input.hostId
      ? hosts.find((h) => h.id === input.hostId) ?? null
      : null;
    if (input.hostId && !chosenHost) {
      throw new Error(`Machine not found: ${input.hostId}`);
    }

    let carrySummarySaved = false;
    const hostChanged = (existing.hostId ?? null) !== (input.hostId ?? null);
    let updated = store.updateAgent(existing.id, { hostId: input.hostId });

    let rolledThreadId: string | null = null;
    if (hostChanged && existing.rootThreadId) {
      if (input.carrySummary !== false) {
        const recent = store
          .getRecentChatEntriesForCarryOver(existing.id, 6)
          .filter((entry) => detectSensitiveContent(entry.body).length === 0)
          .map(
            (entry) =>
              `[${entry.kind === "user" ? "User" : existing.name}]: ${entry.body.replace(/\s+/g, " ").trim().slice(0, 120)}`,
          )
          .join(" | ")
          .slice(0, 420);
        if (recent) {
          try {
            const locale = resolveLocale(store.getGlobalSettings().locale);
            store.upsertMemoryBlock({
              agentId: existing.id,
              key: "machine_handoff_context",
              title:
                locale === "zh"
                  ? "跨机器会话衔接摘要"
                  : "Cross-Machine Continuity Summary",
              body: recent,
              pinned: true,
              active: true,
              source: "assistant",
            });
            carrySummarySaved = true;
          } catch {
            // Skip if memory block cap reached
          }
        }
      }
      await rollAgentRootContext(
        existing.id,
        "machine_switch",
        chosenHost?.name ?? null,
      );
      store.refreshContextCacheForAgent(existing.id);

      const locale = resolveLocale(store.getGlobalSettings().locale);
      const settings = store.getGlobalSettings();
      const target = await resolveDispatchTarget({
        taskKind: "general",
        agentDefault: updated.frontDeskProvider
          ? {
              providerId: updated.frontDeskProvider,
              model: updated.frontDeskModel,
              reasoning: updated.frontDeskReasoning,
            }
          : null,
        globalDefault: settings.defaultFrontDeskProvider
          ? {
              providerId: settings.defaultFrontDeskProvider,
              model: settings.defaultFrontDeskModel,
              reasoning: settings.defaultFrontDeskReasoning,
            }
          : null,
        explicitHostId: input.hostId,
        agentHostId: updated.hostId,
        wantedPermission: "auto",
      });
      if (target.ok) {
        try {
          const spawned = await spawnHiddenThread({
            projectId: target.projectId,
            projectKind: target.projectKind,
            hostId: target.hostId,
            providerId: target.selection.providerId,
            model: target.selection.model,
            reasoning: target.selection.reasoning ?? null,
            permissionMode: target.permissionMode,
            sessionOptions: target.sessionOptions,
            title: `Concierge · ${updated.name}`,
            prompt:
              locale === "zh"
                ? `已迁移至运行机器「${chosenHost?.name ?? "自动在线机器"}」。请用一两句话简短确认已接续人设与近期工作摘要，准备就绪。`
                : `Migrated to machine "${chosenHost?.name ?? "Auto online machine"}". Briefly confirm Soul, memory, and context continuity.`,
            pluginMetadata: {
              conciergeAgentId: updated.id,
              conciergeRole: "front_desk",
            },
          });
          rolledThreadId = spawned.id;
          updated = store.updateAgent(updated.id, {
            rootThreadId: spawned.id,
            activity: updated.paused ? "paused" : "working",
          });
        } catch {
          // Leave rootThreadId null so next user message retries cleanly
        }
      }
      updated = store.getAgentSummary(existing.id) ?? updated;
      publishWorkspace();
      publishChat();
    } else {
      publishWorkspace();
      publishChat();
    }

    const hydrated = hydrateAgentsWithHosts([updated], hosts)[0] ?? updated;
    return {
      agent: hydrated,
      rolledThreadId,
      carrySummarySaved,
    };
  }

  return {
    publishAll,
    publishWorkspace,
    publishToday,
    publishBriefings,
    publishChat,
    publishChannel,
    listEnrolledHosts,
    getCachedHosts,
    hydrateAgentsWithHosts,
    resolveHostAndPersonalProject,
    findRawSessionOptions,
    listProvidersCatalog,
    resolveDispatchTarget,
    spawnHiddenThread,
    rollAgentRootContext,
    maybeAutoRollRootContext,
    switchAgentHost,
    sendChatMessage,
    handleThreadIdle,
    handleThreadFailed,
  };
}

export type ConciergeService = ReturnType<typeof createConciergeService>;
