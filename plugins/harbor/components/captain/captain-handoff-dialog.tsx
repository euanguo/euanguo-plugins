/**
 * Atomic Captain handoff dialog summarizing crew counts, pending wake
 * preservation, external crew stability, and optional new title.
 */
import { useEffect, useId, useMemo, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { useCaptainMutations, useCaptainState } from "@/hooks/use-captain";
import type { CaptainMemberRecord, CaptainRecord } from "@/lib/domain/captain";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";

export function CaptainHandoffDialog({
  open,
  captain,
  members,
  onClose,
}: {
  readonly open: boolean;
  readonly captain: CaptainRecord;
  readonly members: readonly CaptainMemberRecord[];
  readonly onClose: () => void;
}) {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const { threads, projects } = useSidebarThreads();
  const navigate = useBbNavigate();

  const targetId = useId();
  const titleId = useId();
  const [newCaptainId, setNewCaptainId] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setNewCaptainId("");
      setNewTitle("");
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const activeCrew = useMemo(
    () => members.filter((member) => member.state === "active"),
    [members],
  );
  const spawnedCount = activeCrew.filter((m) => m.origin === "spawned").length;
  const adoptedCount = activeCrew.length - spawnedCount;

  const candidates = useMemo(() => {
    const blocked = new Set<string>([captain.threadId]);
    for (const c of captainState.activeCaptains) blocked.add(c.threadId);
    for (const m of captainState.members) {
      if (m.state === "active") blocked.add(m.crewThreadId);
    }
    return threads
      .filter((t) => !t.isArchived && !t.isHidden && !blocked.has(t.id) && t.parentThreadId === null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 50);
  }, [captain.threadId, captainState.activeCaptains, captainState.members, threads]);

  useEffect(() => {
    if (newCaptainId && !candidates.some((thread) => thread.id === newCaptainId)) {
      setNewCaptainId("");
    }
  }, [candidates, newCaptainId]);

  const handleConfirm = async () => {
    if (busy || !newCaptainId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await mutations.handoff({
        oldCaptainId: captain.threadId,
        newCaptainId,
        newTitle: newTitle.trim() || undefined,
      });
      if (result.warnings.length > 0) {
        toast.error(`Handed off with ${result.warnings.length} notice(s): ${result.warnings[0]}`);
      } else {
        toast.success("Captain role handed off.");
      }
      navigate.toThread(result.newCaptain.threadId);
      onClose();
    } catch (caught: unknown) {
      setError(errorMessage(caught, "Could not hand off Captain role."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => (!nextOpen && !busy ? onClose() : undefined)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Hand off Captain role</DialogTitle>
          <DialogDescription>
            Transfer active crew and undelivered updates to another top-level thread in one step.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/70 bg-muted/25 p-2.5">
            <Badge variant="outline" className="harbor-captain-badge">
              {activeCrew.length} active crew
            </Badge>
            <Badge variant="secondary">{spawnedCount} spawned</Badge>
            <Badge variant="secondary">{adoptedCount} adopted</Badge>
          </div>

          <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
            <li>Undelivered crew updates move to the new Captain.</li>
            <li>Adopted crew stay in their original thread trees and workspaces.</li>
            <li>This thread is demoted to a regular thread and stays intact.</li>
          </ul>

          <div className="space-y-1.5">
            <Label htmlFor={targetId} className="text-xs">
              New Captain thread
            </Label>
            {candidates.length === 0 ? (
              <p className="rounded-md border border-dashed border-border p-2 text-muted-foreground">
                No eligible top-level threads available. Create a new root thread first.
              </p>
            ) : (
              <Select value={newCaptainId} onValueChange={setNewCaptainId}>
                <SelectTrigger id={targetId} aria-label="New Captain thread">
                  <SelectValue placeholder="Choose a target thread…" />
                </SelectTrigger>
                <SelectContent
                  data-harbor-overlay="dialog-popover"
                  data-radix-select-content=""
                  className={Z_DIALOG_POPOVER}
                >
                  {candidates.map((thread) => {
                    const projectName = projectNameById.get(thread.projectId);
                    return (
                      <SelectItem key={thread.id} value={thread.id} className="text-xs">
                        {threadDisplayTitle(thread)}
                        {projectName ? ` (${projectName})` : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={titleId} className="text-xs">
              Optional title for new Captain
            </Label>
            <Input
              id={titleId}
              value={newTitle}
              placeholder="Keep existing thread title"
              onChange={(e) => setNewTitle(e.currentTarget.value)}
            />
          </div>

          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busy || !newCaptainId || candidates.length === 0}
            onClick={() => void handleConfirm()}
          >
            {busy ? "Handing off…" : "Confirm handoff"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
