import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import { cn } from "../bb-ui/lib/utils.ts";
import { isImeComposing } from "../bb-ui/lib/ime-keyboard.ts";
import {
  getEffectiveReasoningOptions,
  getEffectiveServiceTiers,
  pickPreferredEffort,
  pickPreferredServiceTier,
  rankModelsByHistory,
  rankProvidersByHistory,
  searchCatalogModels,
} from "../lib/catalog-search.ts";
import {
  encodeSpawnTargetItemId,
  formatModelShortName,
  formatSpawnPillLabel,
  normalizeSpawnTargetSpec,
  spawnTargetKey,
  SPAWN_TARGET_ICON_NAME,
  SPAWN_TARGET_MENTION_PROVIDER_ID,
  type CatalogModelEntry,
  type CatalogProviderEntry,
  type RecentSpawnTarget,
  type SpawnPreset,
  type SpawnTargetSpec,
} from "../lib/target-spec.ts";
import {
  useSpawnTargetCatalog,
  useSpawnTargetState,
} from "./useSpawnTargetData.ts";

type CompactStep = "provider" | "model" | "effort";

function pickDefaultModel(
  provider: CatalogProviderEntry | undefined,
  recents: readonly RecentSpawnTarget[],
  presets: readonly SpawnPreset[] = [],
): CatalogModelEntry | undefined {
  if (!provider || provider.models.length === 0) return undefined;
  const ordered = rankModelsByHistory(
    provider.id,
    provider.models,
    presets,
    recents,
  );
  const firstOrdered = ordered[0];
  if (!firstOrdered) return undefined;
  const hasHistory =
    presets.some(
      (item) =>
        item.spec.providerId === provider.id &&
        item.spec.model === firstOrdered.model,
    ) ||
    recents.some(
      (item) =>
        item.spec.providerId === provider.id &&
        item.spec.model === firstOrdered.model,
    );
  if (hasHistory) return firstOrdered;
  return provider.models.find((m) => m.isDefault) ?? firstOrdered;
}

