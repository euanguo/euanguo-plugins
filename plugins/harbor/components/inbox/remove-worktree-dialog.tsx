import { useEffect, useId, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { harborRpcContract } from "@/server/contract";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import { Label } from "@bb-ui/label";
import { Modal } from "@/components/ui/modal";
import { DialogError } from "@/components/ui/control";
import { ConfirmDialogFooter } from "@/components/ui/confirm-dialog-footer";
import { useDialogTask } from "@/hooks/use-dialog-task";
import { errorMessage } from "@/lib/domain/rpc-error";
import { cn, formatHomePathForDisplay } from "@/lib/ui/utils";
import {
  removalSubmissionBlocker,
  WORKSPACE_CHANGED_MESSAGE,
  type WorkspaceRemovalOutcome,
  type WorktreeRemovalPlan,
} from "@/lib/domain/worktree-removal";

interface Inspected {
  readonly survey: {
    readonly path: string;
    readonly branch: string | null;
    readonly bbOwned: boolean;
  };
  readonly plan: WorktreeRemovalPlan;
  readonly digest: string;
}

/** Remove worktree dialog preserving atomic digest validation and opt-in directory deletion. */
export function RemoveWorktreeDialog({
  open,
  environmentId,
  label,
  onClose,
}: {
  open: boolean;
  environmentId: string | null;
  label: string;
  onClose: () => void;
}) {
  const rpc = useRpc<typeof harborRpcContract>();
  const [plan, setPlan] = useState<Inspected | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteDirectory, setDeleteDirectory] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [leftBehind, setLeftBehind] = useState<string | null>(null);
  const deleteDirectoryId = useId();
  const acknowledgedId = useId();
  const task = useDialogTask<unknown>();
  const currentIdRef = useRef(environmentId);
  currentIdRef.current = environmentId;

  useEffect(() => {
    if (!open || environmentId === null) return;
    let cancelled = false;
    setPlan(null);
    setLoadError(null);
    task.setError(null);
    setLeftBehind(null);
    setDeleteDirectory(false);
    setAcknowledged(false);
    rpc
      .call("worktreeAction", { action: "inspect", environmentId })
      .then((res) => {
        if (!cancelled) setPlan(res as Inspected);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(errorMessage(err, "That did not work."));
      });
    return () => {
      cancelled = true;
    };
  }, [open, environmentId, rpc]);

  const directory = plan?.plan.directory ?? null;
  const blocker =
    plan === null
      ? "unavailable"
      : removalSubmissionBlocker(plan.plan, { deleteDirectory, acknowledged });
  const warnings = directory?.warnings ?? [];

  const submit = () => {
    if (environmentId === null || task.busy) return;
    void task.run(async () => {
      const res = (await rpc.call("worktreeAction", {
        action: "remove",
        environmentId,
        deleteDirectory,
        acknowledged,
        expectedDigest: plan?.digest ?? null,
      })) as WorkspaceRemovalOutcome;
      if (!res.ok) {
        if (res.code === "changed") {
          task.setError(res.message ?? WORKSPACE_CHANGED_MESSAGE);
          setPlan(null);
          setAcknowledged(false);
          setDeleteDirectory(false);
          rpc
            .call("worktreeAction", { action: "inspect", environmentId })
            .then((insp) => {
              if (currentIdRef.current === environmentId) setPlan(insp as Inspected);
            })
            .catch((e: unknown) => setLoadError(errorMessage(e, "That did not work.")));
          return;
        }
        task.setError(res.message ?? "The workspace could not be removed.");
        return;
      }
      if (res.directory === "failed") {
        setLeftBehind(res.message ?? "The directory was not removed.");
        return;
      }
      onClose();
    }, "The workspace could not be removed.");
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!task.busy) onClose();
      }}
      title="Remove this worktree?"
      subtitle={
        !plan?.survey.branch || plan.survey.branch === label
          ? label
          : `${label} · ${plan.survey.branch}`
      }
      icon="Trash2"
      tone="destructive"
      busy={task.busy}
      width="30rem"
      footer={
        <ConfirmDialogFooter
          cancelLabel={leftBehind === null ? "Cancel" : "Close"}
          submitLabel={deleteDirectory ? "Delete worktree" : "Remove worktree"}
          busy={task.busy}
          disabled={task.busy || blocker !== null || leftBehind !== null}
          tone="destructive"
          submitIcon="Trash2"
          cancelAutoFocus
          onSubmit={submit}
          onCancel={onClose}
        />
      }
    >
      <div className="space-y-3">
        {plan ? (
          <p
            className="break-words [overflow-wrap:anywhere] font-mono text-2xs text-muted-foreground"
            title={plan.survey.path}
          >
            {formatHomePathForDisplay(plan.survey.path)}
          </p>
        ) : null}
        {loadError ? (
          <p className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1 text-2xs text-destructive">
            {loadError}
          </p>
        ) : null}
        {!plan && !loadError ? (
          <p className="text-xs text-muted-foreground">Reading the workspace…</p>
        ) : null}
        {plan ? (
          <>
            <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2.5">
              <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                Always, and reversible
              </p>
              <FixedStep
                label={
                  plan.plan.threadCount === 0
                    ? "No threads are here to archive"
                    : `Archive ${plan.plan.threadCount === 1 ? "1 thread" : `${plan.plan.threadCount} threads`} here`
                }
                hint={
                  plan.plan.liveThreadCount === 0
                    ? "Unarchiving brings them back."
                    : `${plan.plan.liveThreadCount} running now; archiving stops them.`
                }
                done={plan.plan.threadCount === 0}
              />
              <FixedStep
                label="Release bb's environment for this directory"
                hint="Nothing on disk changes; a thread here can rebuild it."
                done={false}
              />
            </div>
            <div className="space-y-2 rounded-lg border border-border p-2.5">
              <Label
                htmlFor={deleteDirectoryId}
                className="flex cursor-pointer items-start gap-2 text-xs font-normal text-foreground"
              >
                <Checkbox
                  id={deleteDirectoryId}
                  className="mt-0.5"
                  checked={deleteDirectory}
                  disabled={
                    task.busy || plan.plan.directory.refusal !== null || leftBehind !== null
                  }
                  onCheckedChange={(checked) => setDeleteDirectory(checked === true)}
                />
                <span className="min-w-0">
                  Also delete the directory from disk
                  <span className="block text-2xs text-muted-foreground">
                    {plan.plan.directory.refusal ??
                      (plan.survey.bbOwned
                        ? "bb created this directory, so this is bb's own cleanup."
                        : "bb did not create this directory; the tool that did keeps its own record of it.")}
                  </span>
                </span>
              </Label>
              {deleteDirectory && plan.plan.directory.refusal === null ? (
                <div className="space-y-2 border-t border-border pt-2">
                  {warnings.length === 0 ? (
                    <p className="text-2xs text-muted-foreground">
                      Nothing uncommitted here, and no commits ahead of its base.
                    </p>
                  ) : (
                    <ul className="space-y-1 text-2xs">
                      {warnings.map((w) => (
                        <li
                          key={w.text}
                          className={cn(
                            "flex items-start gap-1.5",
                            w.kind === "discard"
                              ? "text-destructive"
                              : w.kind === "in-use"
                                ? "text-primary"
                                : "text-muted-foreground",
                          )}
                        >
                          <Icon
                            name={
                              w.kind === "discard"
                                ? "Trash2"
                                : w.kind === "in-use"
                                  ? "Terminal"
                                  : "Folder"
                            }
                            className="mt-0.5 size-3 shrink-0"
                            aria-hidden
                          />
                          <span className="min-w-0">{w.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Label
                    htmlFor={acknowledgedId}
                    className="flex cursor-pointer items-start gap-2 text-2xs font-normal text-foreground"
                  >
                    <Checkbox
                      id={acknowledgedId}
                      className="mt-0.5"
                      checked={acknowledged}
                      disabled={task.busy}
                      onCheckedChange={(checked) => setAcknowledged(checked === true)}
                    />
                    <span>I understand this cannot be undone</span>
                  </Label>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
        {task.error ? (
          <DialogError className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1">
            {task.error}
          </DialogError>
        ) : null}
        {leftBehind ? (
          <Alert className="bg-muted/40 px-2 py-1">
            <AlertDescription className="text-2xs text-muted-foreground">
              The row is gone, but the directory is still there: {leftBehind}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    </Modal>
  );
}

function FixedStep({ label, hint, done }: { label: string; hint: string; done: boolean }) {
  const id = useId();
  return (
    <Label htmlFor={id} className="flex items-start gap-2 text-xs font-normal text-foreground/90">
      <Checkbox id={id} className="mt-0.5" checked={!done} disabled />
      <span className="min-w-0">
        {label}
        <span className="block text-2xs text-muted-foreground">{hint}</span>
      </span>
    </Label>
  );
}
