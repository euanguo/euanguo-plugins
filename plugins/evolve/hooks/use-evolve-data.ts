import { useCallback, useEffect, useState } from "react";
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
  EvolveRuntimeDiagnosticsDto,
  EvolveSettingsDto,
  MemoryItemDto,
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
  pendingCandidates: CandidateItemDto[];
  resolvedCandidates: CandidateItemDto[];
  wikiPages: WikiPageSummaryDto[];
  overlays: RuleOverlayDto[];
  skills: SkillItemDto[];
  sessions: WorkflowSessionDto[];
  captures: CaptureRecordDto[];
}

export function useEvolveDashboard() {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await rpc.call("getDashboard", {});
      setData(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}

export function useEvolveProjectDetail(projectKey: string | null) {
  const rpc = useRpc<EvolveRpcContract>();
  const [data, setData] = useState<ProjectDetailData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectKey) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const result = await rpc.call("getProjectDetail", { projectKey });
      setData(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [projectKey, rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_SESSION_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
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
  const [error, setError] = useState<string | null>(null);
  const enabled = input.enabled ?? true;

  const load = useCallback(async () => {
    if (!enabled || !input.threadId) return;
    setLoading(true);
    try {
      const res = await rpc.call("getThreadContext", {
        threadId: input.threadId,
        environmentId: input.environmentId ?? null,
        environmentPath: input.environmentPath ?? null,
        projectId: input.projectId ?? null,
      });
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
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
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
  }, [load]);

  useCoalescedRealtime(EVOLVE_STATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CANDIDATE_CHANNEL, refresh);
  useCoalescedRealtime(EVOLVE_CODEGRAPH_CHANNEL, refresh);
  useRetryingRead(error, refresh, loading);

  return { data, loading, error, refresh };
}
