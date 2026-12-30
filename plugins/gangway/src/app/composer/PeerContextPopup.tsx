import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  experimental_showErrorToast,
  useBbNavigate,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { EmptyState } from "@bb-ui/empty-state";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { isImeComposing } from "../../../bb-ui/lib/ime-keyboard.ts";
import { cn } from "../../../bb-ui/lib/utils.ts";
import type { MachineInfo, RepoInstance } from "../../shared/types.ts";
import { ErrorRecoveryCard } from "../components/ErrorRecoveryCard.tsx";
import {
  GANGWAY_ICON_NAME,
  GANGWAY_MENTION_PROVIDER_ID,
  GANGWAY_MESH_PANEL_PATH,
  GANGWAY_REFRESH_ICON,
} from "../constants.ts";
import {
  encodePeerMentionItemId,
  formatPeerMentionLabel,
  formatRelativeOrLocalTime,
  formatRttMs,
} from "../format.ts";
import {
  setOptimisticThreadBinding,
  useGangwayRpc,
  useGangwayThreadSummary,
  useGangwayTopology,
} from "../hooks/use-gangway-rpc.ts";

interface PickerCandidate {
  readonly key: string;
  readonly repoKey: string;
  readonly instance: RepoInstance;
  readonly machine: MachineInfo | null;
  readonly machineLabel: string;
  readonly branch: string;
  readonly online: boolean;
}

