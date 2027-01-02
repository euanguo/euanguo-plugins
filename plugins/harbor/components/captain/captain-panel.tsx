/**
 * Standalone Captain (and Feature Captain fallback) right-panel tab combining
 * `CaptainHeaderStrip`, `+ Adopt` picker, `+ Dispatch` inline form,
 * `CrewBoardView`, and `CaptainHandoffDialog`.
 */
import { useMemo, useState, type KeyboardEvent } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { CaptainHandoffDialog } from "@/components/captain/captain-handoff-dialog";
import { CaptainHeaderStrip } from "@/components/captain/captain-header-strip";
import { CrewBoardView } from "@/components/captain/crew-board-view";
import { useThreadFeature } from "@/components/feature-hub/use-thread-feature";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import { useCaptainMutations, useCaptainState } from "@/hooks/use-captain";
import { useHarborStore } from "@/hooks/use-harbor-store";
import type { CaptainRecord } from "@/lib/domain/captain";
import type { FeatureMember } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";

export interface DispatchProjectOption {
  readonly id: string;
  readonly name: string;
}

/**
 * Restricts Feature Captain dispatch targets to the bound Feature's home
 * project (or writable member repository projects) so the picker matches
 * server-side `assertFeatureSpawnScope`. Standalone Captains see all projects.
 */
export function resolveCaptainDispatchProjects<T extends DispatchProjectOption>(input: {
  readonly captain: Pick<CaptainRecord, "scopeKind" | "featureId">;
  readonly projects: readonly T[];
  readonly homeProjects: Readonly<Record<string, string>>;
  readonly featureMembers: readonly Pick<FeatureMember, "featureId" | "role" | "path">[];
  readonly environmentPaths: Readonly<Record<string, { readonly path?: string | null; readonly projectId: string }>>;
}): readonly T[] {
  if (input.captain.scopeKind !== "feature" || input.captain.featureId === null) {
    return input.projects;
  }
  const allowedIds = new Set<string>();
  const homeProjectId = input.homeProjects[input.captain.featureId];
  if (homeProjectId) allowedIds.add(homeProjectId);
  for (const member of input.featureMembers) {
    if (member.featureId !== input.captain.featureId || member.role === "ref") continue;
    for (const env of Object.values(input.environmentPaths)) {
      if (env.path === member.path) allowedIds.add(env.projectId);
    }
  }
  if (allowedIds.size === 0) return [];
  return input.projects.filter((project) => allowedIds.has(project.id));
}

export function resolveEffectiveProjectId(
  selectedProjectId: string,
  candidates: readonly DispatchProjectOption[],
): string {
  if (candidates.some((project) => project.id === selectedProjectId)) {
    return selectedProjectId;
  }
  return candidates[0]?.id ?? "";
}

export const CAPTAIN_TAB_ID = "captain";

export const CAPTAIN_TAB_REF = {
  id: CAPTAIN_TAB_ID,
  context: { kind: "thread" as const },
  availability: "fixed" as const,
};

/**
 * Visible when Captain mode is enabled and the thread is an active/paused
 * Captain that is either `standalone` or a `feature` Captain not currently
 * surfaced by Feature Hub.
 */
export function useCaptainPanelVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const captainSlice = useHarborStore((s) => s.captain);
  const { feature } = useThreadFeature(environment, threadId);

  if (!captainSlice.settings.enabled) return false;
  const captain = captainSlice.captains.find(
    (entry) =>
      entry.threadId === threadId &&
      (entry.state === "active" || entry.state === "paused"),
  );
  if (captain === undefined) return false;
  return captain.scopeKind === "standalone" || feature === null;
}

