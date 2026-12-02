import { useEffect, useId, useState } from "react";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Input } from "@bb-ui/input";
import { DialogActions, DialogError, Field } from "@/components/ui/control";
import { Modal } from "@/components/ui/modal";
import {
  MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH,
  MAX_SIDEBAR_PRESET_NAME_LENGTH,
} from "@/lib/schemas/sidebar-preset";

export type SavePresetDialogMode = "save" | "rename" | "duplicate";

export interface SavePresetSubmitValues {
  readonly name: string;
  readonly description: string;
  readonly includeViewOrder: boolean;
}

export interface SavePresetDialogProps {
  readonly open: boolean;
  readonly mode: SavePresetDialogMode;
  readonly targetLabel?: string;
  readonly initialName?: string;
  readonly initialDescription?: string;
  readonly showIncludeViewOrder?: boolean;
  readonly defaultIncludeViewOrder?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly onClose: () => void;
  readonly onSubmit: (
    values: SavePresetSubmitValues,
  ) => Promise<boolean> | boolean;
}

const MODE_COPY: Record<
  SavePresetDialogMode,
  {
    readonly title: string;
    readonly defaultSubtitle: string;
    readonly submitLabel: string;
    readonly submittingLabel: string;
  }
> = {
  save: {
    title: "Save current layout as preset",
    defaultSubtitle:
      "Captures your current sidebar mode and all visible building blocks.",
    submitLabel: "Save preset",
    submittingLabel: "Saving…",
  },
  rename: {
    title: "Rename preset",
    defaultSubtitle:
      "Update the display name or note shown in Settings and the View menu.",
    submitLabel: "Save changes",
    submittingLabel: "Saving…",
  },
  duplicate: {
    title: "Duplicate preset",
    defaultSubtitle: "Create an editable custom preset copy.",
    submitLabel: "Create copy",
    submittingLabel: "Creating…",
  },
};

/** Modal dialog to create, duplicate, or rename a user-defined sidebar preset. */
export function SavePresetDialog({
  open,
  mode,
  targetLabel,
  initialName = "",
  initialDescription = "",
  showIncludeViewOrder = true,
  defaultIncludeViewOrder = false,
  busy = false,
  error = null,
  onClose,
  onSubmit,
}: SavePresetDialogProps) {
  const nameId = useId();
  const descriptionId = useId();
  const includeOrderId = useId();

  const [name, setName] = useState(initialName);
  const [description, setDescription] = useState(initialDescription);
  const [includeViewOrder, setIncludeViewOrder] = useState(
    defaultIncludeViewOrder,
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDescription(initialDescription);
    setIncludeViewOrder(defaultIncludeViewOrder);
    setLocalError(null);
  }, [defaultIncludeViewOrder, initialDescription, initialName, open]);

  const copy = MODE_COPY[mode];
  const subtitle =
    mode === "duplicate" && targetLabel
      ? `Create an editable custom copy based on ${targetLabel}.`
      : mode === "rename" && targetLabel
        ? `Update details for “${targetLabel}”.`
        : copy.defaultSubtitle;

  const trimmedName = name.trim();
  const displayError = localError ?? error;

  const handleSubmit = async () => {
    if (busy) return;
    if (trimmedName.length === 0) {
      setLocalError("Enter a preset name.");
      return;
    }
    if (trimmedName.length > MAX_SIDEBAR_PRESET_NAME_LENGTH) {
      setLocalError(
        `Preset name must be ${MAX_SIDEBAR_PRESET_NAME_LENGTH} characters or fewer.`,
      );
      return;
    }
    const trimmedDescription = description.trim();
    if (trimmedDescription.length > MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH) {
      setLocalError(
        `Description must be ${MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH} characters or fewer.`,
      );
      return;
    }
    setLocalError(null);
    const ok = await onSubmit({
      name: trimmedName,
      description: trimmedDescription,
      includeViewOrder,
    });
    if (ok) {
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={copy.title}
      subtitle={subtitle}
      icon="Layers"
      width="28rem"
      busy={busy}
      footer={
        <DialogActions>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={busy || trimmedName.length === 0}
            onClick={() => void handleSubmit()}
          >
            {busy ? copy.submittingLabel : copy.submitLabel}
          </Button>
        </DialogActions>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void handleSubmit();
        }}
      >
        {displayError ? (
          <DialogError className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5">
            {displayError}
          </DialogError>
        ) : null}

        <Field label="Preset name" htmlFor={nameId}>
          <Input
            id={nameId}
            autoFocus
            value={name}
            disabled={busy}
            maxLength={MAX_SIDEBAR_PRESET_NAME_LENGTH}
            placeholder="e.g. Dual-Host Triage"
            onChange={(event) => {
              setName(event.target.value);
              if (localError) setLocalError(null);
            }}
          />
        </Field>

        <Field label="Note (optional)" htmlFor={descriptionId}>
          <Input
            id={descriptionId}
            value={description}
            disabled={busy}
            maxLength={MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH}
            placeholder="Short reminder of when you use this layout"
            onChange={(event) => {
              setDescription(event.target.value);
              if (localError) setLocalError(null);
            }}
          />
        </Field>

        {showIncludeViewOrder ? (
          <label
            htmlFor={includeOrderId}
            className="flex cursor-pointer items-start gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-xs text-foreground"
          >
            <Checkbox
              id={includeOrderId}
              checked={includeViewOrder}
              disabled={busy}
              onCheckedChange={(checked) => setIncludeViewOrder(checked === true)}
              className="mt-0.5"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground">
                Include sort, group &amp; scope order
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                Also restore your active project sort, thread sort, worktree sort,
                group organization, and tab strip style when applying this preset.
              </span>
            </span>
          </label>
        ) : null}
      </form>
    </Modal>
  );
}
