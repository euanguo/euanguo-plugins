import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import type { ThemeRepoSource } from "../lib/domain/catalog-types.ts";
import { SearchInput } from "./SearchInput.tsx";

export type AppearanceFilter = "all" | "dark" | "light" | "dual";
export type FormatFilter = "all" | "t3-json" | "bb-css" | "glsl";

interface MarketFilterToolbarProps {
  readonly repos: readonly ThemeRepoSource[];
  readonly totalEntriesCount: number;
  readonly repoCounts: ReadonlyMap<string, number>;
  readonly selectedRepoId: string;
  readonly loading: boolean;
  readonly query: string;
  readonly appearance: AppearanceFilter;
  readonly format: FormatFilter;
  readonly groupFilter: string;
  readonly availableGroups: readonly string[];
  readonly groupsExpanded: boolean;
  readonly filteredCount: number;
  readonly pageRangeStart: number;
  readonly pageRangeEnd: number;
  readonly hasActiveFilters: boolean;
  readonly onSelectRepo: (repoId: string) => void;
  readonly onRemoveCustomRepo: (repoId: string) => void;
  readonly onOpenAddRepo: () => void;
  readonly onRefresh: () => void;
  readonly onQueryChange: (q: string) => void;
  readonly onAppearanceChange: (mode: AppearanceFilter) => void;
  readonly onFormatChange: (fmt: FormatFilter) => void;
  readonly onGroupFilterChange: (group: string) => void;
  readonly onToggleGroupsExpanded: () => void;
  readonly onResetFilters: () => void;
}

export function MarketFilterToolbar({
  repos,
  totalEntriesCount,
  repoCounts,
  selectedRepoId,
  loading,
  query,
  appearance,
  format,
  groupFilter,
  availableGroups,
  groupsExpanded,
  filteredCount,
  pageRangeStart,
  pageRangeEnd,
  hasActiveFilters,
  onSelectRepo,
  onRemoveCustomRepo,
  onOpenAddRepo,
  onRefresh,
  onQueryChange,
  onAppearanceChange,
  onFormatChange,
  onGroupFilterChange,
  onToggleGroupsExpanded,
  onResetFilters,
}: MarketFilterToolbarProps) {
  return (
    <div className="flex flex-col gap-3.5">
      {/* Row 1: Source Repository Pills + Inline Repo Actions */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          className="h-7 rounded-full px-3 text-xs"
          variant={selectedRepoId === "all" ? "default" : "outline"}
          onClick={() => onSelectRepo("all")}
        >
          全部源 ({totalEntriesCount})
        </Button>
        {repos.map((repo) => {
          const count = repoCounts.get(repo.id);
          const active = selectedRepoId === repo.id;
          return (
            <div key={repo.id} className="inline-flex items-center">
              <Button
                size="sm"
                className={`h-7 rounded-full px-3 text-xs ${!repo.builtin ? "pr-1.5" : ""}`}
                variant={active ? "default" : "outline"}
                onClick={() => onSelectRepo(repo.id)}
              >
                <span>
                  {repo.label}
                  {count !== undefined ? ` (${count})` : ""}
                </span>
                {!repo.builtin ? (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-label={`移除仓库 ${repo.label}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveCustomRepo(repo.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        onRemoveCustomRepo(repo.id);
                      }
                    }}
                    className="ml-1 inline-flex size-4 items-center justify-center rounded-full opacity-75 transition-colors hover:bg-destructive/20 hover:text-destructive hover:opacity-100"
                  >
                    <Icon name="X" className="size-3" aria-hidden="true" />
                  </span>
                ) : null}
              </Button>
            </div>
          );
        })}
        <Button
          size="sm"
          variant="outline"
          className="h-7 rounded-full border-dashed px-3 text-xs text-muted-foreground hover:text-foreground"
          onClick={onOpenAddRepo}
        >
          <Icon name="Plus" className="size-3" aria-hidden="true" />
          添加仓库
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-7 rounded-full px-3 text-xs"
          disabled={loading}
          onClick={onRefresh}
        >
          <Icon
            name="RotateCcw"
            className={`size-3 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          {loading ? "加载中…" : "刷新索引"}
        </Button>
      </div>

      {/* Row 2: Search + Segmented Mode & Format Filters */}
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="w-full lg:max-w-sm">
          <SearchInput
            value={query}
            onChange={onQueryChange}
            placeholder="搜索 T3 主题、配色名、作者或分组…"
            ariaLabel="搜索市场主题"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/35 p-0.5">
            {(
              [
                ["all", "全部明暗"],
                ["dark", "暗色"],
                ["light", "亮色"],
                ["dual", "双色"],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant={appearance === id ? "secondary" : "ghost"}
                className={`min-h-7 h-auto rounded-md px-2.5 py-1 text-xs ${
                  appearance === id ? "shadow-xs font-medium text-foreground" : "text-muted-foreground"
                }`}
                onClick={() => onAppearanceChange(id)}
              >
                {label}
              </Button>
            ))}
          </div>

          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-lg border border-border/70 bg-muted/35 p-0.5">
            {(
              [
                ["all", "全部格式"],
                ["t3-json", "T3"],
                ["bb-css", "CSS"],
                ["glsl", "GLSL"],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant={format === id ? "secondary" : "ghost"}
                className={`min-h-7 h-auto rounded-md px-2.5 py-1 text-xs ${
                  format === id ? "shadow-xs font-medium text-foreground" : "text-muted-foreground"
                }`}
                onClick={() => onFormatChange(id)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {/* Row 3: Groups + Live Match Telemetry */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {availableGroups.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">分类：</span>
            <Button
              size="sm"
              className="h-6 rounded-full px-2.5 text-[11px]"
              variant={groupFilter === "all" ? "secondary" : "ghost"}
              onClick={() => onGroupFilterChange("all")}
            >
              全部
            </Button>
            {(groupsExpanded ? availableGroups : availableGroups.slice(0, 7)).map((g) => (
              <Button
                key={g}
                size="sm"
                className="h-6 rounded-full px-2.5 text-[11px]"
                variant={groupFilter === g ? "secondary" : "ghost"}
                onClick={() => onGroupFilterChange(g)}
              >
                {g}
              </Button>
            ))}
            {availableGroups.length > 7 ? (
              <Button
                size="sm"
                className="h-6 rounded-full px-2.5 text-[11px]"
                variant="outline"
                onClick={onToggleGroupsExpanded}
              >
                {groupsExpanded ? "收起" : `更多 (+${availableGroups.length - 7})`}
              </Button>
            ) : null}
          </div>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            {filteredCount === 0
              ? "0 个匹配主题"
              : `显示 ${pageRangeStart}–${pageRangeEnd} / 共 ${filteredCount} 套`}
          </span>
          {hasActiveFilters ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px] text-primary"
              onClick={onResetFilters}
            >
              重置筛选
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
