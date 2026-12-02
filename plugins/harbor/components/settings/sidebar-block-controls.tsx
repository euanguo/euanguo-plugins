import { useEffect, useState, type ReactNode } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Switch } from "@bb-ui/switch";
import type { PreviewBlockCategory } from "@/components/settings/sidebar-preview-elements";
import {
  type SettingsSetter,
  SettingsRowLabel,
  SettingsToggle,
} from "@/components/ui/settings-row";
import {
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  resolvePageSize,
} from "@/lib/domain/paging";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { cn } from "@/lib/ui/utils";
import type { harborRpcContract } from "@/server/contract";

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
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
            <span className="rounded bg-primary/12 px-1.5 py-0.5 text-2xs font-medium text-primary">
              Modified
            </span>
          ) : null}
        </div>
        {disabled && quickFixLabel && onQuickFix ? (
          <button
            type="button"
            onClick={onQuickFix}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <span>{quickFixLabel}</span>
            <Icon name="ArrowRight" className="size-3" aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="inline-flex max-w-full flex-wrap items-center rounded-lg border border-border/70 bg-muted/40 p-1">
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              disabled={disabled}
              aria-pressed={active}
              onClick={() => {
                if (!disabled && !active) onChange(option.value);
              }}
              className={cn(
                "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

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

/** Compact 2-column visual toggle chip grid for fast scannable customization. */
export function BlockToggleGrid({ items }: { readonly items: readonly ChipBlockItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="grid gap-2.5 py-3 [grid-template-columns:repeat(auto-fill,minmax(220px,1fr))]">
      {items.map((item) => (
        <div
          key={item.id}
          className={cn(
            "flex flex-col justify-between gap-2 rounded-lg border p-3 transition-colors",
            item.checked
              ? "border-border bg-muted/25"
              : "border-border/60 bg-background/50",
            item.disabled && "opacity-60",
          )}
        >
          <div className="flex items-start justify-between gap-2.5">
            <button
              type="button"
              disabled={item.disabled}
              aria-pressed={item.checked}
              onClick={item.onToggle}
              className="min-w-0 flex-1 text-left focus-visible:outline-none"
            >
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  {item.label}
                </span>
                {item.changed ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-primary"
                    title="Modified from preset"
                  />
                ) : null}
              </div>
              <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                {item.hint}
              </p>
            </button>
            <Switch
              checked={item.checked}
              disabled={item.disabled}
              aria-label={item.label}
              onCheckedChange={() => item.onToggle()}
              className="mt-0.5 shrink-0"
            />
          </div>
          {item.disabled && item.quickFixLabel && item.onQuickFix ? (
            <button
              type="button"
              onClick={item.onQuickFix}
              className="self-start rounded-md border border-border/70 bg-muted/50 px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
            >
              {item.quickFixLabel}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export type GroupId = Exclude<PreviewBlockCategory, "all">;

export const CATEGORY_TABS: readonly {
  readonly id: PreviewBlockCategory;
  readonly label: string;
}[] = [
  { id: "essentials", label: "Essentials" },
  { id: "shell", label: "Shell & Nav" },
  { id: "headers", label: "Groups & Worktrees" },
  { id: "rows", label: "Rows & Badges" },
  { id: "defaults", label: "Defaults" },
  { id: "all", label: "All blocks" },
];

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
    <section className="rounded-xl border border-border/70 bg-muted/10">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
        <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {countLabel}
        </span>
      </button>
      {open ? (
        <div className="divide-y divide-border/40 border-t border-border/50 px-4 pb-2">
          {children}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Pagination, project icon discovery, worktree matching, and title-bar settings.
 */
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
  const [pageSizeDraft, setPageSizeDraft] = useState(
    String(preferences.pageSize),
  );
  const [refreshingIcons, setRefreshingIcons] = useState(false);
  const [iconRefreshResult, setIconRefreshResult] = useState<string | null>(
    null,
  );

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
    if (clamped !== preferences.pageSize) {
      setAppearance({ pageSize: clamped });
    }
  };

  const refreshProjectIcons = async () => {
    setRefreshingIcons(true);
    setIconRefreshResult(null);
    try {
      const outcome = await rpc.call("refreshProjectIcons", {});
      const issues =
        outcome.diagnostics.length > 0
          ? ` · ${outcome.diagnostics.length} issue(s): ${outcome.diagnostics[0]}`
          : "";
      setIconRefreshResult(
        `${outcome.refreshed} refreshed · ${outcome.unchanged} unchanged${issues}`,
      );
    } catch (error) {
      setIconRefreshResult(
        error instanceof Error ? error.message : "Could not re-detect icons.",
      );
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
              onChange={(event) => setPageSizeDraft(event.target.value)}
              onBlur={(event) => commitPageSize(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commitPageSize(event.currentTarget.value);
                }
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
      {matchesFilter(
        "autoProjectIcons",
        "Automatic project icons monogram badge favicon",
      ) ? (
        <SettingsToggle
          label="Automatic project icons"
          hint="Generate monogram color badges when a project has no custom icon."
          value={preferences.autoProjectIcons}
          onChange={(autoProjectIcons) => setAppearance({ autoProjectIcons })}
        />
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
              <span className="text-xs text-muted-foreground">
                {iconRefreshResult}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {matchesFilter(
        "groupByRepository",
        "Group threads by repository shared git repo",
      ) ? (
        <SettingsToggle
          label="Group threads by repository"
          hint="Organize worktrees under shared Git repository sections."
          value={preferences.groupByRepository}
          onChange={(groupByRepository) => setAppearance({ groupByRepository })}
        />
      ) : null}
      {matchesFilter(
        "showUnregisteredWorktrees",
        "Show unregistered worktrees git",
      ) ? (
        <SettingsToggle
          label="Show unregistered worktrees"
          hint="Surface Git worktrees found on disk even before Harbor creates an environment."
          value={preferences.showUnregisteredWorktrees}
          onChange={(showUnregisteredWorktrees) =>
            setAppearance({ showUnregisteredWorktrees })
          }
        />
      ) : null}
      {matchesFilter(
        "workspaceOwnership",
        "Workspace ownership filesystem claimed",
      ) ? (
        <SegmentedChoice
          label="Workspace ownership"
          hint="Match worktrees by disk path or only workspaces explicitly claimed by bb."
          value={preferences.workspaceOwnership}
          options={[
            { value: "filesystem", label: "Filesystem" },
            { value: "claimed", label: "Claimed only" },
          ]}
          onChange={(workspaceOwnership) =>
            setAppearance({ workspaceOwnership })
          }
        />
      ) : null}
      {matchesFilter(
        "showTitleAttention",
        "Show attention strip in title bar",
      ) ? (
        <SettingsToggle
          label="Show attention strip in title bar"
          hint="Display compact waiting or unread thread chips in the top app bar."
          value={preferences.showTitleAttention}
          onChange={(showTitleAttention) =>
            setAppearance({ showTitleAttention })
          }
        />
      ) : null}
    </CollapsibleBlockGroup>
  );
}