export function CaptainPanel({ threadId }: ExperimentalThreadTabProps) {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const { threads, projects } = useSidebarThreads();
  const workspacePaths = useHarborStore((s) => s.workspacePaths);
  const featuresSlice = useHarborStore((s) => s.features);
  const lifecycleRows = useHarborStore((s) => s.lifecycleRows);
  const settledRows = useHarborStore((s) => s.settledRows);

  const [adoptOpen, setAdoptOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);

  const [adoptQuery, setAdoptQuery] = useState("");
  const [adoptingId, setAdoptingId] = useState<string | null>(null);

  const [dispatchProjectId, setDispatchProjectId] = useState(projects[0]?.id ?? "");
  const [dispatchTitle, setDispatchTitle] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatching, setDispatching] = useState(false);

  const captain = captainState.captainOfThread(threadId);
  const crewMembers = captainState.crewOfCaptain(threadId);

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const captainTitle = useMemo(() => {
    const row = threads.find((thread) => thread.id === threadId);
    return row ? threadDisplayTitle(row) : "Captain";
  }, [threadId, threads]);

  const settledThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, row] of lifecycleRows) {
      if (row.settledAt !== null) ids.add(id);
    }
    for (const row of settledRows) ids.add(row.id);
    return ids;
  }, [lifecycleRows, settledRows]);

  const offlineHostIds = useMemo(() => {
    const ids = new Set<string>();
    const hosts = workspacePaths.hosts;
    if (!hosts) return ids;
    for (const [hostId, descriptor] of Object.entries(hosts)) {
      if (descriptor.status === "disconnected") {
        ids.add(hostId);
      }
    }
    return ids;
  }, [workspacePaths.hosts]);

  const adoptCandidates = useMemo(() => {
    const blocked = new Set<string>([threadId]);
    for (const c of captainState.activeCaptains) blocked.add(c.threadId);
    for (const m of captainState.members) {
      if (m.state === "active") blocked.add(m.crewThreadId);
    }
    const q = adoptQuery.trim().toLowerCase();
    return threads
      .filter((t) => {
        if (t.isArchived || t.isHidden || blocked.has(t.id)) return false;
        if (q.length === 0) return true;
        const proj = projectNameById.get(t.projectId) ?? "";
        const branch = t.environment?.branchName ?? "";
        return (
          threadDisplayTitle(t).toLowerCase().includes(q) ||
          proj.toLowerCase().includes(q) ||
          branch.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 15);
  }, [adoptQuery, captainState.activeCaptains, captainState.members, projectNameById, threadId, threads]);

  const dispatchProjects = useMemo(
    () =>
      captain === undefined
        ? projects
        : resolveCaptainDispatchProjects({
            captain,
            projects,
            homeProjects: featuresSlice.homeProjects,
            featureMembers: featuresSlice.members,
            environmentPaths: workspacePaths.environments,
          }),
    [captain, featuresSlice.homeProjects, featuresSlice.members, projects, workspacePaths.environments],
  );

  if (!captainState.settings.enabled || captain === undefined) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <EmptyState
          icon="Compass"
          message="Promote this thread to Captain to coordinate crew threads from here."
        />
      </div>
    );
  }

  const effectiveProjectId = resolveEffectiveProjectId(dispatchProjectId, dispatchProjects);

  const handleAdopt = async (crewThreadId: string, label: string) => {
    if (adoptingId !== null) return;
    setAdoptingId(crewThreadId);
    try {
      const result = await mutations.adopt({
        captainThreadId: captain.threadId,
        crewThreadIds: [crewThreadId],
      });
      if (result.adopted.length > 0) {
        toast.success(`Adopted "${label}" into crew.`);
      } else {
        toast.error(result.skipped[0]?.reason ?? "Could not adopt thread.");
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not adopt thread."));
    } finally {
      setAdoptingId(null);
    }
  };

  const handleDispatch = async () => {
    const prompt = dispatchPrompt.trim();
    if (!prompt || !effectiveProjectId || dispatching) return;
    setDispatching(true);
    try {
      await mutations.dispatch({
        captainThreadId: captain.threadId,
        mode: "spawn",
        projectId: effectiveProjectId,
        prompt,
        title: dispatchTitle.trim() || undefined,
      });
      setDispatchPrompt("");
      setDispatchTitle("");
      setDispatchOpen(false);
      toast.success("Dispatched new crew thread.");
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not dispatch crew thread."));
    } finally {
      setDispatching(false);
    }
  };

  const onDispatchKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setDispatchOpen(false);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void handleDispatch();
    }
  };

  return (
    <div data-harbor-captain-panel={captain.threadId} className="flex h-full min-h-0 flex-col">
      <CaptainHeaderStrip
        key={captain.threadId}
        captain={captain}
        captainTitle={captainTitle}
        memberCount={crewMembers.length}
        onHandoff={() => setHandoffOpen(true)}
      />

      {/* Action bar */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">
            {captain.scopeKind === "feature" ? "Feature Captain" : "Standalone Captain"}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant={adoptOpen ? "secondary" : "outline"}
              size="sm"
              onClick={() => {
                setAdoptOpen((prev) => !prev);
                setDispatchOpen(false);
              }}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden />
              Adopt
            </Button>
            <Button
              type="button"
              variant={dispatchOpen ? "secondary" : "default"}
              size="sm"
              onClick={() => {
                setDispatchOpen((prev) => !prev);
                setAdoptOpen(false);
              }}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden />
              Dispatch
            </Button>
          </div>
        </div>

        {adoptOpen ? (
          <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2.5">
            <div className="flex items-center gap-1.5">
              <Input
                value={adoptQuery}
                aria-label="Search threads to adopt"
                placeholder="Search active threads across projects…"
                onChange={(e) => setAdoptQuery(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setAdoptOpen(false);
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setAdoptOpen(false)}
              >
                Done
              </Button>
            </div>
            {adoptCandidates.length === 0 ? (
              <p className="py-1 text-xs text-muted-foreground">
                No matching eligible threads found.
              </p>
            ) : (
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {adoptCandidates.map((thread) => {
                  const title = threadDisplayTitle(thread);
                  const projectName = projectNameById.get(thread.projectId) ?? "Project";
                  return (
                    <li
                      key={thread.id}
                      className="flex items-center justify-between gap-2 rounded border border-border/60 bg-background px-2 py-1.5 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-foreground">{title}</div>
                        <div className="truncate text-[10.5px] text-muted-foreground">
                          {projectName}
                          {thread.environment?.branchName
                            ? ` · ${thread.environment.branchName}`
                            : ""}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={adoptingId !== null}
                        onClick={() => void handleAdopt(thread.id, title)}
                      >
                        {adoptingId === thread.id ? "Adopting…" : "Adopt"}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        ) : null}

        {dispatchOpen ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleDispatch();
            }}
            onKeyDown={onDispatchKeyDown}
            className="space-y-2 rounded-md border border-border bg-muted/20 p-2.5"
          >
            {dispatchProjects.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-2 text-xs text-muted-foreground">
                {captain.scopeKind === "feature"
                  ? "Bound feature repository is unavailable right now."
                  : "No projects available to dispatch into."}
              </p>
            ) : (
              <Select value={effectiveProjectId} onValueChange={setDispatchProjectId}>
                <SelectTrigger aria-label="Target project for dispatched crew">
                  <SelectValue placeholder="Choose target project…" />
                </SelectTrigger>
                <SelectContent
                  data-harbor-overlay="dialog-popover"
                  data-radix-select-content=""
                  className={Z_DIALOG_POPOVER}
                >
                  {dispatchProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id} className="text-xs">
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              value={dispatchTitle}
              aria-label="Crew thread title"
              placeholder="Optional short title…"
              onChange={(e) => setDispatchTitle(e.currentTarget.value)}
            />
            <Textarea
              value={dispatchPrompt}
              aria-label="Task prompt"
              placeholder="Describe the task for this crew thread…"
              rows={3}
              onChange={(e) => setDispatchPrompt(e.currentTarget.value)}
            />
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDispatchOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={dispatching || !dispatchPrompt.trim() || !effectiveProjectId}
              >
                {dispatching ? "Dispatching…" : "Dispatch"}
              </Button>
            </div>
          </form>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <CrewBoardView
          key={captain.threadId}
          captainThreadId={captain.threadId}
          members={crewMembers}
          settledThreadIds={settledThreadIds}
          offlineHostIds={offlineHostIds}
        />
      </ScrollArea>

      <CaptainHandoffDialog
        open={handoffOpen}
        captain={captain}
        members={crewMembers}
        onClose={() => setHandoffOpen(false)}
      />
    </div>
  );
}
