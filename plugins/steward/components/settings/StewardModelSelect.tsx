import type { ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk/app";
import { toPickerValue } from "../../hooks/use-steward-data.ts";
import type { StewardPermissionMode, StewardRecord } from "../../lib/domain/types.ts";
import { StewardRuntimePickers } from "../shared/StewardPickers.tsx";

export interface StewardModelSelectProps {
  readonly steward: StewardRecord;
  readonly hostId?: string | null;
  readonly disabled?: boolean;
  readonly align?: "start" | "center" | "end";
  readonly onModelChange: (next: ExperimentalProviderModelPickerValue) => void;
  readonly onPermissionChange: (next: StewardPermissionMode) => void;
}

/**
 * Single-layer, host-routed Provider / Model / permission selector used by the
 * embedded inspector Config tab. Never hidden behind another mobile drawer.
 */
export function StewardModelSelect({
  steward,
  hostId = steward.hostId,
  disabled = false,
  align = "start",
  onModelChange,
  onPermissionChange,
}: StewardModelSelectProps) {
  return (
    <StewardRuntimePickers
      hostId={hostId}
      value={toPickerValue(steward)}
      permissionMode={steward.permissionMode}
      onModelChange={onModelChange}
      onPermissionChange={onPermissionChange}
      disabled={disabled}
      align={align}
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    />
  );
}
