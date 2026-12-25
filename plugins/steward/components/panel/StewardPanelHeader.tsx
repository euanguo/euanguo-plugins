import { useEffect, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_showErrorToast,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@bb-ui/popover";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticMarkItemsSeen,
  optimisticPatchSteward,
  useStewardRpcClient,
} from "../../hooks/use-steward-data.ts";
import type { StewardSummaryView } from "../../lib/domain/types.ts";
import {
  STEWARD_AVATAR_GLYPHS,
  STEWARD_TONE_PRESETS,
  buildSymbolAvatarPatch,
} from "../../lib/ui/avatar.ts";
import { attachWindowEscapeGuard, interceptPanelEscape } from "../../lib/ui/escape-guard.ts";
import {
  STEWARD_FILTER_LABELS,
  type StewardItemFilter,
} from "../../lib/ui/item-filters.ts";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";

const FILTER_OPTIONS: readonly StewardItemFilter[] = [
  "all",
  "needs_you",
  "working",
  "waiting",
  "closed",
];

export function StewardPanelHeader({
  summary,
  searchOpen,
  searchQuery,
  searchInputRef,
  onToggleSearch,
  onSearchChange,
  filter,
  onFilterChange,
  gearRef,
  onOpenSettings,
  onNewItem,
}: {
  readonly summary: StewardSummaryView;
  readonly searchOpen: boolean;
  readonly searchQuery: string;
  readonly searchInputRef: React.RefObject<HTMLInputElement | null>;
  readonly onToggleSearch: () => void;
  readonly onSearchChange: (next: string) => void;
  readonly filter: StewardItemFilter;
  readonly onFilterChange: (next: StewardItemFilter) => void;
  readonly gearRef: React.RefObject<HTMLButtonElement | null>;
  readonly onOpenSettings: () => void;
  readonly onNewItem: () => void;
}) {
  const { steward, now } = summary;
  const rpc = useStewardRpcClient();
  const [avatarOpen, setAvatarOpen] = useState(false);

  useEffect(() => {
    if (!searchOpen) return;
    return attachWindowEscapeGuard(
      searchInputRef.current,
      () => {
        if (searchQuery) {
          onSearchChange("");
        } else {
          onToggleSearch();
        }
      },
      { requireFocusInside: true },
    );
  }, [searchOpen, searchQuery, searchInputRef, onSearchChange, onToggleSearch]);

  const handleAvatarPatch = async (patch: { glyph?: string; tone?: string }) => {
    const nextAvatar = buildSymbolAvatarPatch(steward.avatar, patch, {
      name: steward.name,
      avatarSymbol: steward.avatarSymbol ?? null,
      avatarColor: steward.avatarColor ?? null,
    });
    const previousAvatar = steward.avatar;
    optimisticPatchSteward(steward.id, { avatar: nextAvatar });
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        avatar: nextAvatar,
      });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { avatar: previousAvatar });
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not update avatar",
      });
    }
  };

  const handleTogglePause = async () => {
    const nextPaused = !steward.paused;
    optimisticPatchSteward(steward.id, { paused: nextPaused });
    try {
      await rpc.call("updateSteward", {
        stewardId: steward.id,
        paused: nextPaused,
      });
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (error) {
      optimisticPatchSteward(steward.id, { paused: steward.paused });
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not update pause state",
      });
    }
  };

  const handleMarkAllSeen = async () => {
    optimisticMarkItemsSeen(steward.id);
    try {
      await rpc.call("markItemsSeen", { stewardId: steward.id });
      invalidateStewardScopes(steward.id, ["items", "stewards"]);
    } catch (error) {
      invalidateStewardScopes(steward.id, ["items", "stewards"]);
      experimental_showErrorToast({
        error,
        fallbackMessage: "Could not mark items seen",
      });
    }
  };

  const handleCopyHomePath = async () => {
    if (!steward.homePath) return;
    await experimental_copyToClipboard({ text: steward.homePath });
  };

  return (
    <div className="sticky top-0 z-10 shrink-0 space-y-2 border-b border-border bg-background/95 px-3 py-2.5 backdrop-blur-sm">
      <div className="flex items-center gap-2">
        <Popover open={avatarOpen} onOpenChange={setAvatarOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Customize avatar"
              className="h-auto w-auto rounded-lg p-0"
            >
              <StewardAvatar
                name={steward.name}
                avatar={steward.avatar}
                status={resolveAvatarStatus({
                  needsYouCount: now.needsYouCount,
                  activeChatCount: now.activeChatCount,
                  paused: steward.paused,
                })}
                size="lg"
              />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-56 space-y-2.5 p-3">
            <div className="text-xs font-medium text-foreground">Avatar</div>
            <div className="flex flex-wrap gap-1">
              {STEWARD_TONE_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  type="button"
                  variant={steward.avatar.tone === preset.id ? "secondary" : "ghost"}
                  size="icon"
                  aria-label={`Tone ${preset.label}`}
                  onClick={() => void handleAvatarPatch({ tone: preset.id })}
                >
                  <span className={cn("size-3 rounded-full", preset.swatchClass)} />
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {STEWARD_AVATAR_GLYPHS.map((glyph) => (
                <Button
                  key={glyph}
                  type="button"
                  variant={steward.avatar.glyph === glyph ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => void handleAvatarPatch({ glyph })}
                >
                  {glyph}
                </Button>
              ))}
            </div>
          </PopoverContent>
        </Popover>

        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold leading-tight text-foreground">
            {steward.name}
          </div>
          <div className="truncate text-xs text-muted-foreground">{now.headline}</div>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant={searchOpen ? "secondary" : "ghost"}
            size="icon"
            aria-label="Search items"
            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            onClick={onToggleSearch}
          >
            <Icon name="Search" aria-hidden="true" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant={filter !== "all" ? "secondary" : "ghost"}
                size="icon"
                aria-label="Filter items"
                className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
              >
                <Icon name="SlidersHorizontal" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt}
                  className="justify-between"
                  onSelect={() => onFilterChange(opt)}
                >
                  <span>{STEWARD_FILTER_LABELS[opt]}</span>
                  {filter === opt ? (
                    <Icon name="Check" className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            ref={gearRef}
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Steward settings"
            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            onClick={onOpenSettings}
          >
            <Icon name="Settings" aria-hidden="true" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="New item"
            className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
            onClick={onNewItem}
          >
            <Icon name="Plus" aria-hidden="true" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="More actions"
                className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
              >
                <Icon name="MoreHorizontal" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => void handleTogglePause()}>
                <Icon
                  name={steward.paused ? "Play" : "Pause"}
                  className="size-4"
                  aria-hidden="true"
                />
                <span>{steward.paused ? "Resume" : "Pause"}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleMarkAllSeen()}>
                <Icon name="Check" className="size-4" aria-hidden="true" />
                <span>Mark all seen</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={!steward.homePath}
                onSelect={() => void handleCopyHomePath()}
              >
                <Icon name="Copy" className="size-4" aria-hidden="true" />
                <span>Copy Home Path</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {searchOpen ? (
        <Input
          ref={searchInputRef}
          type="search"
          value={searchQuery}
          placeholder="Search items…"
          aria-label="Search items"
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            interceptPanelEscape(event, () => {
              if (searchQuery) {
                onSearchChange("");
              } else {
                onToggleSearch();
              }
            });
          }}
        />
      ) : null}
    </div>
  );
}