export function SpawnTargetPopup() {
  const composer = useComposer();
  const isCompactViewport = useIsCompactViewport();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchItemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const modelItemRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [containerWidth, setContainerWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (width > 0) {
        setContainerWidth(width);
      }
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isCompact =
    isCompactViewport || (containerWidth !== null && containerWidth < 540);
  const [needsDrawerSafeArea, setNeedsDrawerSafeArea] =
    useState(isCompactViewport);

  useLayoutEffect(() => {
    if (!isCompactViewport) {
      setNeedsDrawerSafeArea(false);
      return;
    }
    const drawer = rootRef.current?.closest(
      "[data-persistent-drawer-content]",
    );
    if (!drawer) {
      setNeedsDrawerSafeArea(true);
      return;
    }
    const pb = Number.parseFloat(getComputedStyle(drawer).paddingBottom);
    setNeedsDrawerSafeArea(!Number.isFinite(pb) || pb <= 0);
  }, [isCompactViewport]);

  const scopeArgs = useMemo(() => {
    if (composer.scope.kind === "thread") {
      return {
        threadId: composer.scope.threadId,
        projectId: composer.scope.projectId,
        environmentId: composer.scope.environmentId,
      };
    }
    if (composer.scope.kind === "queued-message") {
      return {
        threadId: composer.scope.threadId,
        projectId: composer.scope.projectId,
        environmentId: composer.scope.environmentId,
      };
    }
    if (composer.scope.kind === "threads") {
      return {
        threadId: composer.scope.threadIds[0] ?? null,
        projectId: composer.scope.projectId,
        environmentId: composer.scope.environmentId,
      };
    }
    return {
      threadId: null,
      projectId: composer.scope.projectId,
      environmentId: null,
    };
  }, [composer.scope]);

  const {
    state,
    isLoading: isStateLoading,
    recordRecent,
    togglePreset,
  } = useSpawnTargetState();
  const {
    providers,
    providerMetaMap,
    isLoading: isCatalogLoading,
    isRefreshing,
    error,
    refresh,
  } = useSpawnTargetCatalog(scopeArgs);

  const [query, setQuery] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [selectedModelId, setSelectedModelId] = useState<string>("");
  const [selectedReasoning, setSelectedReasoning] = useState<string | null>(
    null,
  );
  const [selectedServiceTier, setSelectedServiceTier] = useState<string | null>(
    null,
  );
  const [searchCursor, setSearchCursor] = useState(0);
  const [compactStep, setCompactStep] = useState<CompactStep>("provider");
  const [insertedCount, setInsertedCount] = useState(0);

  const hasUserSelectedRef = useRef(false);
  const hasSeededWithStateRef = useRef(false);
  const lastSyncedSearchRef = useRef<{ query: string; hitKey: string } | null>(
    null,
  );

  const orderedProviders = useMemo(
    () => rankProvidersByHistory(providers, state.presets, state.recents),
    [providers, state.presets, state.recents],
  );

  // Seed initial selection once live catalog arrives; re-seed once if state_get lands after catalog_get
  // and the user has not explicitly interacted yet.
  useEffect(() => {
    if (isCatalogLoading || orderedProviders.length === 0) return;

    const composerProviderId = composer.selection?.providerId;
    const resolveInitialSelection = () => {
      const initialProvider =
        orderedProviders.find(
          (p) => p.available && p.id === composerProviderId,
        ) ??
        orderedProviders.find((p) => p.available) ??
        orderedProviders[0];
      if (!initialProvider) return;
      const initialModel = pickDefaultModel(
        initialProvider,
        state.recents,
        state.presets,
      );
      setSelectedProviderId(initialProvider.id);
      setSelectedModelId(initialModel?.model ?? "");
      setSelectedReasoning(
        pickPreferredEffort(initialProvider, initialModel, state.recents),
      );
      setSelectedServiceTier(
        pickPreferredServiceTier(initialProvider, initialModel, state.recents),
      );
    };

    if (!hasSeededWithStateRef.current && !hasUserSelectedRef.current) {
      resolveInitialSelection();
      if (!isStateLoading) {
        hasSeededWithStateRef.current = true;
      }
      return;
    }

    const currentProvider = orderedProviders.find(
      (p) => p.id === selectedProviderId,
    );
    if (currentProvider) {
      if (
        currentProvider.models.length > 0 &&
        !currentProvider.models.some((m) => m.model === selectedModelId)
      ) {
        const nextModel = pickDefaultModel(
          currentProvider,
          state.recents,
          state.presets,
        );
        setSelectedModelId(nextModel?.model ?? "");
        setSelectedReasoning(
          pickPreferredEffort(currentProvider, nextModel, state.recents),
        );
        setSelectedServiceTier(
          pickPreferredServiceTier(currentProvider, nextModel, state.recents),
        );
      }
      return;
    }

    resolveInitialSelection();
  }, [
    composer.selection?.providerId,
    isCatalogLoading,
    isStateLoading,
    orderedProviders,
    selectedModelId,
    selectedProviderId,
    state.presets,
    state.recents,
  ]);

  const activeProvider = useMemo(
    () =>
      orderedProviders.find((p) => p.id === selectedProviderId) ??
      orderedProviders[0] ??
      undefined,
    [orderedProviders, selectedProviderId],
  );

  const orderedModels = useMemo(
    () =>
      activeProvider
        ? rankModelsByHistory(
            activeProvider.id,
            activeProvider.models,
            state.presets,
            state.recents,
          )
        : [],
    [activeProvider, state.presets, state.recents],
  );

  const activeModel = useMemo(
    () =>
      orderedModels.find((m) => m.model === selectedModelId) ??
      pickDefaultModel(activeProvider, state.recents, state.presets),
    [activeProvider, orderedModels, selectedModelId, state.presets, state.recents],
  );

  const reasoningOptions = useMemo(
    () =>
      activeModel
        ? getEffectiveReasoningOptions(activeModel)
        : [],
    [activeModel],
  );

  const serviceTierOptions = useMemo(
    () => getEffectiveServiceTiers(activeProvider, activeModel),
    [activeProvider, activeModel],
  );

  const presetProviderSet = useMemo(
    () => new Set(state.presets.map((p) => p.spec.providerId)),
    [state.presets],
  );

  const recentProviderSet = useMemo(
    () => new Set(state.recents.map((r) => r.spec.providerId)),
    [state.recents],
  );

  const presetModelSet = useMemo(
    () =>
      new Set(state.presets.map((p) => `${p.spec.providerId}\0${p.spec.model}`)),
    [state.presets],
  );

  const recentModelSet = useMemo(
    () =>
      new Set(state.recents.map((r) => `${r.spec.providerId}\0${r.spec.model}`)),
    [state.recents],
  );

  const presetKeySet = useMemo(
    () => new Set(state.presets.map((p) => spawnTargetKey(p.spec))),
    [state.presets],
  );

  const isSearching = query.trim().length > 0;
  // Freeze recent-history ordering while actively searching so continuous insert (`连插 (+)`)
  // neither shuffles rows under the user's cursor nor resets manual effort/tier picks.
  const [searchRecents, setSearchRecents] = useState<RecentSpawnTarget[]>(
    () => state.recents,
  );
  const prevSearchSyncRef = useRef({ query, isStateLoading });
  useEffect(() => {
    const prev = prevSearchSyncRef.current;
    const stateJustLoaded = prev.isStateLoading && !isStateLoading;
    const queryChanged = prev.query !== query;
    prevSearchSyncRef.current = { query, isStateLoading };
    if (!isSearching || queryChanged || stateJustLoaded) {
      setSearchRecents(state.recents);
    }
  }, [isSearching, isStateLoading, query, state.recents]);

  const searchHits = useMemo(
    () =>
      isSearching
        ? searchCatalogModels(providers, query, {
            limit: 48,
            presets: state.presets,
            recents: searchRecents,
          })
        : [],
    [isSearching, providers, query, searchRecents, state.presets],
  );

  useEffect(() => {
    setSearchCursor(0);
  }, [query]);

  // Keep active selection synced to highlighted search hit when query or cursor changes.
  useEffect(() => {
    if (!isSearching || searchHits.length === 0) {
      lastSyncedSearchRef.current = null;
      return;
    }
    const clampedIdx = Math.min(searchCursor, searchHits.length - 1);
    const hit = searchHits[clampedIdx];
    if (!hit) return;
    const hitKey = `${hit.provider.id}\0${hit.model.model}`;
    if (
      lastSyncedSearchRef.current?.query === query &&
      lastSyncedSearchRef.current?.hitKey === hitKey
    ) {
      return;
    }
    lastSyncedSearchRef.current = { query, hitKey };
    setSelectedProviderId(hit.provider.id);
    setSelectedModelId(hit.model.model);
    if (hit.matchedReasoningLevel) {
      setSelectedReasoning(hit.matchedReasoningLevel);
    } else {
      setSelectedReasoning(
        pickPreferredEffort(hit.provider, hit.model, searchRecents),
      );
    }
    setSelectedServiceTier(
      hit.matchedServiceTier ??
        pickPreferredServiceTier(hit.provider, hit.model, searchRecents),
    );
  }, [isSearching, query, searchCursor, searchHits, searchRecents]);

  useEffect(() => {
    if (!isSearching || searchHits.length === 0) return;
    const clampedIdx = Math.min(searchCursor, searchHits.length - 1);
    searchItemRefs.current[clampedIdx]?.scrollIntoView?.({
      block: "nearest",
    });
  }, [isSearching, searchCursor, searchHits.length]);

  useEffect(() => {
    if (isSearching || !activeProvider || !activeModel) return;
    modelItemRefs.current
      .get(`${activeProvider.id}\0${activeModel.model}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [activeModel, activeProvider, isSearching]);

  const currentSpec = useMemo<SpawnTargetSpec | null>(() => {
    if (!activeProvider || !activeModel) return null;
    const validReasoning =
      selectedReasoning &&
      reasoningOptions.some((opt) => opt.id === selectedReasoning)
        ? selectedReasoning
        : pickPreferredEffort(activeProvider, activeModel, state.recents);
    const validTier =
      selectedServiceTier &&
      serviceTierOptions.some((tier) => tier.id === selectedServiceTier)
        ? selectedServiceTier
        : null;
    return normalizeSpawnTargetSpec({
      providerId: activeProvider.id,
      providerName: activeProvider.displayName,
      model: activeModel.model,
      modelDisplayName: activeModel.displayName,
      reasoningLevel: validReasoning,
      serviceTier: validTier,
    });
  }, [
    activeModel,
    activeProvider,
    reasoningOptions,
    selectedReasoning,
    selectedServiceTier,
    serviceTierOptions,
    state.recents,
  ]);

  const isPinned = currentSpec
    ? presetKeySet.has(spawnTargetKey(currentSpec))
    : false;

  function selectProvider(provider: CatalogProviderEntry) {
    hasUserSelectedRef.current = true;
    const nextModel = pickDefaultModel(provider, state.recents, state.presets);
    setSelectedProviderId(provider.id);
    setSelectedModelId(nextModel?.model ?? "");
    setSelectedReasoning(
      pickPreferredEffort(provider, nextModel, state.recents),
    );
    setSelectedServiceTier(
      pickPreferredServiceTier(provider, nextModel, state.recents),
    );
    if (isCompact) setCompactStep("model");
  }

  function selectModel(provider: CatalogProviderEntry, model: CatalogModelEntry) {
    hasUserSelectedRef.current = true;
    setSelectedProviderId(provider.id);
    setSelectedModelId(model.model);
    setSelectedReasoning(pickPreferredEffort(provider, model, state.recents));
    setSelectedServiceTier(
      pickPreferredServiceTier(provider, model, state.recents),
    );
    if (isCompact) setCompactStep("effort");
  }

  function insertSpec(spec: SpawnTargetSpec, closeAfter: boolean) {
    const normalized = normalizeSpawnTargetSpec(spec);
    const id = encodeSpawnTargetItemId(normalized);
    const label = formatSpawnPillLabel(normalized);
    composer.insert([
      {
        provider: SPAWN_TARGET_MENTION_PROVIDER_ID,
        id,
        label,
      },
      " ",
    ]);
    void recordRecent(normalized);
    if (closeAfter) {
      composer.experimental_closePopup();
    } else {
      setInsertedCount((n) => n + 1);
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }

  function stepReasoning(delta: -1 | 1) {
    if (reasoningOptions.length === 0) return;
    hasUserSelectedRef.current = true;
    const idx = reasoningOptions.findIndex(
      (opt) => opt.id === (currentSpec?.reasoningLevel ?? selectedReasoning),
    );
    const nextIdx =
      idx < 0
        ? 0
        : (idx + delta + reasoningOptions.length) % reasoningOptions.length;
    setSelectedReasoning(reasoningOptions[nextIdx]?.id ?? null);
  }

  function handlePopupKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposing(event)) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      composer.experimental_closePopup();
      return;
    }

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      const target = event.target as HTMLElement | null;
      const isInTextInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement;
      const allowStep = event.altKey || !isInTextInput || query.length === 0;
      if (allowStep) {
        event.preventDefault();
        stepReasoning(event.key === "ArrowLeft" ? -1 : 1);
      }
    }
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (isImeComposing(event)) return;

    if (event.key === "Enter") {
      event.preventDefault();
      if (!currentSpec) return;
      const keepOpen = event.metaKey || event.ctrlKey;
      insertSpec(currentSpec, !keepOpen);
      return;
    }

    if (isSearching && searchHits.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        hasUserSelectedRef.current = true;
        setSearchCursor((prev) => (prev + 1) % searchHits.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        hasUserSelectedRef.current = true;
        setSearchCursor(
          (prev) => (prev - 1 + searchHits.length) % searchHits.length,
        );
      }
      return;
    }

    if (!isSearching && activeProvider && orderedModels.length > 0) {
      const models = orderedModels;
      const currentIdx = Math.max(
        0,
        models.findIndex((m) => m.model === activeModel?.model),
      );
      if (event.key === "ArrowDown") {
        event.preventDefault();
        const nextModel = models[(currentIdx + 1) % models.length];
        if (nextModel) selectModel(activeProvider, nextModel);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        const nextModel =
          models[(currentIdx - 1 + models.length) % models.length];
        if (nextModel) selectModel(activeProvider, nextModel);
      }
    }
  }

  const triggerHint =
    state.settings.mentionTrigger === "both"
      ? "! / ~"
      : state.settings.mentionTrigger;

  const quickChips = useMemo(() => {
    const presetChips = state.presets.slice(0, 4).map((preset) => ({
      key: `p:${preset.id}`,
      kind: "preset" as const,
      alias: preset.alias,
      label: formatSpawnPillLabel(preset.spec),
      spec: preset.spec,
    }));
    const seen = new Set(presetChips.map((c) => spawnTargetKey(c.spec)));
    const recentChips = state.recents
      .filter((r) => !seen.has(spawnTargetKey(r.spec)))
      .slice(0, 3)
      .map((recent) => ({
        key: `r:${spawnTargetKey(recent.spec)}`,
        kind: "recent" as const,
        alias: undefined,
        label: formatSpawnPillLabel(recent.spec),
        spec: recent.spec,
      }));
    return [...presetChips, ...recentChips];
  }, [state.presets, state.recents]);

  const activeSearchIndex =
    isSearching && searchHits.length > 0
      ? Math.min(searchCursor, searchHits.length - 1)
      : -1;

  return (
    <div
      ref={rootRef}
      onKeyDown={handlePopupKeyDown}
      className={cn(
        "flex min-h-0 min-w-0 flex-col text-popover-foreground",
        isCompactViewport &&
          (needsDrawerSafeArea
            ? "max-h-[calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem)]"
            : "max-h-[calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-2rem-var(--bb-safe-area-bottom,env(safe-area-inset-bottom,0px)))]"),
      )}
    >
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon
            name={SPAWN_TARGET_ICON_NAME}
            className="size-4 shrink-0 text-foreground"
            aria-hidden="true"
          />
          <span className="truncate text-xs font-semibold text-foreground">
            指定子线程模型 (Spawn Target)
          </span>
          {!isCompact ? (
            <Badge
              variant="outline"
              className="shrink-0 rounded-full px-2 py-0 text-[11px] font-normal text-muted-foreground"
            >
              输入 {triggerHint} 可直搜
            </Badge>
          ) : null}
          {insertedCount > 0 ? (
            <Badge
              variant="secondary"
              className="shrink-0 rounded-full px-2 py-0 text-[11px]"
            >
              已插 {insertedCount} 枚
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-muted-foreground"
            disabled={isRefreshing}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void refresh()}
          >
            {isRefreshing ? "刷新中..." : "刷新"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground"
            aria-label="关闭子线程选择器"
            onClick={() => composer.experimental_closePopup()}
          >
            <Icon name="X" className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Search bar */}
      <div className="shrink-0 border-b border-border px-3 py-2">
        <div className="relative flex items-center">
          <Icon
            name="Search"
            className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            value={query}
            onChange={(event) => {
              hasUserSelectedRef.current = true;
              setQuery(event.target.value);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={
              isCompact
                ? "搜模型 / 缩写 / 思考强度（如 codex sol xh）..."
                : "跨供应商搜模型 / 缩写 / 思考强度（如 codex sol xh、agy neon h）..."
            }
            aria-label="搜索供应商、模型和思考强度"
            aria-controls={
              activeSearchIndex >= 0 ? "spawn-target-search-results" : undefined
            }
            aria-activedescendant={
              activeSearchIndex >= 0
                ? `spawn-target-hit-${activeSearchIndex}`
                : undefined
            }
            className="h-8 pl-8 pr-7 text-xs"
          />
          {query ? (
            <button
              type="button"
              aria-label="清空搜索"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus({ preventScroll: true });
              }}
              className="absolute right-2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <Icon name="X" className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        {!isSearching && quickChips.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {quickChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertSpec(chip.spec, true)}
                className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-secondary/50 px-2.5 py-0.5 text-[11px] text-secondary-foreground transition-colors hover:border-border hover:bg-state-hover"
                title={`点击立即插入 ${chip.label}`}
              >
                {chip.kind === "preset" ? (
                  <Icon name="Pin" className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : null}
                {chip.alias ? (
                  <span className="font-mono font-medium text-foreground">
                    {chip.alias}
                  </span>
                ) : null}
                <span className="truncate">{chip.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Body */}
      {isCatalogLoading ? (
        <div
          className={cn(
            "flex items-center justify-center px-4 text-xs text-muted-foreground",
            isCompact ? "min-h-[140px] flex-1 max-h-[220px]" : "h-[220px]",
          )}
        >
          正在加载可用供应商与模型目录...
        </div>
      ) : error && providers.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon="AlertCircle"
            message={`加载模型目录失败：${error}`}
          />
        </div>
      ) : isSearching ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ScrollArea
            className={cn(
              "min-w-0",
              isCompact
                ? "h-[220px] max-h-full min-h-[120px] flex-1"
                : "h-[220px] min-h-0",
            )}
            viewportProps={{
              className: "[&>div]:!block [&>div]:!w-full [&>div]:!min-w-0",
            }}
          >
            {searchHits.length === 0 ? (
              <div
                role="status"
                className="px-3 py-10 text-center text-xs text-muted-foreground"
              >
                未匹配到 “{query}”，请尝试供应商缩写（codex / agy / cc / ds）或模型名
              </div>
            ) : (
              <div
                id="spawn-target-search-results"
                role="listbox"
                aria-label="跨供应商模型搜索结果"
                className="space-y-0.5 p-1.5"
              >
                {searchHits.map((hit, idx) => {
                  const active = idx === activeSearchIndex;
                  const meta = providerMetaMap.get(hit.provider.id);
                  const rowSpec = normalizeSpawnTargetSpec({
                    providerId: hit.provider.id,
                    model: hit.model.model,
                    reasoningLevel: active
                      ? currentSpec?.reasoningLevel ?? null
                      : hit.matchedReasoningLevel ??
                        pickPreferredEffort(
                          hit.provider,
                          hit.model,
                          searchRecents,
                        ),
                    serviceTier: active
                      ? currentSpec?.serviceTier ?? null
                      : hit.matchedServiceTier ??
                        pickPreferredServiceTier(
                          hit.provider,
                          hit.model,
                          searchRecents,
                        ),
                  });
                  return (
                    <div
                      key={`${hit.provider.id}:${hit.model.model}`}
                      ref={(el) => {
                        searchItemRefs.current[idx] = el;
                      }}
                      id={`spawn-target-hit-${idx}`}
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => {
                        hasUserSelectedRef.current = true;
                        setSearchCursor(idx);
                      }}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertSpec(rowSpec, true)}
                      className={cn(
                        "flex cursor-pointer items-center justify-between gap-2.5 rounded-md px-2.5 py-2 text-xs transition-colors",
                        active
                          ? "bg-state-active text-foreground ring-1 ring-inset ring-border/80"
                          : "hover:bg-state-hover",
                      )}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <ProviderIcon
                          providerKind="agent"
                          provider={meta ?? { id: hit.provider.id }}
                          className="size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">
                              {hit.model.displayName}
                            </span>
                            {hit.isPinned ? (
                              <Badge variant="default" className="shrink-0 px-1 py-0 text-[10px]">
                                置顶
                              </Badge>
                            ) : null}
                            {hit.isRecent ? (
                              <Badge variant="outline" className="shrink-0 px-1 py-0 text-[10px]">
                                常用
                              </Badge>
                            ) : null}
                            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                              {hit.provider.id} · {formatModelShortName(hit.model.model)}
                            </span>
                          </div>
                          {hit.model.model !== hit.model.displayName ? (
                            <div className="truncate font-mono text-[11px] text-subtle-foreground">
                              {hit.model.model}
                            </div>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {rowSpec.reasoningLevel ? (
                          <Badge variant="outline" className="px-1.5 py-0 text-[11px]">
                            {rowSpec.reasoningLevel}
                          </Badge>
                        ) : null}
                        {rowSpec.serviceTier ? (
                          <Badge variant="secondary" className="px-1.5 py-0 text-[11px]">
                            {rowSpec.serviceTier}
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </ScrollArea>

          {/* Inline effort switcher for highlighted search row */}
          {reasoningOptions.length > 0 || serviceTierOptions.length > 0 ? (
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-border bg-muted/25 px-3 py-2">
              {reasoningOptions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 text-[11px] text-muted-foreground">
                    思考强度 (Alt+←/→):
                  </span>
                  {reasoningOptions.map((opt) => {
                    const selected = currentSpec?.reasoningLevel === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          hasUserSelectedRef.current = true;
                          setSelectedReasoning(opt.id);
                        }}
                        className={cn(
                          "cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] transition-colors",
                          selected
                            ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/25"
                            : "bg-secondary/60 text-muted-foreground hover:bg-state-hover hover:text-foreground",
                        )}
                      >
                        {opt.id}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {serviceTierOptions.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-0.5 text-[11px] text-muted-foreground">
                    档位:
                  </span>
                  {serviceTierOptions.map((tier) => {
                    const selected =
                      (currentSpec?.serviceTier ?? "default") === tier.id;
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          hasUserSelectedRef.current = true;
                          setSelectedServiceTier(
                            tier.id === "default" ? null : tier.id,
                          );
                        }}
                        className={cn(
                          "cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] transition-colors",
                          selected
                            ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/25"
                            : "bg-secondary/60 text-muted-foreground hover:bg-state-hover hover:text-foreground",
                        )}
                      >
                        {tier.label ?? tier.id}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        /* 3-Column Cascade (desktop) or 3-Step Switcher (compact mobile / narrow container) */
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {isCompact ? (
            <div className="flex shrink-0 border-b border-border px-2 py-1 text-xs">
              {(
                [
                  ["provider", `1. 供应商 (${activeProvider?.id ?? "-"})`],
                  ["model", "2. 模型"],
                  ["effort", "3. 强度"],
                ] as const
              ).map(([step, text]) => (
                <button
                  key={step}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setCompactStep(step)}
                  className={cn(
                    "flex-1 cursor-pointer truncate rounded px-2 py-1 text-center transition-colors",
                    compactStep === step
                      ? "bg-state-active font-medium text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {text}
                </button>
              ))}
            </div>
          ) : null}

          <div
            className={cn(
              "grid min-h-0 overflow-hidden",
              isCompact
                ? "h-[248px] max-h-full min-h-[140px] flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]"
                : "h-[248px] grid-cols-[164px_minmax(0,1fr)_182px] grid-rows-[minmax(0,1fr)] divide-x divide-border",
            )}
          >
            {/* Col 1: Providers */}
            {!isCompact || compactStep === "provider" ? (
              <ScrollArea
                className="h-full min-h-0 min-w-0"
                viewportProps={{
                  className: "[&>div]:!block [&>div]:!w-full [&>div]:!min-w-0",
                }}
              >
                <div className="space-y-0.5 p-1.5">
                  <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                    供应商 ({orderedProviders.length})
                  </div>
                  {orderedProviders.map((provider) => {
                    const selected = activeProvider?.id === provider.id;
                    const meta = providerMetaMap.get(provider.id);
                    const isPinnedProvider = presetProviderSet.has(provider.id);
                    const isRecentProvider = recentProviderSet.has(provider.id);
                    return (
                      <button
                        key={provider.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectProvider(provider)}
                        className={cn(
                          "flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                          selected
                            ? "bg-state-active font-medium text-foreground ring-1 ring-inset ring-border/80"
                            : "text-foreground/90 hover:bg-state-hover",
                          !provider.available && "opacity-55",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <ProviderIcon
                            providerKind="agent"
                            provider={meta ?? { id: provider.id }}
                            className="size-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{provider.displayName}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] text-muted-foreground">
                          {isPinnedProvider || isRecentProvider ? (
                            <span
                              title={isPinnedProvider ? "置顶供应商" : "最近使用"}
                              aria-label={isPinnedProvider ? "置顶供应商" : "最近使用"}
                              className={cn(
                                "size-1.5 rounded-full",
                                isPinnedProvider
                                  ? "bg-primary"
                                  : "bg-muted-foreground/70",
                              )}
                            />
                          ) : null}
                          {provider.models.length}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </ScrollArea>
            ) : null}

            {/* Col 2: Models */}
            {!isCompact || compactStep === "model" ? (
              <ScrollArea
                className="h-full min-h-0 min-w-0"
                viewportProps={{
                  className: "[&>div]:!block [&>div]:!w-full [&>div]:!min-w-0",
                }}
              >
                <div className="space-y-0.5 p-1.5">
                  <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                    模型 ({activeProvider?.models.length ?? 0})
                  </div>
                  {!activeProvider || activeProvider.models.length === 0 ? (
                    <div className="px-2 py-6 text-xs text-muted-foreground">
                      {activeProvider?.modelLoadError
                        ? `加载失败：${activeProvider.modelLoadError}`
                        : "该供应商暂无可用模型"}
                    </div>
                  ) : (
                    orderedModels.map((model) => {
                      const selected = activeModel?.model === model.model;
                      const mKey = `${activeProvider.id}\0${model.model}`;
                      const isPinnedModel = presetModelSet.has(mKey);
                      const isRecent = recentModelSet.has(mKey);
                      return (
                        <button
                          key={model.id}
                          ref={(el) => {
                            if (el) {
                              modelItemRefs.current.set(mKey, el);
                            } else {
                              modelItemRefs.current.delete(mKey);
                            }
                          }}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => selectModel(activeProvider, model)}
                          onDoubleClick={() => {
                            const spec: SpawnTargetSpec = {
                              providerId: activeProvider.id,
                              providerName: activeProvider.displayName,
                              model: model.model,
                              modelDisplayName: model.displayName,
                              reasoningLevel: pickPreferredEffort(
                                activeProvider,
                                model,
                                state.recents,
                              ),
                              serviceTier: pickPreferredServiceTier(
                                activeProvider,
                                model,
                                state.recents,
                              ),
                            };
                            insertSpec(spec, true);
                          }}
                          className={cn(
                            "flex w-full min-w-0 cursor-pointer flex-col rounded-md px-2 py-1.5 text-left text-xs transition-colors",
                            selected
                              ? "bg-state-active text-foreground ring-1 ring-inset ring-border/80"
                              : "text-foreground/90 hover:bg-state-hover",
                          )}
                        >
                          <div className="flex min-w-0 items-center justify-between gap-1.5">
                            <span className="min-w-0 truncate font-medium">
                              {model.displayName}
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              {isPinnedModel ? (
                                <Badge variant="default" className="px-1 py-0 text-[10px]">
                                  置顶
                                </Badge>
                              ) : null}
                              {model.isDefault ? (
                                <Badge variant="outline" className="px-1 py-0 text-[10px]">
                                  默认
                                </Badge>
                              ) : null}
                              {isRecent ? (
                                <Badge variant="secondary" className="px-1 py-0 text-[10px]">
                                  常用
                                </Badge>
                              ) : null}
                            </span>
                          </div>
                          {model.displayName !== model.model ? (
                            <span className="truncate font-mono text-[10px] text-muted-foreground">
                              {model.model}
                            </span>
                          ) : null}
                        </button>
                      );
                    })
                  )}
                </div>
              </ScrollArea>
            ) : null}

            {/* Col 3: Reasoning + Service Tier */}
            {!isCompact || compactStep === "effort" ? (
              <ScrollArea
                className="h-full min-h-0 min-w-0"
                viewportProps={{
                  className: "[&>div]:!block [&>div]:!w-full [&>div]:!min-w-0",
                }}
              >
                <div className="space-y-3 p-2">
                  <div>
                    <div className="mb-1 px-1 text-[11px] font-medium text-muted-foreground">
                      思考强度
                    </div>
                    {reasoningOptions.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
                        该模型无思考强度分级（将用默认档）
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {reasoningOptions.map((opt) => {
                          const selected =
                            currentSpec?.reasoningLevel === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                hasUserSelectedRef.current = true;
                                setSelectedReasoning(opt.id);
                              }}
                              className={cn(
                                "flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                                selected
                                  ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/25"
                                  : "bg-secondary/45 text-muted-foreground hover:bg-state-hover hover:text-foreground",
                              )}
                            >
                              <span className="min-w-0 truncate">
                                {opt.label && opt.label !== opt.id
                                  ? `${opt.id} (${opt.label})`
                                  : opt.id}
                              </span>
                              <span className="flex shrink-0 items-center gap-1">
                                {activeModel?.defaultReasoningEffort === opt.id ? (
                                  <span className="text-[10px] text-muted-foreground">
                                    默认
                                  </span>
                                ) : null}
                                {selected ? (
                                  <Icon
                                    name="Check"
                                    className="size-3 text-foreground"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {serviceTierOptions.length > 0 ? (
                    <div>
                      <div className="mb-1 px-1 text-[11px] font-medium text-muted-foreground">
                        服务档位 (Tier)
                      </div>
                      <div className="space-y-1">
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            hasUserSelectedRef.current = true;
                            setSelectedServiceTier(null);
                          }}
                          className={cn(
                            "flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                            !currentSpec?.serviceTier
                              ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/25"
                              : "bg-secondary/45 text-muted-foreground hover:bg-state-hover hover:text-foreground",
                          )}
                        >
                          <span>default</span>
                          {!currentSpec?.serviceTier ? (
                            <Icon
                              name="Check"
                              className="size-3 shrink-0 text-foreground"
                              aria-hidden="true"
                            />
                          ) : null}
                        </button>
                        {serviceTierOptions
                          .filter((t) => t.id !== "default")
                          .map((tier) => {
                            const selected =
                              currentSpec?.serviceTier === tier.id;
                            return (
                              <button
                                key={tier.id}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  hasUserSelectedRef.current = true;
                                  setSelectedServiceTier(tier.id);
                                }}
                                className={cn(
                                  "flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                                  selected
                                    ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/25"
                                    : "bg-secondary/45 text-muted-foreground hover:bg-state-hover hover:text-foreground",
                                )}
                              >
                                <span className="truncate">
                                  {tier.label ?? tier.id}
                                </span>
                                {selected ? (
                                  <Icon
                                    name="Check"
                                    className="size-3 shrink-0 text-foreground"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </button>
                            );
                          })}
                      </div>
                    </div>
                  ) : null}
                </div>
              </ScrollArea>
            ) : null}
          </div>
        </div>
      )}

      {/* Footer */}
      <div
        data-spawn-target-footer=""
        className={cn(
          "flex shrink-0 border-t border-border bg-muted/30 px-3 py-2",
          isCompact
            ? "flex-col items-stretch gap-2"
            : "flex-wrap items-center justify-between gap-2",
        )}
        style={
          needsDrawerSafeArea
            ? {
                paddingBottom:
                  "calc(0.5rem + var(--bb-safe-area-bottom, env(safe-area-inset-bottom, 0px)))",
              }
            : undefined
        }
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-1.5",
            isCompact ? "justify-between" : "flex-1",
          )}
        >
          {currentSpec ? (
            <>
              <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full border border-border/80 bg-secondary/75 px-2.5 py-1 text-xs font-medium text-foreground">
                <Icon
                  name={SPAWN_TARGET_ICON_NAME}
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {formatSpawnPillLabel(currentSpec)}
                </span>
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 shrink-0 px-1.5 text-xs text-muted-foreground max-md:pointer-coarse:h-8"
                aria-label={isPinned ? "取消收藏此预设" : "收藏此预设"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void togglePreset({ spec: currentSpec })}
              >
                <Icon
                  name="Pin"
                  className={cn(
                    "mr-1 size-3",
                    isPinned ? "text-foreground" : "text-muted-foreground",
                  )}
                  aria-hidden="true"
                />
                {isPinned ? "已置顶" : "置顶"}
              </Button>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              请选择有效的供应商与模型
            </span>
          )}
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center gap-1.5",
            isCompact && "justify-end",
          )}
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn(
              "h-7 px-2.5 text-xs max-md:pointer-coarse:h-9",
              isCompact && "flex-1",
            )}
            disabled={!currentSpec}
            onClick={() => {
              if (currentSpec) insertSpec(currentSpec, false);
            }}
          >
            连插 (+)
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            className={cn(
              "h-7 px-3 text-xs max-md:pointer-coarse:h-9",
              isCompact && "flex-1",
            )}
            disabled={!currentSpec}
            onClick={() => {
              if (currentSpec) insertSpec(currentSpec, true);
            }}
          >
            插入 (Enter)
          </Button>
        </div>
      </div>
    </div>
  );
}
