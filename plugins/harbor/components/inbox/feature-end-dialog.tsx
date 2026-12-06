import { useEffect, useId, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { harborRpcContract } from "@/server/contract";
import { TypeToConfirmField } from "@/components/inbox/inbox-dialog-shell";
import { Checkbox } from "@bb-ui/checkbox";
import { Label } from "@bb-ui/label";
import { ConfirmDialogFooter } from "@/components/ui/confirm-dialog-footer";
import { DialogError } from "@/components/ui/control";
import { Modal } from "@/components/ui/modal";
import { useDialogTask } from "@/hooks/use-dialog-task";
import { useFeatureHealth } from "@/hooks/use-feature-git";
import { errorMessage } from "@/lib/domain/rpc-error";
import type { Feature } from "@/lib/domain/features";
import { cn } from "@/lib/ui/utils";

type Survey = {
  featureName: string;
  rootPath: string | null;
  repositories: string[];
  threadCount: number;
  createdBranches: number;
  warnings: string[];
  requiresConfirmation: boolean;
};

/** Finishing or deleting a feature, backed by a pre-flight survey and optional type-to-confirm guard. */
export function FeatureEndDialog({
  mode,
  feature,
  onClose,
}: {
  mode: "finish" | "delete" | null;
  feature: Feature | null;
  onClose: () => void;
}) {
  const deleteBranchesId = useId();
  const rpc = useRpc<typeof harborRpcContract>();
  const open = mode !== null && feature !== null;
  const [deleteBranches, setDeleteBranches] = useState(false);
  const [survey, setSurvey] = useState<Survey | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [completed, setCompleted] = useState(false);
  const task = useDialogTask<unknown>();
  const featureId = feature?.id ?? null;
  const healthQuery = useFeatureHealth(
    featureId,
    mode === "delete" && deleteBranches,
    open && mode === "delete" && !task.busy && !completed,
  );
  const resetTask = task.reset;

  useEffect(() => {
    if (!open) return;
    setTyped("");
    setCompleted(false);
    resetTask();
    setDeleteBranches(false);
  }, [open, mode, featureId, resetTask]);

  useEffect(() => {
    if (!open || !featureId) return;
    let cancelled = false;
    setSurvey(null);
    setLoadError(null);
    rpc
      .call("featureLifecycle", {
        action: "inspectRemoval",
        featureId,
        deletesBranches: mode === "delete" && deleteBranches,
      })
      .then((res) => {
        if (!cancelled) setSurvey(res as Survey);
      })
      .catch((failure: unknown) => {
        if (!cancelled) setLoadError(errorMessage(failure, "That did not work."));
      });
    return () => {
      cancelled = true;
    };
  }, [deleteBranches, featureId, mode, open, rpc]);

  if (!open || !feature || !mode) return null;

  const health = healthQuery.data ?? null;
  const needsName = survey?.requiresConfirmation === true || (health?.blockedCount ?? 0) > 0;
  const healthFailed = mode === "delete" && deleteBranches && Boolean(healthQuery.error);
  const healthPending = mode === "delete" && deleteBranches && healthQuery.isLoading;
  const ready =
    survey !== null &&
    !healthPending &&
    !healthFailed &&
    (!needsName || typed.trim() === feature.name);
  const finishing = mode === "finish";
  const repositories = survey?.repositories ?? [];

  const submit = () => {
    if (!ready || task.busy) return;
    void task.run(async () => {
      const result = (await rpc.call(
        "featureLifecycle",
        finishing
          ? { action: "finish", featureId: feature.id, acknowledged: true }
          : { action: "delete", featureId: feature.id, acknowledged: true, deleteBranches },
      )) as { leftovers: readonly string[] };
      if (result.leftovers.length > 0) {
        task.setError(`Could not remove ${result.leftovers.join(", ")}. They are still on disk.`);
        return;
      }
      setCompleted(true);
      onClose();
    }, "That did not work.");
  };

  return (
    <Modal
      open
      onClose={() => {
        if (!task.busy) onClose();
      }}
      title={finishing ? "Finish feature?" : "Delete feature?"}
      subtitle={feature.name}
      icon={finishing ? "Archive" : "Trash2"}
      tone={finishing ? "default" : "destructive"}
      busy={task.busy}
      width="30rem"
      footer={
        <ConfirmDialogFooter
          cancelLabel="Cancel"
          submitLabel={
            task.busy
              ? finishing
                ? "Finishing…"
                : "Deleting…"
              : finishing
                ? "Finish feature"
                : "Delete feature"
          }
          busy={task.busy}
          disabled={!ready}
          tone={finishing ? "default" : "destructive"}
          onSubmit={submit}
          onCancel={onClose}
        />
      }
    >
      <div className="grid gap-3 text-xs">
        <ul className="grid gap-1 leading-relaxed text-muted-foreground">
          <li>
            {repositories.length === 0
              ? "It has no worktrees to take back."
              : `Removes the worktrees for ${repositories.join(", ")}.`}
          </li>
          <li>Archives its conversations.</li>
          <li>
            {finishing ? (
              <>
                Keeps every branch, the folder and its <span className="font-mono">AGENTS.md</span>.
                You can reopen it from Finished.
              </>
            ) : (
              <>
                Deletes the folder{feature.rootPath === null ? "" : ` ${feature.rootPath}`},
                including the notes in <span className="font-mono">AGENTS.md</span>. This cannot be
                undone.
              </>
            )}
          </li>
        </ul>
        {finishing ? null : (
          <Label
            htmlFor={deleteBranchesId}
            className="flex cursor-pointer items-center gap-2 font-normal text-foreground"
          >
            <Checkbox
              id={deleteBranchesId}
              checked={deleteBranches}
              disabled={task.busy || survey?.createdBranches === 0}
              onCheckedChange={(v) => setDeleteBranches(v === true)}
            />
            <span>
              {!survey || survey.createdBranches === 0
                ? "Keep every branch — none of these were created by Harbor"
                : `Also delete the ${survey.createdBranches} ${survey.createdBranches === 1 ? "branch" : "branches"} Harbor created`}
            </span>
          </Label>
        )}
        {healthFailed ? (
          <p className="text-2xs text-destructive">
            Could not check branch merge status. Refresh or uncheck branch deletion before
            continuing.
          </p>
        ) : null}
        {health && health.repos.length > 0 ? (
          <div className="grid gap-1.5 rounded-md border border-border p-2.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>Cross-Repo Health Matrix</span>
              <span
                className={cn(
                  health.blockedCount === 0 ? "text-emerald-500" : "font-semibold text-destructive",
                )}
              >
                {health.blockedCount === 0 ? "Ready" : `${health.blockedCount} attention needed`}
              </span>
            </div>
            <ul className="grid gap-1">
              {health.repos.map((r) => {
                const blocked = r.blockerReason !== null;
                const unpushed = !blocked && (r.aheadCommits ?? 0) > 0;
                return (
                  <li
                    key={r.directory}
                    className="flex items-center justify-between gap-2 text-2xs"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium text-foreground">{r.directory}</span>
                      {r.role === "ref" ? (
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                          Ref · exempt
                        </span>
                      ) : r.branch ? (
                        <span className="truncate rounded bg-muted/60 px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                          {r.branch}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 tabular-nums",
                        blocked
                          ? "text-destructive"
                          : unpushed
                            ? "text-amber-500"
                            : r.role === "ref"
                              ? "text-muted-foreground"
                              : "text-emerald-500",
                      )}
                    >
                      {blocked
                        ? r.blockerReason
                        : unpushed
                          ? `↑${r.aheadCommits} unpushed`
                          : r.role === "ref"
                            ? "Unlinked safely"
                            : "Clean"}
                      {r.additions > 0 || r.deletions > 0
                        ? ` (+${r.additions}/-${r.deletions})`
                        : ""}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        {loadError ? (
          <p className="text-destructive">{loadError}</p>
        ) : !survey ? (
          <p className="text-muted-foreground">Reading what is in it…</p>
        ) : survey.warnings.length === 0 ? (
          <p className="text-muted-foreground">Nothing uncommitted would be lost.</p>
        ) : (
          <ul className="grid gap-0.5 rounded-md border border-border px-2.5 py-1.5">
            {survey.warnings.map((w) => (
              <li
                key={w}
                className={
                  /changed|uncommitted|unpushed|lost|deleted/i.test(w) && needsName
                    ? "text-destructive"
                    : "text-muted-foreground"
                }
              >
                {w}
              </li>
            ))}
          </ul>
        )}
        {needsName ? (
          <TypeToConfirmField
            targetName={feature.name}
            value={typed}
            disabled={task.busy}
            onChange={setTyped}
            onEnter={submit}
          />
        ) : null}
        {task.error ? <DialogError>{task.error}</DialogError> : null}
      </div>
    </Modal>
  );
}
