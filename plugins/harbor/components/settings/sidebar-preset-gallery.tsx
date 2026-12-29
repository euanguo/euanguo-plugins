import { useState, type ReactNode } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import {
  SavePresetDialog,
  type SavePresetSubmitValues,
} from "@/components/inbox/save-preset-dialog";
import type { SettingsSetter } from "@/components/ui/settings-row";
import { SIDEBAR_MODE_SHORT_LABELS, type SidebarMode } from "@/lib/domain/organization";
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
  | { readonly kind: "duplicate-builtin"; readonly source: SidebarPresetDefinition }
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
  readonly onSavePreset: (input: SaveSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  readonly onRenamePreset: (input: RenameSidebarPresetInput) => Promise<UserSidebarPreset | null>;
  readonly onDeletePreset: (id: string) => Promise<boolean>;
  readonly onClearError: () => void;
  readonly setAppearance?: SettingsSetter;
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

function WorkspaceWireframeGlyph({
  separate,
  showDot,
  dotClass,
}: {
  readonly separate: boolean;
  readonly showDot: boolean;
  readonly dotClass: string;
}) {
  if (separate) {
    return (
      <span className="relative flex size-2 shrink-0 items-center justify-center rounded-[2px] bg-muted-foreground/30">
        {showDot ? (
          <span
            className={cn(
              "absolute -bottom-0.5 -right-0.5 size-1 rounded-full ring-1 ring-background",
              dotClass,
            )}
          />
        ) : null}
      </span>
    );
  }
  if (showDot) {
    return <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />;
  }
  return <span className="size-2 shrink-0 rounded-[2px] bg-muted-foreground/30" />;
}

function WorkspaceWireframeRows({
  showDot,
  blocks,
}: {
  readonly showDot: boolean;
  readonly blocks: SidebarPresetAppearance;
}) {
  const twoLine = blocks.workspaceRowLayout === "two-line";
  const separate = blocks.workspaceGlyphMode === "separate";
  const showDiff = blocks.workspaceShowDiff;
  return (
    <div className="space-y-1 pt-0.5">
      <div className="space-y-0.5 rounded bg-muted/40 px-1 py-0.5">
        <div className="flex items-center gap-1">
          <WorkspaceWireframeGlyph
            separate={separate}
            showDot={showDot}
            dotClass="bg-emerald-500"
          />
          <span className="h-1.5 flex-1 rounded bg-foreground/30" />
          {!twoLine && showDiff ? (
            <span className="h-1 w-3 rounded bg-emerald-500/50" />
          ) : null}
        </div>
        {twoLine ? (
          <div className="flex items-center gap-1 pl-3">
            <span className="h-1 w-5 rounded bg-muted-foreground/30" />
            {showDiff ? <span className="h-1 w-3 rounded bg-emerald-500/50" /> : null}
            <span className="ml-auto h-1 w-2.5 rounded bg-muted-foreground/25" />
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-1 rounded bg-muted/40 px-1 py-0.5">
        <WorkspaceWireframeGlyph separate={separate} showDot={showDot} dotClass="bg-primary" />
        <span className="h-1.5 w-2/3 rounded bg-foreground/25" />
      </div>
    </div>
  );
}

function PresetWireframe({
  sidebarMode,
  blocks,
}: {
  readonly sidebarMode: SidebarMode;
  readonly blocks: SidebarPresetAppearance;
}) {
  const sectionLayout = resolveSidebarSectionLayout(blocks.sidebarSectionLayout);
  const rowLayout = resolveSidebarRowLayout(blocks.sidebarRowLayout);
  const showDot = isSidebarRowItemVisible(rowLayout, "status");
  const detailed = !isSidebarRowCompact(rowLayout);
  const diffShown = isSidebarRowItemVisible(rowLayout, "diff");
  const showModeBar = isSidebarSectionVisible(sectionLayout, "modeSwitcher");
  const modeInTop = findSidebarSectionPlacement(sectionLayout, "modeSwitcher").zone === "top";
  const showGroupTabs = isSidebarSectionVisible(sectionLayout, "groupTabs");
  const groupTabsInBottom =
    findSidebarSectionPlacement(sectionLayout, "groupTabs").zone === "bottom";

  const modeBarStrip = showModeBar ? (
    <div className="grid grid-cols-3 gap-1 border-t border-border/40 pt-1">
      {(["threads", "workspaces", "focus"] as const).map((m) => (
        <span
          key={m}
          className={cn("h-1 rounded", sidebarMode === m ? "bg-foreground/45" : "bg-muted")}
        />
      ))}
    </div>
  ) : null;

  return (
    <div
      aria-hidden="true"
      className="flex h-16 w-full flex-col justify-between overflow-hidden rounded-md border border-border/60 bg-background/80 p-1"
    >
      <div className="space-y-1">
        {isSidebarSectionVisible(sectionLayout, "featuresSwitch") ? (
          <div className="grid grid-cols-2 gap-1">
            <span className="h-1.5 rounded-sm bg-muted" />
            <span className="h-1.5 rounded-sm bg-foreground/25" />
          </div>
        ) : null}
        {sidebarMode !== "workspaces" && isSidebarSectionVisible(sectionLayout, "pinned") ? (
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
        {sidebarMode === "focus" ? (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center gap-1">
              <span className="h-1 w-5 rounded bg-amber-500/60" />
              <span className="h-px flex-1 bg-border/70" />
            </div>
            <WireframeRow
              showDot={showDot}
              dotClass="bg-amber-500"
              detailed={detailed}
              chips={isSidebarRowItemVisible(rowLayout, "branch") ? 2 : 1}
            />
            <div className="flex items-center gap-1 pt-0.5">
              <span className="h-1 w-6 rounded bg-emerald-500/60" />
              <span className="h-px flex-1 bg-border/70" />
            </div>
            <WireframeRow showDot={showDot} dotClass="bg-emerald-500" detailed={false} chips={1} />
          </div>
        ) : sidebarMode === "workspaces" ? (
          <WorkspaceWireframeRows showDot={showDot} blocks={blocks} />
        ) : (
          <div className="space-y-1 pt-0.5">
            <div className="flex items-center gap-1">
              {blocks.projectBadgeDisplay !== "off" ? (
                <span className="size-2 rounded-[2px] bg-primary/45" />
              ) : null}
              <span className="h-1.5 w-1/2 rounded bg-foreground/35" />
            </div>
            <div className={cn("space-y-1", blocks.worktreeGrouping !== "flat" && "pl-2")}>
              {blocks.worktreeGrouping !== "flat" ? (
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

function PresetCard({
  selected,
  disabled,
  userPresetId,
  title,
  description,
  chips,
  sidebarMode,
  blocks,
  footer,
  onApply,
}: {
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly userPresetId?: string;
  readonly title: string;
  readonly description?: string;
  readonly chips: readonly string[];
  readonly sidebarMode: SidebarMode;
  readonly blocks: SidebarPresetAppearance;
  readonly footer: ReactNode;
  readonly onApply: () => void;
}) {
  return (
    <Card
      data-harbor-user-preset={userPresetId}
      className={cn(
        "flex flex-col justify-between gap-2.5 rounded-xl p-3 text-left shadow-none transition-colors",
        selected
          ? "border-primary bg-primary/8"
          : "border-border/70 bg-muted/15 hover:border-border hover:bg-muted/25",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        disabled={disabled}
        aria-pressed={selected}
        onClick={onApply}
        className="flex h-auto flex-1 flex-col items-stretch gap-2.5 whitespace-normal rounded-lg p-0 text-left font-normal hover:bg-transparent"
      >
        <PresetWireframe sidebarMode={sidebarMode} blocks={blocks} />
        <div className="w-full space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{title}</span>
            {selected ? (
              <Pill variant="outline" className="shrink-0 border-primary/50 text-xs text-primary">
                Active
              </Pill>
            ) : null}
          </div>
          {description ? (
            <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">{description}</p>
          ) : null}
        </div>
      </Button>
      <div className="flex flex-col gap-2 pt-0.5">
        <div className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <Badge
              key={chip}
              variant="secondary"
              className="rounded-md px-2 py-0.5 text-xs font-normal text-muted-foreground"
            >
              {chip}
            </Badge>
          ))}
        </div>
        {footer}
      </div>
    </Card>
  );
}

/** Interactive built-in and user layout preset gallery with wireframes and per-block diff revert. */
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

  const activeMatch = matchSidebarPreset({ preferences, sidebarMode, userPresets, viewOrder });
  const dirtyUser =
    activeMatch.kind === "custom" && lastAppliedPresetId
      ? (userPresets.find((p) => p.id === lastAppliedPresetId) ?? null)
      : null;
  const dirtyBuiltin =
    activeMatch.kind === "custom" && lastAppliedPresetId && !dirtyUser
      ? (SIDEBAR_PRESETS.find((p) => p.id === lastAppliedPresetId) ?? null)
      : null;
  const baseline = dirtyUser?.snapshot.blocks ?? dirtyBuiltin?.appearance ?? null;
  const blockDiffs = baseline
    ? diffPresetBlocks(extractPresetBlocksFromPreferences(preferences), baseline)
    : [];

  const activeLabel =
    activeMatch.kind === "user"
      ? activeMatch.preset.name
      : activeMatch.kind === "builtin"
        ? activeMatch.preset.label
        : dirtyUser
          ? `${dirtyUser.name} · Modified`
          : dirtyBuiltin
            ? `${dirtyBuiltin.label} · Modified`
            : "Custom";

  const openDialog = (next: GalleryDialogState) => {
    onClearError();
    setConfirmDeleteId(null);
    setDialog(next);
  };
  const snap = (includeViewOrder: boolean) =>
    extractPresetSnapshot({
      preferences,
      sidebarMode,
      viewOrder: includeViewOrder ? viewOrder : null,
    });
  const updateUser = (p: UserSidebarPreset) => {
    onClearError();
    void onSavePreset({
      id: p.id,
      name: p.name,
      description: p.description,
      snapshot: snap(p.snapshot.viewOrder !== null),
    });
  };

  const handleSubmit = async (v: SavePresetSubmitValues): Promise<boolean> => {
    if (dialog.kind === "save-current")
      return (
        (await onSavePreset({
          name: v.name,
          description: v.description,
          snapshot: snap(v.includeViewOrder),
        })) !== null
      );
    if (dialog.kind === "duplicate-builtin")
      return (
        (await onSavePreset({
          name: v.name,
          description: v.description,
          snapshot: {
            sidebarMode: dialog.source.sidebarMode,
            blocks: dialog.source.appearance,
            viewOrder: null,
          },
        })) !== null
      );
    if (dialog.kind === "duplicate-user")
      return (
        (await onSavePreset({
          name: v.name,
          description: v.description,
          snapshot: dialog.source.snapshot,
        })) !== null
      );
    if (dialog.kind === "rename")
      return (
        (await onRenamePreset({
          id: dialog.target.id,
          name: v.name,
          description: v.description,
        })) !== null
      );
    return false;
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

      {dirtyUser || dirtyBuiltin ? (
        <div
          data-harbor-dirty-preset-banner=""
          className="space-y-2.5 rounded-xl border border-primary/35 bg-primary/8 px-3.5 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-foreground">
              Modified{" "}
              {blockDiffs.length > 0
                ? `${blockDiffs.length} block${blockDiffs.length === 1 ? "" : "s"} `
                : ""}
              from <strong>{dirtyUser?.name ?? dirtyBuiltin?.label}</strong>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {dirtyUser ? (
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  disabled={busy}
                  className="h-8 px-3 text-xs"
                  onClick={() => updateUser(dirtyUser)}
                >
                  Update “{dirtyUser.name}”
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
                onClick={() => onApplyPreset(dirtyUser?.id ?? dirtyBuiltin?.id ?? "work-cockpit")}
              >
                Reset all
              </Button>
            </div>
          </div>
          {blockDiffs.length > 0 && setAppearance ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Revert block:</span>
              {blockDiffs.map((diff) => (
                <Button
                  key={diff.key}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setAppearance({ [diff.key]: diff.baselineValue })}
                  className="h-auto gap-1 border-border/70 bg-background/80 px-2 py-1 text-xs font-medium text-foreground shadow-none hover:border-destructive/40 hover:bg-background"
                >
                  <span>{diff.label}</span>
                  <Icon name="X" className="size-3 text-muted-foreground" aria-hidden />
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2.5">
        <div className="text-xs font-medium text-muted-foreground">Built-in profiles</div>
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
          {SIDEBAR_PRESETS.map((preset) => (
            <PresetCard
              key={preset.id}
              selected={activeMatch.kind === "builtin" && activeMatch.preset.id === preset.id}
              disabled={busy}
              title={preset.label}
              description={preset.tagline}
              chips={preset.summaryChips}
              sidebarMode={preset.sidebarMode}
              blocks={preset.appearance}
              onApply={() => onApplyPreset(preset.id)}
              footer={
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Duplicate ${preset.label}`}
                    className="size-7 text-muted-foreground hover:text-foreground"
                    onClick={() => openDialog({ kind: "duplicate-builtin", source: preset })}
                  >
                    <Icon name="Copy" className="size-3.5" aria-hidden />
                  </Button>
                </div>
              }
            />
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <span className="text-xs font-medium text-muted-foreground">
          My presets ({userPresets.length})
        </span>
        {userPresets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/70 bg-muted/10 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
            No custom presets yet. Adjust any building blocks below, then click{" "}
            <span className="font-medium text-foreground">Save current as preset</span> to keep your
            own workspace configuration.
          </div>
        ) : (
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(230px,1fr))]">
            {userPresets.map((preset) => {
              const selected = activeMatch.kind === "user" && activeMatch.preset.id === preset.id;
              const confirmingDelete = confirmDeleteId === preset.id;
              const densityChip =
                preset.snapshot.sidebarMode === "workspaces"
                  ? preset.snapshot.blocks.workspaceRowLayout === "two-line"
                    ? "2-line cards"
                    : "1-line cards"
                  : isSidebarRowCompact(
                        resolveSidebarRowLayout(preset.snapshot.blocks.sidebarRowLayout),
                      )
                    ? "1-line rows"
                    : "Multi-line rows";
              const chips = [
                SIDEBAR_MODE_SHORT_LABELS[preset.snapshot.sidebarMode],
                densityChip,
                ...(preset.snapshot.blocks.sidebarTextSize !== "default"
                  ? [`${preset.snapshot.blocks.sidebarTextSize} text`]
                  : []),
                ...(preset.snapshot.viewOrder !== null ? ["Order saved"] : []),
              ];
              return (
                <PresetCard
                  key={preset.id}
                  userPresetId={preset.id}
                  selected={selected}
                  disabled={busy || confirmingDelete}
                  title={preset.name}
                  description={preset.description}
                  chips={chips}
                  sidebarMode={preset.snapshot.sidebarMode}
                  blocks={preset.snapshot.blocks}
                  onApply={() => onApplyPreset(preset.id)}
                  footer={
                    confirmingDelete ? (
                      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5">
                        <span className="text-xs font-medium text-destructive">Delete?</span>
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
                        <div>
                          {!selected && dirtyUser?.id === preset.id ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              className="h-7 px-2.5 text-xs"
                              onClick={() => updateUser(preset)}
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
                            onClick={() => openDialog({ kind: "rename", target: preset })}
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
                            onClick={() => openDialog({ kind: "duplicate-user", source: preset })}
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
                    )
                  }
                />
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
            : dialog.kind === "duplicate-builtin" || dialog.kind === "duplicate-user"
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
        onSubmit={handleSubmit}
      />
    </section>
  );
}
