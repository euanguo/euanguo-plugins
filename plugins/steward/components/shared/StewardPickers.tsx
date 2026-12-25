import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  experimental_PermissionModePicker as PermissionModePicker,
  experimental_ProviderModelPicker as ProviderModelPicker,
  type ExperimentalProviderModelPickerValue,
} from "@get-bb/plugin-sdk/app";
import { buildPickerRouting, type StewardHostOption } from "../../hooks/use-steward-data.ts";
import type { StewardPermissionMode } from "../../lib/domain/types.ts";

const LOCAL_HOST_SENTINEL = "__default_host__";

export function StewardHostSelect({
  hosts,
  value,
  onChange,
  allowDefaultNull = true,
  disabled = false,
  className,
}: {
  readonly hosts: readonly StewardHostOption[];
  readonly value: string | null;
  readonly onChange: (nextHostId: string | null) => void;
  /**
   * When `false` (existing stewards with a bound `hostId`), avoid offering a
   * synthetic `"Primary machine" -> null` entry that would differ from the real
   * primary `hostId` and trigger an unintended Home teardown/recreate.
   */
  readonly allowDefaultNull?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const hasPrimaryHost = hosts.some((host) => host.isPrimary);
  const showDefaultOption =
    (allowDefaultNull && !hasPrimaryHost) || value === null;
  const hasCurrentInList =
    value === null ? showDefaultOption : hosts.some((host) => host.id === value);
  const current = value ?? LOCAL_HOST_SENTINEL;

  return (
    <Select
      value={current}
      disabled={disabled}
      onValueChange={(next) => onChange(next === LOCAL_HOST_SENTINEL ? null : next)}
    >
      <SelectTrigger className={className} aria-label="Machine">
        <SelectValue placeholder="Select machine" />
      </SelectTrigger>
      <SelectContent>
        {showDefaultOption ? (
          <SelectItem value={LOCAL_HOST_SENTINEL}>Primary machine</SelectItem>
        ) : null}
        {hosts.map((host) => (
          <SelectItem key={host.id} value={host.id}>
            {host.name}
            {host.isPrimary ? " (Primary)" : ""}
            {host.connected ? "" : " (offline)"}
          </SelectItem>
        ))}
        {value !== null && !hasCurrentInList ? (
          <SelectItem value={value}>{value} (offline)</SelectItem>
        ) : null}
      </SelectContent>
    </Select>
  );
}

export function StewardRuntimePickers({
  hostId,
  value,
  permissionMode,
  onModelChange,
  onPermissionChange,
  showPermissionPicker = true,
  disabled = false,
  align = "end",
  className,
}: {
  readonly hostId: string | null;
  readonly value: ExperimentalProviderModelPickerValue;
  readonly permissionMode: StewardPermissionMode;
  readonly onModelChange: (next: ExperimentalProviderModelPickerValue) => void;
  readonly onPermissionChange: (next: StewardPermissionMode) => void;
  readonly showPermissionPicker?: boolean;
  readonly disabled?: boolean;
  readonly align?: "start" | "center" | "end";
  readonly className?: string;
}) {
  const routing = buildPickerRouting(hostId);
  return (
    <div className={className ?? "flex flex-wrap items-center gap-1.5"}>
      <ProviderModelPicker
        value={value}
        onChange={onModelChange}
        routing={routing}
        align={align}
        disabled={disabled}
      />
      {showPermissionPicker ? (
        <PermissionModePicker
          providerId={value.providerId}
          value={permissionMode}
          onChange={(next) => {
            if (next === "accept-edits" || next === "auto" || next === "full") {
              onPermissionChange(next);
            }
          }}
          routing={routing}
          align={align}
          disabled={disabled}
        />
      ) : null}
    </div>
  );
}
