import { useId } from "react";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import {
  OVERLAY_Z_VALUES,
  Z_DIALOG_POPOVER,
  Z_MENU,
} from "@/components/ui/overlay-layers";
import { useIsDialogOpen } from "@/lib/ui/overlay-coordinator";
import type { AppearanceKey } from "@/lib/domain/appearance";

export type SettingsSetter = (
  patch: Partial<Record<AppearanceKey, unknown>>,
) => void;

/**
 * A select row, in the host settings page's own layout.
 *
 * The row is what bb's own settings sections are: a label and its supporting
 * line on the left, the control on the right, `justify-between` with a 20px
 * gap. The measurements are not a guess — they are what the host's
 * `Configuration` block computes (`flex flex-row justify-between gap-5
 * items-start`, label `text-sm font-normal text-foreground`).
 *
 * The control is the registry's `Select`, not a `<select>`: it opens in bb's
 * own popover, keeps the host's keyboard behaviour, and renders as a sheet on a
 * compact viewport, none of which a native select does.
 */
export function SettingsChoice({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  const isDialogOpen = useIsDialogOpen();

  return (
    <div className="flex flex-row items-start justify-between gap-5 py-3">
      <SettingsRowLabel label={label} hint={hint} />
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          aria-label={label}
          className="h-8 w-44 shrink-0 text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent
          data-harbor-overlay={isDialogOpen ? "dialog-popover" : "menu"}
          data-radix-select-content=""
          style={{
            zIndex: isDialogOpen
              ? OVERLAY_Z_VALUES.dialogPopover
              : OVERLAY_Z_VALUES.menu,
          }}
          className={isDialogOpen ? Z_DIALOG_POPOVER : Z_MENU}
        >
          {options.map((option) => (
            <SelectItem key={option} value={option} className="text-xs">
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * A boolean row: the same layout, with the registry's `Switch`.
 *
 * `role="switch"` and `aria-checked` come from that component, so the state is
 * announced as a state rather than as a checked box.
 */
export function SettingsToggle({
  label,
  hint,
  value,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <div
      className={
        disabled
          ? "flex flex-row items-start justify-between gap-5 py-3 opacity-55"
          : "flex flex-row items-start justify-between gap-5 py-3"
      }
    >
      <SettingsRowLabel label={label} hint={hint} htmlFor={id} />
      <Switch
        id={id}
        checked={value}
        disabled={disabled}
        aria-label={label}
        onCheckedChange={onChange}
        className="mt-0.5"
      />
    </div>
  );
}

/**
 * The left half of a settings row.
 *
 * Readable two-tier hierarchy (`text-sm` title + `text-xs` muted description)
 * so fine-print descriptions remain crisp on high-DPI displays.
 */
export function SettingsRowLabel({
  label,
  hint,
  htmlFor,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
}) {
  return (
    <div className="min-w-0">
      <Label
        htmlFor={htmlFor}
        className="block text-sm font-medium leading-normal text-foreground"
      >
        {label}
      </Label>
      {hint === undefined ? null : (
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
