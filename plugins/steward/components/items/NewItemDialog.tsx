import { useEffect, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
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
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  optimisticUpsertItem,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardItemState } from "../../lib/domain/types.ts";
import { attachWindowEscapeGuard } from "../../lib/ui/escape-guard.ts";

export function NewItemDialog({
  stewardId,
  open,
  onOpenChange,
  onCreated,
}: {
  readonly stewardId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (uid: string) => void;
}) {
  const rpc = useStewardRpcClient();
  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [state, setState] = useState<StewardItemState>("planned");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    return attachWindowEscapeGuard(
      () => dialogContentRef.current,
      () => {
        if (!submitting) onOpenChange(false);
      },
    );
  }, [open, submitting, onOpenChange]);

  const reset = () => {
    setTitle("");
    setDescription("");
    setState("planned");
  };

  const handleSubmit = async () => {
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const { item } = await rpc.call("createItem", {
        stewardId,
        title: trimmed,
        description: description.trim(),
        state,
      });
      optimisticUpsertItem(item);
      invalidateStewardScopes(stewardId, ["items", "stewards"]);
      reset();
      onOpenChange(false);
      onCreated?.(item.uid);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not create item",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent ref={dialogContentRef} className="max-w-md">
        <DialogHeader>
          <DialogTitle>New work item</DialogTitle>
          <DialogDescription>
            Track an ongoing task, wait condition, or decision for this steward.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="new-item-title">Title</Label>
            <Input
              id="new-item-title"
              value={title}
              maxLength={200}
              placeholder="Review migration plan"
              disabled={submitting}
              onChange={(event) => setTitle(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void handleSubmit();
                }
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-item-state">Initial state</Label>
            <Select
              value={state}
              disabled={submitting}
              onValueChange={(value) => setState(value as StewardItemState)}
            >
              <SelectTrigger id="new-item-state">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="planned">Planned</SelectItem>
                <SelectItem value="working">Working</SelectItem>
                <SelectItem value="waiting">Waiting</SelectItem>
                <SelectItem value="needs_you">Needs you</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-item-desc">Description (optional)</Label>
            <Textarea
              id="new-item-desc"
              value={description}
              rows={3}
              placeholder="Add context, links, or success criteria…"
              disabled={submitting}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={submitting || !title.trim()}
            onClick={() => void handleSubmit()}
          >
            {submitting ? "Creating..." : "Create item"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
