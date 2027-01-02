/**
 * Standalone Captain (and Feature Captain fallback) right-panel tab combining
 * `CaptainHeaderStrip`, `+ Adopt` picker, `+ Dispatch` inline form,
 * `CrewBoardView`, and `CaptainHandoffDialog`.
 */
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { CaptainHandoffDialog } from "@/components/captain/captain-handoff-dialog";
import { CaptainHeaderStrip } from "@/components/captain/captain-header-strip";
import { CrewBoardView } from "@/components/captain/crew-board-view";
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
import { featureRootParent, normalizePath } from "@/lib/domain/feature-root";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";

export interface DispatchProjectOption {
  readonly id: string;
  readonly name: string;
}

export interface CaptainDispatchTarget {
  readonly key: string;
  readonly label: string;
  readonly projectId: string | undefined;
  readonly directory: string | undefined;
}

/**
 * Resolves valid dispatch targets for a Captain:
 * - Standalone Captains list all projects (`project:<id>`).
 * - Feature Captains look up `homeProjectId` by normalized container path
 *   (`feature.rootPath ?? feature.draftRootPath`), offering the Feature root
 *   plus writable member directories (excluding read-only `ref` members) so
 *   targets align with `server/captain/service.ts` `assertFeatureSpawnScope`.
 */
export function resolveCaptainDispatchTargets(input: {
  readonly captain: Pick<CaptainRecord, "scopeKind" | "featureId">;
  readonly projects: readonly DispatchProjectOption[];
  readonly features: readonly Pick<Feature, "id" | "rootPath" | "draftRootPath">[];
  readonly homeProjects: Readonly<Record<string, string>>;
  readonly featureMembers: readonly Pick<FeatureMember, "featureId" | "role" | "directory">[];
}): readonly CaptainDispatchTarget[] {
  if (input.captain.scopeKind !== "feature" || input.captain.featureId === null) {
    return input.projects.map((project) => ({
      key: `project:${project.id}`,
      label: project.name,
      projectId: project.id,
      directory: undefined,
    }));
  }

  const boundFeature = input.features.find((feature) => feature.id === input.captain.featureId);
  if (boundFeature === undefined) return [];

  const rootForHome = boundFeature.rootPath ?? boundFeature.draftRootPath ?? null;
  const homeProjectId =
    rootForHome === null
      ? undefined
      : input.homeProjects[normalizePath(featureRootParent(rootForHome))];

  const targets: CaptainDispatchTarget[] = [];
  if (boundFeature.rootPath !== null || homeProjectId !== undefined) {
    targets.push({
      key: "feature-root",
      label: "All repos (Feature root)",
      projectId: homeProjectId,
      directory: undefined,
    });
  }
  for (const member of input.featureMembers) {
    if (member.featureId !== input.captain.featureId || member.role === "ref") continue;
    targets.push({
      key: `dir:${member.directory}`,
      label: member.directory,
      projectId: homeProjectId,
      directory: member.directory,
    });
  }
  return targets;
}

export function resolveEffectiveDispatchTarget(
  selectedKey: string,
  candidates: readonly CaptainDispatchTarget[],
): CaptainDispatchTarget | undefined {
  return candidates.find((target) => target.key === selectedKey) ?? candidates[0];
}

export {
  CAPTAIN_TAB_ID,
  CAPTAIN_TAB_REF,
  isCaptainPanelVisible,
  resolveCaptainPanelVisibility,
  useCaptainPanelVisible,
} from "@/components/captain/captain-tab-ref";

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

  const [dispatchTargetKey, setDispatchTargetKey] = useState("");
  const [dispatchTitle, setDispatchTitle] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatching, setDispatching] = useState(false);

  useEffect(() => {
    setAdoptOpen(false);
    setDispatchOpen(false);
    setHandoffOpen(false);
    setAdoptQuery("");
    setDispatchTitle("");
    setDispatchPrompt("");
    setDispatchTargetKey("");
  }, [threadId]);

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

  const dispatchTargets = useMemo(
    () =>
      captain === undefined
        ? []
        : resolveCaptainDispatchTargets({
            captain,
            projects,
            features: featuresSlice.features,
            homeProjects: featuresSlice.homeProjects,
            featureMembers: featuresSlice.members,
          }),
    [captain, featuresSlice.features, featuresSlice.homeProjects, featuresSlice.members, projects],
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

  const effectiveTarget = resolveEffectiveDispatchTarget(dispatchTargetKey, dispatchTargets);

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
    if (!prompt || effectiveTarget === undefined || dispatching) return;
    setDispatching(true);
    try {
      await mutations.dispatch({
        captainThreadId: captain.threadId,
        mode: "spawn",
        prompt,
        title: dispatchTitle.trim() || undefined,
        ...(effectiveTarget.projectId === undefined
          ? {}
          : { projectId: effectiveTarget.projectId }),
        ...(effectiveTarget.directory === undefined
          ? {}
          : { directory: effectiveTarget.directory }),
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
            {dispatchTargets.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-2 text-xs text-muted-foreground">
                {captain.scopeKind === "feature"
                  ? "Bound feature repository is unavailable right now."
                  : "No projects available to dispatch into."}
              </p>
            ) : (
              <Select value={effectiveTarget?.key ?? ""} onValueChange={setDispatchTargetKey}>
                <SelectTrigger
                  aria-label={
                    captain.scopeKind === "feature"
                      ? "Target repository for dispatched crew"
                      : "Target project for dispatched crew"
                  }
                >
                  <SelectValue
                    placeholder={
                      captain.scopeKind === "feature"
                        ? "Choose target repository…"
                        : "Choose target project…"
                    }
                  />
                </SelectTrigger>
                <SelectContent
                  data-harbor-overlay="dialog-popover"
                  data-radix-select-content=""
                  className={Z_DIALOG_POPOVER}
                >
                  {dispatchTargets.map((target) => (
                    <SelectItem key={target.key} value={target.key} className="text-xs">
                      {target.label}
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
                disabled={dispatching || !dispatchPrompt.trim() || effectiveTarget === undefined}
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