export function PeerContextPopup() {
  const composer = useComposer();
  const rpc = useGangwayRpc();
  const navigate = useBbNavigate();
  const isCompact = useIsCompactViewport();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const projectId =
    composer.scope.kind === "new-thread"
      ? composer.scope.projectId
      : composer.scope.kind === "thread"
        ? composer.scope.projectId
        : null;

  const threadSummary = useGangwayThreadSummary(threadId, {
    enabled: Boolean(threadId),
  });
  const topology = useGangwayTopology({ enabled: true });

  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [stickyChecked, setStickyChecked] = useState(false);
  const [savingSticky, setSavingSticky] = useState(false);
  const [stickyError, setStickyError] = useState<unknown>(null);
  const insertedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setStickyChecked(Boolean(threadSummary.binding?.sticky));
  }, [threadSummary.binding?.sticky]);

  useEffect(() => {
    // Avoid popping the mobile virtual keyboard on open so candidate rows stay visible.
    if (!isCompact) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [isCompact]);

  const machineMap = useMemo(() => {
    const map = new Map<string, MachineInfo>();
    for (const machine of topology.machines) {
      map.set(machine.hostId, machine);
    }
    return map;
  }, [topology.machines]);

  const candidates = useMemo<PickerCandidate[]>(() => {
    const items: PickerCandidate[] = [];
    const seen = new Set<string>();

    const pushInstance = (repoKey: string, inst: RepoInstance) => {
      const branch = inst.fingerprint.currentBranch ?? "HEAD";
      const key = `${inst.hostId}\0${inst.repoPath}\0${branch}`;
      if (seen.has(key)) return;
      seen.add(key);
      const machine = machineMap.get(inst.hostId) ?? null;
      items.push({
        key,
        repoKey,
        instance: inst,
        machine,
        machineLabel: machine?.label ?? inst.hostId,
        branch,
        online: machine ? machine.online : !inst.stale,
      });
    };

    if (threadId && threadSummary.repoKey && threadSummary.peers.length > 0) {
      for (const peer of threadSummary.peers) {
        pushInstance(threadSummary.repoKey, peer);
      }
    } else if (topology.repos.length > 0) {
      const projectMatched = projectId
        ? topology.repos.filter((repo) =>
            repo.instances.some((inst) => inst.projectId === projectId),
          )
        : [];
      const sourceRepos =
        projectMatched.length > 0
          ? projectMatched
          : topology.repos.filter((repo) => repo.status === "matched");
      for (const repo of sourceRepos) {
        if (repo.instances.length <= 1 && !projectId) continue;
        for (const inst of repo.instances) {
          pushInstance(repo.repoKey, inst);
        }
      }
    }

    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter((item) => {
          const hay = [
            item.machineLabel,
            item.instance.hostId,
            item.instance.displayName,
            item.branch,
            item.instance.repoPath,
            item.repoKey,
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        })
      : items;

    filtered.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.machineLabel.localeCompare(b.machineLabel);
    });
    return filtered;
  }, [
    machineMap,
    projectId,
    query,
    threadId,
    threadSummary.peers,
    threadSummary.repoKey,
    topology.repos,
  ]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  useEffect(() => {
    if (candidates.length === 0) return;
    const clamped = Math.min(cursor, candidates.length - 1);
    itemRefs.current[clamped]?.scrollIntoView?.({ block: "nearest" });
  }, [candidates.length, cursor]);

  const isLoading =
    (Boolean(threadId) && threadSummary.isLoading && !threadSummary.hasLoaded) ||
    (topology.isLoading && topology.repos.length === 0);
  const isRefreshing = threadSummary.isRefreshing || topology.isRefreshing;
  const loadError = threadSummary.error ?? topology.error;

  async function handleSelectCandidate(candidate: PickerCandidate) {
    setStickyError(null);
    const id = encodePeerMentionItemId({
      peerHostId: candidate.instance.hostId,
      repoKey: candidate.repoKey,
      branch: candidate.branch,
    });
    const label = formatPeerMentionLabel(candidate.machineLabel, candidate.branch);

    // Save sticky binding BEFORE inserting the chip so failed retries never
    // duplicate mention chips in the composer draft.
    if (threadId && stickyChecked) {
      setSavingSticky(true);
      try {
        const res = await rpc.call("threadPeerBindingSet", {
          threadId,
          binding: {
            repoKey: candidate.repoKey,
            peerHostId: candidate.instance.hostId,
            peerRepoPath: candidate.instance.repoPath,
            peerBranch: candidate.branch,
            sticky: true,
          },
        });
        setOptimisticThreadBinding(threadId, res.binding);
      } catch (err) {
        setStickyError(err);
        experimental_showErrorToast({
          error: err,
          fallbackMessage: "保存固定绑定失败，请重试",
        });
        return;
      } finally {
        setSavingSticky(false);
      }
    }

    const alreadyInDraft =
      insertedIdsRef.current.has(id) ||
      composer.draft.mentions.some(
        (m) =>
          m.kind === "plugin" &&
          m.provider === GANGWAY_MENTION_PROVIDER_ID &&
          m.id === id,
      );
    if (!alreadyInDraft) {
      insertedIdsRef.current.add(id);
      composer.insert([
        {
          provider: GANGWAY_MENTION_PROVIDER_ID,
          id,
          label,
        },
        " ",
      ]);
    }

    composer.experimental_closePopup();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      composer.experimental_closePopup();
      return;
    }
    if (candidates.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((prev) => (prev + 1) % candidates.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((prev) => (prev - 1 + candidates.length) % candidates.length);
    } else if (event.key === "Enter" && !savingSticky) {
      const target = candidates[Math.min(cursor, candidates.length - 1)];
      if (target) {
        event.preventDefault();
        void handleSelectCandidate(target);
      }
    }
  }

  function handleRefresh() {
    void topology.refresh(true);
    if (threadId) {
      void threadSummary.refresh(true);
    }
  }

  function handleOpenMesh() {
    composer.experimental_closePopup();
    navigate.toPluginPanel(GANGWAY_MESH_PANEL_PATH);
  }

  const activeIndex =
    candidates.length > 0 ? Math.min(cursor, candidates.length - 1) : -1;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-col text-popover-foreground"
      onKeyDown={handleKeyDown}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon
            name={GANGWAY_ICON_NAME}
            className="size-4 shrink-0 text-foreground"
            aria-hidden="true"
          />
          <span className="truncate text-sm font-medium text-foreground">
            选择对端仓库上下文
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isRefreshing}
            onClick={handleRefresh}
          >
            <Icon
              name={GANGWAY_REFRESH_ICON}
              className={cn("size-3.5", isRefreshing && "animate-spin")}
              aria-hidden="true"
            />
            <span>{isRefreshing ? "刷新中" : "刷新"}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="关闭对端选择器"
            onClick={() => composer.experimental_closePopup()}
          >
            <Icon name="X" className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="shrink-0 border-b border-border px-3 py-2">
        <div className="relative flex items-center">
          <Icon
            name="Search"
            className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索设备名、分支或仓库..."
            aria-label="搜索对端设备或分支"
            className="pl-8 pr-8"
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="清空搜索"
              className="absolute right-0.5"
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus({ preventScroll: true });
              }}
            >
              <Icon name="X" className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {isLoading ? (
          <div className="space-y-2 p-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : loadError && candidates.length === 0 ? (
          <div className="p-3">
            <ErrorRecoveryCard
              error={loadError}
              onRecover={handleRefresh}
              recoverLabel="重试"
              compact
            />
          </div>
        ) : candidates.length === 0 ? (
          <div className="flex flex-col items-start gap-3 p-4">
            <EmptyState
              icon="FolderGit"
              message={
                query.trim()
                  ? `未找到匹配「${query.trim()}」的对端仓库或分支。`
                  : "当前仓库尚未配对其他设备，或仍为单机仓库。"
              }
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleOpenMesh}
            >
              前往仓库拓扑页迁移或配对
            </Button>
          </div>
        ) : (
          <ScrollArea className="max-h-[260px]">
            <div
              role="listbox"
              aria-label="可用对端分支"
              className="space-y-1 p-2"
            >
              {candidates.map((candidate, idx) => {
                const selected = idx === activeIndex;
                const isBound =
                  threadSummary.binding?.peerHostId ===
                    candidate.instance.hostId &&
                  threadSummary.binding?.peerBranch === candidate.branch;
                return (
                  <Button
                    key={candidate.key}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    variant={selected ? "secondary" : "ghost"}
                    disabled={savingSticky}
                    className="h-auto w-full items-start justify-between gap-3 px-3 py-2 text-left font-normal"
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => void handleSelectCandidate(candidate)}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">
                          {candidate.machineLabel}
                        </span>
                        <span className="text-muted-foreground">·</span>
                        <span className="truncate font-mono text-xs text-foreground">
                          {candidate.branch}
                        </span>
                        {isBound ? (
                          <Badge variant="outline">已固定</Badge>
                        ) : null}
                        {!candidate.online ? (
                          <Badge variant="outline">离线</Badge>
                        ) : null}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {candidate.instance.displayName}
                        {candidate.instance.dirtyCount > 0
                          ? ` · ${candidate.instance.dirtyCount} 个未提交改动`
                          : ""}
                        {candidate.online
                          ? candidate.machine?.rttMs !== null &&
                            candidate.machine?.rttMs !== undefined
                            ? ` · ${formatRttMs(candidate.machine.rttMs)}`
                            : ""
                          : ` · 上次在线 ${formatRelativeOrLocalTime(candidate.machine?.lastSeenAtMs ?? candidate.instance.lastScannedAtMs)}`}
                      </div>
                    </div>
                    <Icon
                      name="GitBranch"
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </Button>
                );
              })}
            </div>
          </ScrollArea>
        )}
      </div>

      {stickyError ? (
        <div className="border-t border-border px-3 py-2">
          <ErrorRecoveryCard error={stickyError} compact />
        </div>
      ) : null}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-3 py-2">
        {threadId ? (
          <div className="flex items-center gap-2">
            <Checkbox
              id="gangway-sticky-binding"
              checked={stickyChecked}
              disabled={savingSticky}
              onCheckedChange={(checked) => setStickyChecked(checked === true)}
            />
            <Label
              htmlFor="gangway-sticky-binding"
              className="cursor-pointer text-xs font-normal text-muted-foreground"
            >
              在本线程保持固定
            </Label>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">
            选择后将在草稿中插入引用，仅在本轮发送时生效
          </span>
        )}
        <span className="hidden text-xs text-muted-foreground sm:inline">
          Enter 插入 · Esc 关闭
        </span>
      </div>
    </div>
  );
}
