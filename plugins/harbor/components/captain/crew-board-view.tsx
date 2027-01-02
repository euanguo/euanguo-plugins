/**
 * Shared 6-group crew board (`needsYou`, `failed`, `working`, `waiting`,
 * `done`, `stopped`) used by both standalone `CaptainPanel` and Feature Hub
 * Captain views.
 */
import { useMemo, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { captainRequestFocusBus, useCaptainMutations } from "@/hooks/use-captain";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import type { CaptainMemberRecord } from "@/lib/domain/captain";
import { threadDisplayTitle, threadIsWorking } from "@/lib/domain/inbox";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import { errorMessage } from "@/lib/domain/rpc-error";
import { cn } from "@/lib/ui/utils";

export const CREW_GROUP_ORDER = [
  "needsYou",
  "failed",
  "working",
  "waiting",
  "done",
  "stopped",
] as const;

export type CrewBoardGroup = (typeof CREW_GROUP_ORDER)[number];

export const GROUP_PREVIEW = 8;

const GROUP_META: Readonly<
  Record<CrewBoardGroup, { readonly label: string; readonly toneClass: string }>
> = {
  needsYou: { label: "Needs you", toneClass: "harbor-text-warning" },
  failed: { label: "Failed", toneClass: "text-destructive" },
  working: { label: "Working", toneClass: "harbor-captain-text" },
  waiting: { label: "Waiting", toneClass: "text-muted-foreground" },
  done: { label: "Done", toneClass: "harbor-text-success" },
  stopped: { label: "Stopped", toneClass: "text-muted-foreground" },
};

export type CrewBoardThreadLike = Pick<
  PluginSidebarThread,
  | "id"
  | "projectId"
  | "title"
  | "titleFallback"
  | "status"
  | "runtimeStatus"
  | "queuedWork"
  | "hasPendingInteraction"
  | "indicator"
  | "activity"
  | "isArchived"
  | "updatedAt"
  | "environment"
  | "host"
>;

export interface CrewBoardRowModel {
  readonly member: CaptainMemberRecord;
  readonly thread: CrewBoardThreadLike | undefined;
  readonly title: string;
  readonly group: CrewBoardGroup;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly branchName: string | null;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly isOfflineHost: boolean;
  readonly relativeTime: string;
}

export interface CrewBoardGroupModel {
  readonly id: CrewBoardGroup;
  readonly label: string;
  readonly toneClass: string;
  readonly items: readonly CrewBoardRowModel[];
  readonly defaultCollapsed: boolean;
}

export interface CrewBoardModel {
  readonly totalCount: number;
  readonly filteredCount: number;
  readonly distinctProjects: number;
  readonly hasLiveWork: boolean;
  readonly showSearch: boolean;
  readonly groups: readonly CrewBoardGroupModel[];
}

export function classifyCrewMemberGroup(input: {
  readonly thread: CrewBoardThreadLike | undefined;
  readonly isPendingInteraction?: boolean;
  readonly isSettled?: boolean;
  readonly isOfflineHost?: boolean;
}): CrewBoardGroup {
  const { thread, isPendingInteraction = false, isSettled = false, isOfflineHost = false } = input;
  if (thread === undefined) return isSettled ? "done" : "stopped";
  if (isSettled || thread.isArchived) return "done";
  if (
    isPendingInteraction ||
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input"
  ) {
    return "needsYou";
  }
  if (thread.indicator === "unread-error" || thread.status === "error") {
    return "failed";
  }
  if (threadIsWorking(thread as PluginSidebarThread) || thread.status === "starting" || thread.status === "active") {
    return "working";
  }
  if (
    isOfflineHost ||
    thread.queuedWork === "waiting" ||
    thread.runtimeStatus === "waiting-for-host" ||
    thread.runtimeStatus === "provisioning"
  ) {
    return "waiting";
  }
  if (thread.indicator === "unread-success") {
    return "done";
  }
  return "stopped";
}

function rowTitle(
  member: CaptainMemberRecord,
  thread: CrewBoardThreadLike | undefined,
): string {
  if (thread !== undefined) return threadDisplayTitle(thread as PluginSidebarThread);
  return member.origin === "spawned" ? "Spawned crew thread" : "Adopted crew thread";
}

export function buildCrewBoardGroups(input: {
  readonly members: readonly CaptainMemberRecord[];
  readonly threadsById: ReadonlyMap<string, CrewBoardThreadLike>;
  readonly projectNames: ReadonlyMap<string, string>;
  readonly settledThreadIds?: ReadonlySet<string>;
  readonly pendingCrewIds?: ReadonlySet<string>;
  readonly offlineHostIds?: ReadonlySet<string>;
  readonly workspacePullRequests?: ReadonlyMap<string, WorkspacePullRequest>;
  readonly query?: string;
  readonly now: number;
}): CrewBoardModel {
  const activeMembers = input.members.filter((member) => member.state === "active");
  const projectSet = new Set<string>();
  const allRows: CrewBoardRowModel[] = [];

  for (const member of activeMembers) {
    const thread = input.threadsById.get(member.crewThreadId);
    const projectId = thread?.projectId ?? null;
    if (projectId !== null) projectSet.add(projectId);
    const hostId = thread?.host?.id ?? null;
    const isOfflineHost =
      (hostId !== null && input.offlineHostIds?.has(hostId) === true) ||
      thread?.runtimeStatus === "waiting-for-host";
    const envId = thread?.environment?.id ?? null;
    const pullRequest = envId ? (input.workspacePullRequests?.get(envId) ?? null) : null;
    const group = classifyCrewMemberGroup({
      thread,
      isPendingInteraction: input.pendingCrewIds?.has(member.crewThreadId) === true,
      isSettled: input.settledThreadIds?.has(member.crewThreadId) === true,
      isOfflineHost,
    });
    const timestamp = thread?.updatedAt ?? member.updatedAt;
    allRows.push({
      member,
      thread,
      title: rowTitle(member, thread),
      group,
      projectId,
      projectName: projectId ? (input.projectNames.get(projectId) ?? null) : null,
      branchName: thread?.environment?.branchName ?? null,
      pullRequest,
      isOfflineHost,
      relativeTime: relativeTimeLabel(timestamp, input.now),
    });
  }

  const normalizedQuery = (input.query ?? "").trim().toLowerCase();
  const filteredRows =
    normalizedQuery.length === 0
      ? allRows
      : allRows.filter((row) => {
          const hay = [
            row.title,
            row.projectName ?? "",
            row.branchName ?? "",
            row.member.origin,
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(normalizedQuery);
        });

  const buckets = new Map<CrewBoardGroup, CrewBoardRowModel[]>();
  for (const groupId of CREW_GROUP_ORDER) buckets.set(groupId, []);
  for (const row of filteredRows) {
    buckets.get(row.group)?.push(row);
  }
  for (const list of buckets.values()) {
    list.sort((a, b) => {
      const timeDiff =
        (b.thread?.updatedAt ?? b.member.updatedAt) -
        (a.thread?.updatedAt ?? a.member.updatedAt);
      if (timeDiff !== 0) return timeDiff;
      return a.member.crewThreadId.localeCompare(b.member.crewThreadId);
    });
  }

  const hasLiveWork =
    (buckets.get("needsYou")?.length ?? 0) > 0 ||
    (buckets.get("working")?.length ?? 0) > 0 ||
    (buckets.get("waiting")?.length ?? 0) > 0;

  const groups: CrewBoardGroupModel[] = [];
  for (const groupId of CREW_GROUP_ORDER) {
    const items = buckets.get(groupId) ?? [];
    if (items.length === 0) continue;
    const meta = GROUP_META[groupId];
    groups.push({
      id: groupId,
      label: meta.label,
      toneClass: meta.toneClass,
      items,
      defaultCollapsed:
        hasLiveWork && (groupId === "done" || groupId === "stopped" || groupId === "failed"),
    });
  }

  return {
    totalCount: activeMembers.length,
    filteredCount: filteredRows.length,
    distinctProjects: projectSet.size,
    hasLiveWork,
    showSearch: activeMembers.length >= GROUP_PREVIEW,
    groups,
  };
}

function CrewStatusIcon({ group }: { readonly group: CrewBoardGroup }) {
  switch (group) {
    case "needsYou":
      return (
        <Icon
          name="AlertTriangle"
          className="harbor-text-warning size-3.5 shrink-0"
          aria-hidden
        />
      );
    case "failed":
      return (
        <Icon name="AlertCircle" className="size-3.5 shrink-0 text-destructive" aria-hidden />
      );
    case "working":
      return (
        <Icon
          name="Loading"
          className="harbor-captain-text size-3.5 shrink-0 animate-spin"
          aria-hidden
        />
      );
    case "waiting":
      return (
        <Icon name="Clock" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      );
    case "done":
      return (
        <Icon name="Check" className="harbor-text-success size-3.5 shrink-0" aria-hidden />
      );
    case "stopped":
      return (
        <span
          className="size-2 shrink-0 rounded-full bg-muted-foreground/45"
          aria-hidden="true"
        />
      );
  }
}

export function CrewBoardView({
  captainThreadId,
  members,
  settledThreadIds,
  pendingCrewIds,
  offlineHostIds,
  workspacePullRequests,
}: {
  readonly captainThreadId: string;
  readonly members: readonly CaptainMemberRecord[];
  readonly settledThreadIds?: ReadonlySet<string>;
  readonly pendingCrewIds?: ReadonlySet<string>;
  readonly offlineHostIds?: ReadonlySet<string>;
  readonly workspacePullRequests?: ReadonlyMap<string, WorkspacePullRequest>;
}) {
  const { threads, projects } = useSidebarThreads();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const mutations = useCaptainMutations();
  const now = useMinuteClock();

  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const [expandedGroups, setExpandedGroups] = useState<Readonly<Record<string, boolean>>>({});
  const [busyCrewIds, setBusyCrewIds] = useState<ReadonlySet<string>>(() => new Set());

  const threadsById = useMemo(
    () => new Map<string, CrewBoardThreadLike>(threads.map((t) => [t.id, t])),
    [threads],
  );
  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const model = useMemo(
    () =>
      buildCrewBoardGroups({
        members,
        threadsById,
        projectNames,
        settledThreadIds,
        pendingCrewIds,
        offlineHostIds,
        workspacePullRequests,
        query,
        now,
      }),
    [
      members,
      now,
      offlineHostIds,
      pendingCrewIds,
      projectNames,
      query,
      settledThreadIds,
      threadsById,
      workspacePullRequests,
    ],
  );

  const showProjectBadge = model.distinctProjects >= 2;

  const setRowBusy = (crewThreadId: string, busy: boolean) => {
    setBusyCrewIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(crewThreadId);
      else next.delete(crewThreadId);
      return next;
    });
  };

  const handleStop = async (row: CrewBoardRowModel) => {
    const id = row.member.crewThreadId;
    if (busyCrewIds.has(id)) return;
    setRowBusy(id, true);
    try {
      await sdk.threads.stop({ threadId: id });
      toast.success(`Stopped "${row.title}".`);
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not stop crew thread."));
    } finally {
      setRowBusy(id, false);
    }
  };

  const handleRelease = async (row: CrewBoardRowModel) => {
    const id = row.member.crewThreadId;
    if (busyCrewIds.has(id)) return;
    setRowBusy(id, true);
    try {
      await mutations.release({
        captainThreadId,
        crewThreadId: id,
      });
      toast.success(`Released "${row.title}".`);
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not release crew thread."));
    } finally {
      setRowBusy(id, false);
    }
  };

  const handleRowActivate = (row: CrewBoardRowModel) => {
    if (row.group === "needsYou") {
      captainRequestFocusBus.focus({
        captainThreadId,
        crewThreadId: row.member.crewThreadId,
      });
      return;
    }
    navigate.toThread(row.member.crewThreadId, { split: true });
  };

  if (model.totalCount === 0) {
    return (
      <EmptyStatePanel className="mx-3 my-3 text-xs">
        No crew threads assigned yet. Dispatch a new task or adopt an active thread.
      </EmptyStatePanel>
    );
  }

  return (
    <div data-harbor-crew-board={captainThreadId} className="flex flex-col gap-2.5 p-3">
      {model.showSearch ? (
        <Input
          value={query}
          aria-label="Filter crew threads"
          placeholder="Filter crew by title, project, branch, or origin…"
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
      ) : null}

      {model.groups.length === 0 ? (
        <EmptyStatePanel className="py-4 text-xs">
          No crew threads match "{query.trim()}".
        </EmptyStatePanel>
      ) : (
        model.groups.map((group) => {
          const isCollapsed = collapsed[group.id] ?? group.defaultCollapsed;
          const isExpanded = expandedGroups[group.id] === true;
          const visibleItems = isExpanded ? group.items : group.items.slice(0, GROUP_PREVIEW);
          const hiddenCount = group.items.length - visibleItems.length;

          return (
            <section key={group.id} className="space-y-1.5">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() =>
                  setCollapsed((prev) => ({ ...prev, [group.id]: !isCollapsed }))
                }
                className="flex w-full items-center justify-between gap-2 text-left text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Icon
                    name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                    className="size-3 shrink-0"
                    aria-hidden
                  />
                  <span className={cn("truncate", group.toneClass)}>{group.label}</span>
                  <Badge
                    variant={group.id === "failed" ? "destructive" : "secondary"}
                    className="tabular-nums"
                  >
                    {group.items.length}
                  </Badge>
                </span>
              </button>

              {isCollapsed ? null : (
                <ul className="space-y-1.5">
                  {visibleItems.map((row) => {
                    const prView = row.pullRequest
                      ? pullRequestPresentation(row.pullRequest)
                      : null;
                    const rowBusy = busyCrewIds.has(row.member.crewThreadId);
                    return (
                      <li
                        key={row.member.crewThreadId}
                        data-harbor-crew-row={row.member.crewThreadId}
                        className={cn(
                          "group flex flex-col gap-1 rounded-md border border-border/80 bg-background px-2.5 py-2 transition-colors hover:border-border hover:bg-muted/30",
                          row.isOfflineHost && "opacity-60 grayscale-[0.4]",
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => handleRowActivate(row)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                          >
                            <CrewStatusIcon group={row.group} />
                            <span className="min-w-0 truncate text-xs font-medium text-foreground">
                              {row.title}
                            </span>
                          </button>
                          <div className="flex shrink-0 items-center gap-1">
                            {row.group === "working" ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={rowBusy}
                                onClick={() => void handleStop(row)}
                                className="text-destructive hover:text-destructive"
                              >
                                Stop
                              </Button>
                            ) : null}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={rowBusy}
                              onClick={() => void handleRelease(row)}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              Release
                            </Button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pl-5 text-[10.5px] text-muted-foreground">
                          <Pill variant="outline" size="sm">
                            {row.member.origin === "spawned" ? "Spawned" : "Adopted"}
                          </Pill>
                          {showProjectBadge && row.projectName ? (
                            <Pill variant="secondary" size="sm">
                              {row.projectName}
                            </Pill>
                          ) : null}
                          {row.branchName ? (
                            <span className="inline-flex max-w-[7.5rem] items-center gap-0.5 truncate font-mono">
                              <Icon name="GitBranch" className="size-2.5 shrink-0" aria-hidden />
                              <span className="truncate">{row.branchName}</span>
                            </span>
                          ) : null}
                          {row.pullRequest && prView ? (
                            <Pill variant="outline" size="sm">
                              #{row.pullRequest.number} {prView.label}
                            </Pill>
                          ) : null}
                          {row.isOfflineHost ? (
                            <Pill variant="secondary" size="sm">
                              Offline host
                            </Pill>
                          ) : null}
                          <span className="ml-auto shrink-0 tabular-nums">{row.relativeTime}</span>
                        </div>
                      </li>
                    );
                  })}
                  {hiddenCount > 0 ? (
                    <li>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setExpandedGroups((prev) => ({ ...prev, [group.id]: true }))
                        }
                        className="w-full text-xs text-muted-foreground"
                      >
                        Show {hiddenCount} more
                      </Button>
                    </li>
                  ) : isExpanded && group.items.length > GROUP_PREVIEW ? (
                    <li>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setExpandedGroups((prev) => ({ ...prev, [group.id]: false }))
                        }
                        className="w-full text-xs text-muted-foreground"
                      >
                        Show fewer
                      </Button>
                    </li>
                  ) : null}
                </ul>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
