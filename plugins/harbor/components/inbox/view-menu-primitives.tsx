import { useId } from "react";
import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Label } from "@bb-ui/label";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import { cn } from "@/lib/ui/utils";

export function QuickSegmentedRow<T extends string>({
  label,
  value,
  options,
  labels,
  disabled = false,
  note,
  quickFixLabel,
  onQuickFix,
  onChange,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly T[];
  readonly labels: Readonly<Record<T, string>>;
  readonly disabled?: boolean;
  readonly note?: string | null;
  readonly quickFixLabel?: string;
  readonly onQuickFix?: () => void;
  readonly onChange: (next: T) => void;
}) {
  const labelId = useId();
  return (
    <div className={cn("space-y-1", disabled && "opacity-60")}>
      <div className="flex items-center justify-between gap-2">
        <Label id={labelId} className="text-xs font-medium text-foreground">
          {label}
        </Label>
        {disabled && quickFixLabel && onQuickFix ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onQuickFix}
            className="h-auto px-1.5 py-0.5 text-2xs font-medium text-primary hover:bg-primary/10 hover:text-primary"
          >
            {quickFixLabel}
          </Button>
        ) : null}
      </div>
      <ToggleGroup
        type="single"
        value={value}
        aria-labelledby={labelId}
        disabled={disabled}
        onValueChange={(next) => {
          if (next && !disabled && next !== value) onChange(next as T);
        }}
        className="grid w-full auto-cols-fr grid-flow-col gap-1 rounded-lg border border-border/60 bg-muted/40 p-0.5"
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option}
            value={option}
            className="h-auto min-h-6.5 rounded-md px-1.5 py-1 text-2xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-2xs"
          >
            {labels[option]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {note ? (
        <p className="text-2xs leading-snug text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}

export function QuickToggleChip({
  label,
  checked,
  disabled = false,
  onToggle,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
}) {
  const id = useId();
  return (
    <Label
      htmlFor={id}
      className={cn(
        "flex h-auto min-h-8 cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
        checked
          ? "border-primary/45 bg-primary/8 font-medium text-foreground"
          : "border-border/60 bg-background text-muted-foreground hover:border-border hover:text-foreground",
        disabled && "cursor-not-allowed opacity-55",
      )}
    >
      <span className="truncate">{label}</span>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={() => {
          if (!disabled) onToggle();
        }}
      />
    </Label>
  );
}
