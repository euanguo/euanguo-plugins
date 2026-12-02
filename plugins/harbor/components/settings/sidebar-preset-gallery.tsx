import { useState } from "react";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  SavePresetDialog,
  type SavePresetSubmitValues,
} from "@/components/inbox/save-preset-dialog";
import type { SettingsSetter } from "@/components/ui/settings-row";
import {
  SIDEBAR_MODE_SHORT_LABELS,
  type SidebarMode,
} from "@/lib/domain/organization";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  SIDEBAR_PRESETS,
  diffPresetBlocks,
  extractPresetBlocksFromPreferences,
  extractPresetSnapshot,
  matchSidebarPreset,
  type SidebarPresetDefinition,
} from "@/lib/domain/sidebar-presets";
import {
  isSidebarRowCompact,
  isSidebarRowItemVisible,
  resolveSidebarRowLayout,
} from "@/lib/domain/thread-row-layout";
import {
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  resolveSidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import type {
  RenameSidebarPresetInput,
  SaveSidebarPresetInput,
  SidebarPresetAppearance,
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
  readonly setAppearance?: SettingsSetter;
}

/** Miniature architectural wireframe generated directly from one preset's blocks. */
function PresetWireframe({
  sidebarMode,
  blocks,
}: {
  readonly sidebarMode: SidebarMode;
  readonly blocks: SidebarPresetAppearance;
}) {
  const sectionLayout = resolveSidebarSectionLayout(blocks.sidebarSectionLayout);
  const showFeaturesBar = isSidebarSectionVisible(sectionLayout, "featuresSwitch");
  const showGroupTabs = isSidebarSectionVisible(sectionLayout, "groupTabs");
  const showModeBar = isSidebarSectionVisible(sectionLayout, "modeSwitcher");
  const showPinned =
    sidebarMode !== "workspaces" && isSidebarSectionVisible(sectionLayout, "pinned");
  const modeInTop = findSidebarSectionPlacement(sectionLayout, "modeSwitcher").zone === "top";
  const groupTabsInBottom =
    findSidebarSectionPlacement(sectionLayout, "groupTabs").zone === "bottom";

  const rowLayout = resolveSidebarRowLayout(blocks.sidebarRowLayout);
  const showDot = isSidebarRowItemVisible(rowLayout, "status");
  const detailed = !isSidebarRowCompact(rowLayout);
  const branchShown = isSidebarRowItemVisible(rowLayout, "branch");
  const diffShown = isSidebarRowItemVisible(rowLayout, "diff");
  const isFocus = sidebarMode === "focus";
  const isWorkspaces = sidebarMode === "workspaces";
  const hasTreeWorktrees =
    sidebarMode === "threads" && blocks.worktreeGrouping !== "flat";

  const modeBarStrip = showModeBar ? (
    <div className="grid grid-cols-3 gap-1 border-t border-border/40 pt-1">
      <span
        className={cn(
          "h-1 rounded",
          sidebarMode === "threads" ? "bg-foreground/45" : "bg-muted",
        )}
      />
      <span
        className={cn(
          "h-1 rounded",
          sidebarMode === "workspaces" ? "bg-foreground/45" : "bg-muted",
        )}
      />
      <span
        className={cn(
          "h-1 rounded",
          sidebarMode === "focus" ? "bg-foreground/45" : "bg-muted",
        )}
      />
    </div>
  ) : null;

  return (
    <div
      aria-hidden="true"
      className="flex h-16 w-full flex-col justify-between overflow-hidden rounded-md border border-border/60 bg-background/80 p-1"
    >
      <div className="space-y-1">
        {showFeaturesBar ? (
          <div className="grid grid-cols-2 gap-1">
            <span className="h-1.5 rounded-sm bg-muted" />
            <span className="h-1.5 rounded-sm bg-foreground/25" />
          </div>
        ) : null}

        {showPinned ? (
          <div className="flex items-center gap-1">
            <span className="size-1 rounded-full bg-amber-500/75" />
            <span className="h-1 w-10 rounded-sm bg-muted-foreground/35" />
          </div>
        ) : null}

        {showGroupTabs && !groupTabsInBottom ? (
          <div className="flex items-center gap-1">
            <span className="h-1.5 w-4 rounded-sm bg-primary/45" />
            <span className="h-1.5 w-3.5 rounded-sm bg-muted" />
            <span className="h-1.5 w-3.5 rounded-sm bg-muted" />
          </div>
        ) : null}

        {modeInTop ? modeBarStrip : null}

        {isFocus ? (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center gap-1">
              <span className="h-1 w-5 rounded bg-amber-500/60" />
              <span className="h-px flex-1 bg-border/70" />
            </div>
            <WireframeRow
              showDot={showDot}
              dotClass="bg-amber-500"
              detailed={detailed}
              chips={branchShown ? 2 : 1}
            />
            <div className="flex items-center gap-1 pt-0.5">
              <span className="h-1 w-6 rounded bg-emerald-500/60" />
              <span className="h-px flex-1 bg-border/70" />
            </div>
            <WireframeRow
              showDot={showDot}
              dotClass="bg-emerald-500"
              detailed={false}
              chips={1}
            />
          </div>
        ) : isWorkspaces ? (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center gap-1 rounded bg-muted/40 px-1 py-0.5">
              {showDot ? <span className="size-1.5 rounded-full bg-emerald-500" /> : null}
              <span className="h-1.5 flex-1 rounded bg-foreground/30" />
              {diffShown ? (
                <span className="h-1 w-3 rounded bg-emerald-500/50" />
              ) : null}
            </div>
            <div className="flex items-center gap-1 rounded bg-muted/40 px-1 py-0.5">
              {showDot ? <span className="size-1.5 rounded-full bg-primary" /> : null}
              <span className="h-1.5 w-2/3 rounded bg-foreground/25" />
            </div>
          </div>
        ) : (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center gap-1">
              {blocks.projectBadgeDisplay !== "off" ? (
                <span className="size-2 rounded-[2px] bg-primary/45" />
              ) : null}
              <span className="h-1.5 w-1/2 rounded bg-foreground/35" />
            </div>
            <div className={cn("space-y-1", hasTreeWorktrees && "pl-2")}>
              {hasTreeWorktrees ? (
                <div className="flex items-center gap-1">
                  <span className="h-1 w-8 rounded bg-muted-foreground/45" />
                </div>
              ) : null}
              <WireframeRow
                showDot={showDot}
                dotClass="bg-emerald-500"
                detailed={detailed}
                chips={diffShown ? 2 : 1}
              />
            </div>
          </div>
        )}
      </div>

      {!modeInTop ? modeBarStrip : null}
    </div>
  );
}

function WireframeRow({
  showDot,
  dotClass,
  detailed,
  chips,
}: {
  readonly showDot: boolean;
  readonly dotClass: string;
  readonly detailed: boolean;
  readonly chips: number;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-1">
        {showDot ? <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} /> : null}
        <span className="h-1.5 flex-1 rounded bg-foreground/30" />
        <span className="h-1 w-2.5 rounded bg-muted-foreground/40" />
      </div>
      {detailed ? (
        <div className={cn("flex items-center gap-1", showDot && "pl-2.5")}>
          <span className="h-1 w-6 rounded bg-muted-foreground/30" />
          {chips > 1 ? <span className="h-1 w-4 rounded bg-primary/30" /> : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive built-in and user-defined layout preset gallery featuring dynamic
 * wireframes, card-level 1-click apply, and per-block diff revert controls.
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
  setAppearance,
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

  const currentBlocks = extractPresetBlocksFromPreferences(preferences);
  const baselineBlocks =
    dirtyUserPreset?.snapshot.blocks ?? dirtyBuiltinPreset?.appearance ?? null;
  const blockDiffs =
    baselineBlocks !== null ? diffPresetBlocks(currentBlocks, baselineBlocks) : [];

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Layout Presets
            </h3>
            <Pill variant="outline" className="text-xs">
              {activeLabel}
            </Pill>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            Pick a visual baseline or save your customized building blocks as a reusable preset.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => openDialog({ kind: "save-current" })}
          className="h-8 gap-1.5 px-3 text-xs"
        >
          <Icon name="Plus" className="size-3.5" aria-hidden />
          Save current as preset
        </Button>
      </div>

      {dirtyUserPreset !== null || dirtyBuiltinPreset !== null ? (
        <div
          data-harbor-dirty-preset-banner=""
          className="space-y-2.5 rounded-xl border border-primary/35 bg-primary/8 px-3.5 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-foreground">
              Modified{" "}
              {blockDiffs.length > 0 ? `${blockDiffs.length} block${blockDiffs.length === 1 ? "" : "s"} ` : ""}
              from{" "}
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
                  className="h-8 px-3 text-xs"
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
                className="h-8 px-3 text-xs"
                onClick={() => openDialog({ kind: "save-current" })}
              >
                Save as new
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                className="h-8 px-3 text-xs"
                onClick={() =>
                  onApplyPreset(
                    dirtyUserPreset?.id ?? dirtyBuiltinPreset?.id ?? "work-cockpit",
                  )
                }
              >
                Reset all
              </Button>
            </div>
          </div>

          {blockDiffs.length > 0 && setAppearance ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Revert block:</span>
              {blockDiffs.map((diff) => (
                <button
                  key={diff.key}
                  type="button"
                  title={`Revert ${diff.label} back to ${String(diff.baselineValue)}`}
                  onClick={() =>
                    setAppearance({ [diff.key]: diff.baselineValue })
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:border-destructive/40 hover:bg-background"
                >
                  <span>{diff.label}</span>
                  <Icon name="X" className="size-3 text-muted-foreground" aria-hidden />
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2.5">
        <div className="text-xs font-medium text-muted-foreground">
          Built-in profiles
        </div>
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
          {SIDEBAR_PRESETS.map((preset) => {
            const selected =
              activeMatch.kind === "builtin" &&
              activeMatch.preset.id === preset.id;
            return (
              <div
                key={preset.id}
                className={cn(
                  "flex flex-col justify-between gap-2.5 rounded-xl border p-3 text-left transition-colors",
                  selected
                    ? "border-primary bg-primary/8"
                    : "border-border/70 bg-muted/15 hover:border-border hover:bg-muted/25",
                )}
              >
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={selected}
                  onClick={() => onApplyPreset(preset.id)}
                  className="flex flex-1 flex-col gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <PresetWireframe
                    sidebarMode={preset.sidebarMode}
                    blocks={preset.appearance}
                  />

                  <div className="w-full space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-foreground">
                        {preset.label}
                      </span>
                      {selected ? (
                        <Pill
                          variant="outline"
                          className="shrink-0 border-primary/50 text-xs text-primary"
                        >
                          Active
                        </Pill>
                      ) : null}
                    </div>
                    <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                      {preset.tagline}
                    </p>
                  </div>
                </button>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap gap-1.5">
                    {preset.summaryChips.map((chip) => (
                      <span
                        key={chip}
                        className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                      >
                        {chip}
                      </span>
                    ))}
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Duplicate ${preset.label}`}
                    className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      openDialog({
                        kind: "duplicate-builtin",
                        source: preset,
                      })
                    }
                  >
                    <Icon name="Copy" className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            My presets ({userPresets.length})
          </span>
        </div>

        {userPresets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-muted/10 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            No custom presets yet. Adjust any building blocks below, then click{" "}
            <span className="font-medium text-foreground">
              Save current as preset
            </span>{" "}
            to keep your own workspace configuration.
          </div>
        ) : (
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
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
                    "flex flex-col justify-between gap-2.5 rounded-xl border p-3.5 text-left transition-colors",
                    selected
                      ? "border-primary bg-primary/8"
                      : "border-border/70 bg-muted/15 hover:border-border hover:bg-muted/25",
                  )}
                >
                  <button
                    type="button"
                    disabled={busy || confirmingDelete}
                    aria-pressed={selected}
                    onClick={() => onApplyPreset(preset.id)}
                    className="flex flex-1 flex-col gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <PresetWireframe
                      sidebarMode={preset.snapshot.sidebarMode}
                      blocks={preset.snapshot.blocks}
                    />

                    <div className="w-full space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-foreground">
                          {preset.name}
                        </span>
                        {selected ? (
                          <Pill
                            variant="outline"
                            className="shrink-0 border-primary/50 text-xs text-primary"
                          >
                            Active
                          </Pill>
                        ) : null}
                      </div>
                      {preset.description ? (
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {preset.description}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          {SIDEBAR_MODE_SHORT_LABELS[preset.snapshot.sidebarMode]}
                        </span>
                        <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          {isSidebarRowCompact(
                            resolveSidebarRowLayout(
                              preset.snapshot.blocks.sidebarRowLayout,
                            ),
                          )
                            ? "1-line rows"
                            : "Multi-line rows"}
                        </span>
                        {preset.snapshot.blocks.sidebarTextSize !== "default" ? (
                          <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                            {preset.snapshot.blocks.sidebarTextSize} text
                          </span>
                        ) : null}
                        {preset.snapshot.viewOrder !== null ? (
                          <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                            Order saved
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>

                  {confirmingDelete ? (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5">
                      <span className="text-xs font-medium text-destructive">
                        Delete?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          className="h-7 px-2.5 text-xs"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={busy}
                          className="h-7 px-2.5 text-xs"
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
                      <div className="flex items-center gap-1.5">
                        {!selected && dirtyUserPreset?.id === preset.id ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            className="h-7 px-2.5 text-xs"
                            onClick={() => updateUserPresetToCurrent(preset)}
                          >
                            Update
                          </Button>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Rename ${preset.name}`}
                          className="size-7 text-muted-foreground hover:text-foreground"
                          onClick={() =>
                            openDialog({ kind: "rename", target: preset })
                          }
                        >
                          <Icon name="Edit" className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Duplicate ${preset.name}`}
                          className="size-7 text-muted-foreground hover:text-foreground"
                          onClick={() =>
                            openDialog({
                              kind: "duplicate-user",
                              source: preset,
                            })
                          }
                        >
                          <Icon name="Copy" className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={busy}
                          aria-label={`Delete ${preset.name}`}
                          className="size-7 text-muted-foreground hover:text-destructive"
                          onClick={() => setConfirmDeleteId(preset.id)}
                        >
                          <Icon name="Trash2" className="size-3.5" aria-hidden />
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
