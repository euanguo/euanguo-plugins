import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { BbPluginApi, ExperimentalHostClient } from "@get-bb/plugin-sdk";

type BbEnvironmentItem = Awaited<
  ReturnType<BbPluginApi["sdk"]["environments"]["list"]>
>[number];

function isActiveEnvironment(env: BbEnvironmentItem): boolean {
  if (env.status === "destroyed") return false;
  if (env.lifecycle?.phase === "destroyed" || env.lifecycle?.phase === "teardown") {
    return false;
  }
  if (env.hostLifecycle === "removed" || env.hostLifecycle === "removing") {
    return false;
  }
  return true;
}
import {
  runCloseoutCapturePipeline,
  resolveCandidateAction,
  createBbHiddenThreadLlmClient,
} from "../bridge/closeout-pipeline.ts";
import {
  commitExternalRootChanges,
  ensureExternalEvolveRoot,
  resolveExternalProjectRoot,
  resolveExternalStorageRoot,
} from "../bridge/external-root.ts";
import {
  listSkillsFromDirectories,
  readRuleOverlays,
  removeRuleOverlay,
  upsertRuleOverlay,
} from "../bridge/overlay-manager.ts";
import {
  buildEvolveDynamicInstructions,
  type FederatedMemberContextInput,
} from "../bridge/runtime-context.ts";
import {
  mapWorkflowSessionDto,
  ProjectSyncIndexCache,
} from "../bridge/sync-index-cache.ts";
import {
  installNativeRuntimeOverlay,
  loadUpstreamCore,
  probeNativePackages,
  readUpstreamMetadata,
  resolvePluginRoot,
  type UpstreamCoreBundle,
} from "../bridge/upstream-loader.ts";
import { evolveHostContract, evolveHostSignals } from "../host/contract.ts";
import {
  DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT,
  planPendingBacklogCleanup,
} from "../lib/domain/candidate-dedup.ts";
import {
  mapMemoryRecordToDto,
  paginatedMemoryList,
  summarizeEpisodicTiers,
} from "../lib/domain/memory-helpers.ts";
import {
  DEFAULT_PROJECT_ACTIVATION_SETTINGS,
  isProjectEnabled,
  resolveProjectActivation,
  setBulkProjectsActivation,
  switchActivationMode,
  toggleProjectActivation,
} from "../lib/domain/project-activation.ts";
import {
  computeProjectIdentity,
  effectiveMemberRole,
  isSubpathOf,
  normalizeFsPath,
  type ObservedWorktreeFact,
  type WorkspaceMemberRole,
} from "../lib/domain/project-identity.ts";
import {
  EVOLVE_CANDIDATE_CHANNEL,
  EVOLVE_CODEGRAPH_CHANNEL,
  EVOLVE_SESSION_CHANNEL,
  EVOLVE_STATE_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  BacklogCleanupMode,
  BacklogCleanupResultDto,
  CandidateItemDto,
  CaptureRecordDto,
  CodeGraphOverviewDto,
  CodeSymbolHitDto,
  ConsolidateReportDto,
  ConsolidationMode,
  EffectiveInjectionPreviewDto,
  EpisodicByTierDto,
  EvolveRuntimeDiagnosticsDto,
  EvolveSettingsDto,
  KnowledgeConflictDto,
  KnowledgeHealthSnapshotDto,
  KnowledgeLineageEdgeDto,
  MemoryDetailDto,
  MemoryItemDto,
  MemoryRecordKind,
  MemoryTier,
  MemoryTierPromotionEventDto,
  MemoryTopicSummaryDto,
  ProjectSummary,
  ThreadContextSnapshotDto,
  WikiChangeItemDto,
  WikiPageDetailDto,
  WikiPageSummaryDto,
  WorkflowSessionDto,
  WorkspaceMemberRecord,
  WorktreeRecord,
} from "../lib/schemas/evolve.ts";
import { buildUnifiedDiffPatch } from "../lib/ui/unified-diff.ts";
import {
  createEvolveRepoStore,
  type SqlDatabase,
  type StoredProjectRow,
} from "./db.ts";

const SETTINGS_KV_KEY = "evolve:settings:v1";

export const DEFAULT_EVOLVE_SETTINGS: EvolveSettingsDto = {
  closeoutMode: "threshold_model",
  closeoutTriggerPolicy: "terminal_only",
  autoCaptureOnIdle: false,
  autoSettleLowRiskMemories: false,
  batchCompareOnCloseout: true,
  autoConsolidateOnWrite: true,
  maxCandidatesPerCloseout: DEFAULT_MAX_CANDIDATES_PER_CLOSEOUT,
  contextBudgetChars: 10_000,
  maxInjectedMemories: 12,
  extractorProviderId: null,
  extractorModel: null,
  extractorReasoningLevel: null,
  ...DEFAULT_PROJECT_ACTIVATION_SETTINGS,
};

export interface EvolveServiceContext {
  readonly bb: BbPluginApi;
  readonly db: SqlDatabase;
  readonly pluginRoot: string;
  readonly storageRoot: string;
  readonly store: ReturnType<typeof createEvolveRepoStore>;
  readonly syncCache: ProjectSyncIndexCache;
  readonly hostClient: ExperimentalHostClient<
    typeof evolveHostContract,
    typeof evolveHostSignals
  >;
  getSettings(): EvolveSettingsDto;
  updateSettings(patch: Partial<EvolveSettingsDto>): Promise<EvolveSettingsDto>;
  loadSettings(): Promise<EvolveSettingsDto>;
  setProjectActivation(args: {
    projectKey: string;
    enabled: boolean;
  }): Promise<EvolveSettingsDto>;
  batchSetProjectActivation(args: {
    action: "enable_all" | "disable_all" | "switch_mode";
    mode?: EvolveSettingsDto["activationMode"];
  }): Promise<EvolveSettingsDto>;
  getUpstream(): Promise<UpstreamCoreBundle | null>;
  getDiagnostics(): Promise<EvolveRuntimeDiagnosticsDto>;
  syncBbProjects(): Promise<{
    projects: ProjectSummary[];
    syncedEnvironments: number;
  }>;
  ensureProjectRegistered(input: {
    readonly bbProjectId?: string | null;
    readonly bbProjectName?: string | null;
    readonly bbProjectKind?: "personal" | "standard" | null;
    readonly workspaceProvisionType?:
      | "managed-worktree"
      | "personal"
      | "unmanaged"
      | null;
    readonly bbProjectRemote?: string | null;
    readonly bbProjectSourcePath?: string | null;
    readonly environmentId?: string | null;
    readonly environmentPath?: string | null;
    readonly branchName?: string | null;
    readonly hostId?: string | null;
  }): Promise<{
    readonly projectKey: string;
    readonly worktreeKey: string | null;
    readonly evolveRoot: string;
  }>;
  isEffectiveProjectEnabled(
    projectKey: string,
    settings?: EvolveSettingsDto,
  ): boolean;
  getFederatedContextInputs(
    projectKey: string,
    settings?: EvolveSettingsDto,
  ): FederatedMemberContextInput[];
  setWorkspaceMemberRole(args: {
    workspaceProjectKey: string;
    dirName: string;
    roleOverride: WorkspaceMemberRole | null;
  }): Promise<WorkspaceMemberRecord[]>;
  renameProjectDisplayName(args: {
    projectKey: string;
    customDisplayName: string | null;
  }): Promise<ProjectSummary>;
  getProjectDetail(projectKey: string): Promise<{
    project: ProjectSummary;
    worktrees: WorktreeRecord[];
    memories: MemoryItemDto[];
    topics: MemoryTopicSummaryDto[];
    episodicByTier?: EpisodicByTierDto;
    pendingCandidates: CandidateItemDto[];
    resolvedCandidates: CandidateItemDto[];
    wikiPages: WikiPageSummaryDto[];
    overlays: ReturnType<typeof readRuleOverlays>;
    skills: ReturnType<typeof listSkillsFromDirectories>;
    sessions: WorkflowSessionDto[];
    captures: CaptureRecordDto[];
    effectivePreview: EffectiveInjectionPreviewDto;
    pendingWikiChangesCount: number;
    unresolvedConflictsCount: number;
  }>;
  searchMemory(args: {
    projectKey: string;
    query: string;
    limit?: number;
    type?: string;
    status?: "active" | "superseded" | "archived" | "all" | "non_active";
    tier?: MemoryTier | "top" | "all";
    recordKind?: MemoryRecordKind | "all";
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    expandFuzzy?: boolean;
    skipTelemetry?: boolean;
  }): Promise<{ strategy: string; results: MemoryItemDto[] }>;
  getMemoryDetail(args: {
    projectKey: string;
    id: string;
    trackUsage?: boolean;
  }): Promise<MemoryDetailDto | null>;
  listMemoryTopics(projectKey: string): Promise<MemoryTopicSummaryDto[]>;
  consolidateMemories(args: {
    projectKey: string;
    mode?: ConsolidationMode;
    dryRun?: boolean;
    forceFold?: boolean;
    upgradeExtractiveWithLlm?: boolean;
    minClusterSize?: number;
  }): Promise<ConsolidateReportDto>;
  addMemory(args: {
    projectKey: string;
    content: string;
    type: string;
    priority: number;
    scene: string;
    session?: string;
    topic?: string;
    tags?: string[];
    tier?: MemoryTier;
  }): Promise<MemoryItemDto>;
  updateMemoryStatus(args: {
    projectKey: string;
    id: string;
    status: "active" | "archived" | "deleted";
  }): Promise<boolean>;
  updateMemory(args: {
    projectKey: string;
    id: string;
    content?: string;
    type?: string;
    priority?: number;
    status?: "active" | "archived";
    topic?: string;
    tags?: string[];
    tier?: MemoryTier;
  }): Promise<MemoryItemDto | null>;
  updateMemoryClassification(args: {
    projectKey: string;
    id: string;
    topic?: string;
    tags?: string[];
  }): Promise<MemoryItemDto | null>;
  setMemoryTier(args: {
    projectKey: string;
    id: string;
    tier: MemoryTier;
    cooldownDays?: number;
  }): Promise<MemoryItemDto | null>;
  recordMemoryFeedback(args: {
    projectKey: string;
    id: string;
    outcome: "adopted" | "helpful" | "ineffective" | "not_applicable" | "conflict";
    evidence?: string[];
  }): Promise<{
    ok: boolean;
    promotion: MemoryTierPromotionEventDto | null;
    record: MemoryItemDto | null;
  }>;
  promoteMemory(args: {
    projectKey: string;
    id: string;
    target: "overlay" | "wiki";
    title?: string;
  }): Promise<{ ok: boolean; detail: string }>;
  resolveCandidate(args: {
    projectKey: string;
    candidateId: string;
    action: "approve_memory" | "promote_overlay" | "promote_wiki" | "reject";
    overrideTitle?: string;
    overrideContent?: string;
    targetProjectKey?: string;
  }): Promise<CandidateItemDto>;
  batchResolveCandidates(args: {
    projectKey: string;
    candidateIds: readonly string[];
    action: "approve_memory" | "promote_overlay" | "promote_wiki" | "reject";
    targetProjectKey?: string;
  }): Promise<{ resolvedCount: number; failedIds: string[] }>;
  clearPendingCandidates(projectKey: string): Promise<number>;
  cleanupPendingBacklog(args: {
    projectKey?: string;
    mode: BacklogCleanupMode;
  }): Promise<BacklogCleanupResultDto>;
  getWikiPage(projectKey: string, id: string): Promise<WikiPageDetailDto | null>;
  upsertWikiPage(args: {
    projectKey: string;
    title: string;
    content: string;
    kind: "reference" | "constraint";
    categories?: string[];
  }): Promise<WikiPageSummaryDto[]>;
  rebuildAndLintWiki(projectKey: string): Promise<{
    pages: number;
    edges: number;
    lintFindingsCount: number;
    lintReportText: string;
  }>;
  proposeWikiChange(args: {
    projectKey: string;
    operation: "create" | "update" | "promote" | "retire";
    entry: string;
    title?: string;
    mode?: "reference" | "constraint";
    body?: string;
    evidence?: readonly string[];
  }): Promise<WikiChangeItemDto>;
  applyWikiChange(args: {
    projectKey: string;
    changeId: string;
    expectedBaselineSha256?: string | null;
  }): Promise<{ change: WikiChangeItemDto; replayed: boolean }>;
  getKnowledgeHealth(args: {
    projectKey: string;
    syncLint?: boolean;
  }): Promise<KnowledgeHealthSnapshotDto>;
  resolveConflict(args: {
    projectKey: string;
    conflictId: string;
    status: "resolved_superseded" | "resolved_merged" | "dismissed";
    rationale?: string;
  }): Promise<KnowledgeConflictDto>;
  exportKnowledge(args: {
    projectKey: string;
    target?: string;
    dryRun?: boolean;
    includeDeprecated?: boolean;
  }): Promise<{
    dryRun: boolean;
    target: string;
    outputPath: string | null;
    entryCount: number;
    summary: string;
    previewText: string;
  }>;
  upsertRuleOverlay(args: {
    projectKey: string;
    id?: string;
    title: string;
    content: string;
    enabled?: boolean;
    priority?: number;
    scopePaths?: string[];
  }): Promise<{
    overlays: ReturnType<typeof readRuleOverlays>;
    commit: string;
  }>;
  deleteRuleOverlay(
    projectKey: string,
    id: string,
  ): Promise<{
    overlays: ReturnType<typeof readRuleOverlays>;
    deleted: boolean;
  }>;
  createWorkflowSession(args: {
    projectKey: string;
    objective: string;
    definitionOfDone: string;
    command: string;
  }): Promise<WorkflowSessionDto>;
  completeWorkflowSession(args: {
    projectKey: string;
    sessionId: string;
    reason?: string;
  }): Promise<WorkflowSessionDto>;
  quickRecallUnified(args: {
    projectKey: string;
    query: string;
    worktreeKey?: string | null;
    limit?: number;
    tier?: MemoryTier | "top" | "all";
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    expandFuzzy?: boolean;
  }): Promise<{
    memories: MemoryItemDto[];
    wiki: WikiPageSummaryDto[];
    code: CodeSymbolHitDto[];
  }>;
  getCodegraphOverview(args: {
    projectKey: string;
    worktreeKey?: string;
    hubLimit?: number;
    fileLimit?: number;
    edgeLimit?: number;
  }): Promise<CodeGraphOverviewDto>;
  indexCodegraph(args: {
    projectKey: string;
    worktreeKey?: string;
    mode: "sync" | "rebuild";
  }): Promise<{
    ok: boolean;
    nodeCount: number;
    edgeCount: number;
    fileCount: number;
    error: string | null;
  }>;
  searchCodegraph(args: {
    projectKey: string;
    worktreeKey?: string;
    query: string;
    limit?: number;
  }): Promise<CodeSymbolHitDto[]>;
  inspectCodeSymbol(args: {
    projectKey: string;
    worktreeKey: string;
    symbolId: string;
    direction: "callers" | "callees";
  }): Promise<{
    symbol: {
      id: string;
      name: string;
      qualifiedName: string | null;
      kind: string;
      filePath: string;
      startLine: number;
      endLine: number;
      score: number;
      signature: string | null;
      content: string;
    };
    neighbors: Array<{
      id: string;
      name: string;
      kind: string;
      filePath: string;
      startLine: number;
      edgeKind: string;
    }>;
  }>;
  cleanCodegraph(args: {
    projectKey: string;
    worktreeKey: string | null;
  }): Promise<number>;
  handleEnvironmentRemoved(environmentId: string): Promise<void>;
  handleThreadIdleOrArchived(args: {
    threadId: string;
    trigger: "thread.idle" | "thread.archived" | "manual";
    forceModel?: boolean;
  }): Promise<{
    capture: CaptureRecordDto;
    candidates: CandidateItemDto[];
    autoSettledCount: number;
  } | null>;
  getThreadContextSnapshot(args: {
    threadId: string;
    environmentId?: string | null;
    environmentPath?: string | null;
    projectId?: string | null;
  }): Promise<ThreadContextSnapshotDto>;
  setupNativeRuntime(hostId?: string): Promise<{
    serverOk: boolean;
    hostOk: boolean;
    error: string | null;
    diagnostics: EvolveRuntimeDiagnosticsDto;
  }>;
}

