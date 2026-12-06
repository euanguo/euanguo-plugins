import { useEffect, useId, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Switch } from "@bb-ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  type SettingsSetter,
  SettingsRowLabel,
  SettingsToggle,
} from "@/components/ui/settings-row";
import { MAX_PAGE_SIZE, MIN_PAGE_SIZE, resolvePageSize } from "@/lib/domain/paging";
import type { HarborPreferences } from "@/lib/domain/preferences";
import type { ControlOption } from "@/lib/ui/appearance-controls";
import { WORKSPACE_OWNERSHIP_SEGMENT_OPTIONS } from "@/lib/ui/appearance-controls";
import { cn } from "@/lib/ui/utils";
import type { harborRpcContract } from "@/server/contract";

export type StudioBlockCategory = "containers" | "features" | "defaults" | "all";
export type GroupId = Exclude<StudioBlockCategory, "all">;
export type SegmentedOption<T extends string> = ControlOption<T>;

export const CATEGORY_TABS: readonly {
  readonly id: StudioBlockCategory;
  readonly label: string;
}[] = [
  { id: "containers", label: "Trees & Cards" },
  { id: "features", label: "Features" },
  { id: "defaults", label: "Defaults & Workbench" },
  { id: "all", label: "All rules" },
];

export interface ChipBlockItem {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly changed?: boolean;
  readonly quickFixLabel?: string;
  readonly onQuickFix?: () => void;
  readonly onToggle: () => void;
}

