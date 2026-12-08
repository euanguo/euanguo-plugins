import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import {
  EVOLVE_CANDIDATE_CHANNEL,
  EVOLVE_CODEGRAPH_CHANNEL,
  EVOLVE_SESSION_CHANNEL,
  EVOLVE_STATE_CHANNEL,
} from "../lib/realtime-channels.ts";
import type {
  CandidateItemDto,
  CaptureRecordDto,
  EffectiveInjectionPreviewDto,
  EvolveRuntimeDiagnosticsDto,
  EvolveSettingsDto,
  EpisodicByTierDto,
  KnowledgeHealthSnapshotDto,
  MemoryItemDto,
  MemoryTopicSummaryDto,
  ProjectSummary,
  RuleOverlayDto,
  SkillItemDto,
  ThreadContextSnapshotDto,
  WikiPageSummaryDto,
  WorkflowSessionDto,
  WorktreeRecord,
} from "../lib/schemas/evolve.ts";
import type { EvolveRpcContract } from "../server/contract.ts";
import { useCoalescedRealtime } from "./use-coalesced-realtime.ts";
import { useRetryingRead } from "./use-retrying-read.ts";

export interface DashboardData {
  diagnostics: EvolveRuntimeDiagnosticsDto;
  settings: EvolveSettingsDto;
  projects: ProjectSummary[];
  totalPendingCandidates: number;
}

export interface ProjectDetailData {
  project: ProjectSummary;
  worktrees: WorktreeRecord[];
  memories: MemoryItemDto[];
  topics: MemoryTopicSummaryDto[];
  episodicByTier?: EpisodicByTierDto;
  pendingCandidates: CandidateItemDto[];
  resolvedCandidates: CandidateItemDto[];
  wikiPages: WikiPageSummaryDto[];
  overlays: RuleOverlayDto[];
  skills: SkillItemDto[];
  sessions: WorkflowSessionDto[];
  captures: CaptureRecordDto[];
  effectivePreview: EffectiveInjectionPreviewDto;
  pendingWikiChangesCount: number;
  unresolvedConflictsCount: number;
}

const MAX_PROJECT_CACHE = 12;
let dashboardCache: DashboardData | null = null;
const projectDetailCache = new Map<string, ProjectDetailData>();
const healthCache = new Map<string, KnowledgeHealthSnapshotDto>();

function putBoundedCache<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_PROJECT_CACHE) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}

export function useEvolveDashboard() {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<DashboardData | null>(() => dashboardCache);
  const [loading, setLoading] = useState(() => dashboardCache === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    if (dashboardCache) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const result = await rpc.call("getDashboard", {});
      if (seq !== seqRef.current) return;
      dashboardCache = result;
      setData(result);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  // Refresh silently when returning to the tab so CLI/plugin reloads never leave stale counts.
  const lastFocusRefreshRef = useRef(0);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onFocusOrVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 4000) return;
      lastFocusRefreshRef.current = now;
      void load();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, refreshing, error, refresh };
}

export function useEvolveProjectDetail(projectKey: string | null) {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<ProjectDetailData | null>(() =>
    projectKey ? (projectDetailCache.get(projectKey) ?? null) : null,
  );
  const [loading, setLoading] = useState(() =>
    Boolean(projectKey && !projectDetailCache.has(projectKey)),
  );
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(
    async (key: string | null) => {
      const seq = ++seqRef.current;
      if (!key) {
        setData(null);
        setLoading(false);
        setRefreshing(false);
        setError(null);
        return;
      }

      const cached = projectDetailCache.get(key) ?? null;
      if (cached) {
        setData(cached);
        setLoading(false);
        setRefreshing(true);
      } else {
        // Clear previous project immediately so stale actions can never hit the wrong project.
        setData(null);
        setLoading(true);
        setRefreshing(false);
      }

      try {
        const result = await rpc.call("getProjectDetail", { projectKey: key });
        if (seq !== seqRef.current) return;
        putBoundedCache(projectDetailCache, key, result);
        setData(result);
        setError(null);
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [rpc],
  );

  useEffect(() => {
    void load(projectKey);
  }, [load, projectKey]);

  const refresh = useCallback(() => {
    void load(projectKey);
  }, [load, projectKey]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_SESSION_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, refreshing, error, refresh };
}

export function useEvolveKnowledgeHealth(
  projectKey: string | null,
  enabled = true,
) {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<KnowledgeHealthSnapshotDto | null>(() =>
    projectKey ? (healthCache.get(projectKey) ?? null) : null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(
    async (syncLint = false) => {
      const seq = ++seqRef.current;
      if (!enabled || !projectKey) return;
      const cached = healthCache.get(projectKey) ?? null;
      if (cached && !syncLint) {
        setData(cached);
      }
      setLoading(true);
      try {
        const res = await rpc.call("getKnowledgeHealth", {
          projectKey,
          syncLint,
        });
        if (seq !== seqRef.current) return;
        putBoundedCache(healthCache, projectKey, res);
        setData(res);
        setError(null);
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
        }
      }
    },
    [enabled, projectKey, rpc],
  );

  useEffect(() => {
    if (!projectKey) {
      setData(null);
      return;
    }
    const cached = healthCache.get(projectKey) ?? null;
    setData(cached);
    if (enabled) {
      void load(false);
    }
  }, [enabled, load, projectKey]);

  const refresh = useCallback(() => {
    void load(false);
  }, [load]);

  const syncLintAndRefresh = useCallback(() => {
    return load(true);
  }, [load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);

  return { data, loading, error, refresh, syncLintAndRefresh };
}

export function useEvolveThreadContext(input: {
  threadId: string;
  environmentId?: string | null;
  environmentPath?: string | null;
  projectId?: string | null;
  enabled?: boolean;
}) {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<ThreadContextSnapshotDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = input.enabled ?? true;
  const seqRef = useRef(0);
  const hasDataRef = useRef(false);

  const load = useCallback(async () => {
    if (!enabled || !input.threadId) return;
    const seq = ++seqRef.current;
    if (hasDataRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await rpc.call("getThreadContext", {
        threadId: input.threadId,
        environmentId: input.environmentId ?? null,
        environmentPath: input.environmentPath ?? null,
        projectId: input.projectId ?? null,
      });
      if (seq !== seqRef.current) return;
      hasDataRef.current = true;
      setData(res);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [
    enabled,
    input.environmentId,
    input.environmentPath,
    input.projectId,
    input.threadId,
    rpc,
  ]);

  useEffect(() => {
    hasDataRef.current = false;
    setData(null);
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  // Refresh silently when returning to the visible tab so CLI/plugin reloads never leave stale counts.
  const lastFocusRefreshRef = useRef(0);
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    const onFocusOrVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 4000) return;
      lastFocusRefreshRef.current = now;
      void load();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [enabled, load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, refreshing, error, refresh };
}
