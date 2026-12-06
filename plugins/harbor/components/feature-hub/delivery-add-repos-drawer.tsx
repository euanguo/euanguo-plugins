import { useEffect, useMemo, useState } from "react";
import { useSdk, type PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { RepositoryPicker } from "@/components/inbox/repository-picker";
import { RepositoryResults } from "@/components/inbox/repository-results";
import { RepoRoleBranchList } from "@/components/inbox/repo-role-branch-list";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import type {
  FeaturesApi,
  RepositoryPlan,
  RepositoryResult,
} from "@/hooks/use-harbor-mutations";
import { useWorkspacePaths } from "@/hooks/use-harbor-state";
import { validBranchName } from "@/lib/domain/feature-materialize";
import {
  featureBranch,
  normalizeFeaturePath,
  type Feature,
  type FeatureMember,
} from "@/lib/domain/features";
import { errorMessage } from "@/lib/domain/rpc-error";

/**
 * Collapsible "+ Add repository" drawer for the Feature Hub `Delivery` tab.
 *
 * Only loads candidate BB projects and runs preflight plans while expanded,
 * keeping resting Delivery height focused on current repositories.
 */
export function DeliveryAddReposDrawer({
  feature,
  members,
  api,
  compact = false,
  onAdded,
  onClose,
}: {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly compact?: boolean;
  readonly onAdded: () => void;
  readonly onClose: () => void;
}) {
  const sdk = useSdk();
  const workspacePaths = useWorkspacePaths();
  const [candidates, setCandidates] = useState<PluginSidebarProject[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, "worktree" | "ref">>({});
  const [baseBranch, setBaseBranch] = useState("");
  const [plans, setPlans] = useState<ReadonlyMap<string, RepositoryPlan>>(new Map());
  const [results, setResults] = useState<readonly RepositoryResult[] | null>(null);
  const [busy, setBusy] = useState(false);

  const suggestedBranch = featureBranch(feature.slug);
  const branchOf = (projectId: string) => branches[projectId] ?? suggestedBranch;

  useEffect(() => {
    let cancelled = false;
    const homes = new Set(Object.values(api.homeProjects));
    const currentDirs = new Set(members.map((m) => m.directory));
    const currentRepos = new Set(members.map((m) => m.repository));
    const currentRepoPaths = new Set(
      members.map((m) => normalizeFeaturePath(m.repositoryPath)),
    );
    setProjectsError(null);
    void sdk.projects
      .list({})
      .then((list) => {
        if (cancelled) return;
        const available: PluginSidebarProject[] = list
          .filter((p) => {
            if (p.kind === "personal" || homes.has(p.id)) return false;
            const pHost = workspacePaths.projects[p.id]?.sourceHostId;
            if (feature.hostId && pHost && pHost !== feature.hostId) return false;
            if (currentDirs.has(p.name) || currentRepos.has(p.name)) return false;
            const sourcePath = workspacePaths.projects[p.id]?.sourcePath;
            if (sourcePath && currentRepoPaths.has(normalizeFeaturePath(sourcePath))) {
              return false;
            }
            return true;
          })
          .map((p) => ({
            id: p.id,
            name: p.name,
            isPersonal: false,
            href: `/projects/${p.id}`,
            settingsHref: `/projects/${p.id}/settings`,
          }));
        setCandidates(available);
        const availableIds = new Set(available.map((item) => item.id));
        setSelected((prev) => prev.filter((id) => availableIds.has(id)));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProjectsError(errorMessage(err, "Could not load repositories."));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api.homeProjects, feature.hostId, members, sdk, workspacePaths.projects]);

  useEffect(() => {
    const missing = selected.filter((projectId) => !plans.has(projectId));
    if (missing.length === 0) return;
    let cancelled = false;
    void api
      .planRepositories(
        feature.id,
        missing.map((projectId) => {
          const role = roles[projectId] ?? "worktree";
          return {
            projectId,
            role,
            branch:
              role === "ref" ? null : (branches[projectId] ?? suggestedBranch).trim() || null,
            baseBranch: baseBranch.trim() || null,
          };
        }),
      )
      .then((answers) => {
        if (cancelled) return;
        setPlans((current) => {
          const next = new Map(current);
          for (const answer of answers) next.set(answer.projectId, answer);
          return next;
        });
      })
      .catch((err: unknown) => {
        if (!cancelled) toast.error(errorMessage(err, "Could not verify repository plan."));
      });
    return () => {
      cancelled = true;
    };
  }, [api, baseBranch, branches, feature.id, plans, roles, selected, suggestedBranch]);

  const pickerStatus = useMemo(() => {
    const lines = new Map<string, { text: string; tone: "muted" | "ok" | "bad" }>();
    for (const projectId of selected) {
      const plan = plans.get(projectId);
      const role = plan?.role ?? roles[projectId] ?? "worktree";
      lines.set(
        projectId,
        plan === undefined
          ? { text: "Checking…", tone: "muted" }
          : plan.outcome === "blocked"
            ? { text: plan.reason ?? "Cannot be added.", tone: "bad" }
            : role === "ref"
              ? { text: "Read-only symlink (no branch created).", tone: "ok" }
              : plan.outcome === "reuse"
                ? { text: `Already checked out here on ${plan.branch}.`, tone: "ok" }
                : {
                    text: plan.newBranch
                      ? `New branch ${plan.branch} from ${plan.base ?? "HEAD"}.`
                      : `Existing branch ${plan.branch}.`,
                    tone: "ok",
                  },
      );
    }
    return lines;
  }, [plans, roles, selected]);

  const branchError = selected
    .filter((projectId) => (roles[projectId] ?? "worktree") !== "ref")
    .map((projectId) => branchOf(projectId).trim())
    .find((value) => value.length > 0 && !validBranchName(value));
  const baseBranchInvalid =
    baseBranch.trim().length > 0 && !validBranchName(baseBranch.trim());
  const branchErrorText =
    branchError !== undefined
      ? `${branchError} is not a valid branch name.`
      : baseBranchInvalid
        ? `${baseBranch.trim()} is not a valid base branch name.`
        : null;

  const addable = selected.filter((projectId) => {
    const plan = plans.get(projectId);
    return plan !== undefined && plan.outcome !== "blocked";
  });

  const handleAdd = () => {
    if (addable.length === 0 || busy || branchErrorText !== null) return;
    setBusy(true);
    const base = baseBranch.trim() || null;
    void api
      .addRepositories(
        feature.id,
        addable.map((projectId) => {
          const role = roles[projectId] ?? "worktree";
          return {
            projectId,
            role,
            branch: role === "ref" ? null : branchOf(projectId).trim() || null,
            baseBranch: base,
          };
        }),
        base,
      )
      .then((answer) => {
        setResults(answer);
        setSelected([]);
        setBranches({});
        setRoles({});
        setPlans(new Map());
        const addedCount = answer.filter((item) => item.outcome !== "blocked").length;
        if (addedCount > 0) {
          toast.success(
            addedCount === 1
              ? "Added repository to feature."
              : `Added ${addedCount} repositories to feature.`,
          );
          onAdded();
        }
        if (!answer.some((item) => item.outcome === "blocked")) {
          onClose();
        }
      })
      .catch((err: unknown) =>
        toast.error(errorMessage(err, "Could not add repositories.")),
      )
      .finally(() => setBusy(false));
  };

  return (
    <div className="grid gap-2 rounded-md border border-border bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-medium text-foreground">
          Add repository or read-only ref
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-2xs"
          onClick={onClose}
        >
          Done
        </Button>
      </div>

      {results?.some((item) => item.outcome === "blocked") ? (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 p-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-destructive">
              Some repositories could not be added
            </span>
            <button
              type="button"
              onClick={() => setResults(null)}
              className="text-[10px] text-muted-foreground hover:text-foreground"
            >
              Dismiss
            </button>
          </div>
          <RepositoryResults results={results} />
        </div>
      ) : null}

      {projectsError !== null ? (
        <p className="text-2xs text-destructive">{projectsError}</p>
      ) : candidates.length === 0 ? (
        <p className="text-2xs text-muted-foreground">
          Every available project on this machine is already attached.
        </p>
      ) : (
        <div className="grid gap-2">
          <RepositoryPicker
            projects={candidates}
            selected={selected}
            onChange={(next) => {
              setSelected(next);
              setPlans(
                (current) =>
                  new Map([...current].filter(([projectId]) => next.includes(projectId))),
              );
              setBranches((current) =>
                Object.fromEntries(
                  Object.entries(current).filter(([projectId]) => next.includes(projectId)),
                ),
              );
            }}
            status={pickerStatus}
            disabled={busy}
            maxHeightClassName="max-h-40"
          />
          {selected.length > 0 ? (
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                <span className="text-2xs text-muted-foreground">Base</span>
                <Input
                  value={baseBranch}
                  maxLength={200}
                  placeholder="default HEAD (or main)"
                  disabled={busy}
                  onChange={(e) => {
                    setBaseBranch(e.currentTarget.value);
                    setPlans(new Map());
                  }}
                  className="h-6 flex-1 font-mono text-2xs"
                />
              </div>
              <RepoRoleBranchList
                projectIds={selected}
                projects={candidates}
                roles={roles}
                getBranch={branchOf}
                placeholderBranch={suggestedBranch || "branch"}
                disabled={busy}
                compact={compact}
                onRoleChange={(projectId, choice) => {
                  setRoles((prev) => ({ ...prev, [projectId]: choice }));
                  setPlans((current) => {
                    const next = new Map(current);
                    next.delete(projectId);
                    return next;
                  });
                }}
                onBranchChange={(projectId, value) => {
                  setBranches((prev) => ({ ...prev, [projectId]: value }));
                  setPlans((current) => {
                    const next = new Map(current);
                    next.delete(projectId);
                    return next;
                  });
                }}
              />
              {branchErrorText ? (
                <p className="text-[10px] text-destructive">{branchErrorText}</p>
              ) : null}
              <Button
                size="sm"
                className="h-7 text-2xs disabled:opacity-60"
                disabled={busy || addable.length === 0 || branchErrorText !== null}
                onClick={handleAdd}
              >
                {busy
                  ? "Adding…"
                  : addable.length <= 1
                    ? "Add repository"
                    : `Add ${addable.length} repositories`}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