export function createEvolveService(args: {
  readonly bb: BbPluginApi;
  readonly db: SqlDatabase;
}): EvolveServiceContext {
  const { bb, db } = args;
  const pluginRoot = resolvePluginRoot(import.meta.url);
  const storageRoot = resolveExternalStorageRoot({
    dbName: (db as { name?: string }).name,
    experimentalDataDir: bb.server.experimental_dataDir,
    pluginId: bb.pluginId,
  });
  const store = createEvolveRepoStore(db);
  const syncCache = new ProjectSyncIndexCache();
  syncCache.primeFromStore(store);

  const hostClient = bb.hosts.experimental_client({
    contract: evolveHostContract,
    experimental_signals: evolveHostSignals,
  });

  let cachedSettings: EvolveSettingsDto = { ...DEFAULT_EVOLVE_SETTINGS };
  let upstreamErrorMsg: string | null = null;

  const getUpstream = async (): Promise<UpstreamCoreBundle | null> => {
    try {
      const bundle = await loadUpstreamCore({ pluginRoot, storageRoot });
      upstreamErrorMsg = null;
      return bundle;
    } catch (error) {
      upstreamErrorMsg = error instanceof Error ? error.message : String(error);
      bb.log.warn(`Failed to load embedded self-evolving-workflow core: ${upstreamErrorMsg}`);
      return null;
    }
  };

  const publishProjectChange = (
    channel: string,
    projectKey: string,
    extra: Record<string, unknown> = {},
  ) => {
    bb.realtime.publish(channel, { projectKey, ...extra });
    bb.realtime.publish(EVOLVE_STATE_CHANNEL, { projectKey, ...extra });
  };

  const getMustProject = (projectKey: string) => {
    const proj = store.getProject(projectKey);
    if (!proj) {
      throw new Error(`Unknown Evolve projectKey: ${projectKey}`);
    }
    return proj;
  };

  const loadSettings = async (): Promise<EvolveSettingsDto> => {
    try {
      const raw = await bb.storage.kv.get<Partial<EvolveSettingsDto>>(SETTINGS_KV_KEY);
      cachedSettings = {
        closeoutMode: raw?.closeoutMode ?? DEFAULT_EVOLVE_SETTINGS.closeoutMode,
        closeoutTriggerPolicy:
          raw?.closeoutTriggerPolicy ??
          DEFAULT_EVOLVE_SETTINGS.closeoutTriggerPolicy,
        autoCaptureOnIdle:
          raw?.autoCaptureOnIdle ?? DEFAULT_EVOLVE_SETTINGS.autoCaptureOnIdle,
        autoSettleLowRiskMemories:
          raw?.autoSettleLowRiskMemories ??
          DEFAULT_EVOLVE_SETTINGS.autoSettleLowRiskMemories,
        batchCompareOnCloseout:
          raw?.batchCompareOnCloseout ??
          DEFAULT_EVOLVE_SETTINGS.batchCompareOnCloseout,
        autoConsolidateOnWrite:
          raw?.autoConsolidateOnWrite ??
          DEFAULT_EVOLVE_SETTINGS.autoConsolidateOnWrite,
        maxCandidatesPerCloseout:
          raw?.maxCandidatesPerCloseout ??
          DEFAULT_EVOLVE_SETTINGS.maxCandidatesPerCloseout,
        contextBudgetChars:
          raw?.contextBudgetChars ?? DEFAULT_EVOLVE_SETTINGS.contextBudgetChars,
        maxInjectedMemories:
          raw?.maxInjectedMemories ?? DEFAULT_EVOLVE_SETTINGS.maxInjectedMemories,
        extractorProviderId:
          raw?.extractorProviderId ?? DEFAULT_EVOLVE_SETTINGS.extractorProviderId,
        extractorModel: raw?.extractorModel ?? DEFAULT_EVOLVE_SETTINGS.extractorModel,
        extractorReasoningLevel:
          raw?.extractorReasoningLevel ??
          DEFAULT_EVOLVE_SETTINGS.extractorReasoningLevel,
        activationMode:
          raw?.activationMode ?? DEFAULT_EVOLVE_SETTINGS.activationMode,
        enabledProjectKeys: Array.isArray(raw?.enabledProjectKeys)
          ? raw.enabledProjectKeys
          : DEFAULT_EVOLVE_SETTINGS.enabledProjectKeys,
        disabledProjectKeys: Array.isArray(raw?.disabledProjectKeys)
          ? raw.disabledProjectKeys
          : DEFAULT_EVOLVE_SETTINGS.disabledProjectKeys,
      };
    } catch {
      cachedSettings = { ...DEFAULT_EVOLVE_SETTINGS };
    }
    return cachedSettings;
  };

  const normalizeOptionalSettingString = (
    value: string | null | undefined,
    fallback: string | null,
  ): string | null => {
    if (value === undefined) return fallback;
    if (value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  const updateSettings = async (
    patch: Partial<EvolveSettingsDto>,
  ): Promise<EvolveSettingsDto> => {
    const current = await loadSettings();
    const extractorProviderId = normalizeOptionalSettingString(
      patch.extractorProviderId,
      current.extractorProviderId,
    );
    const providerCleared = extractorProviderId === null && patch.extractorProviderId !== undefined;
    const extractorModel = providerCleared && patch.extractorModel === undefined
      ? null
      : normalizeOptionalSettingString(patch.extractorModel, current.extractorModel);
    const extractorReasoningLevel =
      providerCleared && patch.extractorReasoningLevel === undefined
        ? null
        : normalizeOptionalSettingString(
            patch.extractorReasoningLevel,
            current.extractorReasoningLevel,
          );
    const next: EvolveSettingsDto = {
      ...current,
      ...patch,
      extractorProviderId,
      extractorModel,
      extractorReasoningLevel,
      contextBudgetChars: Math.min(
        28_000,
        Math.max(1000, patch.contextBudgetChars ?? current.contextBudgetChars),
      ),
      maxInjectedMemories: Math.min(
        30,
        Math.max(1, patch.maxInjectedMemories ?? current.maxInjectedMemories),
      ),
    };
    cachedSettings = next;
    await bb.storage.kv.set(SETTINGS_KV_KEY, next);
    bb.realtime.publish(EVOLVE_STATE_CHANNEL, { settingsUpdated: true });
    return next;
  };

  const getDiagnostics = async (): Promise<EvolveRuntimeDiagnosticsDto> => {
    const upstream = await getUpstream();
    const metadata = readUpstreamMetadata(pluginRoot, upstream?.activeVendorRoot);
    const probe = probeNativePackages({ pluginRoot, storageRoot });
    let hostCodegraphOk = probe.codegraphAvailable;
    let hostCodegraphErr = probe.codegraphError;

    try {
      const hosts = await bb.sdk.hosts.list();
      const firstOnline = hosts.find((h) => h.lifecycle.phase === "active");
      if (firstOnline) {
        const res = await hostClient.call(
          "probeRuntime",
          { pluginRootHint: pluginRoot },
          { hostId: firstOnline.id, timeoutMs: 8000 },
        );
        hostCodegraphOk = res.codegraphAvailable;
        hostCodegraphErr = res.codegraphError;
      }
    } catch {
      // Keep local probe fallback when no host is connected yet.
    }

    return {
      upstreamName: metadata.name,
      upstreamVersion: metadata.version,
      upstreamCommit: metadata.commit,
      upstreamLoaded: upstream !== null,
      upstreamError: upstreamErrorMsg,
      ...(upstream?.capabilities
        ? { upstreamCapabilities: upstream.capabilities }
        : {}),
      jiebaAvailable: probe.jiebaAvailable,
      codegraphAvailable: hostCodegraphOk,
      codegraphError: hostCodegraphErr,
      pluginRoot,
      storageRoot,
    };
  };

  const resolveActivationForProject = (
    projectKey: string,
    settings: EvolveSettingsDto = cachedSettings,
  ) => {
    const proj = store.getProject(projectKey);
    const topology =
      proj?.workspace_topology ??
      syncCache.getSnapshot(projectKey)?.topology ??
      "single-repo";
    const members = store.listWorkspaceMembers(projectKey);
    const projectByKey = new Map(
      store.listProjects().map((p) => [p.project_key, p]),
    );
    const activeMemberKeys = members
      .filter((m) => {
        const memberProj = projectByKey.get(m.member_project_key);
        return (
          effectiveMemberRole(m.mount_kind, m.role_override) !== "muted" &&
          memberProj?.is_implicit_member !== 1
        );
      })
      .map((m) => m.member_project_key);
    return resolveProjectActivation(projectKey, settings, {
      topology,
      memberProjectKeys: activeMemberKeys,
    });
  };

  const getFederatedContextInputs = (
    projectKey: string,
    settings: EvolveSettingsDto = cachedSettings,
  ): FederatedMemberContextInput[] => {
    const memberRows = store.listWorkspaceMembers(projectKey);
    if (memberRows.length === 0) return [];
    const parentEnabled = resolveActivationForProject(projectKey, settings).enabled;
    const projectByKey = new Map(
      store.listProjects().map((p) => [p.project_key, p]),
    );
    return memberRows.map((m) => {
      const memberProj = projectByKey.get(m.member_project_key);
      return {
        dirName: m.dir_name,
        memberProjectKey: m.member_project_key,
        memberDisplayName:
          memberProj?.custom_display_name ||
          memberProj?.display_name ||
          m.dir_name,
        mountKind: m.mount_kind,
        effectiveRole: effectiveMemberRole(m.mount_kind, m.role_override),
        enabled:
          memberProj?.is_implicit_member === 1
            ? parentEnabled
            : isProjectEnabled(m.member_project_key, settings),
        snapshot: syncCache.getSnapshot(m.member_project_key),
      };
    });
  };

  const registerObservedEnvironment = async (args: {
    readonly bbProjectId: string | null;
    readonly bbProjectName: string | null;
    readonly bbProjectKind?: "personal" | "standard" | null;
    readonly workspaceProvisionType?:
      | "managed-worktree"
      | "personal"
      | "unmanaged"
      | null;
    readonly isImplicitMember?: boolean;
    readonly bbProjectRemote: string | null;
    readonly bbProjectSourcePath?: string | null;
    readonly environmentId: string | null;
    readonly environmentPath: string | null;
    readonly branchName: string | null;
    readonly hostId: string | null;
    readonly hostFact: ObservedWorktreeFact | null;
    readonly upstream: UpstreamCoreBundle | null;
  }) => {
    const isPersonalSpace =
      args.bbProjectKind === "personal" ||
      args.workspaceProvisionType === "personal";

    const resolved = computeProjectIdentity({
      bbProjectId: args.bbProjectId,
      bbProjectName: args.bbProjectName,
      bbProjectKind: args.bbProjectKind ?? null,
      workspaceProvisionType: args.workspaceProvisionType ?? null,
      bbProjectRemote: args.bbProjectRemote,
      bbProjectSourcePath: args.bbProjectSourcePath ?? null,
      environmentPath: args.environmentPath,
      hostFact: args.hostFact,
    });

    if (isPersonalSpace) {
      const existingPersonalRow = args.bbProjectId
        ? store.findBbProjectFallbackRow(args.bbProjectId)
        : null;
      const effectiveProjectKey =
        existingPersonalRow?.project_key ?? resolved.projectKey;
      const evolveRoot = resolveExternalProjectRoot(
        storageRoot,
        effectiveProjectKey,
      );
      if (args.bbProjectId) {
        syncCache.clearContainerBbProject(args.bbProjectId);
      }
      store.upsertProject({
        projectKey: effectiveProjectKey,
        displayName: resolved.displayName,
        bbProjectId:
          args.bbProjectId ?? existingPersonalRow?.bb_project_id ?? null,
        identitySource: "bb-project",
        topology: "plain-directory",
        isImplicitMember: false,
        normalizedRemote: null,
        commonDir: null,
        evolveRoot,
      });
      if (args.upstream) {
        ensureExternalEvolveRoot({
          evolveRoot,
          pluginRoot,
          upstream: args.upstream,
        });
      }
      store.reconcileWorkspaceMembers(effectiveProjectKey, []);
      syncCache.refreshProject({
        projectKey: effectiveProjectKey,
        store,
        upstream: args.upstream,
      });
      return {
        projectKey: effectiveProjectKey,
        worktreeKey: null,
        evolveRoot,
      };
    }

    // Offline fallback: prefer matching existing worktree path first; never collapse distinct container folders by bbProjectId.
    const wtByEnvPath =
      resolved.identitySource === "bb-project" && args.environmentPath
        ? store.findWorktreeByKey(resolved.worktreeKey)
        : null;
    const singleBbProj =
      resolved.identitySource === "bb-project" &&
      args.bbProjectId &&
      args.hostFact === null &&
      !wtByEnvPath &&
      store.countProjectsByBbProjectId(args.bbProjectId) === 1
        ? store.findProjectByBbProjectId(args.bbProjectId)
        : null;
    const offlineFallbackKey =
      wtByEnvPath?.projectKey ??
      (singleBbProj && singleBbProj.identity_source !== "directory"
        ? singleBbProj.project_key
        : null) ??
      (singleBbProj &&
      singleBbProj.identity_source === "directory" &&
      (!args.environmentPath ||
        store
          .listWorktrees(singleBbProj.project_key)
          .some((w) => normalizeFsPath(w.path) === resolved.worktreePath))
        ? singleBbProj.project_key
        : null);
    const offlineFallbackMatch = offlineFallbackKey
      ? store.getProject(offlineFallbackKey)
      : null;

    const effectiveProjectKey =
      offlineFallbackMatch?.project_key ?? resolved.projectKey;
    const evolveRoot = resolveExternalProjectRoot(storageRoot, effectiveProjectKey);
    const existingSameKey = store.getProject(effectiveProjectKey);
    const repoBase = resolved.normalizedRemote
      ? (resolved.normalizedRemote.split("/").pop() ?? "").toLowerCase()
      : "";
    const keepExistingMeta =
      existingSameKey !== null &&
      repoBase.length > 0 &&
      existingSameKey.display_name.toLowerCase() === repoBase &&
      (args.bbProjectName ?? "").trim().toLowerCase() !== repoBase;

    const effectiveTopology =
      args.hostFact === null && offlineFallbackMatch?.workspace_topology
        ? offlineFallbackMatch.workspace_topology
        : resolved.topology;

    const isContainerDirectory =
      resolved.identitySource === "directory" ||
      effectiveTopology !== "single-repo" ||
      Boolean(
        args.bbProjectSourcePath &&
          args.environmentPath &&
          isSubpathOf(args.bbProjectSourcePath, args.environmentPath),
      );
    if (args.bbProjectId && isContainerDirectory) {
      syncCache.markContainerBbProject(args.bbProjectId);
    }

    store.upsertProject({
      projectKey: effectiveProjectKey,
      displayName: keepExistingMeta
        ? existingSameKey.display_name
        : offlineFallbackMatch?.display_name ?? resolved.displayName,
      bbProjectId: keepExistingMeta
        ? existingSameKey.bb_project_id
        : args.bbProjectId ?? offlineFallbackMatch?.bb_project_id ?? null,
      identitySource:
        offlineFallbackMatch?.identity_source ?? resolved.identitySource,
      topology: effectiveTopology,
      isImplicitMember: args.isImplicitMember ?? false,
      normalizedRemote:
        resolved.normalizedRemote ??
        offlineFallbackMatch?.normalized_remote ??
        null,
      commonDir: resolved.commonDir ?? offlineFallbackMatch?.common_dir ?? null,
      evolveRoot,
    });

    if (args.upstream) {
      ensureExternalEvolveRoot({
        evolveRoot,
        pluginRoot,
        upstream: args.upstream,
      });
    }

    if (args.environmentPath) {
      store.upsertWorktree({
        worktreeKey: resolved.worktreeKey,
        projectKey: effectiveProjectKey,
        hostId: args.hostId ?? "local",
        environmentId: args.environmentId,
        path: resolved.worktreePath,
        branch: resolved.worktreeBranch ?? args.branchName,
        isMainWorktree: resolved.isMainWorktree,
      });
    }

    // Also register any extra git worktrees discovered on disk (even unmanaged ones!)
    if (args.hostFact && args.hostFact.worktrees.length > 0) {
      const mainPath = args.hostFact.worktrees[0]?.path ?? null;
      for (const wt of args.hostFact.worktrees) {
        if (wt.prunable) continue;
        const wtId = computeProjectIdentity({
          bbProjectId: args.bbProjectId,
          bbProjectName: resolved.displayName,
          bbProjectRemote: resolved.normalizedRemote,
          environmentPath: wt.path,
          hostFact: {
            ...args.hostFact,
            path: wt.path,
            realPath: wt.path,
            isMainWorktree: mainPath === wt.path,
            isLinkedWorktree: mainPath !== wt.path,
          },
        });
        store.upsertWorktree({
          worktreeKey: wtId.worktreeKey,
          projectKey: effectiveProjectKey,
          hostId: args.hostId ?? "local",
          environmentId:
            args.environmentPath &&
            wtId.worktreePath === resolved.worktreePath
              ? args.environmentId
              : null,
          path: wtId.worktreePath,
          branch: wt.branch,
          isMainWorktree: mainPath === wt.path,
        });
      }
    }

    // Reconcile immediate child Git repositories for confirmed non-Git directories.
    if (args.hostFact?.isDirectory) {
      const childRepos = args.hostFact.childRepos ?? [];
      if (effectiveTopology === "composite-workspace" && childRepos.length > 0) {
        const reconciledMembers: Array<{
          readonly memberProjectKey: string;
          readonly dirName: string;
          readonly memberPath: string;
          readonly memberWorktreeKey: string;
          readonly mountKind: "dir" | "symlink";
          readonly branch: string | null;
        }> = [];

        for (const child of childRepos) {
          const childHostFact: ObservedWorktreeFact = {
            path: child.realPath,
            realPath: child.realPath,
            isDirectory: true,
            isMainWorktree: child.isMainWorktree,
            isLinkedWorktree: child.isLinkedWorktree,
            isNestedRepository: !child.isMainWorktree && !child.isLinkedWorktree,
            repositoryRoot: child.repositoryRoot,
            commonDir: child.commonDir,
            remoteUrl: child.remoteUrl,
            worktrees: [
              {
                path: child.realPath,
                branch: child.branch,
                head: null,
                detached: child.branch === null,
                prunable: false,
              },
            ],
            childRepos: [],
            childReposTruncated: false,
          };
          const childId = computeProjectIdentity({
            environmentPath: child.realPath,
            hostFact: childHostFact,
          });
          const existingMember = store.getProject(childId.projectKey);
          const childEvolveRoot =
            existingMember?.evolve_root ??
            resolveExternalProjectRoot(storageRoot, childId.projectKey);
          store.upsertProject({
            projectKey: childId.projectKey,
            displayName: existingMember?.display_name ?? childId.displayName,
            bbProjectId: existingMember?.bb_project_id ?? null,
            identitySource: existingMember?.identity_source ?? childId.identitySource,
            topology: "single-repo",
            isImplicitMember: true,
            normalizedRemote:
              childId.normalizedRemote ?? existingMember?.normalized_remote ?? null,
            commonDir: childId.commonDir ?? existingMember?.common_dir ?? null,
            evolveRoot: childEvolveRoot,
          });
          if (args.upstream) {
            ensureExternalEvolveRoot({
              evolveRoot: childEvolveRoot,
              pluginRoot,
              upstream: args.upstream,
            });
          }
          store.upsertWorktree({
            worktreeKey: childId.worktreeKey,
            projectKey: childId.projectKey,
            hostId: args.hostId ?? "local",
            environmentId: null,
            path: childId.worktreePath,
            branch: child.branch,
            isMainWorktree: child.isMainWorktree,
          });
          if (!syncCache.getSnapshot(childId.projectKey)) {
            syncCache.refreshProject({
              projectKey: childId.projectKey,
              store,
              upstream: args.upstream,
            });
          }
          reconciledMembers.push({
            memberProjectKey: childId.projectKey,
            dirName: child.dirName,
            memberPath: normalizeFsPath(child.path),
            memberWorktreeKey: childId.worktreeKey,
            mountKind: child.mountKind,
            branch: child.branch,
          });
        }
        store.reconcileWorkspaceMembers(effectiveProjectKey, reconciledMembers);
      } else {
        store.reconcileWorkspaceMembers(effectiveProjectKey, []);
      }
    }

    syncCache.refreshProject({
      projectKey: effectiveProjectKey,
      store,
      upstream: args.upstream,
    });

    return {
      projectKey: effectiveProjectKey,
      worktreeKey: args.environmentPath ? resolved.worktreeKey : null,
      evolveRoot,
    };
  };

  const ensureProjectRegistered: EvolveServiceContext["ensureProjectRegistered"] = async (
    input,
  ) => {
    const upstream = await getUpstream();
    let fact: ObservedWorktreeFact | null = null;
    if (input.hostId && input.environmentPath) {
      try {
        const res = await hostClient.call(
          "resolveWorkspaceFacts",
          { paths: [input.environmentPath] },
          { hostId: input.hostId, timeoutMs: 10_000 },
        );
        fact = res.facts[0] ?? null;
      } catch {
        fact = null;
      }
    }
    return registerObservedEnvironment({
      bbProjectId: input.bbProjectId ?? null,
      bbProjectName: input.bbProjectName ?? null,
      bbProjectKind: input.bbProjectKind ?? null,
      workspaceProvisionType: input.workspaceProvisionType ?? null,
      isImplicitMember: false,
      bbProjectRemote: input.bbProjectRemote ?? null,
      bbProjectSourcePath: input.bbProjectSourcePath ?? null,
      environmentId: input.environmentId ?? null,
      environmentPath: input.environmentPath ?? null,
      branchName: input.branchName ?? null,
      hostId: input.hostId ?? null,
      hostFact: fact,
      upstream,
    });
  };

  const syncBbProjects: EvolveServiceContext["syncBbProjects"] = async () => {
    const upstream = await getUpstream();
    const [bbProjects, bbEnvironments] = await Promise.all([
      bb.sdk.projects.list().catch(() => []),
      bb.sdk.environments
        .list({ limit: 1_000 })
        .catch(() => [] as BbEnvironmentItem[]),
    ]);

    const projectById = new Map(bbProjects.map((p) => [p.id, p]));
    const missingProjectIds = Array.from(
      new Set(
        bbEnvironments
          .map((e) => e.projectId)
          .filter((id) => Boolean(id) && !projectById.has(id)),
      ),
    );
    if (missingProjectIds.length > 0) {
      const extraProjects = await Promise.all(
        missingProjectIds.map((projectId) =>
          bb.sdk.projects.get({ projectId }).catch(() => null),
        ),
      );
      for (const extra of extraProjects) {
        if (extra) {
          projectById.set(extra.id, extra);
        }
      }
    }

    const personalBbProjectIds = new Set<string>();
    for (const proj of projectById.values()) {
      if (proj.kind === "personal") {
        personalBbProjectIds.add(proj.id);
      }
    }
    for (const env of bbEnvironments) {
      if (env.workspaceProvisionType === "personal" && env.projectId) {
        personalBbProjectIds.add(env.projectId);
      }
    }

    const activeEnvironments: BbEnvironmentItem[] = [];
    for (const env of bbEnvironments) {
      if (isActiveEnvironment(env)) {
        activeEnvironments.push(env);
        continue;
      }
      const deadWt = store.findWorktreeByEnvironmentId(env.id);
      if (deadWt) {
        store.deleteWorktree(deadWt.worktreeKey);
      }
    }

    const pathsByHost = new Map<string, string[]>();
    for (const env of activeEnvironments) {
      if (!env.path) continue;
      if (
        personalBbProjectIds.has(env.projectId) ||
        env.workspaceProvisionType === "personal"
      ) {
        continue;
      }
      const list = pathsByHost.get(env.hostId) ?? [];
      list.push(env.path);
      pathsByHost.set(env.hostId, list);
    }

    const factByHostPath = new Map<string, ObservedWorktreeFact>();
    for (const [hostId, paths] of pathsByHost.entries()) {
      try {
        const res = await hostClient.call(
          "resolveWorkspaceFacts",
          { paths: paths.slice(0, 200) },
          { hostId, timeoutMs: 15_000 },
        );
        for (const f of res.facts) {
          factByHostPath.set(`${hostId}::${f.path}`, f);
        }
      } catch {
        // Offline machine: fallback cleanly to BB project metadata below.
      }
    }

    const pickProjectSourcePath = (
      proj: (typeof bbProjects)[number] | undefined,
      hostId?: string | null,
    ): string | null => {
      const sources = proj?.sources ?? [];
      const matching =
        (hostId ? sources.find((s) => s.hostId === hostId) : undefined) ??
        sources.find((s) => s.isDefault) ??
        sources[0];
      return matching?.path ?? null;
    };

    const registeredEnvPathsByBbProj = new Map<string, string[]>();
    const seenPersonalBbProjectIds = new Set<string>();
    let syncedEnvironments = 0;
    for (const env of activeEnvironments) {
      if (!env.path) continue;
      const proj = projectById.get(env.projectId);
      const isPersonalEnv =
        personalBbProjectIds.has(env.projectId) ||
        proj?.kind === "personal" ||
        env.workspaceProvisionType === "personal";
      if (isPersonalEnv) {
        syncedEnvironments += 1;
        if (!seenPersonalBbProjectIds.has(env.projectId)) {
          seenPersonalBbProjectIds.add(env.projectId);
          await registerObservedEnvironment({
            bbProjectId: env.projectId,
            bbProjectName: proj?.name ?? "Personal",
            bbProjectKind: "personal",
            workspaceProvisionType: "personal",
            isImplicitMember: false,
            bbProjectRemote: null,
            bbProjectSourcePath: null,
            environmentId: null,
            environmentPath: null,
            branchName: null,
            hostId: env.hostId,
            hostFact: null,
            upstream,
          });
        }
        continue;
      }

      const fact = factByHostPath.get(`${env.hostId}::${env.path}`) ?? null;
      const bbProjectSourcePath = pickProjectSourcePath(proj, env.hostId);
      await registerObservedEnvironment({
        bbProjectId: env.projectId,
        bbProjectName: proj?.name ?? env.name ?? null,
        bbProjectKind: proj?.kind ?? null,
        workspaceProvisionType: env.workspaceProvisionType ?? null,
        isImplicitMember: false,
        bbProjectRemote: proj?.gitRemoteUrl ?? null,
        bbProjectSourcePath,
        environmentId: env.id,
        environmentPath: env.path,
        branchName: env.name ?? null,
        hostId: env.hostId,
        hostFact: fact,
        upstream,
      });
      const list = registeredEnvPathsByBbProj.get(env.projectId) ?? [];
      list.push(env.path);
      registeredEnvPathsByBbProj.set(env.projectId, list);
      syncedEnvironments += 1;
    }

    // Ensure standalone projects without active environments still register, but skip
    // parent container roots whose child directories are already registered separately.
    for (const proj of bbProjects) {
      if (proj.kind === "personal") {
        if (!seenPersonalBbProjectIds.has(proj.id)) {
          seenPersonalBbProjectIds.add(proj.id);
          await registerObservedEnvironment({
            bbProjectId: proj.id,
            bbProjectName: proj.name || "Personal",
            bbProjectKind: "personal",
            workspaceProvisionType: "personal",
            isImplicitMember: false,
            bbProjectRemote: null,
            bbProjectSourcePath: null,
            environmentId: null,
            environmentPath: null,
            branchName: null,
            hostId: null,
            hostFact: null,
            upstream,
          });
        }
        continue;
      }

      const envPaths = registeredEnvPathsByBbProj.get(proj.id) ?? [];
      const defaultSource = proj.sources?.find((s) => s.isDefault) ?? proj.sources?.[0];
      const hasChildEnvUnderSource = Boolean(
        defaultSource?.path &&
          envPaths.some((p) => isSubpathOf(defaultSource.path, p)),
      );
      if (hasChildEnvUnderSource) {
        syncCache.markContainerBbProject(proj.id);
        continue;
      }

      const existing = store.findProjectByBbProjectId(proj.id);
      if (existing && existing.is_implicit_member !== 1) continue;
      const fact = defaultSource
        ? factByHostPath.get(`${defaultSource.hostId}::${defaultSource.path}`) ?? null
        : null;
      await registerObservedEnvironment({
        bbProjectId: proj.id,
        bbProjectName: proj.name,
        bbProjectKind: proj.kind,
        workspaceProvisionType: null,
        isImplicitMember: false,
        bbProjectRemote: proj.gitRemoteUrl ?? null,
        bbProjectSourcePath: defaultSource?.path ?? null,
        environmentId: null,
        environmentPath: defaultSource?.path ?? null,
        branchName: null,
        hostId: defaultSource?.hostId ?? null,
        hostFact: fact,
        upstream,
      });
    }

    for (const personalBbId of personalBbProjectIds) {
      if (seenPersonalBbProjectIds.has(personalBbId)) continue;
      seenPersonalBbProjectIds.add(personalBbId);
      const personalProj = projectById.get(personalBbId);
      await registerObservedEnvironment({
        bbProjectId: personalBbId,
        bbProjectName: personalProj?.name || "Personal",
        bbProjectKind: "personal",
        workspaceProvisionType: "personal",
        isImplicitMember: false,
        bbProjectRemote: null,
        bbProjectSourcePath: null,
        environmentId: null,
        environmentPath: null,
        branchName: null,
        hostId: null,
        hostFact: null,
        upstream,
      });
    }

    // Prune empty superseded duplicate rows, legacy container shells, stale personal sandboxes,
    // and orphaned implicit member repos.
    const hasStoredKnowledgeContent = (proj: StoredProjectRow): boolean => {
      const hasCandidates =
        store.listCandidates({ projectKey: proj.project_key, status: "all", limit: 1 }).length > 0;
      const hasOverlays = readRuleOverlays(proj.evolve_root).length > 0;
      const hasMemDb =
        upstream !== null && existsSync(upstream.memory.defaultMemoryDbPath(proj.evolve_root));
      const wikiEntriesDir = path.join(proj.evolve_root, "wiki", "entries");
      const hasWikiEntries =
        existsSync(wikiEntriesDir) &&
        readdirSync(wikiEntriesDir).some((name) => name.endsWith(".md"));
      const hasSessions =
        (syncCache.getSnapshot(proj.project_key)?.openSessions.length ?? 0) > 0;
      return (
        hasCandidates ||
        hasOverlays ||
        hasMemDb ||
        hasWikiEntries ||
        hasSessions
      );
    };

    const hasStoredProjectContent = (proj: StoredProjectRow): boolean => {
      if (hasStoredKnowledgeContent(proj)) return true;
      return store.listCaptures({ projectKey: proj.project_key, limit: 1 }).length > 0;
    };

    const allStoredProjects = store.listProjects();
    const allMembersBeforePrune = store.listWorkspaceMembers();
    const worktreeCountByKey = new Map<string, number>(
      allStoredProjects.map((p) => [p.project_key, store.listWorktrees(p.project_key).length]),
    );
    const projectsRootPrefix = path.resolve(storageRoot, "projects") + path.sep;
    const personalLinkedMemberKeys = new Set<string>();
    const removeProjectAndEmptyRoot = (proj: StoredProjectRow): void => {
      store.deleteProject(proj.project_key);
      syncCache.removeProject(proj.project_key);
      const resolvedRoot = path.resolve(proj.evolve_root);
      if (resolvedRoot.startsWith(projectsRootPrefix) && existsSync(resolvedRoot)) {
        rmSync(resolvedRoot, { recursive: true, force: true });
      }
    };

    for (const proj of allStoredProjects) {
      const isPersonalBbProj = Boolean(
        proj.bb_project_id && personalBbProjectIds.has(proj.bb_project_id),
      );
      const isStalePersonalRow =
        isPersonalBbProj && proj.identity_source !== "bb-project";
      if (isStalePersonalRow) {
        if (hasStoredKnowledgeContent(proj)) continue;
        const canonicalPersonal = proj.bb_project_id
          ? store.findBbProjectFallbackRow(proj.bb_project_id)
          : null;
        if (canonicalPersonal) {
          store.reassignProjectBindingsAndCaptures(
            proj.project_key,
            canonicalPersonal.project_key,
          );
        }
        for (const m of allMembersBeforePrune) {
          if (m.workspace_project_key === proj.project_key) {
            personalLinkedMemberKeys.add(m.member_project_key);
          }
        }
        removeProjectAndEmptyRoot(proj);
        continue;
      }

      const wtCount = worktreeCountByKey.get(proj.project_key) ?? 0;
      const isLegacyContainerShell =
        !isPersonalBbProj &&
        proj.identity_source === "bb-project" &&
        Boolean(proj.bb_project_id) &&
        allStoredProjects.some(
          (other) =>
            other.project_key !== proj.project_key &&
            other.bb_project_id === proj.bb_project_id &&
            other.identity_source === "directory",
        );

      if (wtCount > 0 && !isLegacyContainerShell) continue;
      if (hasStoredProjectContent(proj)) continue;

      const hashSuffix = proj.project_key.slice(-13);
      const superseded =
        isLegacyContainerShell ||
        allStoredProjects.some((other) => {
          if (other.project_key === proj.project_key) return false;
          const otherWtCount = worktreeCountByKey.get(other.project_key) ?? 0;
          if (otherWtCount === 0) return false;
          if (proj.normalized_remote && other.normalized_remote === proj.normalized_remote) return true;
          if (proj.common_dir && other.common_dir === proj.common_dir) return true;
          if (proj.bb_project_id && other.bb_project_id === proj.bb_project_id) return true;
          if (/^-[0-9a-f]{12}$/.test(hashSuffix) && other.project_key.endsWith(hashSuffix)) {
            return true;
          }
          return false;
        });
      if (!superseded) continue;

      removeProjectAndEmptyRoot(proj);
    }

    const remainingReferencedMembers = new Set(
      store.listWorkspaceMembers().map((m) => m.member_project_key),
    );
    for (const proj of store.listProjects()) {
      if (remainingReferencedMembers.has(proj.project_key)) continue;
      const isOrphanImplicit = proj.is_implicit_member === 1;
      const isOrphanPersonalChild =
        personalLinkedMemberKeys.has(proj.project_key) &&
        proj.bb_project_id === null;
      if (!isOrphanImplicit && !isOrphanPersonalChild) continue;
      if (hasStoredProjectContent(proj)) continue;
      removeProjectAndEmptyRoot(proj);
    }

    for (const personalBbId of personalBbProjectIds) {
      syncCache.clearContainerBbProject(personalBbId);
      const personalRow = store.findBbProjectFallbackRow(personalBbId);
      if (personalRow) {
        syncCache.refreshProject({
          projectKey: personalRow.project_key,
          store,
          upstream,
        });
      }
    }

    const projects = syncCache.listProjectSummaries(store, cachedSettings);
    bb.realtime.publish(EVOLVE_STATE_CHANNEL, { synced: true });
    return { projects, syncedEnvironments };
  };

  return {
    bb,
    db,
    pluginRoot,
    storageRoot,
    store,
    syncCache,
    hostClient,
    getSettings: () => cachedSettings,
    updateSettings,
    loadSettings,
    async setProjectActivation({ projectKey, enabled }) {
      const current = await loadSettings();
      const proj = store.getProject(projectKey);
      const toggled = toggleProjectActivation(current, projectKey, enabled, {
        isComposite: proj?.workspace_topology === "composite-workspace",
      });
      const next = await updateSettings(toggled);
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
        activationChanged: true,
      });
      return next;
    },
    async batchSetProjectActivation({ action, mode }) {
      const current = await loadSettings();
      const allProjects = store.listProjects();
      const knownKeys = allProjects.map((p) => p.project_key);
      const compositeProjectKeys = allProjects
        .filter((p) => p.workspace_topology === "composite-workspace")
        .map((p) => p.project_key);
      let patched = {
        activationMode: current.activationMode,
        enabledProjectKeys: current.enabledProjectKeys,
        disabledProjectKeys: current.disabledProjectKeys,
      };
      if (action === "switch_mode" && mode) {
        patched = switchActivationMode(current, mode, knownKeys, {
          compositeProjectKeys,
        });
      } else if (action === "enable_all") {
        patched = setBulkProjectsActivation(current, knownKeys, true);
      } else if (action === "disable_all") {
        patched = setBulkProjectsActivation(current, knownKeys, false);
      }
      return updateSettings(patched);
    },
    isEffectiveProjectEnabled(projectKey, settings = cachedSettings) {
      return resolveActivationForProject(projectKey, settings).enabled;
    },
    getFederatedContextInputs,
    async setWorkspaceMemberRole({ workspaceProjectKey, dirName, roleOverride }) {
      getMustProject(workspaceProjectKey);
      const changed = store.setWorkspaceMemberRole(
        workspaceProjectKey,
        dirName,
        roleOverride,
      );
      if (!changed) {
        throw new Error(`Workspace member "${dirName}" not found under ${workspaceProjectKey}`);
      }
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey: workspaceProjectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, workspaceProjectKey, {
        memberRoleUpdated: dirName,
      });
      const summary = syncCache
        .listProjectSummaries(store, cachedSettings)
        .find((p) => p.projectKey === workspaceProjectKey);
      return summary?.members ?? [];
    },
    async renameProjectDisplayName({ projectKey, customDisplayName }) {
      getMustProject(projectKey);
      const trimmed = customDisplayName === null ? null : customDisplayName.trim() || null;
      store.setCustomDisplayName(projectKey, trimmed);
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
        renamed: true,
      });
      const summary = syncCache
        .listProjectSummaries(store, cachedSettings)
        .find((p) => p.projectKey === projectKey);
      if (!summary) {
        throw new Error(`Project summary missing after rename: ${projectKey}`);
      }
      return summary;
    },
    getUpstream,
    getDiagnostics,
    syncBbProjects,
    ensureProjectRegistered,

    async getProjectDetail(projectKey) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (upstream) {
        ensureExternalEvolveRoot({
          evolveRoot: proj.evolve_root,
          pluginRoot,
          upstream,
        });
      }
      syncCache.refreshProject({ projectKey, store, upstream });
      const summary = syncCache
        .listProjectSummaries(store, cachedSettings)
        .find((p) => p.projectKey === projectKey);
      if (!summary) {
        throw new Error(`Project summary missing after refresh: ${projectKey}`);
      }

      const worktrees = store.listWorktrees(projectKey);
      const pendingCandidates = store.listCandidates({
        projectKey,
        status: "pending",
        limit: 100,
      });
      const resolvedCandidates = store.listCandidates({
        projectKey,
        status: "resolved",
        limit: 50,
      });
      const captures = store.listCaptures({ projectKey, limit: 30 });
      const overlays = readRuleOverlays(proj.evolve_root);

      let memories: MemoryItemDto[] = [];
      let topics: MemoryTopicSummaryDto[] = [];
      let episodicByTier: EpisodicByTierDto | undefined;
      let wikiPages: WikiPageSummaryDto[] = [];
      let skills: ReturnType<typeof listSkillsFromDirectories> = [];
      let sessions: WorkflowSessionDto[] = [];
      let pendingWikiChangesCount = 0;
      let unresolvedConflictsCount = 0;

      if (upstream && existsSync(proj.evolve_root)) {
        const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
        if (existsSync(dbPath)) {
          const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
          try {
            const allActive = paginatedMemoryList(mem, {
              status: "active",
              tier: "all",
            });
            memories = allActive.map((r) => mapMemoryRecordToDto(r));
            topics =
              typeof mem.listTopics === "function"
                ? mem.listTopics().map((t) => ({
                    topic: t.topic,
                    total: t.total,
                    hot: t.hot,
                    warm: t.warm,
                    fuzzy: t.fuzzy,
                    deep: t.deep,
                    keywords: [...t.keywords],
                    fuzzyIds: [...t.fuzzyIds],
                  }))
                : [];
            episodicByTier = summarizeEpisodicTiers(allActive);
          } finally {
            mem.close();
          }
        }

        const rawPages = upstream.wiki.readWikiPages(proj.evolve_root, false);
        wikiPages = rawPages.map((p) => ({
          id: p.id,
          title: p.title,
          type: p.type,
          path: p.path,
          snippet: p.snippet || p.body.slice(0, 180),
          updatedAt: p.updatedAt,
          tags: p.tags,
          links: p.links,
          sources: p.sources,
        }));

        skills = listSkillsFromDirectories({
          pluginRoot,
          evolveRoot: proj.evolve_root,
          upstream,
        });

        const wfDb = upstream.workflowRuntime?.workflowDbPath(proj.evolve_root);
        if (wfDb && existsSync(wfDb) && upstream.workflowRuntime) {
          const wfStore = new upstream.workflowRuntime.WorkflowStore(proj.evolve_root);
          try {
            const listed = wfStore.list();
            sessions = listed.map((item) =>
              mapWorkflowSessionDto(wfStore.status(item.id)),
            );
          } finally {
            wfStore.close();
          }
        }

        if (upstream.wikiChange) {
          try {
            const wiki = new upstream.wiki.Wiki(proj.evolve_root);
            pendingWikiChangesCount = upstream.wikiChange
              .listWikiChanges(wiki)
              .filter((c) => c.state !== "applied").length;
          } catch {
            pendingWikiChangesCount = 0;
          }
        }

        if (upstream.knowledgeTelemetry) {
          try {
            unresolvedConflictsCount = upstream.knowledgeTelemetry
              .listConflicts(proj.evolve_root, { status: "unresolved", limit: 200 })
              .length;
          } catch {
            unresolvedConflictsCount = 0;
          }
        }
      }

      const refreshedSnapshot = syncCache.getSnapshot(projectKey);
      const federatedMembers =
        refreshedSnapshot?.topology === "composite-workspace"
          ? getFederatedContextInputs(projectKey, cachedSettings)
          : [];
      const builtPreview = buildEvolveDynamicInstructions({
        snapshot: refreshedSnapshot,
        projectName: summary.displayName,
        environmentPath: worktrees[0]?.path ?? null,
        branchName: worktrees[0]?.branch ?? null,
        budgetChars: cachedSettings.contextBudgetChars,
        maxMemories: cachedSettings.maxInjectedMemories,
        federatedMembers,
      });

      const effectivePreview: EffectiveInjectionPreviewDto = {
        instructions: builtPreview.instructions,
        injectedChars: builtPreview.instructions.length,
        budgetChars: cachedSettings.contextBudgetChars,
        activeOverlayCount: builtPreview.appliedOverlays.length,
        wikiConstraintCount: refreshedSnapshot?.wikiConstraints.length ?? 0,
        memoryCount: Math.min(
          cachedSettings.maxInjectedMemories,
          refreshedSnapshot?.topConstraints.length ?? 0,
        ),
        openSessionCount: refreshedSnapshot?.openSessions.length ?? 0,
      };

      return {
        project: summary,
        worktrees,
        memories,
        topics,
        ...(episodicByTier ? { episodicByTier } : {}),
        pendingCandidates,
        resolvedCandidates,
        wikiPages,
        overlays,
        skills,
        sessions,
        captures,
        effectivePreview,
        pendingWikiChangesCount,
        unresolvedConflictsCount,
      };
    },

    async searchMemory({
      projectKey,
      query,
      limit,
      type,
      status,
      tier,
      recordKind,
      topic,
      tag,
      withinFuzzyId,
      expandFuzzy,
      skipTelemetry,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        return { strategy: "unavailable", results: [] };
      }
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) {
        return { strategy: "empty", results: [] };
      }
      const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
      try {
        const resolvedStatus = status ?? "active";
        const filterOpts = {
          ...(type ? { type } : {}),
          status: resolvedStatus,
          ...(tier ? { tier } : {}),
          ...(recordKind ? { recordKind } : {}),
          ...(topic?.trim() ? { topic: topic.trim() } : {}),
          ...(tag?.trim() ? { tag: tag.trim() } : {}),
          ...(withinFuzzyId?.trim() ? { withinFuzzyId: withinFuzzyId.trim() } : {}),
        };
        if (!query.trim()) {
          const safeLimit = limit !== undefined
            ? Math.min(Math.max(1, Math.trunc(limit)), 100)
            : null;
          const items = safeLimit
            ? mem.list({ ...filterOpts, limit: safeLimit }).results
            : paginatedMemoryList(mem, filterOpts);
          return {
            strategy: "list",
            results: items.map((r) => mapMemoryRecordToDto(r)),
          };
        }
        const searched = await mem.search(query, {
          limit: limit ?? 30,
          ...filterOpts,
          ...(expandFuzzy !== undefined ? { expandFuzzy } : {}),
        });
        const mapped = searched.results.map((r) =>
          mapMemoryRecordToDto(r, { score: r.score }),
        );
        if (!skipTelemetry && upstream.knowledgeTelemetry) {
          try {
            upstream.knowledgeTelemetry.recordQueryAndHits(proj.evolve_root, {
              command: "kb_search",
              scope: "project",
              query: query.trim(),
              host: "bb",
              returnedItems: mapped.map((m) => ({
                id: m.id,
                raw_id: m.id,
                kind: "episodic",
                storage_kind: "memory",
                scope: "project",
                ...(typeof m.score === "number" ? { score: m.score } : {}),
              })),
            });
          } catch {
            // Telemetry is best-effort and must never fail user search.
          }
        }
        return {
          strategy: searched.strategy,
          results: mapped,
        };
      } finally {
        mem.close();
      }
    },

    async getMemoryDetail({ projectKey, id, trackUsage }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return null;
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return null;
      const mem = new upstream.memory.MemoryStore(dbPath, {
        readOnly: !trackUsage,
      });
      try {
        let promotionEvent: MemoryTierPromotionEventDto | null = null;
        const found = mem.get(id, {
          trackUsage: Boolean(trackUsage),
          onPromote: (ev) => {
            promotionEvent = {
              id: ev.id,
              fromTier: ev.fromTier,
              toTier: ev.toTier,
              reason: ev.reason,
              parentFuzzyIds: [...ev.parentFuzzyIds],
              archivedFuzzyIds: [...ev.archivedFuzzyIds],
              releasedMemberIds: [...ev.releasedMemberIds],
            };
          },
        });
        if (!found) return null;
        const promotedEvent = promotionEvent as MemoryTierPromotionEventDto | null;
        if (trackUsage && upstream.knowledgeTelemetry?.recordUsageEvent) {
          try {
            upstream.knowledgeTelemetry.recordUsageEvent(proj.evolve_root, {
              eventType: "read",
              knowledgeId: found.id,
              storageKind: "memory",
              storageScope: "project",
              knowledgeKind: "episodic",
            });
          } catch {
            // Usage telemetry is best-effort.
          }
        }
        if (promotedEvent && upstream.knowledgeTelemetry?.recordLineageEdge) {
          for (const parentId of promotedEvent.parentFuzzyIds) {
            if (parentId === promotedEvent.id) continue;
            try {
              upstream.knowledgeTelemetry.recordLineageEdge(proj.evolve_root, {
                fromId: parentId,
                fromKind: "memory",
                toId: promotedEvent.id,
                toKind: "memory",
                relation: "promotes_tier",
                scope: "project",
                rationale: `Promoted ${promotedEvent.fromTier} -> ${promotedEvent.toTier} on ${promotedEvent.reason}`,
              });
            } catch {
              // Lineage telemetry is best-effort.
            }
          }
        }
        const fuzzyMembers =
          found.recordKind === "fuzzy"
            ? mem
                .getFuzzyMembers(found.id, { state: "all", includeRecords: true })
                .map((m) => ({
                  fuzzyId: m.fuzzyId,
                  memberId: m.memberId,
                  state: m.state,
                  addedAt: m.addedAt,
                  ...(m.promotedAt ? { promotedAt: m.promotedAt } : {}),
                  ...(m.member ? { member: mapMemoryRecordToDto(m.member) } : {}),
                }))
            : [];
        const parentIds = mem.getParentFuzzyIds(found.id, "all");
        const parents = parentIds
          .map((pid) => mem.getExact(pid))
          .filter((item): item is NonNullable<typeof item> => Boolean(item))
          .map((item) => mapMemoryRecordToDto(item));
        const rawUsage = mem.getUsage(found.id);
        const usage = rawUsage
          ? {
              searchHits: rawUsage.searchHits ?? 0,
              readCount: rawUsage.readCount ?? 0,
              helpfulCount: rawUsage.helpfulCount ?? 0,
              ineffectiveCount: rawUsage.ineffectiveCount ?? 0,
              conflictCount: rawUsage.conflictCount ?? 0,
              lastReadAt: rawUsage.lastReadAt ?? null,
              lastFeedbackAt: rawUsage.lastFeedbackAt ?? null,
            }
          : null;
        const history = mem.history(found.id).map((h) => ({
          id: h.id,
          version: h.version,
          content: h.content,
          type: h.type,
          scene: h.scene,
          session: h.session,
          priority: h.priority,
          updatedAt: h.updatedAt,
          archivedAt: h.archivedAt,
          reason: h.reason,
        }));
        const sources = mem.sources(found.id).map((s) => ({
          id: s.id,
          content: s.content,
          role: s.role,
          timestamp: s.timestamp,
          session: s.session,
        }));
        const mapEdge = (edge: {
          id: string;
          from_id: string;
          from_kind: "memory" | "wiki";
          to_id: string;
          to_kind: "memory" | "wiki";
          relation: string;
          scope: "project" | "global";
          rationale?: string;
          created_at: string;
        }): KnowledgeLineageEdgeDto => ({
          id: edge.id,
          fromId: edge.from_id,
          fromKind: edge.from_kind,
          toId: edge.to_id,
          toKind: edge.to_kind,
          relation: edge.relation,
          scope: edge.scope,
          rationale: edge.rationale ?? null,
          createdAt: edge.created_at,
        });
        const rawLineage = upstream.knowledgeTelemetry
          ? upstream.knowledgeTelemetry.getKnowledgeLineage(proj.evolve_root, found.id)
          : null;
        if (promotedEvent) {
          syncCache.refreshProject({ projectKey, store, upstream });
          publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
            promotedMemoryId: promotedEvent.id,
          });
        }
        return {
          record: mapMemoryRecordToDto(found),
          fuzzyMembers,
          parents,
          usage,
          history,
          sources,
          lineage: {
            consolidates: (rawLineage?.consolidates ?? []).map(mapEdge),
            consolidatedInto: (rawLineage?.consolidated_into ?? []).map(mapEdge),
            tierPromotions: (rawLineage?.tier_promotions ?? []).map(mapEdge),
            supersedes: (rawLineage?.supersedes ?? []).map(mapEdge),
            supersededBy: (rawLineage?.superseded_by ?? []).map(mapEdge),
          },
          promotion: promotedEvent,
        };
      } finally {
        mem.close();
      }
    },

    async listMemoryTopics(projectKey) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return [];
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return [];
      const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
      try {
        if (typeof mem.listTopics !== "function") return [];
        return mem.listTopics().map((t) => ({
          topic: t.topic,
          total: t.total,
          hot: t.hot,
          warm: t.warm,
          fuzzy: t.fuzzy,
          deep: t.deep,
          keywords: [...t.keywords],
          fuzzyIds: [...t.fuzzyIds],
        }));
      } finally {
        mem.close();
      }
    },

    async consolidateMemories({
      projectKey,
      mode = "auto",
      dryRun = false,
      forceFold,
      upgradeExtractiveWithLlm,
      minClusterSize,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream?.memoryConsolidate) {
        throw new Error(
          upstreamErrorMsg ??
            "Upstream memory-consolidate module is unavailable in this build.",
        );
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const worktrees = store.listWorktrees(projectKey);
        const primaryEnvId = worktrees[0]?.environmentId ?? null;
        const canBuildLlm =
          !dryRun &&
          (mode === "llm" || (mode === "auto" && Boolean(upgradeExtractiveWithLlm))) &&
          Boolean(proj.bb_project_id) &&
          Boolean(cachedSettings.extractorProviderId) &&
          Boolean(cachedSettings.extractorModel);
        const llm = canBuildLlm && proj.bb_project_id
          ? createBbHiddenThreadLlmClient({
              bb,
              projectId: proj.bb_project_id,
              environmentId: primaryEnvId,
              providerId: cachedSettings.extractorProviderId,
              model: cachedSettings.extractorModel,
              reasoningLevel: cachedSettings.extractorReasoningLevel,
            })
          : undefined;
        const rawReport = await upstream.memoryConsolidate.consolidateMemories(
          mem,
          {
            mode,
            dryRun,
            ...(forceFold !== undefined ? { forceFold } : {}),
            ...(upgradeExtractiveWithLlm !== undefined
              ? { upgradeExtractiveWithLlm }
              : {}),
            ...(minClusterSize !== undefined ? { minClusterSize } : {}),
            ...(llm ? { llm } : {}),
            telemetryRoot: proj.evolve_root,
            scope: "project",
          },
        );
        const compactSummary =
          upstream.memoryConsolidate.renderConsolidateCompact(rawReport);
        if (!dryRun) {
          syncCache.refreshProject({ projectKey, store, upstream });
          publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
            consolidated: true,
          });
        }
        return {
          mode: rawReport.mode,
          effectiveMode: rawReport.effective_mode,
          dryRun: rawReport.dry_run,
          generatedAt: rawReport.generated_at,
          compactSummary,
          summary: {
            scannedAtomic: rawReport.summary.scanned_atomic,
            classifiedUpdated: rawReport.summary.classified_updated,
            demotedToWarm: rawReport.summary.demoted_to_warm,
            foldCandidates: rawReport.summary.fold_candidates,
            skippedConflicts: rawReport.summary.skipped_conflicts,
            fuzzyCreated: rawReport.summary.fuzzy_created,
            fuzzyUpdated: rawReport.summary.fuzzy_updated,
            fuzzyUpgradedLlm: rawReport.summary.fuzzy_upgraded_llm,
            membersFolded: rawReport.summary.members_folded,
            multiAssignedMembers: rawReport.summary.multi_assigned_members,
          },
          actions: rawReport.actions.map((a) => ({
            action: a.action,
            fuzzyId: a.fuzzyId,
            topic: a.topic,
            tags: [...a.tags],
            synthesisMode: a.synthesisMode,
            memberIds: [...a.memberIds],
            addedMemberIds: [...a.addedMemberIds],
            summaryPreview: a.summaryPreview,
            ...(a.fallbackReason ? { fallbackReason: a.fallbackReason } : {}),
          })),
          demotedIds: [...rawReport.demoted_ids],
          skippedConflictIds: [...rawReport.skipped_conflict_ids],
          llmConflictsDetected: rawReport.llm_conflicts_detected.map((c) => ({
            fuzzyTopic: c.fuzzy_topic,
            memberIds: [...c.member_ids],
          })),
        };
      } finally {
        mem.close();
      }
    },

    async addMemory({ projectKey, content, type, priority, scene, session, topic, tags, tier }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const existingClusters =
          typeof mem.listClusters === "function" ? mem.listClusters("active") : [];
        const dynamicClass =
          (!topic || !tags?.length) && upstream.memoryConsolidate
            ? upstream.memoryConsolidate.classifyMemoryDynamic(
                { content, scene, type },
                existingClusters,
              )
            : null;
        const resolvedTopic = topic?.trim() || dynamicClass?.topic;
        const resolvedTags = tags?.length ? tags : dynamicClass?.tags;
        const rec = await mem.put({
          content,
          type,
          priority,
          scene,
          session: session ?? projectKey,
          ...(resolvedTopic ? { topic: resolvedTopic } : {}),
          ...(resolvedTags?.length ? { tags: resolvedTags } : {}),
          ...(tier ? { tier } : {}),
        });
        if (cachedSettings.autoConsolidateOnWrite && upstream.memoryConsolidate) {
          try {
            await upstream.memoryConsolidate.maybeAutoConsolidate(mem, {
              telemetryRoot: proj.evolve_root,
              scope: "project",
              throttleKey: `${proj.evolve_root}:project`,
            });
          } catch {
            // Non-fatal online auto-consolidation.
          }
        }
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return mapMemoryRecordToDto(mem.getExact(rec.id) ?? rec);
      } finally {
        mem.close();
      }
    },

    async updateMemoryStatus({ projectKey, id, status }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return false;
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return false;
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const ok =
          status === "deleted"
            ? mem.delete(id)
            : Boolean(await mem.update(id, { status }));
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return ok;
      } finally {
        mem.close();
      }
    },

    async updateMemory({
      projectKey,
      id,
      content,
      type,
      priority,
      status,
      topic,
      tags,
      tier,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return null;
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const patch: Record<string, unknown> = {};
        if (content !== undefined) patch.content = content.trim();
        if (type !== undefined) patch.type = type;
        if (priority !== undefined) patch.priority = priority;
        if (status !== undefined) patch.status = status;
        let current =
          Object.keys(patch).length > 0 ? await mem.update(id, patch) : mem.getExact(id);
        if (!current) return null;
        if (topic !== undefined || tags !== undefined) {
          current = mem.updateClassification(current.id, {
            ...(topic !== undefined ? { topic } : {}),
            ...(tags !== undefined ? { tags } : {}),
          }) ?? current;
        }
        if (tier !== undefined && tier !== current.tier) {
          current = mem.setTier(current.id, tier) ?? current;
        }
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return mapMemoryRecordToDto(current);
      } finally {
        mem.close();
      }
    },

    async updateMemoryClassification({ projectKey, id, topic, tags }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return null;
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return null;
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const updated = mem.updateClassification(id, { topic, tags });
        if (!updated) return null;
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return mapMemoryRecordToDto(updated);
      } finally {
        mem.close();
      }
    },

    async setMemoryTier({ projectKey, id, tier, cooldownDays }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return null;
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) return null;
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const before = mem.getExact(id);
        const updated = mem.setTier(
          id,
          tier,
          cooldownDays !== undefined ? { cooldownDays } : undefined,
        );
        if (!updated) return null;
        if (
          before &&
          before.tier !== updated.tier &&
          upstream.knowledgeTelemetry?.recordLineageEdge
        ) {
          try {
            upstream.knowledgeTelemetry.recordLineageEdge(proj.evolve_root, {
              fromId: before.id,
              fromKind: "memory",
              toId: updated.id,
              toKind: "memory",
              relation: "promotes_tier",
              scope: "project",
              rationale: `Manual tier adjustment ${before.tier} -> ${updated.tier}`,
            });
          } catch {
            // Non-fatal telemetry failure.
          }
        }
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return mapMemoryRecordToDto(updated);
      } finally {
        mem.close();
      }
    },

    async recordMemoryFeedback({ projectKey, id, outcome, evidence }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        return { ok: false, promotion: null, record: null };
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) {
        return { ok: false, promotion: null, record: null };
      }
      const mem = new upstream.memory.MemoryStore(dbPath);
      try {
        const existing = mem.getExact(id) ?? mem.get(id, { trackUsage: false });
        if (!existing) {
          return { ok: false, promotion: null, record: null };
        }
        const promotionRaw = mem.recordFeedback(existing.id, outcome);
        const promotion: MemoryTierPromotionEventDto | null = promotionRaw
          ? {
              id: promotionRaw.id,
              fromTier: promotionRaw.fromTier,
              toTier: promotionRaw.toTier,
              reason: promotionRaw.reason,
              parentFuzzyIds: [...promotionRaw.parentFuzzyIds],
              archivedFuzzyIds: [...promotionRaw.archivedFuzzyIds],
              releasedMemberIds: [...promotionRaw.releasedMemberIds],
            }
          : null;
        if (upstream.knowledgeTelemetry) {
          try {
            if (upstream.knowledgeTelemetry.recordUsageEvent) {
              upstream.knowledgeTelemetry.recordUsageEvent(proj.evolve_root, {
                eventType: "feedback",
                knowledgeId: existing.id,
                storageKind: "memory",
                storageScope: "project",
                knowledgeKind: "episodic",
                outcome,
                ...(evidence?.length ? { evidence } : {}),
              });
            }
            if (promotion && upstream.knowledgeTelemetry.recordLineageEdge) {
              for (const parentId of promotion.parentFuzzyIds) {
                if (parentId === existing.id) continue;
                upstream.knowledgeTelemetry.recordLineageEdge(proj.evolve_root, {
                  fromId: parentId,
                  fromKind: "memory",
                  toId: existing.id,
                  toKind: "memory",
                  relation: "promotes_tier",
                  scope: "project",
                  rationale: `Promoted ${promotion.fromTier} -> ${promotion.toTier} on feedback:${outcome}`,
                });
              }
            }
          } catch {
            // Best-effort lineage edge recording.
          }
        }
        const refreshedRecord = mem.getExact(existing.id);
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
          feedbackMemoryId: existing.id,
        });
        return {
          ok: true,
          promotion,
          record: refreshedRecord ? mapMemoryRecordToDto(refreshedRecord) : null,
        };
      } finally {
        mem.close();
      }
    },

    async promoteMemory({ projectKey, id, target, title }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      if (!existsSync(dbPath)) {
        throw new Error("Memory store has not been initialized yet.");
      }
      const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
      const existing = (() => {
        try {
          return mem.get(id, { trackUsage: false });
        } finally {
          mem.close();
        }
      })();
      if (!existing) {
        throw new Error(`Memory record not found: ${id}`);
      }
      const resolvedTitle =
        title?.trim() ||
        existing.content.split(/[\n。!?]/u)[0]?.slice(0, 64) ||
        `工作记忆晋升 (${existing.type})`;

      if (target === "overlay") {
        const res = upsertRuleOverlay(proj.evolve_root, {
          title: resolvedTitle,
          content: existing.content,
          enabled: true,
          priority: Math.min(100, Math.max(50, existing.priority * 10)),
        });
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
        return {
          ok: true,
          detail: `已升格为 Rule Overlay (${res.item.title})`,
        };
      }

      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const mode = existing.type === "constraint" ? "constraint" : "reference";
      if (upstream.wikiChange) {
        const ascii = resolvedTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/gu, "-")
          .replace(/^-+|-+$/gu, "")
          .slice(0, 36);
        const hash = createHash("sha256")
          .update(`${resolvedTitle}:${existing.id}`)
          .digest("hex")
          .slice(0, 8);
        const entryId = ascii ? `entries/${ascii}-${hash}` : `entries/mem-${hash}`;
        const staged = upstream.wikiChange.proposeWikiChange(
          wiki,
          {
            operation: "create",
            entry: entryId,
            title: resolvedTitle,
            mode,
            body: existing.content,
          },
          [`memory:${existing.id}`],
        );
        upstream.wikiChange.applyWikiChange(wiki, staged.id);
      } else if (upstream.kb) {
        const kbStore = new upstream.kb.KnowledgeStore([{ scope: "project", wiki }]);
        await kbStore.add(
          {
            kind: mode,
            title: resolvedTitle,
            content: existing.content,
            sources: [`memory:${existing.id}`],
          },
          { scope: "project", apply: true },
        );
      } else {
        throw new Error(
          "Upstream Wiki governance module is unavailable in this self-evolving-workflow build.",
        );
      }
      commitExternalRootChanges(
        proj.evolve_root,
        `docs(wiki): promote memory ${existing.id}`,
      );
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
      return {
        ok: true,
        detail: `已沉淀至外置 Wiki (${resolvedTitle})`,
      };
    },

    async resolveCandidate({
      projectKey,
      candidateId,
      action,
      overrideTitle,
      overrideContent,
      targetProjectKey,
    }) {
      getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      const existing = store.getCandidate(candidateId);
      if (!existing || existing.projectKey !== projectKey) {
        throw new Error(`Candidate ${candidateId} not found on ${projectKey}`);
      }
      const effectiveTargetKey =
        targetProjectKey && action !== "reject" ? targetProjectKey : projectKey;
      const targetProj = getMustProject(effectiveTargetKey);

      ensureExternalEvolveRoot({
        evolveRoot: targetProj.evolve_root,
        pluginRoot,
        upstream,
      });
      const updated = await resolveCandidateAction({
        store,
        upstream,
        candidateId,
        evolveRoot: targetProj.evolve_root,
        projectKey: targetProj.project_key,
        action,
        overrideTitle,
        overrideContent,
        autoConsolidateOnWrite: cachedSettings.autoConsolidateOnWrite,
      });
      syncCache.refreshProject({ projectKey, store, upstream });
      if (effectiveTargetKey !== projectKey) {
        syncCache.refreshProject({
          projectKey: effectiveTargetKey,
          store,
          upstream,
        });
        publishProjectChange(EVOLVE_STATE_CHANNEL, effectiveTargetKey, {
          promotedFrom: projectKey,
          candidateId,
        });
      }
      publishProjectChange(EVOLVE_CANDIDATE_CHANNEL, projectKey, { candidateId });
      return updated;
    },

    async batchResolveCandidates({
      projectKey,
      candidateIds,
      action,
      targetProjectKey,
    }) {
      getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      const effectiveTargetKey =
        targetProjectKey && action !== "reject" ? targetProjectKey : projectKey;
      const targetProj = getMustProject(effectiveTargetKey);
      if (action !== "reject") {
        ensureExternalEvolveRoot({
          evolveRoot: targetProj.evolve_root,
          pluginRoot,
          upstream,
        });
      }

      let resolvedCount = 0;
      const failedIds: string[] = [];
      for (const candidateId of candidateIds) {
        try {
          const existing = store.getCandidate(candidateId);
          if (!existing || existing.projectKey !== projectKey || existing.status !== "pending") {
            failedIds.push(candidateId);
            continue;
          }
          await resolveCandidateAction({
            store,
            upstream,
            candidateId,
            evolveRoot: targetProj.evolve_root,
            projectKey: targetProj.project_key,
            action,
            autoConsolidateOnWrite: cachedSettings.autoConsolidateOnWrite,
          });
          resolvedCount += 1;
        } catch {
          failedIds.push(candidateId);
        }
      }

      syncCache.refreshProject({ projectKey, store, upstream });
      if (effectiveTargetKey !== projectKey) {
        syncCache.refreshProject({
          projectKey: effectiveTargetKey,
          store,
          upstream,
        });
        publishProjectChange(EVOLVE_STATE_CHANNEL, effectiveTargetKey, {
          promotedFrom: projectKey,
        });
      }
      publishProjectChange(EVOLVE_CANDIDATE_CHANNEL, projectKey, {
        batchResolved: resolvedCount,
      });
      return { resolvedCount, failedIds };
    },

    async clearPendingCandidates(projectKey) {
      getMustProject(projectKey);
      const clearedCount = store.rejectAllPendingCandidates(projectKey);
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_CANDIDATE_CHANNEL, projectKey, { clearedCount });
      return clearedCount;
    },

    async cleanupPendingBacklog({ projectKey, mode }) {
      const targetProjects = projectKey
        ? [getMustProject(projectKey)]
        : store.listProjects();
      const upstream = await getUpstream();
      const now = Date.now();
      let scannedCount = 0;
      let rejectedCount = 0;
      let keptCount = 0;
      let dirtySnapshotCount = 0;
      let idleNoiseCount = 0;
      let duplicateCount = 0;
      const affectedProjects: string[] = [];

      for (const proj of targetProjects) {
        const pending = store.listCandidates({
          projectKey: proj.project_key,
          status: "pending",
          limit: 5000,
        });
        if (pending.length === 0) continue;
        scannedCount += pending.length;

        const archivedAtByThreadId =
          mode === "clear_idle"
            ? store.listArchivedCaptureTimestampsByThread(proj.project_key)
            : undefined;
        const activeMemoryTexts: string[] = [];
        if (mode !== "clear_all" && upstream && existsSync(proj.evolve_root)) {
          const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
          if (existsSync(dbPath)) {
            const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
            try {
              for (const r of mem.list({ status: "active", limit: 100 }).results) {
                activeMemoryTexts.push(r.content);
              }
            } finally {
              mem.close();
            }
          }
        }

        const plan = planPendingBacklogCleanup({
          pending,
          mode,
          archivedAtByThreadId,
          activeMemoryTexts,
        });
        const updated = store.bulkUpdateCandidateStatus(
          plan.rejectIds,
          "rejected",
          now,
        );
        rejectedCount += updated;
        keptCount += plan.keepIds.length;
        dirtySnapshotCount += plan.dirtySnapshotCount;
        idleNoiseCount += plan.idleNoiseCount;
        duplicateCount += plan.duplicateCount;

        if (updated > 0) {
          affectedProjects.push(proj.project_key);
          syncCache.refreshProject({
            projectKey: proj.project_key,
            store,
            upstream,
          });
          publishProjectChange(EVOLVE_CANDIDATE_CHANNEL, proj.project_key, {
            cleanupMode: mode,
            rejectedCount: updated,
          });
        }
      }

      return {
        mode,
        scannedCount,
        rejectedCount,
        keptCount,
        dirtySnapshotCount,
        idleNoiseCount,
        duplicateCount,
        affectedProjects,
      };
    },

    async getWikiPage(projectKey, id) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) return null;
      const pages = upstream.wiki.readWikiPages(proj.evolve_root, false);
      const found = pages.find((p) => p.id === id);
      if (!found) return null;
      const backlinks = pages
        .filter(
          (p) =>
            p.id !== found.id &&
            p.links.some((link) => link === found.id || link === `wiki/${found.id}.md`),
        )
        .map((p) => p.id);

      let pendingChanges: WikiChangeItemDto[] = [];
      if (upstream.wikiChange) {
        try {
          const wiki = new upstream.wiki.Wiki(proj.evolve_root);
          pendingChanges = upstream.wikiChange
            .listWikiChanges(wiki, { entry: found.id })
            .filter((ch) => ch.state !== "applied")
            .map((ch) => ({
              id: ch.id,
              entry: ch.entry,
              operation: ch.operation,
              state: ch.state === "applied" ? "applied" : "pending",
              before: ch.before,
              after: ch.after,
              beforeSha256: ch.baseline_sha256,
              afterSha256: ch.result_sha256,
              patch: buildUnifiedDiffPatch({
                filePath: `wiki/${ch.entry}.md`,
                before: ch.before,
                after: ch.after,
              }),
              sources: ch.sources,
              appliedAt: ch.applied_at ?? null,
            }));
        } catch {
          pendingChanges = [];
        }
      }

      return {
        id: found.id,
        title: found.title,
        type: found.type,
        path: found.path,
        snippet: found.snippet || found.body.slice(0, 180),
        updatedAt: found.updatedAt,
        tags: found.tags,
        links: found.links,
        sources: found.sources,
        body: found.body,
        backlinks,
        pendingChanges,
      };
    },

    async upsertWikiPage({ projectKey, title, content, kind, categories }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      if (!upstream.kb) {
        throw new Error("Upstream KnowledgeStore module is unavailable in this self-evolving-workflow version");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const kbStore = new upstream.kb.KnowledgeStore([{ scope: "project", wiki }]);
      await kbStore.add(
        {
          kind,
          title,
          content,
          ...(categories ? { categories } : {}),
          sources: ["bb-workbench"],
        },
        { scope: "project", apply: true },
      );
      commitExternalRootChanges(proj.evolve_root, `docs(wiki): update ${title}`);
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
      return upstream.wiki.readWikiPages(proj.evolve_root, false).map((p) => ({
        id: p.id,
        title: p.title,
        type: p.type,
        path: p.path,
        snippet: p.snippet || p.body.slice(0, 180),
        updatedAt: p.updatedAt,
        tags: p.tags,
        links: p.links,
        sources: p.sources,
      }));
    },

    async rebuildAndLintWiki(projectKey) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const built = wiki.build();
      const lint = upstream.knowledgeLint
        ? upstream.knowledgeLint.lintKnowledge({
            root: proj.evolve_root,
            scope: "project",
            layers: [{ scope: "project", wiki }],
          })
        : null;
      const lintReportText =
        lint && upstream.knowledgeLint
          ? upstream.knowledgeLint.renderKbLintCompact(lint)
          : "KnowledgeLint capability unavailable; Wiki index rebuilt.";
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
      return {
        pages: built.pages,
        edges: built.edges,
        lintFindingsCount: lint?.findings.length ?? 0,
        lintReportText,
      };
    },

    async proposeWikiChange({
      projectKey,
      operation,
      entry,
      title,
      mode,
      body,
      evidence,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      if (!upstream.wikiChange) {
        throw new Error(
          "Upstream wiki-change governance module is unavailable in this self-evolving-workflow version.",
        );
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const normalizedEntry = entry.startsWith("entries/")
        ? entry
        : `entries/${entry.replace(/^\/+/u, "")}`;
      const draft: Record<string, unknown> = {
        operation,
        entry: normalizedEntry,
        ...(title !== undefined ? { title } : {}),
        ...(mode !== undefined ? { mode } : {}),
        ...(body !== undefined ? { body } : {}),
      };
      const staged = upstream.wikiChange.proposeWikiChange(
        wiki,
        draft,
        evidence && evidence.length > 0 ? evidence : ["manual:bb-workbench"],
      );
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
        wikiChangeProposed: staged.id,
      });
      return {
        id: staged.id,
        entry: staged.entry,
        operation: staged.operation,
        state: staged.state === "applied" ? "applied" : "pending",
        before: staged.before,
        after: staged.after,
        beforeSha256: staged.baseline_sha256,
        afterSha256: staged.result_sha256,
        patch: buildUnifiedDiffPatch({
          filePath: `wiki/${staged.entry}.md`,
          before: staged.before,
          after: staged.after,
        }),
        sources: staged.sources,
        appliedAt: staged.applied_at ?? null,
      };
    },

    async applyWikiChange({ projectKey, changeId, expectedBaselineSha256 }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      if (!upstream.wikiChange) {
        throw new Error(
          "Upstream wiki-change governance module is unavailable in this self-evolving-workflow version.",
        );
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      if (expectedBaselineSha256 !== undefined) {
        const current = upstream.wikiChange.listWikiChanges(wiki, { id: changeId })[0];
        if (!current) {
          throw new Error(`Wiki change proposal not found: ${changeId}`);
        }
        if (current.baseline_sha256 !== expectedBaselineSha256) {
          throw new Error(
            `基线 SHA-256 已变化，请重新刷新草案后再应用 (${changeId})`,
          );
        }
      }
      const applied = upstream.wikiChange.applyWikiChange(wiki, changeId);
      commitExternalRootChanges(
        proj.evolve_root,
        `docs(wiki): apply proposal ${applied.id} (${applied.entry})`,
      );
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
        wikiChangeApplied: applied.id,
      });
      return {
        change: {
          id: applied.id,
          entry: applied.entry,
          operation: applied.operation,
          state: "applied",
          before: applied.before,
          after: applied.after,
          beforeSha256: applied.baseline_sha256,
          afterSha256: applied.result_sha256,
          patch: buildUnifiedDiffPatch({
            filePath: `wiki/${applied.entry}.md`,
            before: applied.before,
            after: applied.after,
          }),
          sources: applied.sources,
          appliedAt: applied.applied_at ?? new Date().toISOString(),
        },
        replayed: applied.replayed,
      };
    },

    async getKnowledgeHealth({ projectKey, syncLint }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const memPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      const mem = existsSync(memPath)
        ? new upstream.memory.MemoryStore(memPath, { readOnly: true })
        : undefined;
      const layers = [{ scope: "project" as const, wiki, ...(mem ? { memory: mem } : {}) }];

      try {
        const lint = upstream.knowledgeLint
          ? upstream.knowledgeLint.lintKnowledge({
              root: proj.evolve_root,
              scope: "project",
              layers,
            })
          : null;

        if (syncLint && lint && upstream.knowledgeTelemetry) {
          upstream.knowledgeTelemetry.syncLintConflicts(proj.evolve_root, lint);
        }

        const analytics = upstream.knowledgeTelemetry
          ? upstream.knowledgeTelemetry.computeKnowledgeAnalytics({
              root: proj.evolve_root,
              scope: "project",
              layers,
            })
          : null;

        const rawConflicts = upstream.knowledgeTelemetry
          ? upstream.knowledgeTelemetry.listConflicts(proj.evolve_root, {
              status: "all",
              limit: 100,
            })
          : [];

        const pendingWikiChanges: WikiChangeItemDto[] = upstream.wikiChange
          ? upstream.wikiChange
              .listWikiChanges(wiki)
              .filter((ch) => ch.state !== "applied")
              .map((ch) => ({
                id: ch.id,
                entry: ch.entry,
                operation: ch.operation,
                state: "pending",
                before: ch.before,
                after: ch.after,
                beforeSha256: ch.baseline_sha256,
                afterSha256: ch.result_sha256,
                patch: buildUnifiedDiffPatch({
                  filePath: `wiki/${ch.entry}.md`,
                  before: ch.before,
                  after: ch.after,
                }),
                sources: ch.sources,
                appliedAt: ch.applied_at ?? null,
              }))
          : [];

        let exporters: Array<{ name: string; description: string | null }> = [
          { name: "json", description: "Standard evolve-kb-export/1.0 JSON IR snapshot" },
          { name: "markdown", description: "Incremental Markdown bundle with manifest" },
        ];
        if (upstream.knowledgeExport) {
          try {
            const discovered = await upstream.knowledgeExport.discoverExporterAdapters(
              proj.evolve_root,
            );
            exporters = [...discovered.values()].map((a) => ({
              name: a.name,
              description: a.description ?? null,
            }));
          } catch {
            // Keep builtin fallback list
          }
        }

        return {
          generatedAt: analytics?.generated_at ?? new Date().toISOString(),
          totalQueries: analytics?.queries.total ?? 0,
          zeroHitQueriesCount: analytics?.queries.zero_hit_total ?? 0,
          truncatedQueriesCount: analytics?.queries.truncated_total ?? 0,
          wikiFreshnessAvg: lint?.freshness.wiki_avg ?? 1,
          episodicFreshnessAvg: lint?.freshness.episodic_avg ?? 1,
          feedback: {
            total: analytics?.feedback.total ?? 0,
            adopted: analytics?.feedback.adopted ?? 0,
            helpful: analytics?.feedback.helpful ?? 0,
            ineffective: analytics?.feedback.ineffective ?? 0,
            conflict: analytics?.feedback.conflict ?? 0,
          },
          lintSummary: {
            p0: lint?.summary.p0 ?? 0,
            p1: lint?.summary.p1 ?? 0,
            p2: lint?.summary.p2 ?? 0,
            wikiActive: lint?.summary.wiki_active ?? 0,
            episodicActive: lint?.summary.episodic_total ?? 0,
            episodicTotal: lint?.summary.episodic_total ?? 0,
            episodicHot: lint?.summary.episodic_hot ?? 0,
            episodicWarm: lint?.summary.episodic_warm ?? 0,
            episodicFuzzy: lint?.summary.episodic_fuzzy ?? 0,
            episodicDeep: lint?.summary.episodic_deep ?? 0,
          },
          topQueries: (analytics?.queries.top_queries ?? []).slice(0, 12).map((q) => ({
            query: q.query,
            count: q.count,
            avgHits: q.avg_hits,
            zeroHits: q.zero_hits,
            lastSeen: q.last_seen,
          })),
          zeroHitQueries: (analytics?.queries.zero_hit_queries ?? [])
            .slice(0, 12)
            .map((q) => ({
              query: q.query,
              count: q.count,
              lastSeen: q.last_seen,
            })),
          hotspots: (analytics?.items.hotspots ?? []).slice(0, 12).map((item) => ({
            id: item.id,
            kind: item.kind,
            title: item.title,
            searchHits: item.search_hits,
            readCount: item.read_count,
            freshness: item.freshness,
          })),
          lintFindings: (lint?.findings ?? []).slice(0, 60).map((f) => ({
            id: f.id,
            severity: f.severity,
            category: f.category,
            message: f.evidence,
            suggestedAction: f.suggested_action,
            targets: [...f.targets],
          })),
          conflicts: rawConflicts.map((cf) => ({
            conflictId: cf.conflict_id,
            leftId: cf.left_id,
            rightId: cf.right_id,
            leftKind: cf.left_kind,
            rightKind: cf.right_kind,
            relation: cf.relation,
            reason: cf.reason,
            score: cf.score,
            detectedBy: cf.detected_by,
            status: cf.status,
            evidence: [...cf.evidence],
            resolutionRationale: cf.resolution_rationale ?? null,
            detectedAt: cf.detected_at,
            resolvedAt: cf.resolved_at ?? null,
          })),
          pendingWikiChanges,
          exporters,
        };
      } finally {
        mem?.close();
      }
    },

    async resolveConflict({ projectKey, conflictId, status, rationale }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream?.knowledgeTelemetry) {
        throw new Error("Upstream knowledge-telemetry module is unavailable.");
      }
      const updated = upstream.knowledgeTelemetry.resolveConflictById(
        proj.evolve_root,
        conflictId,
        {
          status,
          ...(rationale?.trim() ? { rationale: rationale.trim() } : {}),
        },
      );
      if (!updated) {
        throw new Error(`Conflict not found: ${conflictId}`);
      }
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey, {
        conflictResolved: conflictId,
      });
      return {
        conflictId: updated.conflict_id,
        leftId: updated.left_id,
        rightId: updated.right_id,
        leftKind: updated.left_kind,
        rightKind: updated.right_kind,
        relation: updated.relation,
        reason: updated.reason,
        score: updated.score,
        detectedBy: updated.detected_by,
        status: updated.status,
        evidence: [...updated.evidence],
        resolutionRationale: updated.resolution_rationale ?? null,
        detectedAt: updated.detected_at,
        resolvedAt: updated.resolved_at ?? null,
      };
    },

    async exportKnowledge({
      projectKey,
      target = "json",
      dryRun = true,
      includeDeprecated = false,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream?.knowledgeExport) {
        throw new Error("Upstream knowledge-export module is unavailable.");
      }
      ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      const wiki = new upstream.wiki.Wiki(proj.evolve_root);
      const memPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
      const mem = existsSync(memPath)
        ? new upstream.memory.MemoryStore(memPath, { readOnly: true })
        : undefined;
      const layers = [{ scope: "project" as const, wiki, ...(mem ? { memory: mem } : {}) }];

      try {
        const bundle = upstream.knowledgeExport.buildKnowledgeExportBundle({
          root: proj.evolve_root,
          scope: "project",
          layers,
          includeDeprecated,
        });

        const exportsRoot = path.join(proj.evolve_root, "exports");
        if (dryRun) {
          const rawPreview = JSON.stringify(bundle, null, 2);
          return {
            dryRun: true,
            target,
            outputPath: null,
            entryCount: bundle.entries.length,
            summary: `预演完成：将导出 ${bundle.entries.length} 条知识记录（目标适配器：${target}，仅预览未落盘）`,
            previewText: rawPreview.slice(0, 24_000),
          };
        }

        mkdirSync(exportsRoot, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/gu, "-").slice(0, 19);
        if (target === "json") {
          const outFile = path.join(exportsRoot, `knowledge-ir-${stamp}.json`);
          const rawJson = `${JSON.stringify(bundle, null, 2)}\n`;
          writeFileSync(outFile, rawJson, "utf8");
          return {
            dryRun: false,
            target,
            outputPath: outFile,
            entryCount: bundle.entries.length,
            summary: `已导出 ${bundle.entries.length} 条记录至外置 JSON 文件`,
            previewText: rawJson.slice(0, 24_000),
          };
        }

        const outDir = path.join(exportsRoot, `${target}-${stamp}`);
        const report = await upstream.knowledgeExport.runKnowledgeExport(bundle, {
          root: proj.evolve_root,
          target,
          targetProfile: target,
          out: outDir,
          dryRun: false,
          force: false,
          includeDeprecated,
        });
        const reportText = JSON.stringify(report, null, 2);
        return {
          dryRun: false,
          target,
          outputPath: outDir,
          entryCount: bundle.entries.length,
          summary: `已完成 ${target} 增量导出（新建 ${report.summary.created} · 更新 ${report.summary.updated_content + report.summary.updated_props} · 跳过 ${report.summary.skipped}）`,
          previewText: reportText.slice(0, 24_000),
        };
      } finally {
        mem?.close();
      }
    },

    async upsertRuleOverlay({
      projectKey,
      id,
      title,
      content,
      enabled,
      priority,
      scopePaths,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (upstream) {
        ensureExternalEvolveRoot({ evolveRoot: proj.evolve_root, pluginRoot, upstream });
      }
      const res = upsertRuleOverlay(proj.evolve_root, {
        id,
        title,
        content,
        enabled,
        priority,
        scopePaths,
      });
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
      return { overlays: res.overlays, commit: res.commit };
    },

    async deleteRuleOverlay(projectKey, id) {
      const proj = getMustProject(projectKey);
      const res = removeRuleOverlay(proj.evolve_root, id);
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, projectKey);
      return { overlays: res.overlays, deleted: res.deleted };
    },

    async createWorkflowSession({ projectKey, objective, definitionOfDone, command }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream) {
        throw new Error(upstreamErrorMsg ?? "Upstream core is not loaded");
      }
      if (!upstream.workflowRuntime) {
        throw new Error("Upstream WorkflowStore module is unavailable in this self-evolving-workflow version");
      }
      const headCommit = ensureExternalEvolveRoot({
        evolveRoot: proj.evolve_root,
        pluginRoot,
        upstream,
      });
      // Validate skill binds cleanly against our external private Git repo!
      if (upstream.workflowSkills) {
        try {
          upstream.workflowSkills.bindWorkflowSkill(
            proj.evolve_root,
            command,
            headCommit,
          );
        } catch {
          // Allow generic session creation even when custom command falls outside fixed list
        }
      }
      const wfStore = new upstream.workflowRuntime.WorkflowStore(proj.evolve_root);
      try {
        const sessionId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const stepId = `step_${command.replace(/[^a-z0-9]+/giu, "_")}`;
        wfStore.open(
          sessionId,
          objective,
          definitionOfDone,
          [{ id: stepId, command, args: [] }],
          { actor: "bb-user" },
        );
        const dto = mapWorkflowSessionDto(wfStore.status(sessionId));
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_SESSION_CHANNEL, projectKey, { sessionId });
        return dto;
      } finally {
        wfStore.close();
      }
    },

    async completeWorkflowSession({ projectKey, sessionId, reason }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      if (!upstream?.workflowRuntime) {
        throw new Error(
          "Upstream WorkflowStore module is unavailable in this self-evolving-workflow version",
        );
      }
      const wfStore = new upstream.workflowRuntime.WorkflowStore(proj.evolve_root);
      try {
        wfStore.completeSession(
          sessionId,
          {
            actor: "bb-user",
            ...(reason?.trim() ? { reason: reason.trim() } : {}),
          },
          projectKey,
        );
        const dto = mapWorkflowSessionDto(wfStore.status(sessionId));
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_SESSION_CHANNEL, projectKey, {
          sessionId,
          completed: true,
        });
        return dto;
      } finally {
        wfStore.close();
      }
    },

    async quickRecallUnified({
      projectKey,
      query,
      worktreeKey,
      limit = 8,
      tier,
      topic,
      tag,
      withinFuzzyId,
      expandFuzzy = true,
    }) {
      const proj = getMustProject(projectKey);
      const upstream = await getUpstream();
      const trimmed = query.trim();
      const hasMemoryScopeFilter = Boolean(
        tier || topic?.trim() || tag?.trim() || withinFuzzyId?.trim(),
      );
      if (!trimmed && !hasMemoryScopeFilter) {
        return { memories: [], wiki: [], code: [] };
      }

      const [memRes, codeHits] = await Promise.all([
        (async () => {
          if (!upstream) return [] as MemoryItemDto[];
          const dbPath = upstream.memory.defaultMemoryDbPath(proj.evolve_root);
          if (!existsSync(dbPath)) return [] as MemoryItemDto[];
          const mem = new upstream.memory.MemoryStore(dbPath, { readOnly: true });
          try {
            const memFilters = {
              limit,
              status: "active" as const,
              ...(tier ? { tier } : {}),
              ...(topic?.trim() ? { topic: topic.trim() } : {}),
              ...(tag?.trim() ? { tag: tag.trim() } : {}),
              ...(withinFuzzyId?.trim()
                ? { withinFuzzyId: withinFuzzyId.trim() }
                : {}),
              expandFuzzy,
            };
            if (!trimmed) {
              return mem.list(memFilters).results.map((r) => mapMemoryRecordToDto(r));
            }
            const searched = await mem.search(trimmed, memFilters);
            return searched.results.map((r) =>
              mapMemoryRecordToDto(r, { score: r.score }),
            );
          } finally {
            mem.close();
          }
        })(),
        (async () => {
          if (hasMemoryScopeFilter || !trimmed) {
            return [] as CodeSymbolHitDto[];
          }
          try {
            const worktrees = store.listWorktrees(projectKey);
            const wt = worktreeKey
              ? worktrees.find((w) => w.worktreeKey === worktreeKey)
              : worktrees[0];
            if (proj.workspace_topology === "composite-workspace") {
              const members = store
                .listWorkspaceMembers(projectKey)
                .filter((m) => effectiveMemberRole(m.mount_kind, m.role_override) !== "muted");
              const ready = members
                .map((m) => ({
                  m,
                  wt: store.findWorktreeByKey(m.member_worktree_key),
                }))
                .filter((x) => x.wt?.codegraphStatus === "ready")
                .slice(0, 4);
              const nested = await Promise.all(
                ready.map(async ({ m, wt: mWt }) => {
                  if (!mWt) return [] as CodeSymbolHitDto[];
                  const res = await hostClient
                    .call(
                      "codegraphSearch",
                      {
                        projectKey: m.member_project_key,
                        worktreeKey: mWt.worktreeKey,
                        query: trimmed,
                        limit: Math.min(limit, 6),
                        pluginRootHint: pluginRoot,
                      },
                      { hostId: mWt.hostId, timeoutMs: 8000 },
                    )
                    .catch(() => ({ hits: [] }));
                  return res.hits.map((h) => ({
                    ...h,
                    sourceRepo: m.dir_name,
                    sourceProjectKey: m.member_project_key,
                    sourceWorktreeKey: mWt.worktreeKey,
                  }));
                }),
              );
              return nested
                .flat()
                .sort((a, b) => b.score - a.score)
                .slice(0, limit);
            }
            if (wt?.codegraphStatus !== "ready") return [] as CodeSymbolHitDto[];
            const res = await hostClient.call(
              "codegraphSearch",
              {
                projectKey,
                worktreeKey: wt.worktreeKey,
                query: trimmed,
                limit,
                pluginRootHint: pluginRoot,
              },
              { hostId: wt.hostId, timeoutMs: 8000 },
            );
            return res.hits;
          } catch {
            return [] as CodeSymbolHitDto[];
          }
        })(),
      ]);

      let wikiHits: WikiPageSummaryDto[] = [];
      if (upstream && existsSync(proj.evolve_root)) {
        try {
          const wiki = new upstream.wiki.Wiki(proj.evolve_root);
          if (wiki.hasWiki()) {
            const found = wiki.search(trimmed, { limit });
            const pageMap = new Map(
              upstream.wiki
                .readWikiPages(proj.evolve_root, false)
                .map((p) => [p.id, p]),
            );
            wikiHits = found.results.map((r) => {
              const full = pageMap.get(r.id);
              return {
                id: r.id,
                title: r.title,
                type: full?.type ?? "reference",
                path: full?.path ?? `wiki/${r.id}.md`,
                snippet: r.snippet,
                updatedAt: full?.updatedAt ?? "",
                tags: full?.tags ?? [],
                links: full?.links ?? [],
                sources: full?.sources ?? [],
                score: r.score,
              };
            });
          }
        } catch {
          wikiHits = [];
        }
      }

      if (upstream?.knowledgeTelemetry) {
        try {
          upstream.knowledgeTelemetry.recordQueryAndHits(proj.evolve_root, {
            command: "search_merged",
            scope: "project",
            query: trimmed,
            host: "bb",
            returnedItems: [
              ...memRes.map((m) => ({
                id: m.id,
                raw_id: m.id,
                kind: "episodic",
                storage_kind: "memory" as const,
                scope: "project",
                ...(typeof m.score === "number" ? { score: m.score } : {}),
              })),
              ...wikiHits.map((w) => ({
                id: w.id,
                raw_id: w.id,
                kind: w.type,
                storage_kind: "wiki" as const,
                scope: "project",
                ...(typeof w.score === "number" ? { score: w.score } : {}),
              })),
            ],
          });
        } catch {
          // Best-effort telemetry only
        }
      }

      return {
        memories: memRes,
        wiki: wikiHits,
        code: codeHits,
      };
    },

    async indexCodegraph({ projectKey, worktreeKey, mode }) {
      const proj = getMustProject(projectKey);
      const worktrees = store.listWorktrees(projectKey);
      const targetsCompositeRoot =
        proj.workspace_topology === "composite-workspace" &&
        (!worktreeKey || worktrees.some((item) => item.worktreeKey === worktreeKey));

      if (targetsCompositeRoot) {
        const members = store.listWorkspaceMembers(projectKey).filter((m) => {
          const role = effectiveMemberRole(m.mount_kind, m.role_override);
          const memberProj = store.getProject(m.member_project_key);
          const memberActive =
            memberProj?.is_implicit_member === 1 ||
            isProjectEnabled(m.member_project_key, cachedSettings);
          return role === "primary" && memberActive;
        });
        if (members.length === 0) {
          return {
            ok: false,
            nodeCount: 0,
            edgeCount: 0,
            fileCount: 0,
            error: "当前多仓工作区暂无已启用的主成员仓可供建图",
          };
        }
        let totalNodes = 0;
        let totalEdges = 0;
        let totalFiles = 0;
        const errors: string[] = [];
        let anyOk = false;

        for (const m of members) {
          const memberWt = store.findWorktreeByKey(m.member_worktree_key);
          if (!memberWt) continue;
          store.updateWorktreeCodegraph({
            worktreeKey: memberWt.worktreeKey,
            status: "indexing",
            nodeCount: memberWt.codegraphNodeCount,
            edgeCount: memberWt.codegraphEdgeCount,
            fileCount: memberWt.codegraphFileCount,
            updatedAt: memberWt.codegraphUpdatedAt,
            error: null,
          });
          publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, m.member_project_key, {
            worktreeKey: memberWt.worktreeKey,
          });

          const res = await hostClient.call(
            "codegraphIndex",
            {
              projectKey: m.member_project_key,
              worktreeKey: memberWt.worktreeKey,
              worktreePath: memberWt.path,
              mode,
              pluginRootHint: pluginRoot,
            },
            { hostId: memberWt.hostId, timeoutMs: 180_000 },
          );
          store.updateWorktreeCodegraph({
            worktreeKey: memberWt.worktreeKey,
            status: res.ok ? "ready" : "error",
            nodeCount: res.nodeCount,
            edgeCount: res.edgeCount,
            fileCount: res.fileCount,
            updatedAt: res.updatedAt,
            error: res.error,
          });
          totalNodes += res.nodeCount;
          totalEdges += res.edgeCount;
          totalFiles += res.fileCount;
          if (res.ok) anyOk = true;
          if (!res.ok && res.error) errors.push(`[${m.dir_name}] ${res.error}`);

          const upstream = await getUpstream();
          syncCache.refreshProject({
            projectKey: m.member_project_key,
            store,
            upstream,
          });
          publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, m.member_project_key, {
            worktreeKey: memberWt.worktreeKey,
          });
        }
        const upstream = await getUpstream();
        syncCache.refreshProject({ projectKey, store, upstream });
        publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, projectKey, {});
        return {
          ok: anyOk && errors.length === 0,
          nodeCount: totalNodes,
          edgeCount: totalEdges,
          fileCount: totalFiles,
          error: errors.length > 0 ? errors.join(" | ") : null,
        };
      }

      const targetKey = worktreeKey ?? worktrees[0]?.worktreeKey;
      const wt = targetKey
        ? worktrees.find((item) => item.worktreeKey === targetKey)
        : undefined;
      if (!wt) {
        throw new Error(`Worktree not found: ${targetKey ?? projectKey}`);
      }
      store.updateWorktreeCodegraph({
        worktreeKey: wt.worktreeKey,
        status: "indexing",
        nodeCount: wt.codegraphNodeCount,
        edgeCount: wt.codegraphEdgeCount,
        fileCount: wt.codegraphFileCount,
        updatedAt: wt.codegraphUpdatedAt,
        error: null,
      });
      publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, projectKey, {
        worktreeKey: wt.worktreeKey,
      });

      const res = await hostClient.call(
        "codegraphIndex",
        {
          projectKey,
          worktreeKey: wt.worktreeKey,
          worktreePath: wt.path,
          mode,
          pluginRootHint: pluginRoot,
        },
        { hostId: wt.hostId, timeoutMs: 180_000 },
      );

      store.updateWorktreeCodegraph({
        worktreeKey: wt.worktreeKey,
        status: res.ok ? "ready" : "error",
        nodeCount: res.nodeCount,
        edgeCount: res.edgeCount,
        fileCount: res.fileCount,
        updatedAt: res.updatedAt,
        error: res.error,
      });
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, projectKey, {
        worktreeKey: wt.worktreeKey,
      });
      return {
        ok: res.ok,
        nodeCount: res.nodeCount,
        edgeCount: res.edgeCount,
        fileCount: res.fileCount,
        error: res.error,
      };
    },

    async searchCodegraph({ projectKey, worktreeKey, query, limit }) {
      const proj = getMustProject(projectKey);
      const worktrees = store.listWorktrees(projectKey);
      const isCompositeSearch =
        proj.workspace_topology === "composite-workspace" &&
        (!worktreeKey || worktrees.some((item) => item.worktreeKey === worktreeKey));

      if (isCompositeSearch) {
        const members = store.listWorkspaceMembers(projectKey).filter((m) => {
          const role = effectiveMemberRole(m.mount_kind, m.role_override);
          const memberProj = store.getProject(m.member_project_key);
          const memberActive =
            memberProj?.is_implicit_member === 1 ||
            isProjectEnabled(m.member_project_key, cachedSettings);
          return role !== "muted" && memberActive;
        });
        const readyMembers = members
          .map((m) => ({
            member: m,
            wt: store.findWorktreeByKey(m.member_worktree_key),
          }))
          .filter(
            (item): item is { member: typeof item.member; wt: WorktreeRecord } =>
              Boolean(item.wt && item.wt.codegraphStatus === "ready"),
          );

        const maxHits = limit ?? 10;
        const perMemberLimit = Math.max(4, Math.min(25, maxHits));
        const nested = await Promise.all(
          readyMembers.map(async ({ member, wt }) => {
            try {
              const res = await hostClient.call(
                "codegraphSearch",
                {
                  projectKey: member.member_project_key,
                  worktreeKey: wt.worktreeKey,
                  query,
                  limit: perMemberLimit,
                  pluginRootHint: pluginRoot,
                },
                { hostId: wt.hostId, timeoutMs: 20_000 },
              );
              return res.hits.map(
                (hit): CodeSymbolHitDto => ({
                  ...hit,
                  sourceRepo: member.dir_name,
                  sourceProjectKey: member.member_project_key,
                  sourceWorktreeKey: wt.worktreeKey,
                }),
              );
            } catch {
              return [] as CodeSymbolHitDto[];
            }
          }),
        );
        return nested
          .flat()
          .sort((a, b) => b.score - a.score)
          .slice(0, maxHits);
      }

      const targetKey = worktreeKey ?? worktrees[0]?.worktreeKey;
      const wt = targetKey
        ? worktrees.find((item) => item.worktreeKey === targetKey)
        : undefined;
      if (!wt) return [];
      const res = await hostClient.call(
        "codegraphSearch",
        {
          projectKey,
          worktreeKey: wt.worktreeKey,
          query,
          limit,
          pluginRootHint: pluginRoot,
        },
        { hostId: wt.hostId, timeoutMs: 20_000 },
      );
      return res.hits;
    },

    async inspectCodeSymbol({ projectKey, worktreeKey, symbolId, direction }) {
      const wt = store
        .listWorktrees(projectKey)
        .find((item) => item.worktreeKey === worktreeKey);
      if (!wt) {
        throw new Error(`Worktree not found: ${worktreeKey}`);
      }
      return hostClient.call(
        "codegraphNeighbors",
        {
          projectKey,
          worktreeKey,
          symbolId,
          direction,
          depth: 1,
          pluginRootHint: pluginRoot,
        },
        { hostId: wt.hostId, timeoutMs: 20_000 },
      );
    },

    async getCodegraphOverview({
      projectKey,
      worktreeKey,
      hubLimit = 10,
      fileLimit = 12,
      edgeLimit = 20,
    }) {
      const empty: CodeGraphOverviewDto = {
        indexed: false,
        stats: { files: 0, symbols: 0, edges: 0 },
        kindCounts: [],
        hubs: [],
        files: [],
        fileEdges: [],
      };
      const proj = getMustProject(projectKey);
      const worktrees = store.listWorktrees(projectKey);
      const isComposite =
        proj.workspace_topology === "composite-workspace" &&
        (!worktreeKey || worktrees.some((item) => item.worktreeKey === worktreeKey));

      if (isComposite) {
        const members = store.listWorkspaceMembers(projectKey).filter((m) => {
          const role = effectiveMemberRole(m.mount_kind, m.role_override);
          const memberProj = store.getProject(m.member_project_key);
          const memberActive =
            memberProj?.is_implicit_member === 1 ||
            isProjectEnabled(m.member_project_key, cachedSettings);
          return role !== "muted" && memberActive;
        });
        const readyMembers = members
          .map((m) => ({
            member: m,
            wt: store.findWorktreeByKey(m.member_worktree_key),
          }))
          .filter(
            (item): item is { member: typeof item.member; wt: WorktreeRecord } =>
              Boolean(item.wt && item.wt.codegraphStatus === "ready"),
          );
        if (readyMembers.length === 0) return empty;
        const perOverviews = await Promise.all(
          readyMembers.map(async ({ member, wt }) => {
            try {
              const ov = await hostClient.call(
                "codegraphOverview",
                {
                  projectKey: member.member_project_key,
                  worktreeKey: wt.worktreeKey,
                  hubLimit: Math.min(8, hubLimit),
                  fileLimit: Math.min(8, fileLimit),
                  edgeLimit: Math.min(10, edgeLimit),
                  pluginRootHint: pluginRoot,
                },
                { hostId: wt.hostId, timeoutMs: 20_000 },
              );
              return { member, wt, ov };
            } catch {
              return null;
            }
          }),
        );
        const valid = perOverviews.filter(
          (item): item is NonNullable<typeof item> => Boolean(item?.ov.indexed),
        );
        if (valid.length === 0) return empty;
        const kindMap = new Map<string, number>();
        const hubs: CodeGraphOverviewDto["hubs"] = [];
        const files: CodeGraphOverviewDto["files"] = [];
        const fileEdges: CodeGraphOverviewDto["fileEdges"] = [];
        let statsFiles = 0;
        let statsSymbols = 0;
        let statsEdges = 0;
        for (const { member, wt, ov } of valid) {
          statsFiles += ov.stats.files;
          statsSymbols += ov.stats.symbols;
          statsEdges += ov.stats.edges;
          for (const kc of ov.kindCounts) {
            kindMap.set(kc.kind, (kindMap.get(kc.kind) ?? 0) + kc.count);
          }
          for (const hub of ov.hubs) {
            hubs.push({
              ...hub,
              sourceRepo: member.dir_name,
              sourceWorktreeKey: wt.worktreeKey,
            });
          }
          for (const f of ov.files) {
            files.push({
              ...f,
              sourceRepo: member.dir_name,
            });
          }
          for (const fe of ov.fileEdges) {
            fileEdges.push({
              from: `${member.dir_name}/${fe.from}`,
              to: `${member.dir_name}/${fe.to}`,
              weight: fe.weight,
            });
          }
        }
        return {
          indexed: true,
          stats: { files: statsFiles, symbols: statsSymbols, edges: statsEdges },
          kindCounts: [...kindMap.entries()]
            .map(([kind, count]) => ({ kind, count }))
            .sort((a, b) => b.count - a.count),
          hubs: hubs.sort((a, b) => b.callers - a.callers).slice(0, hubLimit),
          files: files.sort((a, b) => b.symbols - a.symbols).slice(0, fileLimit),
          fileEdges: fileEdges.sort((a, b) => b.weight - a.weight).slice(0, edgeLimit),
        };
      }

      const targetKey = worktreeKey ?? worktrees[0]?.worktreeKey;
      const wt = targetKey
        ? worktrees.find((item) => item.worktreeKey === targetKey)
        : undefined;
      if (wt?.codegraphStatus !== "ready") return empty;
      return hostClient
        .call(
          "codegraphOverview",
          {
            projectKey,
            worktreeKey: wt.worktreeKey,
            hubLimit,
            fileLimit,
            edgeLimit,
            pluginRootHint: pluginRoot,
          },
          { hostId: wt.hostId, timeoutMs: 20_000 },
        )
        .catch(() => empty);
    },

    async cleanCodegraph({ projectKey, worktreeKey }) {
      const worktrees = store.listWorktrees(projectKey);
      const targets = worktreeKey
        ? worktrees.filter((w) => w.worktreeKey === worktreeKey)
        : worktrees;
      const hostIds = [...new Set(targets.map((w) => w.hostId))];
      let total = 0;
      for (const hostId of hostIds) {
        const res = await hostClient.call(
          "codegraphClean",
          { projectKey, worktreeKey },
          { hostId, timeoutMs: 15_000 },
        );
        total += res.removedCount;
      }
      for (const wt of targets) {
        store.updateWorktreeCodegraph({
          worktreeKey: wt.worktreeKey,
          status: "unindexed",
          nodeCount: 0,
          edgeCount: 0,
          fileCount: 0,
          updatedAt: null,
          error: null,
        });
      }
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey, store, upstream });
      publishProjectChange(EVOLVE_CODEGRAPH_CHANNEL, projectKey, { worktreeKey });
      return total;
    },

    async handleEnvironmentRemoved(environmentId) {
      const wt = store.findWorktreeByEnvironmentId(environmentId);
      if (!wt) return;
      await hostClient
        .call(
          "codegraphClean",
          { projectKey: wt.projectKey, worktreeKey: wt.worktreeKey },
          { hostId: wt.hostId, timeoutMs: 10_000 },
        )
        .catch(() => {});
      store.deleteWorktree(wt.worktreeKey);
      const upstream = await getUpstream();
      syncCache.refreshProject({ projectKey: wt.projectKey, store, upstream });
      publishProjectChange(EVOLVE_STATE_CHANNEL, wt.projectKey);
    },

    async handleThreadIdleOrArchived({ threadId, trigger, forceModel }) {
      await loadSettings();
      if (
        !forceModel &&
        trigger === "thread.idle" &&
        (cachedSettings.closeoutTriggerPolicy === "terminal_only" ||
          !cachedSettings.autoCaptureOnIdle)
      ) {
        return null;
      }

      const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
      if (!thread) return null;

      // Skip internal Evolve closeout extractor threads cleanly (by title and plugin metadata).
      if (thread.title?.startsWith("Evolve Closeout (")) {
        return null;
      }
      const meta = await bb.sdk.threads
        .getPluginMetadata({ threadId, pluginId: bb.pluginId })
        .catch(() => null);
      if (
        meta?.metadata &&
        typeof meta.metadata === "object" &&
        !Array.isArray(meta.metadata) &&
        (meta.metadata as Record<string, unknown>).evolveInternalRole ===
          "closeout-extractor"
      ) {
        return null;
      }

      const [project, environment] = await Promise.all([
        bb.sdk.projects.get({ projectId: thread.projectId }).catch(() => null),
        thread.environmentId
          ? bb.sdk.environments.get({ environmentId: thread.environmentId }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const sourceMatch =
        project?.sources?.find((s) => s.hostId === environment?.hostId) ??
        project?.sources?.find((s) => s.isDefault) ??
        project?.sources?.[0];

      const reg = await ensureProjectRegistered({
        bbProjectId: project?.id ?? thread.projectId,
        bbProjectName: project?.name ?? null,
        bbProjectKind: project?.kind ?? null,
        workspaceProvisionType: environment?.workspaceProvisionType ?? null,
        bbProjectRemote: project?.gitRemoteUrl ?? null,
        bbProjectSourcePath: sourceMatch?.path ?? null,
        environmentId: environment?.id ?? thread.environmentId ?? null,
        environmentPath: environment?.path ?? null,
        branchName: environment?.name ?? null,
        hostId: environment?.hostId ?? null,
      });
      await loadSettings();
      if (!resolveActivationForProject(reg.projectKey, cachedSettings).enabled) {
        return null;
      }

      const registeredProj = store.getProject(reg.projectKey);
      let dirtyFiles: string[] = [];
      let memberDirToProjectKey: Map<string, string> | undefined;
      let dirtyFilesByMember: Map<string, number> | undefined;

      if (registeredProj?.workspace_topology === "composite-workspace") {
        const activeMembers = store.listWorkspaceMembers(reg.projectKey).filter((m) => {
          const role = effectiveMemberRole(m.mount_kind, m.role_override);
          const memberProj = store.getProject(m.member_project_key);
          const memberActive =
            memberProj?.is_implicit_member === 1 ||
            isProjectEnabled(m.member_project_key, cachedSettings);
          return role !== "muted" && memberActive;
        });
        memberDirToProjectKey = new Map(
          activeMembers.map((m) => [m.dir_name, m.member_project_key]),
        );
        dirtyFilesByMember = new Map<string, number>();

        const primaryMembers = activeMembers.filter(
          (m) => effectiveMemberRole(m.mount_kind, m.role_override) === "primary",
        );
        const aggregated = await Promise.all(
          primaryMembers.map(async (m) => {
            const memberWt = store.findWorktreeByKey(m.member_worktree_key);
            const hostId = environment?.hostId ?? memberWt?.hostId ?? null;
            if (!hostId) return { dirName: m.dir_name, files: [] as string[] };
            try {
              const activity = await hostClient.call(
                "getWorktreeActivity",
                { worktreePath: memberWt?.path ?? m.member_path },
                { hostId, timeoutMs: 8000 },
              );
              return { dirName: m.dir_name, files: activity.dirtyFiles };
            } catch {
              return { dirName: m.dir_name, files: [] as string[] };
            }
          }),
        );
        for (const entry of aggregated) {
          if (entry.files.length > 0) {
            dirtyFilesByMember.set(entry.dirName, entry.files.length);
            for (const f of entry.files) {
              dirtyFiles.push(`${entry.dirName}/${f}`);
            }
          }
        }
      } else if (environment?.hostId && environment?.path) {
        try {
          const activity = await hostClient.call(
            "getWorktreeActivity",
            { worktreePath: environment.path },
            { hostId: environment.hostId, timeoutMs: 8000 },
          );
          dirtyFiles = activity.dirtyFiles;
        } catch {
          dirtyFiles = [];
        }
      }

      const upstream = await getUpstream();
      const result = await runCloseoutCapturePipeline({
        bb,
        store,
        upstream,
        projectKey: reg.projectKey,
        evolveRoot: reg.evolveRoot,
        bbProjectId: project?.id ?? thread.projectId,
        environmentId: environment?.id ?? thread.environmentId ?? null,
        worktreeKey: reg.worktreeKey,
        worktreeDirtyFiles: dirtyFiles,
        memberDirToProjectKey,
        dirtyFilesByMember,
        threadId,
        trigger,
        closeoutMode: cachedSettings.closeoutMode,
        closeoutTriggerPolicy: cachedSettings.closeoutTriggerPolicy,
        autoCaptureOnIdle: cachedSettings.autoCaptureOnIdle,
        autoSettleLowRiskMemories: cachedSettings.autoSettleLowRiskMemories,
        batchCompareOnCloseout: cachedSettings.batchCompareOnCloseout,
        autoConsolidateOnWrite: cachedSettings.autoConsolidateOnWrite,
        maxCandidatesPerCloseout: cachedSettings.maxCandidatesPerCloseout,
        extractorProviderId: cachedSettings.extractorProviderId,
        extractorModel: cachedSettings.extractorModel,
        extractorReasoningLevel: cachedSettings.extractorReasoningLevel,
        forceModel,
      });

      if (!result) return null;
      syncCache.refreshProject({ projectKey: reg.projectKey, store, upstream });
      publishProjectChange(EVOLVE_CANDIDATE_CHANNEL, reg.projectKey, { threadId });
      return result;
    },

    async getThreadContextSnapshot({
      threadId,
      environmentId,
      environmentPath,
      projectId,
    }) {
      const binding = store.getThreadBinding(threadId);
      const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
      const resolvedProjId = projectId ?? thread?.projectId ?? null;
      const resolvedEnvId = environmentId ?? thread?.environmentId ?? null;

      let env: BbEnvironmentItem | null = null;
      if (resolvedEnvId) {
        env = await bb.sdk.environments
          .get({ environmentId: resolvedEnvId })
          .catch(() => null);
      }
      const proj = resolvedProjId
        ? await bb.sdk.projects.get({ projectId: resolvedProjId }).catch(() => null)
        : null;

      let projectKey = binding?.projectKey ?? null;
      let worktreeKey = binding?.worktreeKey ?? null;
      const worktreePath =
        env?.path ?? environmentPath ?? binding?.worktreePath ?? null;
      const branch = env?.name ?? binding?.branch ?? null;
      const sourceMatch =
        proj?.sources?.find((s) => s.hostId === env?.hostId) ??
        proj?.sources?.find((s) => s.isDefault) ??
        proj?.sources?.[0];

      if (!projectKey && (proj || worktreePath)) {
        const reg = await ensureProjectRegistered({
          bbProjectId: proj?.id ?? resolvedProjId,
          bbProjectName: proj?.name ?? null,
          bbProjectKind: proj?.kind ?? null,
          workspaceProvisionType: env?.workspaceProvisionType ?? null,
          bbProjectRemote: proj?.gitRemoteUrl ?? null,
          bbProjectSourcePath: sourceMatch?.path ?? null,
          environmentId: env?.id ?? resolvedEnvId,
          environmentPath: worktreePath,
          branchName: branch,
          hostId: env?.hostId ?? null,
        });
        projectKey = reg.projectKey;
        worktreeKey = reg.worktreeKey;
      }

      const snapshot = projectKey ? syncCache.getSnapshot(projectKey) : null;
      const worktreeRow = snapshot?.worktrees.find(
        (w) =>
          (worktreeKey && w.worktreeKey === worktreeKey) ||
          (worktreePath && w.path === worktreePath),
      );
      const resolvedBranch = worktreeRow?.branch ?? branch;
      const activation = projectKey
        ? resolveActivationForProject(projectKey, cachedSettings)
        : {
            enabled: cachedSettings.activationMode === "all_except_excluded",
            reason: "default-mode" as const,
          };

      if (!activation.enabled) {
        return {
          threadId,
          projectKey: snapshot?.projectKey ?? projectKey,
          projectName: snapshot?.displayName ?? proj?.name ?? null,
          projectEnabled: false,
          topology: snapshot?.topology ?? "single-repo",
          federatedMembers: [],
          worktreeKey: worktreeRow?.worktreeKey ?? worktreeKey,
          worktreePath: worktreeRow?.path ?? worktreePath,
          worktreeBranch: resolvedBranch,
          evolveRoot: snapshot?.evolveRoot ?? null,
          zeroIntrusionVerified: true,
          injectedInstructions:
            "本项目当前未开启 Evolve（已暂停 Agent 对话注入、工具暴露与 Closeout 自动捕获）。",
          injectedChars: 0,
          budgetChars: cachedSettings.contextBudgetChars,
          injectedSkills: [],
          activeOverlays: [],
          topConstraints: [],
          pendingCandidates: snapshot?.pendingCandidatesCount ?? 0,
          pendingCandidateItems: [],
          recentCaptures: store.listCaptures({
            ...(projectKey ? { projectKey } : {}),
            threadId,
            limit: 10,
          }),
          boundSessionId: binding?.sessionId ?? null,
          codegraphStatus: worktreeRow?.codegraphStatus ?? null,
        };
      }

      const resolvedKey = snapshot?.projectKey ?? projectKey;
      const federatedMembers = resolvedKey
        ? getFederatedContextInputs(resolvedKey, cachedSettings)
        : [];
      const built = buildEvolveDynamicInstructions({
        snapshot,
        projectName: proj?.name ?? snapshot?.displayName ?? null,
        environmentPath: worktreePath,
        branchName: resolvedBranch,
        budgetChars: cachedSettings.contextBudgetChars,
        maxMemories: cachedSettings.maxInjectedMemories,
        federatedMembers,
      });

      const upstream = await getUpstream();
      const skills = listSkillsFromDirectories({
        pluginRoot,
        evolveRoot: snapshot?.evolveRoot ?? null,
        upstream: upstream as UpstreamCoreBundle,
      });

      const pendingCandidateItems = resolvedKey
        ? store.listCandidates({
            projectKey: resolvedKey,
            status: "pending",
            limit: 12,
          })
        : [];

      return {
        threadId,
        projectKey: snapshot?.projectKey ?? projectKey,
        projectName: snapshot?.displayName ?? proj?.name ?? null,
        projectEnabled: true,
        topology: snapshot?.topology ?? "single-repo",
        federatedMembers: built.memberInjectionSummary,
        worktreeKey: worktreeRow?.worktreeKey ?? worktreeKey,
        worktreePath: worktreeRow?.path ?? worktreePath,
        worktreeBranch: resolvedBranch,
        evolveRoot: snapshot?.evolveRoot ?? null,
        zeroIntrusionVerified: true,
        injectedInstructions: built.instructions,
        injectedChars: built.instructions.length,
        budgetChars: cachedSettings.contextBudgetChars,
        injectedSkills: skills.map((s) => s.name),
        activeOverlays: built.appliedOverlays,
        topConstraints: [...(snapshot?.topConstraints ?? [])].slice(
          0,
          cachedSettings.maxInjectedMemories,
        ),
        pendingCandidates: snapshot?.pendingCandidatesCount ?? pendingCandidateItems.length,
        pendingCandidateItems,
        recentCaptures: store.listCaptures({
          ...(projectKey ? { projectKey } : {}),
          threadId,
          limit: 10,
        }),
        boundSessionId: binding?.sessionId ?? snapshot?.openSessions[0]?.id ?? null,
        codegraphStatus: worktreeRow?.codegraphStatus ?? null,
      };
    },

    async setupNativeRuntime(hostId) {
      const serverRes = await installNativeRuntimeOverlay({
        pluginRoot,
        storageRoot,
      });
      let hostOk = serverRes.ok;
      let hostErr: string | null = null;
      try {
        const targetHostId =
          hostId ??
          (await bb.sdk.hosts.list()).find((h) => h.lifecycle.phase === "active")
            ?.id;
        if (targetHostId) {
          const meta = readUpstreamMetadata(pluginRoot);
          const hRes = await hostClient.call(
            "setupCodegraphRuntime",
            { pluginRootHint: pluginRoot, upstreamVersion: meta.version },
            { hostId: targetHostId, timeoutMs: 180_000 },
          );
          hostOk = hRes.ok;
          hostErr = hRes.error;
        }
      } catch (error) {
        hostOk = false;
        hostErr = error instanceof Error ? error.message : String(error);
      }

      const diagnostics = await getDiagnostics();
      bb.realtime.publish(EVOLVE_STATE_CHANNEL, { runtimeUpdated: true });
      return {
        serverOk: serverRes.ok,
        hostOk,
        error: serverRes.error ?? hostErr,
        diagnostics,
      };
    },
  };
}
