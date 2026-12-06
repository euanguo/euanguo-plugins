import { useEffect, useRef, useState } from "react";
import {
  experimental_useAppPanel as useAppPanel,
  useBbContext,
  useBbNavigate,
  experimental_usePanelTabs as usePanelTabs,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { NEW_CHAT_PANEL_PATH } from "@/app/new-chat/route";
import { DeliveryAddReposDrawer } from "@/components/feature-hub/delivery-add-repos-drawer";
import { DeliveryMatrixPreview } from "@/components/feature-hub/delivery-matrix-preview";
import { DeliveryMatrixRow } from "@/components/feature-hub/delivery-matrix-row";
import {
  DeliveryRepoCard,
  LinkedWorkspaceCard,
} from "@/components/feature-hub/delivery-repo-card";
import {
  useDeliveryRepoTargets,
  useElementWidth,
} from "@/components/feature-hub/use-delivery-targets";
import { Button } from "@bb-ui/button";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@bb-ui/table";
import { useFeatureGitMutations } from "@/hooks/use-feature-git";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import {
  buildCrossRepoGitStatusCommand,
  summarizeDeliveryMatrix,
  type FeatureGitSummary,
  type FeatureRepoGitStatus,
} from "@/lib/domain/feature-git";
import { validBranchName } from "@/lib/domain/feature-materialize";
import type {
  FeatureLinkedWorkspaceSummary,
  FeatureRepoThreadSummary,
} from "@/lib/domain/feature-thread-board";
import {
  featureBranch,
  type Feature,
  type FeatureMember,
} from "@/lib/domain/features";
import { errorMessage } from "@/lib/domain/rpc-error";
import { findDiffTabKey } from "@/lib/domain/workspace-tabs";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";

const EMPTY_REPOS: readonly FeatureRepoGitStatus[] = [];

/**
 * Unified `Delivery` tab for Feature Hub (merging former `Changes` + `Repos`
 * plus a truthful `Linked Workspaces` section for externally linked threads).
 *
 * Adapts automatically between 2-line responsive cards (`< 560px`, BB right
 * panel) and the full 6-column delivery table (`>= 560px`, modal / wide dock).
 */
export function FeatureHubDelivery({
  feature,
  members,
  gitSummary,
  loadingStatus,
  api,
  active = true,
  requestedDirectory,
  activeCountByDirectory,
  linkedWorkspaces,
  onRefreshStatus,
  onOpenThreadsForRepo,
  onDispatchInRepo,
  onClose,
}: {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly gitSummary: FeatureGitSummary | null;
  readonly loadingStatus: boolean;
  readonly api: FeaturesApi;
  readonly active?: boolean;
  readonly requestedDirectory?: { readonly directory: string; readonly seq: number } | string;
  readonly activeCountByDirectory?: ReadonlyMap<string, FeatureRepoThreadSummary>;
  readonly linkedWorkspaces: readonly FeatureLinkedWorkspaceSummary[];
  readonly onRefreshStatus: () => void;
  readonly onOpenThreadsForRepo?: (directory: string) => void;
  readonly onDispatchInRepo?: (directory: string) => void;
  readonly onClose?: () => void;
}) {
  const repos = gitSummary?.repos ?? EMPTY_REPOS;
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [batchPushing, setBatchPushing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adoptingEnvId, setAdoptingEnvId] = useState<string | null>(null);
  const [renamingDir, setRenamingDir] = useState<string | null>(null);
  const [upgradingDir, setUpgradingDir] = useState<string | null>(null);
  const [branchDraft, setBranchDraft] = useState("");
  const [removing, setRemoving] = useState<{
    readonly directory: string;
    readonly message: string | null;
  } | null>(null);

  const { ref: containerRef, width: containerWidth } = useElementWidth();
  const lastRequestedKeyRef = useRef<string | undefined>(undefined);
  const mutations = useFeatureGitMutations();
  const navigate = useBbNavigate();
  const bbContext = useBbContext();
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const diffTabKey = findDiffTabKey(panelTabs.tabs);
  const { targets, currentThreadInRepo } = useDeliveryRepoTargets(repos);

  const reqDir =
    typeof requestedDirectory === "string"
      ? requestedDirectory
      : requestedDirectory?.directory;
  const reqKey =
    typeof requestedDirectory === "string"
      ? requestedDirectory
      : requestedDirectory
        ? `${requestedDirectory.directory}#${requestedDirectory.seq}`
        : undefined;

  useEffect(() => {
    setAddOpen(false);
    setRenamingDir(null);
    setUpgradingDir(null);
    setRemoving(null);
  }, [feature.id]);

  useEffect(() => {
    if (
      reqDir &&
      reqKey &&
      reqKey !== lastRequestedKeyRef.current &&
      repos.some((r) => r.directory === reqDir)
    ) {
      lastRequestedKeyRef.current = reqKey;
      setSelectedDir(reqDir);
    } else if (selectedDir !== null && !repos.some((r) => r.directory === selectedDir)) {
      setSelectedDir(null);
    }
  }, [repos, reqDir, reqKey, selectedDir]);

  const summary = gitSummary ? summarizeDeliveryMatrix(gitSummary) : null;
  const inspectedRepo = repos.find((r) => r.directory === selectedDir) ?? null;
  const suggestedBranch = featureBranch(feature.slug);
  const featureDisabled = feature.state === "archived";
  const isWide = containerWidth >= 560;

  const gitByDir = new Map(repos.map((r) => [r.directory, r]));
  const memberByDir = new Map(members.map((m) => [m.directory, m]));

  const handleOpenDiffAndCommit = (directory: string) => {
    const target = targets.get(directory);
    if (currentThreadInRepo(directory, bbContext.threadId) && diffTabKey !== null) {
      panel.selectTab(diffTabKey);
      onClose?.();
      return;
    }
    if (target?.threadId) {
      navigate.toThread(target.threadId);
      onClose?.();
      return;
    }
    if (target?.environmentId) {
      navigate.toPluginPanel(NEW_CHAT_PANEL_PATH, { subPath: target.environmentId });
      onClose?.();
      return;
    }
    toast.info(`Open a thread in ${directory} to inspect BB native Git Changes.`);
  };

  const handlePushRepo = (directory: string) => {
    void mutations.pushRepo
      .mutate({ featureId: feature.id, directory })
      .then(() => {
        toast.success(`Pushed ${directory}.`);
        onRefreshStatus();
      })
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : `Push failed for ${directory}.`),
      );
  };

  const handlePushAllClean = async () => {
    if (summary === null || summary.cleanAheadRepos.length === 0 || batchPushing) return;
    setBatchPushing(true);
    let ok = 0;
    const failures: string[] = [];
    try {
      for (const repo of summary.cleanAheadRepos) {
        try {
          await mutations.pushRepo.mutate({
            featureId: feature.id,
            directory: repo.directory,
          });
          ok += 1;
        } catch (err: unknown) {
          failures.push(
            `${repo.directory}: ${err instanceof Error ? err.message : "failed"}`,
          );
        }
      }
      if (ok > 0) {
        toast.success(
          `Pushed ${ok} clean ${ok === 1 ? "repository" : "repositories"}.`,
        );
      }
      if (failures.length > 0) toast.error(failures.join("; "));
      onRefreshStatus();
    } finally {
      setBatchPushing(false);
    }
  };

  const handleRenameBranch = (directory: string) => {
    const clean = branchDraft.trim();
    if (!clean || !validBranchName(clean) || busy) return;
    setBusy(true);
    void api
      .renameMemberBranch(feature.id, directory, clean)
      .then((res) => {
        if (res.ok) {
          setRenamingDir(null);
          toast.success(`Renamed branch in ${directory}.`);
          onRefreshStatus();
        } else {
          toast.error(res.reason ?? "Could not rename branch.");
        }
      })
      .catch((err: unknown) =>
        toast.error(errorMessage(err, "Could not rename branch.")),
      )
      .finally(() => setBusy(false));
  };

  const handleUpgradeRef = (directory: string) => {
    const clean = branchDraft.trim();
    if (!clean || !validBranchName(clean) || busy) return;
    setBusy(true);
    void api
      .upgradeReferenceRepo({
        featureId: feature.id,
        directory,
        branch: clean,
      })
      .then((res) => {
        if (res.outcome === "created" || res.outcome === "reused") {
          setUpgradingDir(null);
          toast.success(
            `Initialized worktree for ${directory} on ${res.branch ?? clean}.`,
          );
          onRefreshStatus();
        } else {
          toast.error(res.reason ?? "Could not initialize worktree.");
        }
      })
      .catch((err: unknown) =>
        toast.error(errorMessage(err, "Could not initialize worktree.")),
      )
      .finally(() => setBusy(false));
  };

  const handleRemoveMember = (member: FeatureMember, force: boolean) => {
    if (busy) return;
    setBusy(true);
    const run =
      member.role === "ref"
        ? api.removeReferenceRepo(feature.id, member.directory)
        : api.removeRepository(feature.id, member.directory, force);
    void run
      .then((removed) => {
        if (removed) {
          setRemoving(null);
          toast.success(`Removed ${member.directory}.`);
          onRefreshStatus();
        } else {
          toast.error(`Could not remove ${member.directory}.`);
        }
      })
      .catch((err: unknown) => {
        const message = errorMessage(err, "Could not remove repository.");
        if (!force && member.role !== "ref") {
          setRemoving({ directory: member.directory, message });
        }
        toast.error(message);
      })
      .finally(() => setBusy(false));
  };

  const handleAdoptLinkedWorkspace = async (workspace: FeatureLinkedWorkspaceSummary) => {
    if (adoptingEnvId !== null) return;
    setAdoptingEnvId(workspace.environmentId);
    try {
      const ok = await api.adopt({
        environmentId: workspace.environmentId,
        featureId: feature.id,
      });
      if (ok) {
        toast.success(`Adopted ${workspace.projectName} into ${feature.name}.`);
        onRefreshStatus();
      } else {
        toast.error("Could not adopt workspace.");
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not adopt workspace."));
    } finally {
      setAdoptingEnvId(null);
    }
  };

  const allRefs =
    members.length > 0 && members.every((member) => member.role === "ref");
  const statusCmd = buildCrossRepoGitStatusCommand(repos);
  const dirtyLinkedCount = linkedWorkspaces.filter(
    (ws) =>
      ws.changes !== null &&
      (ws.changes.insertions > 0 || ws.changes.deletions > 0),
  ).length;
  const totalDirtyCount = (summary?.dirtyRepoCount ?? 0) + dirtyLinkedCount;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col text-xs">
      {/* Compact Delivery toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border px-3 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground">
            {members.length} {members.length === 1 ? "repo" : "repos"}
          </span>
          {totalDirtyCount > 0 ? (
            <>
              <span>·</span>
              <span className="harbor-text-warning font-medium">
                {totalDirtyCount} dirty
              </span>
            </>
          ) : null}
          {summary && summary.unpushedRepoCount > 0 ? (
            <>
              <span>·</span>
              <span className="harbor-text-info font-medium">
                {summary.unpushedRepoCount} ahead
              </span>
            </>
          ) : null}
          {linkedWorkspaces.length > 0 ? (
            <>
              <span>·</span>
              <span>{linkedWorkspaces.length} linked</span>
            </>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {summary && summary.cleanAheadRepos.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-2xs"
              disabled={batchPushing || mutations.pushRepo.isPending}
              onClick={() => void handlePushAllClean()}
            >
              {batchPushing
                ? "Pushing…"
                : `Push (${summary.cleanAheadRepos.length})`}
            </Button>
          ) : null}
          {statusCmd.length > 0 && isWide ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={() =>
                void copyWithAnnouncement(statusCmd, "git -C status commands")
              }
            >
              <Icon name="Copy" className="mr-1 size-3" aria-hidden />
              Copy status
            </Button>
          ) : null}
          <button
            type="button"
            title="Refresh delivery status"
            aria-label="Refresh delivery status"
            className="inline-flex h-6 items-center justify-center rounded-md px-1.5 text-2xs text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
            onClick={onRefreshStatus}
          >
            <Icon name="FolderSync" className="size-3.5" aria-hidden />
          </button>
          {!featureDisabled ? (
            <Button
              type="button"
              variant={addOpen ? "secondary" : "default"}
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={() => setAddOpen((prev) => !prev)}
            >
              <Icon name="Plus" className="mr-1 size-3" aria-hidden />
              Add repo
            </Button>
          ) : null}
        </div>
      </div>

      {/* Scrollable body */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {addOpen && !featureDisabled ? (
          <DeliveryAddReposDrawer
            feature={feature}
            members={members}
            api={api}
            compact={!isWide}
            onAdded={onRefreshStatus}
            onClose={() => setAddOpen(false)}
          />
        ) : null}

        {allRefs ? (
          <div
            data-harbor-ref-discussion-banner=""
            className="flex items-start gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-2 text-[11px] text-muted-foreground"
          >
            <Icon name="Info" className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              Discussion mode: repositories are read-only{" "}
              <span className="font-mono text-foreground">ref</span> symlinks. Click{" "}
              <span className="font-medium text-foreground">Init worktree</span> when
              ready to branch and edit.
            </span>
          </div>
        ) : null}

        {/* Attached member repositories */}
        {members.length === 0 ? (
          <EmptyStatePanel className="flex flex-col items-center gap-2 p-4 text-2xs">
            <EmptyState
              icon="FolderGit"
              message={
                loadingStatus
                  ? "Inspecting repository delivery status…"
                  : "No repositories attached to this feature yet."
              }
              messageClassName="text-2xs"
            />
            {!featureDisabled && !addOpen ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-auto min-h-6 px-2.5 py-1 text-2xs"
                onClick={() => setAddOpen(true)}
              >
                <Icon name="Plus" className="mr-1 size-3" aria-hidden />
                Add repository
              </Button>
            ) : null}
          </EmptyStatePanel>
        ) : isWide && repos.length > 0 ? (
          <div className="overflow-hidden rounded-md border border-border">
            <Table className="text-left text-2xs">
              <TableHeader>
                <TableRow className="border-b border-border/80 bg-muted/20 text-[10px] uppercase tracking-wide text-muted-foreground hover:bg-muted/20">
                  <TableHead className="h-auto px-3 py-1.5 font-medium">Repo</TableHead>
                  <TableHead className="h-auto px-2 py-1.5 font-medium">Branch</TableHead>
                  <TableHead className="h-auto px-2 py-1.5 font-medium">Working Tree</TableHead>
                  <TableHead className="h-auto px-2 py-1.5 font-medium">Sync</TableHead>
                  <TableHead className="h-auto px-2 py-1.5 font-medium">PR</TableHead>
                  <TableHead className="h-auto px-3 py-1.5 text-right font-medium">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {repos.map((repo) => {
                  const member = memberByDir.get(repo.directory) ?? null;
                  const dirtyFiles = repo.changedFiles + repo.untrackedFiles;
                  return (
                    <DeliveryMatrixRow
                      key={repo.directory}
                      repo={repo}
                      pullRequest={targets.get(repo.directory)?.pullRequest ?? null}
                      activeThreads={activeCountByDirectory?.get(repo.directory)}
                      isSelected={selectedDir === repo.directory}
                      busy={busy}
                      pushing={mutations.pushRepo.isPending || batchPushing}
                      isEditingBranch={
                        renamingDir === repo.directory || upgradingDir === repo.directory
                      }
                      isUpgradingRef={upgradingDir === repo.directory}
                      branchDraft={branchDraft}
                      isRemoving={removing?.directory === repo.directory}
                      removingMessage={removing?.message ?? null}
                      onBranchDraftChange={setBranchDraft}
                      onSubmitBranchEdit={() => {
                        if (upgradingDir === repo.directory) {
                          handleUpgradeRef(repo.directory);
                        } else {
                          handleRenameBranch(repo.directory);
                        }
                      }}
                      onCancelBranchEdit={() => {
                        setRenamingDir(null);
                        setUpgradingDir(null);
                      }}
                      onToggleInspect={() =>
                        setSelectedDir(
                          selectedDir === repo.directory ? null : repo.directory,
                        )
                      }
                      onPush={() => handlePushRepo(repo.directory)}
                      onOpenDiffAndCommit={() => handleOpenDiffAndCommit(repo.directory)}
                      onOpenPr={(url) => navigate.openUrl(url)}
                      onFilterThreads={
                        onOpenThreadsForRepo
                          ? () => onOpenThreadsForRepo(repo.directory)
                          : undefined
                      }
                      onDispatchInRepo={
                        !featureDisabled && onDispatchInRepo
                          ? () => onDispatchInRepo(repo.directory)
                          : undefined
                      }
                      onStartRenameBranch={
                        !featureDisabled && member !== null
                          ? () => {
                              setUpgradingDir(null);
                              setRenamingDir(repo.directory);
                              setBranchDraft(repo.branch ?? member.branch ?? "");
                            }
                          : undefined
                      }
                      onStartUpgradeRef={
                        !featureDisabled && member !== null && repo.role === "ref"
                          ? () => {
                              setRenamingDir(null);
                              setUpgradingDir(repo.directory);
                              setBranchDraft(suggestedBranch);
                            }
                          : undefined
                      }
                      onRequestRemove={
                        !featureDisabled && member !== null
                          ? () =>
                              member.role === "ref"
                                ? handleRemoveMember(member, false)
                                : setRemoving({
                                    directory: member.directory,
                                    message:
                                      dirtyFiles > 0
                                        ? `${member.directory} has ${dirtyFiles} uncommitted ${dirtyFiles === 1 ? "file" : "files"}.`
                                        : null,
                                  })
                          : undefined
                      }
                      onCancelRemove={() => setRemoving(null)}
                      onConfirmRemove={
                        member !== null
                          ? (force) => handleRemoveMember(member, force)
                          : undefined
                      }
                    />
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : (
          <ul className="grid gap-1.5">
            {members.map((member) => {
              const gitRepo = gitByDir.get(member.directory) ?? null;
              const dirtyFiles = gitRepo
                ? gitRepo.changedFiles + gitRepo.untrackedFiles
                : 0;
              return (
                <DeliveryRepoCard
                  key={member.path}
                  member={member}
                  gitRepo={gitRepo}
                  pullRequest={targets.get(member.directory)?.pullRequest ?? null}
                  activeThreads={activeCountByDirectory?.get(member.directory)}
                  isSelected={selectedDir === member.directory}
                  isHighlighted={reqDir === member.directory}
                  busy={busy}
                  pushing={mutations.pushRepo.isPending || batchPushing}
                  isEditingBranch={
                    renamingDir === member.directory || upgradingDir === member.directory
                  }
                  isUpgradingRef={upgradingDir === member.directory}
                  branchDraft={branchDraft}
                  removingMessage={removing?.message ?? null}
                  isRemoving={removing?.directory === member.directory}
                  onBranchDraftChange={setBranchDraft}
                  onSubmitBranchEdit={() => {
                    if (upgradingDir === member.directory) {
                      handleUpgradeRef(member.directory);
                    } else {
                      handleRenameBranch(member.directory);
                    }
                  }}
                  onCancelBranchEdit={() => {
                    setRenamingDir(null);
                    setUpgradingDir(null);
                  }}
                  onToggleInspect={() =>
                    setSelectedDir(
                      selectedDir === member.directory ? null : member.directory,
                    )
                  }
                  onOpenDiffAndCommit={() => handleOpenDiffAndCommit(member.directory)}
                  onPush={() => handlePushRepo(member.directory)}
                  onOpenPr={(url) => navigate.openUrl(url)}
                  onFilterThreads={
                    onOpenThreadsForRepo
                      ? () => onOpenThreadsForRepo(member.directory)
                      : undefined
                  }
                  onDispatchInRepo={
                    onDispatchInRepo
                      ? () => onDispatchInRepo(member.directory)
                      : undefined
                  }
                  onStartRenameBranch={() => {
                    setUpgradingDir(null);
                    setRenamingDir(member.directory);
                    setBranchDraft(member.branch ?? "");
                  }}
                  onStartUpgradeRef={() => {
                    setRenamingDir(null);
                    setUpgradingDir(member.directory);
                    setBranchDraft(suggestedBranch);
                  }}
                  onRequestRemove={() =>
                    member.role === "ref"
                      ? handleRemoveMember(member, false)
                      : setRemoving({
                          directory: member.directory,
                          message:
                            dirtyFiles > 0
                              ? `${member.directory} has ${dirtyFiles} uncommitted ${dirtyFiles === 1 ? "file" : "files"}.`
                              : null,
                        })
                  }
                  onCancelRemove={() => setRemoving(null)}
                  onConfirmRemove={(force) => handleRemoveMember(member, force)}
                />
              );
            })}
          </ul>
        )}

        {/* Inline read-only diff preview */}
        {inspectedRepo ? (
          <DeliveryMatrixPreview
            featureId={feature.id}
            repo={inspectedRepo}
            active={active}
            canSplit={containerWidth >= 600}
            onOpenNativeDiff={() => handleOpenDiffAndCommit(inspectedRepo.directory)}
            onClosePreview={() => setSelectedDir(null)}
          />
        ) : null}

        {/* Linked / Adopted external workspaces */}
        {linkedWorkspaces.length > 0 ? (
          <section className="grid gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Linked Workspaces ({linkedWorkspaces.length})
              </h3>
            </div>
            <ul className="grid gap-1.5">
              {linkedWorkspaces.map((ws) => (
                <LinkedWorkspaceCard
                  key={ws.environmentId}
                  workspace={ws}
                  adopting={adoptingEnvId === ws.environmentId}
                  onOpenThread={() => {
                    navigate.toThread(ws.leadThreadId);
                    onClose?.();
                  }}
                  onOpenPr={(url) => navigate.openUrl(url)}
                  onAdopt={
                    featureDisabled
                      ? undefined
                      : () => void handleAdoptLinkedWorkspace(ws)
                  }
                />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