export function SegmentedChoice<T extends string>({
  label,
  hint,
  value,
  options,
  disabled = false,
  changed = false,
  quickFixLabel,
  onQuickFix,
  onChange,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly value: T;
  readonly options: readonly SegmentedOption<T>[];
  readonly disabled?: boolean;
  readonly changed?: boolean;
  readonly quickFixLabel?: string;
  readonly onQuickFix?: () => void;
  readonly onChange: (next: T) => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 py-3",
        disabled && "opacity-65",
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <SettingsRowLabel label={label} hint={hint} />
          {changed ? (
            <Badge
              variant="secondary"
              className="bg-primary/12 px-1.5 py-0.5 text-2xs font-medium text-primary"
            >
              Modified
            </Badge>
          ) : null}
        </div>
        {disabled && quickFixLabel && onQuickFix ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onQuickFix}
            className="h-auto gap-1 bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground shadow-none hover:bg-muted"
          >
            <span>{quickFixLabel}</span>
            <Icon name="ArrowRight" className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>
      <ToggleGroup
        type="single"
        value={value}
        disabled={disabled}
        aria-label={label}
        onValueChange={(next) => {
          if (next && !disabled && next !== value) onChange(next as T);
        }}
        className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/40 p-1"
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className="h-auto rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs"
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

/** Compact multi-column toggle chip grid. */
export function BlockToggleGrid({ items }: { readonly items: readonly ChipBlockItem[] }) {
  const baseId = useId();
  if (items.length === 0) return null;
  return (
    <div className="grid gap-2.5 py-3 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
      {items.map((item) => {
        const switchId = `${baseId}-${item.id}`;
        return (
          <div
            key={item.id}
            className={cn(
              "flex flex-col justify-between gap-2 rounded-lg border p-3 transition-colors",
              item.checked ? "border-border bg-muted/25" : "border-border/60 bg-background/50",
              item.disabled && "opacity-60",
            )}
          >
            <div className="flex items-start justify-between gap-2.5">
              <Label
                htmlFor={switchId}
                className={cn(
                  "block min-w-0 flex-1 text-left font-normal",
                  item.disabled ? "cursor-not-allowed" : "cursor-pointer",
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span className="text-sm font-medium text-foreground">{item.label}</span>
                  {item.changed ? (
                    <>
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-primary"
                      />
                      <span className="sr-only">Modified from preset</span>
                    </>
                  ) : null}
                </span>
                <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{item.hint}</p>
              </Label>
              <Switch
                id={switchId}
                checked={item.checked}
                disabled={item.disabled}
                aria-label={item.label}
                onCheckedChange={() => item.onToggle()}
                className="mt-0.5 shrink-0"
              />
            </div>
            {item.disabled && item.quickFixLabel && item.onQuickFix ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={item.onQuickFix}
                className="h-auto self-start bg-muted/50 px-2 py-1 text-xs font-medium text-foreground shadow-none hover:bg-muted"
              >
                {item.quickFixLabel}
              </Button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function CollapsibleBlockGroup({
  title,
  countLabel,
  expanded,
  forcedOpen,
  onToggle,
  children,
}: {
  readonly title: string;
  readonly countLabel: string;
  readonly expanded: boolean;
  readonly forcedOpen: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const open = forcedOpen || expanded;
  return (
    <Collapsible
      open={open}
      onOpenChange={() => {
        if (!forcedOpen) onToggle();
      }}
      className="rounded-xl border border-border/70 bg-muted/10"
    >
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          className="flex h-auto w-full items-center justify-between gap-2 rounded-none px-4 py-3 text-left font-normal hover:bg-muted/30"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Icon
              name={open ? "ChevronDown" : "ChevronRight"}
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="truncate text-xs font-semibold uppercase tracking-wider text-foreground">
              {title}
            </span>
          </div>
          <Badge
            variant="secondary"
            className="shrink-0 px-2 py-0.5 text-xs font-normal text-muted-foreground"
          >
            {countLabel}
          </Badge>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="divide-y divide-border/40 border-t border-border/50 px-4 pb-2">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

const DEFAULT_TOGGLE_SPECS = [
  {
    id: "autoProjectIcons" as const,
    terms: "Automatic project icons monogram badge favicon",
    label: "Automatic project icons",
    hint: "Generate monogram color badges when a project has no custom icon.",
    read: (p: HarborPreferences) => p.autoProjectIcons,
  },
  {
    id: "groupByRepository" as const,
    terms: "Group threads by repository shared git repo",
    label: "Group threads by repository",
    hint: "Organize worktrees under shared Git repository sections.",
    read: (p: HarborPreferences) => p.groupByRepository,
  },
  {
    id: "showUnregisteredWorktrees" as const,
    terms: "Show unregistered worktrees git",
    label: "Show unregistered worktrees",
    hint: "Surface Git worktrees found on disk even before Harbor creates an environment.",
    read: (p: HarborPreferences) => p.showUnregisteredWorktrees,
  },
  {
    id: "showTitleAttention" as const,
    terms: "Show attention strip in title bar",
    label: "Show attention strip in title bar",
    hint: "Display compact waiting or unread thread chips in the top app bar.",
    read: (p: HarborPreferences) => p.showTitleAttention,
  },
];

/** Pagination, project icon discovery, worktree matching, and title-bar settings. */
export function SidebarDefaultsGroup({
  preferences,
  expanded,
  forcedOpen,
  matchesFilter,
  onToggle,
  setAppearance,
}: {
  readonly preferences: HarborPreferences;
  readonly expanded: boolean;
  readonly forcedOpen: boolean;
  readonly matchesFilter: (id: string, ...terms: readonly string[]) => boolean;
  readonly onToggle: () => void;
  readonly setAppearance: SettingsSetter;
}) {
  const rpc = useRpc<typeof harborRpcContract>();
  const [pageSizeDraft, setPageSizeDraft] = useState(String(preferences.pageSize));
  const [refreshingIcons, setRefreshingIcons] = useState(false);
  const [iconRefreshResult, setIconRefreshResult] = useState<string | null>(null);

  useEffect(() => {
    setPageSizeDraft(String(preferences.pageSize));
  }, [preferences.pageSize]);

  const commitPageSize = (raw: string) => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed)) {
      setPageSizeDraft(String(preferences.pageSize));
      return;
    }
    const clamped = resolvePageSize(parsed);
    setPageSizeDraft(String(clamped));
    if (clamped !== preferences.pageSize) setAppearance({ pageSize: clamped });
  };

  const refreshProjectIcons = async () => {
    setRefreshingIcons(true);
    setIconRefreshResult(null);
    try {
      const out = (await rpc.call("mutateProjectBadge", { action: "refreshIcons" })) as {
        refreshed: number;
        unchanged: number;
        diagnostics: readonly string[];
      };
      const issues =
        out.diagnostics.length > 0
          ? ` · ${out.diagnostics.length} issue(s): ${out.diagnostics[0]}`
          : "";
      setIconRefreshResult(`${out.refreshed} refreshed · ${out.unchanged} unchanged${issues}`);
    } catch (error) {
      setIconRefreshResult(error instanceof Error ? error.message : "Could not re-detect icons.");
    } finally {
      setRefreshingIcons(false);
    }
  };

  return (
    <CollapsibleBlockGroup
      title="Pagination, Discovery & Title Bar"
      countLabel="7 settings"
      expanded={expanded}
      forcedOpen={forcedOpen}
      onToggle={onToggle}
    >
      {matchesFilter("pageSize", "Threads per page pagination limit") ? (
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <SettingsRowLabel
            htmlFor="harbor-page-size-input"
            label="Threads per page"
            hint={`Number of root threads shown per group (${MIN_PAGE_SIZE}–${MAX_PAGE_SIZE}).`}
          />
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-8 font-mono text-xs"
              aria-label="Decrease threads per page"
              disabled={preferences.pageSize <= MIN_PAGE_SIZE}
              onClick={() => commitPageSize(String(preferences.pageSize - 1))}
            >
              -
            </Button>
            <Input
              id="harbor-page-size-input"
              type="number"
              inputMode="numeric"
              min={MIN_PAGE_SIZE}
              max={MAX_PAGE_SIZE}
              value={pageSizeDraft}
              onChange={(e) => setPageSizeDraft(e.target.value)}
              onBlur={(e) => commitPageSize(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitPageSize(e.currentTarget.value);
              }}
              className="h-8 w-16 text-center font-mono text-xs"
            />
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-8"
              aria-label="Increase threads per page"
              disabled={preferences.pageSize >= MAX_PAGE_SIZE}
              onClick={() => commitPageSize(String(preferences.pageSize + 1))}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
      {matchesFilter("refreshProjectIcons", "Re-detect project icons") ? (
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <SettingsRowLabel
            label="Re-detect project icons"
            hint="Re-read icon files across checkouts immediately."
          />
          <div className="flex flex-col items-end gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-3 text-xs"
              disabled={refreshingIcons}
              onClick={() => void refreshProjectIcons()}
            >
              {refreshingIcons ? "Checking…" : "Re-detect"}
            </Button>
            {iconRefreshResult !== null ? (
              <span className="text-xs text-muted-foreground">{iconRefreshResult}</span>
            ) : null}
          </div>
        </div>
      ) : null}
      {matchesFilter("workspaceOwnership", "Workspace ownership filesystem claimed") ? (
        <SegmentedChoice
          label="Workspace ownership"
          hint="Match worktrees by disk path or only workspaces explicitly claimed by bb."
          value={preferences.workspaceOwnership}
          options={WORKSPACE_OWNERSHIP_SEGMENT_OPTIONS}
          onChange={(workspaceOwnership) => setAppearance({ workspaceOwnership })}
        />
      ) : null}
      {DEFAULT_TOGGLE_SPECS.map((spec) =>
        matchesFilter(spec.id, spec.terms) ? (
          <SettingsToggle
            key={spec.id}
            label={spec.label}
            hint={spec.hint}
            value={spec.read(preferences)}
            onChange={(val) => setAppearance({ [spec.id]: val })}
          />
        ) : null,
      )}
    </CollapsibleBlockGroup>
  );
}
