import { useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  SavePresetDialog,
  type SavePresetSubmitValues,
} from "@/components/inbox/save-preset-dialog";
import { SIDEBAR_MODE_SHORT_LABELS, type SidebarMode } from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  extractPresetSnapshot,
  matchSidebarPreset,
  type SidebarPresetDefinition,
} from "@/lib/domain/sidebar-presets";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "@/lib/schemas/sidebar-preset";
import { cn } from "@/lib/ui/utils";

type GalleryDialogState =
  | { readonly kind: "closed" }
  | { readonly kind: "save-current" }
  | {
      readonly kind: "duplicate-builtin";
      readonly source: SidebarPresetDefinition;
    }
  | { readonly kind: "duplicate-user"; readonly source: UserSidebarPreset }
  | { readonly kind: "rename"; readonly target: UserSidebarPreset };

export interface SidebarPresetGalleryProps {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly viewOrder: SidebarPresetViewOrder;
  readonly userPresets: readonly UserSidebarPreset[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly lastAppliedPresetId: string | null;
  readonly onApplyPreset: (presetId: string) => void;
  readonly onSavePreset: (
    input: SaveSidebarPresetInput,
  ) => Promise<UserSidebarPreset | null>;
  readonly onRenamePreset: (
    input: RenameSidebarPresetInput,
  ) => Promise<UserSidebarPreset | null>;
  readonly onDeletePreset: (id: string) => Promise<boolean>;
  readonly onClearError: () => void;
}

/**
 * Interactive built-in and user-defined layout preset gallery with live
 * dirty detection, 1-click update, duplicate, rename, and inline delete.
 */
export function SidebarPresetGallery({
  preferences,
  sidebarMode,
  viewOrder,
  userPresets,
  busy,
  error,
  lastAppliedPresetId,
  onApplyPreset,
  onSavePreset,
  onRenamePreset,
  onDeletePreset,
  onClearError,
}: SidebarPresetGalleryProps) {
  const [dialog, setDialog] = useState<GalleryDialogState>({ kind: "closed" });
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeMatch = matchSidebarPreset({
    preferences,
    sidebarMode,
    userPresets,
    viewOrder,
  });

  const dirtyUserPreset =
    activeMatch.kind === "custom" && lastAppliedPresetId !== null
      ? (userPresets.find((preset) => preset.id === lastAppliedPresetId) ?? null)
      : null;

  const dirtyBuiltinPreset =
    activeMatch.kind === "custom" &&
    lastAppliedPresetId !== null &&
    dirtyUserPreset === null
      ? (SIDEBAR_PRESETS.find((preset) => preset.id === lastAppliedPresetId) ??
        null)
      : null;

  const activeLabel =
    activeMatch.kind === "user"
      ? activeMatch.preset.name
      : activeMatch.kind === "builtin"
        ? activeMatch.preset.label
        : dirtyUserPreset !== null
          ? `${dirtyUserPreset.name} · Modified`
          : dirtyBuiltinPreset !== null
            ? `${dirtyBuiltinPreset.label} · Modified`
            : "Custom";

  const captureCurrentSnapshot = (includeViewOrder: boolean) =>
    extractPresetSnapshot({
      preferences,
      sidebarMode,
      viewOrder: includeViewOrder ? viewOrder : null,
    });

  const openDialog = (next: GalleryDialogState) => {
    onClearError();
    setConfirmDeleteId(null);
    setDialog(next);
  };

  const handleDialogSubmit = async (
    values: SavePresetSubmitValues,
  ): Promise<boolean> => {
    if (dialog.kind === "save-current") {
      const saved = await onSavePreset({
        name: values.name,
        description: values.description,
        snapshot: captureCurrentSnapshot(values.includeViewOrder),
      });
      return saved !== null;
    }

    if (dialog.kind === "duplicate-builtin") {
      const saved = await onSavePreset({
        name: values.name,
        description: values.description,
        snapshot: {
          sidebarMode: dialog.source.sidebarMode,
          blocks: dialog.source.appearance,
          viewOrder: null,
        },
      });
      return saved !== null;
    }

    if (dialog.kind === "duplicate-user") {
      const saved = await onSavePreset({
        name: values.name,
        description: values.description,
        snapshot: dialog.source.snapshot,
      });
      return saved !== null;
    }

    if (dialog.kind === "rename") {
      const updated = await onRenamePreset({
        id: dialog.target.id,
        name: values.name,
        description: values.description,
      });
      return updated !== null;
    }

    return false;
  };

  const updateUserPresetToCurrent = (preset: UserSidebarPreset) => {
    onClearError();
    void onSavePreset({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      snapshot: captureCurrentSnapshot(preset.snapshot.viewOrder !== null),
    });
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Layout Presets
            </h3>
            <Pill variant="outline" className="text-[10px]">
              {activeLabel}
            </Pill>
          </div>
          <p className="mt-0.5 text-2xs text-muted-foreground">
            Switch between built-in profiles or save your current block combination as a reusable preset.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => openDialog({ kind: "save-current" })}
          className="h-7 gap-1.5 text-xs"
        >
          <Icon name="Plus" className="size-3.5" aria-hidden />
          Save current as preset
        </Button>
      </div>

      {dirtyUserPreset !== null || dirtyBuiltinPreset !== null ? (
        <div
          data-harbor-dirty-preset-banner=""
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/35 bg-primary/8 px-3 py-2 text-xs"
        >
          <span className="text-foreground">
            Modified from{" "}
            <strong>
              {dirtyUserPreset?.name ?? dirtyBuiltinPreset?.label}
            </strong>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {dirtyUserPreset !== null ? (
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={busy}
                className="h-6 px-2 text-2xs"
                onClick={() => updateUserPresetToCurrent(dirtyUserPreset)}
              >
                Update “{dirtyUserPreset.name}”
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              className="h-6 px-2 text-2xs"
              onClick={() => openDialog({ kind: "save-current" })}
            >
              Save as new
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              className="h-6 px-2 text-2xs"
              onClick={() =>
                onApplyPreset(
                  dirtyUserPreset?.id ?? dirtyBuiltinPreset?.id ?? "work-cockpit",
                )
              }
            >
              Reset
            </Button>
          </div>
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="text-[11px] font-medium text-muted-foreground">
          Built-in profiles
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {SIDEBAR_PRESETS.map((preset) => {
            const selected =
              activeMatch.kind === "builtin" &&
              activeMatch.preset.id === preset.id;
            return (
              <div
                key={preset.id}
                className={cn(
                  "flex flex-col justify-between gap-2.5 rounded-lg border p-3 transition-colors",
                  selected
                    ? "border-primary bg-primary/8"
                    : "border-border/70 bg-muted/15 hover:border-border",
                )}
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {preset.label}
                    </span>
                    {selected ? (
                      <Pill variant="outline" className="shrink-0 border-primary/50 text-[10px] text-primary">
                        Active
                      </Pill>
                    ) : null}
                  </div>
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    {preset.tagline}
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {preset.summaryChips.map((chip) => (
                      <span
                        key={chip}
                        className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant={selected ? "secondary" : "outline"}
                      disabled={busy}
                      className="h-6 px-2 text-2xs"
                      onClick={() => onApplyPreset(preset.id)}
                    >
                      {selected ? "Applied" : "Apply"}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Duplicate ${preset.label}`}
                      className="size-6 text-muted-foreground hover:text-foreground"
                      onClick={() =>
                        openDialog({
                          kind: "duplicate-builtin",
                          source: preset,
                        })
                      }
                    >
                      <Icon name="Copy" className="size-3" aria-hidden />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            My presets ({userPresets.length})
          </span>
        </div>

        {userPresets.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/70 bg-muted/10 px-3 py-2.5 text-2xs text-muted-foreground">
            No custom presets yet. Adjust any building blocks below, then click{" "}
            <span className="font-medium text-foreground">Save current as preset</span>{" "}
            to keep your own workspace configuration.
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {userPresets.map((preset) => {
              const selected =
                activeMatch.kind === "user" &&
                activeMatch.preset.id === preset.id;
              const confirmingDelete = confirmDeleteId === preset.id;
              return (
                <div
                  key={preset.id}
                  data-harbor-user-preset={preset.id}
                  className={cn(
                    "flex flex-col justify-between gap-2 rounded-lg border p-3 transition-colors",
                    selected
                      ? "border-primary bg-primary/8"
                      : "border-border/70 bg-muted/15 hover:border-border",
                  )}
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-foreground">
                        {preset.name}
                      </span>
                      {selected ? (
                        <Pill variant="outline" className="shrink-0 border-primary/50 text-[10px] text-primary">
                          Active
                        </Pill>
                      ) : null}
                    </div>
                    {preset.description ? (
                      <p className="text-2xs leading-relaxed text-muted-foreground">
                        {preset.description}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {SIDEBAR_MODE_SHORT_LABELS[preset.snapshot.sidebarMode]}
                      </span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {preset.snapshot.blocks.rowDensity}
                      </span>
                      {preset.snapshot.viewOrder !== null ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          Order saved
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {confirmingDelete ? (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-destructive/30 bg-destructive/10 px-2 py-1">
                      <span className="text-[11px] font-medium text-destructive">
                        Delete?
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          className="h-6 px-2 text-2xs"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          className="h-6 px-2 text-2xs"
                          onClick={() => {
                            void onDeletePreset(preset.id).then((ok) => {
                              if (ok) setConfirmDeleteId(null);
                            });
                          }}
                        >
                          Delete
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant={selected ? "secondary" : "outline"}
                          disabled={busy}
                          className="h-6 px-2 text-2xs"
                          onClick={() => onApplyPreset(preset.id)}
                        >
                          {selected ? "Applied" : "Apply"}
                        </Button>
                        {!selected &&
                        dirtyUserPreset?.id === preset.id ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            className="h-6 px-2 text-2xs"
                            onClick={() => updateUserPresetToCurrent(preset)}
                          >
                            Update
                          </Button>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-0.5">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Rename ${preset.name}`}
                          className="size-6 text-muted-foreground hover:text-foreground"
                          onClick={() =>
                            openDialog({ kind: "rename", target: preset })
                          }
                        >
                          <Icon name="Edit" className="size-3" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Duplicate ${preset.name}`}
                          className="size-6 text-muted-foreground hover:text-foreground"
                          onClick={() =>
                            openDialog({
                              kind: "duplicate-user",
                              source: preset,
                            })
                          }
                        >
                          <Icon name="Copy" className="size-3" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Delete ${preset.name}`}
                          className="size-6 text-muted-foreground hover:text-destructive"
                          onClick={() => setConfirmDeleteId(preset.id)}
                        >
                          <Icon name="Trash2" className="size-3" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <SavePresetDialog
        open={dialog.kind !== "closed"}
        mode={
          dialog.kind === "rename"
            ? "rename"
            : dialog.kind === "duplicate-builtin" ||
                dialog.kind === "duplicate-user"
              ? "duplicate"
              : "save"
        }
        targetLabel={
          dialog.kind === "duplicate-builtin"
            ? dialog.source.label
            : dialog.kind === "duplicate-user"
              ? dialog.source.name
              : dialog.kind === "rename"
                ? dialog.target.name
                : undefined
        }
        initialName={
          dialog.kind === "duplicate-builtin"
            ? `${dialog.source.label} Copy`
            : dialog.kind === "duplicate-user"
              ? `${dialog.source.name} Copy`
              : dialog.kind === "rename"
                ? dialog.target.name
                : ""
        }
        initialDescription={
          dialog.kind === "duplicate-builtin"
            ? dialog.source.tagline.slice(0, 120)
            : dialog.kind === "duplicate-user"
              ? dialog.source.description
              : dialog.kind === "rename"
                ? dialog.target.description
                : ""
        }
        showIncludeViewOrder={dialog.kind === "save-current"}
        busy={busy}
        error={error}
        onClose={() => setDialog({ kind: "closed" })}
        onSubmit={handleDialogSubmit}
      />
    </section>
  );
}
