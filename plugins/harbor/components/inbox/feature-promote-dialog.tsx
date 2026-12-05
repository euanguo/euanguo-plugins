import { useEffect, useMemo, useState } from "react";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import {
  RepoPickAndRoleSection,
  validateBranchMapError,
  validateFeatureSlugError,
} from "@/components/inbox/inbox-dialog-shell";
import { RepositoryResults } from "@/components/inbox/repository-results";
import { Button } from "@bb-ui/button";
import { ConfirmDialogFooter } from "@/components/ui/confirm-dialog-footer";
import { DialogActions, DialogError, Field } from "@/components/ui/control";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Modal } from "@/components/ui/modal";
import { useDialogTask } from "@/hooks/use-dialog-task";
import type { FeaturesApi, RepositoryResult } from "@/hooks/use-harbor-mutations";
import { asciiSlug, type Feature } from "@/lib/domain/features";

const humanizeWorkspaceName = (raw: string) =>
  raw
    .replace(/^bb\//u, "")
    .replace(/[-_]thr_[a-z0-9]+$/u, "")
    .trim() || raw;

export function FeaturePromoteDialog({
  open,
  source,
  projects,
  onPromote,
  onPromoted,
  onClose,
}: {
  readonly open: boolean;
  readonly source: {
    readonly environmentId: string;
    readonly workspaceLabel: string;
    readonly branch: string | null;
    readonly projectId: string;
  } | null;
  readonly projects: readonly PluginSidebarProject[];
  readonly onPromote: FeaturesApi["promote"];
  readonly onPromoted: (feature: Feature) => void;
  readonly onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [baseBranch, setBaseBranch] = useState("");
  const [repositories, setRepositories] = useState<string[]>([]);
  const [branches, setBranches] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, "worktree" | "ref">>({});
  const [results, setResults] = useState<{
    feature: Feature;
    repositories: readonly RepositoryResult[];
  } | null>(null);
  const task = useDialogTask<unknown>();

  useEffect(() => {
    if (!open || !source) return;
    const readable = humanizeWorkspaceName(source.workspaceLabel);
    setName(readable);
    setSlug(asciiSlug(readable).slice(0, 40));
    setSlugTouched(false);
    setBaseBranch("");
    setRepositories([]);
    setBranches({});
    setRoles({});
    setResults(null);
    task.reset();
  }, [open, source?.environmentId]);

  const candidates = useMemo(
    () => projects.filter((p) => !source || p.id !== source.projectId),
    [projects, source],
  );
  if (!open || !source) return null;

  const slugError = validateFeatureSlugError(slug);
  const branchErrorText = validateBranchMapError(repositories, roles, (id) => branches[id] ?? "");

  const submit = () => {
    if (task.busy || !name.trim() || slugError || branchErrorText) return;
    void task.run(async () => {
      const outcome = await onPromote({
        environmentId: source.environmentId,
        name: name.trim(),
        slug: slug.trim() || null,
        baseBranch: baseBranch.trim() || null,
        additionalRepositories: repositories.map((projectId) => {
          const role = roles[projectId] ?? "worktree";
          return {
            projectId,
            role,
            branch: role === "ref" ? null : branches[projectId]?.trim() || null,
            baseBranch: baseBranch.trim() || null,
          };
        }),
      });
      if (outcome.repositories.some((i) => i.outcome === "blocked")) {
        setResults(outcome);
        return;
      }
      onPromoted(outcome.feature);
    }, "Could not promote workspace.");
  };

  if (results) {
    return (
      <Modal
        open
        onClose={() => onPromoted(results.feature)}
        title={`Promoted to ${results.feature.name}`}
        subtitle="Some sibling repositories could not be attached."
        icon="Layers"
        width="32rem"
        footer={
          <DialogActions>
            <Button size="sm" onClick={() => onPromoted(results.feature)}>
              Done
            </Button>
          </DialogActions>
        }
      >
        <RepositoryResults results={results.repositories} />
      </Modal>
    );
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!task.busy) onClose();
      }}
      title="Promote to multi-repo feature"
      subtitle="Keep existing threads intact and bring sibling repositories alongside this worktree."
      icon="Layers"
      busy={task.busy}
      width="32rem"
      footer={
        <ConfirmDialogFooter
          cancelLabel="Cancel"
          submitLabel={task.busy ? "Promoting…" : "Promote to Feature"}
          busy={task.busy}
          disabled={!name.trim() || slugError !== null || branchErrorText !== null}
          onSubmit={submit}
          onCancel={onClose}
        />
      }
    >
      <div className="grid gap-3">
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-2 text-xs">
          <Icon name="FolderGit" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium text-foreground">{source.workspaceLabel}</p>
            <p className="whitespace-normal text-2xs leading-snug text-muted-foreground">
              {source.branch ? `Branch ${source.branch} · ` : ""}Existing conversation history
              preserved
            </p>
          </div>
        </div>
        <Field label="Feature name">
          <Input
            autoFocus
            value={name}
            maxLength={60}
            disabled={task.busy}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setName(v);
              if (!slugTouched) setSlug(asciiSlug(v).slice(0, 40));
            }}
          />
        </Field>
        <Field label="Folder slug" error={slugError}>
          <Input
            value={slug}
            maxLength={40}
            disabled={task.busy}
            className="font-mono text-2xs"
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(e.currentTarget.value.toLowerCase());
            }}
          />
        </Field>
        <Field label="Base branch (optional)">
          <Input
            value={baseBranch}
            maxLength={200}
            disabled={task.busy}
            placeholder="e.g. main"
            className="font-mono text-2xs"
            onChange={(e) => setBaseBranch(e.currentTarget.value)}
          />
        </Field>
        <Field label="Bring sibling repositories along (optional)">
          <div className="grid gap-2">
            <p className="-mt-1 text-2xs text-muted-foreground">
              Checked repositories can be attached as writable Worktrees or read-only Refs.
            </p>
            <RepoPickAndRoleSection
              projects={candidates}
              repositories={repositories}
              roles={roles}
              placeholderBranch={source.branch ?? "auto"}
              disabled={task.busy}
              pickerMaxHeightClass="max-h-36"
              listMaxHeightClass="max-h-28"
              getBranch={(id) => branches[id] ?? ""}
              branchErrorText={branchErrorText}
              onSelectedChange={setRepositories}
              onRoleChange={(id, r) => setRoles((p) => ({ ...p, [id]: r }))}
              onBranchChange={(id, v) => setBranches((p) => ({ ...p, [id]: v }))}
            />
          </div>
        </Field>
        {task.error ? <DialogError>{task.error}</DialogError> : null}
      </div>
    </Modal>
  );
}
