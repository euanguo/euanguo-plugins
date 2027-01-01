import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_usePluginId,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Separator } from "@bb-ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import { cn } from "../bb-ui/lib/utils";
import {
  GUIDE_CATEGORIES,
  KNOWN_SKILL_IDS,
  SKILL_GUIDE_BY_ID,
  SKILL_GUIDE_ENTRIES,
  type PlaybookGuideEntry,
  type PrincipleGuideEntry,
} from "../lib/catalog.ts";
import {
  getPrefsStorageKey,
  loadGuidePrefs,
  saveGuidePrefs,
  toggleFavoriteId,
  type GuidePrefs,
  type GuideTabId,
  type StorageLike,
} from "../lib/prefs.ts";
import {
  filterGuideCatalog,
  groupSkillsByCategory,
  popNavigationHistory,
  pushNavigationHistory,
  type GuideCategoryFilter,
} from "../lib/search.ts";
import type {
  CatalogStatusOutput,
  PotetoGuideRpcContract,
} from "../server/contract.ts";
import { POTETO_GUIDE_ICON_NAME, StarGlyph } from "./PotetoMarkIcon.tsx";
import { SkillCard } from "./SkillCard.tsx";

const VALID_SKILL_ID_SET: ReadonlySet<string> = new Set(KNOWN_SKILL_IDS);

function getBrowserStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export interface GuideBodyProps {
  open: boolean;
  compact: boolean;
  focusSkillId: string | null;
  focusNonce: number;
  hasComposer: boolean;
  onInsertText: (
    text: string,
    options?: { closeAfter?: boolean; label?: string; skillId?: string },
  ) => Promise<void>;
}

export function GuideBody({
  open,
  compact,
  focusSkillId,
  focusNonce,
  hasComposer,
  onInsertText,
}: GuideBodyProps) {
  const rpc = useRpc<PotetoGuideRpcContract>();
  const pluginId = experimental_usePluginId();
  const storageKey = useMemo(() => getPrefsStorageKey(pluginId), [pluginId]);
  const [prefs, setPrefs] = useState<GuidePrefs>(() =>
    loadGuidePrefs(getBrowserStorage(), storageKey, VALID_SKILL_ID_SET),
  );
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GuideCategoryFilter>(prefs.lastTab);
  const [expandedId, setExpandedId] = useState<string | null>(
    focusSkillId ?? (prefs.lastTab === "favorites" ? null : "poteto-help"),
  );
  const [playbooksOpen, setPlaybooksOpen] = useState(false);
  const [principlesOpen, setPrinciplesOpen] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [navHistory, setNavHistory] = useState<string[]>([]);
  const [status, setStatus] = useState<CatalogStatusOutput | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);

  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const scrollerRef = useRef<HTMLDivElement>(null);
  const hasFetchedRef = useRef(false);
  const prefsRef = useRef<GuidePrefs>(prefs);
  const prefsVersionRef = useRef(0);
  const hasUserNavigatedRef = useRef(false);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());
  const syncToastShownRef = useRef(false);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  const enqueuePrefsWrite = useCallback(
    (nextPrefs: GuidePrefs) => {
      writeQueueRef.current = writeQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            const saved = await rpc.call("prefs_set", nextPrefs);
            saveGuidePrefs(getBrowserStorage(), storageKey, saved);
            syncToastShownRef.current = false;
          } catch {
            if (!syncToastShownRef.current) {
              syncToastShownRef.current = true;
              toast("跨设备同步失败，已暂存本机");
            }
          }
        });
    },
    [rpc, storageKey],
  );

  const syncPrefsFromServer = useCallback(async () => {
    const startVersion = prefsVersionRef.current;
    try {
      const remote = await rpc.call("prefs_get", null);
      if (startVersion !== prefsVersionRef.current) return;
      if (remote.hasSaved) {
        const current = prefsRef.current;
        const sameTab = current.lastTab === remote.prefs.lastTab;
        const sameFavs =
          current.favorites.length === remote.prefs.favorites.length &&
          current.favorites.every((id, i) => id === remote.prefs.favorites[i]);
        if (!sameTab || !sameFavs) {
          prefsRef.current = remote.prefs;
          setPrefs(remote.prefs);
          saveGuidePrefs(getBrowserStorage(), storageKey, remote.prefs);
        }
        if (!hasUserNavigatedRef.current && !focusSkillId) {
          setCategory(remote.prefs.lastTab);
        }
      } else {
        const local = prefsRef.current;
        if (local.favorites.length > 0 || local.lastTab !== "favorites") {
          enqueuePrefsWrite(local);
        }
      }
    } catch {
      // Keep localStorage fallback silently when server KV is unavailable.
    }
  }, [rpc, storageKey, focusSkillId, enqueuePrefsWrite]);

  useEffect(() => {
    if (!open) {
      hasUserNavigatedRef.current = false;
      return;
    }
    void syncPrefsFromServer();
  }, [open, syncPrefsFromServer]);

  useRealtime("prefs-changed", () => {
    if (!open) return;
    void syncPrefsFromServer();
  });

  const scrollToSkillCard = useCallback((targetId: string) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const scroller = scrollerRef.current;
        const card = cardRefs.current.get(targetId);
        if (!scroller || !card) return;
        const top = Math.max(
          0,
          card.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop -
            12,
        );
        scroller.scrollTo({ top, behavior: "smooth" });
      });
    });
  }, []);

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    setCheckFailed(false);
    try {
      const result = await rpc.call("catalog_status", null);
      setStatus(result);
    } catch {
      setCheckFailed(true);
    } finally {
      setChecking(false);
    }
  }, [rpc]);

  useEffect(() => {
    if (!open || hasFetchedRef.current) return;
    hasFetchedRef.current = true;
    void refreshStatus();
  }, [open, refreshStatus]);

  useEffect(() => {
    if (!open || !focusSkillId) return;
    if (!SKILL_GUIDE_BY_ID.has(focusSkillId)) return;
    setCategory("all");
    setQuery("");
    setExpandedId(focusSkillId);
    scrollToSkillCard(focusSkillId);
  }, [open, focusSkillId, focusNonce, scrollToSkillCard]);

  const installedSet = useMemo(() => {
    if (!status || status.status !== "ok") return null;
    return new Set(status.installedSkills.map((s) => s.id));
  }, [status]);

  const installedPlaybookSet = useMemo(() => {
    if (!status || status.status !== "ok") return null;
    return new Set(status.installedPlaybooks);
  }, [status]);

  const installedPrincipleSet = useMemo(() => {
    if (!status || status.status !== "ok") return null;
    return new Set(status.installedPrinciples);
  }, [status]);

  const favoriteSet = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);

  const selectTab = useCallback(
    (nextTab: GuideTabId) => {
      hasUserNavigatedRef.current = true;
      prefsVersionRef.current += 1;
      setCategory(nextTab);
      const updated: GuidePrefs = { ...prefsRef.current, lastTab: nextTab };
      prefsRef.current = updated;
      setPrefs(updated);
      saveGuidePrefs(getBrowserStorage(), storageKey, updated);
      enqueuePrefsWrite(updated);
    },
    [storageKey, enqueuePrefsWrite],
  );

  const handleToggleFavorite = useCallback(
    (skillId: string) => {
      prefsVersionRef.current += 1;
      const { next, added } = toggleFavoriteId(prefsRef.current.favorites, skillId);
      const updated: GuidePrefs = { ...prefsRef.current, favorites: next };
      prefsRef.current = updated;
      setPrefs(updated);
      saveGuidePrefs(getBrowserStorage(), storageKey, updated);
      toast(added ? `已收藏 /${skillId}` : `已取消收藏 /${skillId}`);
      enqueuePrefsWrite(updated);
    },
    [storageKey, enqueuePrefsWrite],
  );

  const filtered = useMemo(
    () => filterGuideCatalog({ query, category, favoriteIds: favoriteSet }),
    [query, category, favoriteSet],
  );
  const groupedSkills = useMemo(
    () => groupSkillsByCategory(filtered.skills),
    [filtered.skills],
  );

  const hasQuery = query.trim().length > 0;
  const autoExpandAllMatches = hasQuery && filtered.skills.length <= 3;

  const isPlaybooksExpanded =
    playbooksOpen || (hasQuery && filtered.playbooks.length > 0);
  const isPrinciplesExpanded =
    principlesOpen || (hasQuery && filtered.principles.length > 0);

  const handleJumpToSkill = useCallback(
    (targetId: string) => {
      if (!SKILL_GUIDE_BY_ID.has(targetId)) return;
      hasUserNavigatedRef.current = true;
      setNavHistory((prev) => pushNavigationHistory(prev, expandedId, targetId));
      if (category !== "favorites" || !favoriteSet.has(targetId)) {
        // Temporarily show "all" without overwriting persisted lastTab.
        setCategory("all");
      }
      setQuery("");
      setExpandedId(targetId);
      scrollToSkillCard(targetId);
    },
    [expandedId, category, favoriteSet, scrollToSkillCard],
  );

  const handleGoBack = useCallback(() => {
    hasUserNavigatedRef.current = true;
    const { target, rest } = popNavigationHistory(navHistory);
    setNavHistory(rest);
    if (target) {
      if (category !== "favorites" || !favoriteSet.has(target)) {
        setCategory("all");
      }
      setQuery("");
      setExpandedId(target);
      scrollToSkillCard(target);
    }
  }, [navHistory, category, favoriteSet, scrollToSkillCard]);

  const installedCount = installedSet
    ? SKILL_GUIDE_ENTRIES.filter((entry) => installedSet.has(entry.id)).length
    : null;
  const missingCount =
    installedCount !== null ? SKILL_GUIDE_ENTRIES.length - installedCount : 0;

  const lastBackId = navHistory[navHistory.length - 1] ?? null;

  const setCardRef = useCallback(
    (id: string) => (node: HTMLDivElement | null) => {
      if (node) {
        cardRefs.current.set(id, node);
      } else {
        cardRefs.current.delete(id);
      }
    },
    [],
  );

  const renderStatusPill = () => {
    if (checking && !status) {
      return (
        <Pill variant="outline" size="sm">
          校验中…
        </Pill>
      );
    }
    if (installedCount !== null) {
      return missingCount > 0 ? (
        <Badge variant="destructive">
          已装 {installedCount}/{SKILL_GUIDE_ENTRIES.length}
        </Badge>
      ) : (
        <Pill variant="secondary" size="sm">
          已装 {installedCount}/{SKILL_GUIDE_ENTRIES.length}
        </Pill>
      );
    }
    if (checkFailed || status?.status === "unavailable" || status?.status === "not-found") {
      return (
        <Pill variant="outline" size="sm">
          内置说明
        </Pill>
      );
    }
    return null;
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
        {/* Pinned Header */}
        <div className="shrink-0 space-y-2 border-b border-border px-4 pb-2.5 pt-2.5">
          <div
            className={cn(
              "flex min-h-7 items-center justify-between gap-2",
              !compact && "pr-7",
            )}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Icon
                name={POTETO_GUIDE_ICON_NAME}
                aria-hidden="true"
                className="size-4 shrink-0 text-foreground"
              />
              <h2
                className={cn(
                  "truncate font-semibold tracking-tight text-foreground",
                  COARSE_POINTER_TEXT_BASE_CLASS,
                )}
              >
                Poteto 速查
              </h2>
              {renderStatusPill()}
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={checking}
                  aria-label="重新校验本机安装状态"
                  className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                  onClick={() => void refreshStatus()}
                >
                  <Icon
                    name="RotateCcw"
                    aria-hidden="true"
                    className={checking ? "animate-spin" : undefined}
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">重新校验本机安装状态</TooltipContent>
            </Tooltip>
          </div>

          <div className="relative">
            <Icon
              name="Search"
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜 Skill、场景或 Playbook…"
              aria-label="搜索 Poteto 速查内容"
              className="pl-8 pr-8"
            />
            {query ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="清空搜索"
                onClick={() => setQuery("")}
                className="absolute right-1 top-1/2 h-7 w-7 -translate-y-1/2 rounded-md p-0 text-muted-foreground hover:text-foreground"
              >
                <Icon name="X" aria-hidden="true" className="size-3.5" />
              </Button>
            ) : null}
          </div>

          <div
            className="flex flex-wrap items-center gap-1"
            role="tablist"
            aria-label="按目的筛选"
            data-vaul-no-drag=""
          >
            <Button
              type="button"
              size="sm"
              variant={category === "favorites" ? "secondary" : "ghost"}
              aria-pressed={category === "favorites"}
              onClick={() => selectTab("favorites")}
              className="shrink-0 gap-1"
            >
              <StarGlyph
                filled={prefs.favorites.length > 0 || category === "favorites"}
                className="size-3.5"
              />
              <span>
                收藏{prefs.favorites.length > 0 ? ` ${prefs.favorites.length}` : ""}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={category === "all" ? "secondary" : "ghost"}
              aria-pressed={category === "all"}
              onClick={() => selectTab("all")}
              className="shrink-0"
            >
              全部
            </Button>
            {GUIDE_CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <Button
                  key={cat.id}
                  type="button"
                  size="sm"
                  variant={active ? "secondary" : "ghost"}
                  aria-pressed={active}
                  onClick={() => selectTab(cat.id)}
                  className="shrink-0"
                >
                  {cat.shortLabel}
                </Button>
              );
            })}
          </div>

          {lastBackId ? (
            <div className="flex items-center pt-0.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleGoBack}
              >
                <Icon name="ChevronLeft" aria-hidden="true" className="size-3.5" />
                返回 /{lastBackId}
              </Button>
            </div>
          ) : null}
        </div>

        {/* Scrollable Content */}
        <div
          ref={scrollerRef}
          className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
          data-vaul-no-drag=""
        >
          {status?.status === "ok" && status.pstackModelsState === "not-found" ? (
            <div className="mb-3 flex items-start gap-1.5 rounded-md border border-border bg-secondary/35 px-2.5 py-1.5 text-xs leading-4 text-muted-foreground">
              <Icon
                name="Info"
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>
                未在 AGENTS.md 检测到 pstack-models（可能写在插件指令里，或尚未运行 /setup-pstack）。
              </span>
            </div>
          ) : null}

          {status?.note ? (
            <div className="mb-3 flex items-start gap-1.5 rounded-md border border-border bg-secondary/35 px-2.5 py-1.5 text-xs leading-4 text-muted-foreground">
              <Icon
                name="AlertTriangle"
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>{status.note}</span>
            </div>
          ) : null}

          {checkFailed ? (
            <div className="mb-3 flex items-start gap-1.5 rounded-md border border-border bg-secondary/35 px-2.5 py-1.5 text-xs leading-4 text-muted-foreground">
              <Icon
                name="AlertTriangle"
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0"
              />
              <span>运行态校验失败，已展示内置中文说明。</span>
            </div>
          ) : null}
          {filtered.skills.length === 0 &&
          filtered.playbooks.length === 0 &&
          filtered.principles.length === 0 ? (
            category === "favorites" && !hasQuery ? (
              <EmptyStatePanel className="space-y-3 py-8">
                <div className="flex justify-center text-muted-foreground">
                  <StarGlyph className="size-6" />
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  还没有收藏 Skill。点任意卡片右上角的星号，把常用的加到这里，下次打开一眼就能看到。
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => selectTab("all")}
                >
                  去「全部」挑选
                </Button>
              </EmptyStatePanel>
            ) : (
              <EmptyStatePanel className="space-y-3 py-8">
                <EmptyState
                  icon="Search"
                  message={
                    category === "favorites"
                      ? `收藏里没有找到和“${query.trim()}”相关的 Skill。`
                      : `没有找到和“${query.trim()}”相关的 Skill、Playbook 或 Principle。`
                  }
                  className="justify-center"
                />
                <div className="flex flex-wrap justify-center gap-2">
                  {category === "favorites" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => selectTab("all")}
                    >
                      在「全部」中搜索
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setQuery("");
                      selectTab("all");
                    }}
                  >
                    清空筛选
                  </Button>
                </div>
              </EmptyStatePanel>
            )
          ) : (
            <div className="space-y-5">
              {category === "favorites" ? (
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-foreground">
                      已收藏的常用 Skill
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      {filtered.skills.length} 个
                    </span>
                  </div>
                  <div className="space-y-2">
                    {filtered.skills.map((entry) => {
                      const isOpen =
                        autoExpandAllMatches || expandedId === entry.id;
                      const installed = installedSet
                        ? installedSet.has(entry.id)
                        : null;
                      return (
                        <SkillCard
                          key={entry.id}
                          entry={entry}
                          open={isOpen}
                          onOpenChange={(next) => {
                            setExpandedId(next ? entry.id : null);
                          }}
                          installed={installed}
                          favorite={favoriteSet.has(entry.id)}
                          onToggleFavorite={handleToggleFavorite}
                          hasComposer={hasComposer}
                          onJumpToSkill={handleJumpToSkill}
                          onInsertText={onInsertText}
                          cardRef={setCardRef(entry.id)}
                        />
                      );
                    })}
                  </div>
                </section>
              ) : (
                GUIDE_CATEGORIES.map((cat) => {
                  const items = groupedSkills.get(cat.id);
                  if (!items || items.length === 0) return null;
                  return (
                    <section key={cat.id} className="space-y-2">
                      <div className="space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-foreground">
                            {cat.label}
                          </h3>
                          <span className="text-xs text-muted-foreground">
                            {items.length} 个
                          </span>
                        </div>
                        <p className="text-xs leading-4 text-muted-foreground">
                          {cat.description}
                        </p>
                      </div>
                      <div className="space-y-2">
                        {items.map((entry) => {
                          const isOpen =
                            autoExpandAllMatches || expandedId === entry.id;
                          const installed = installedSet
                            ? installedSet.has(entry.id)
                            : null;
                          return (
                            <SkillCard
                              key={entry.id}
                              entry={entry}
                              open={isOpen}
                              onOpenChange={(next) => {
                                setExpandedId(next ? entry.id : null);
                              }}
                              installed={installed}
                              favorite={favoriteSet.has(entry.id)}
                              onToggleFavorite={handleToggleFavorite}
                              hasComposer={hasComposer}
                              onJumpToSkill={handleJumpToSkill}
                              onInsertText={onInsertText}
                              cardRef={setCardRef(entry.id)}
                            />
                          );
                        })}
                      </div>
                    </section>
                  );
                })
              )}

              {filtered.playbooks.length > 0 ? (
                <>
                  <Separator />
                  <AppendixCollapsible
                    title="内置 Playbook"
                    subtitle="没有斜杠命令，在 /poteto-mode 下用自然语言触发"
                    count={filtered.playbooks.length}
                    open={isPlaybooksExpanded}
                    onOpenChange={setPlaybooksOpen}
                  >
                    <div className="space-y-2">
                      {filtered.playbooks.map((item) => (
                        <PlaybookRow
                          key={item.id}
                          item={item}
                          installed={
                            installedPlaybookSet
                              ? installedPlaybookSet.has(item.id)
                              : null
                          }
                          hasComposer={hasComposer}
                          onInsertText={onInsertText}
                        />
                      ))}
                    </div>
                  </AppendixCollapsible>
                </>
              ) : null}

              {filtered.principles.length > 0 ? (
                <>
                  <Separator />
                  <AppendixCollapsible
                    title="Principle 原则"
                    subtitle="通常由 poteto-mode 引用，也可输入 /principle-* 单独加载"
                    count={filtered.principles.length}
                    open={isPrinciplesExpanded}
                    onOpenChange={setPrinciplesOpen}
                  >
                    <div className="space-y-2">
                      {filtered.principles.map((item) => (
                        <PrincipleRow
                          key={item.id}
                          item={item}
                          installed={
                            installedPrincipleSet
                              ? installedPrincipleSet.has(item.id)
                              : null
                          }
                          hasComposer={hasComposer}
                          onInsertText={onInsertText}
                        />
                      ))}
                    </div>
                  </AppendixCollapsible>
                </>
              ) : null}

              {status && status.extraPstackSkills.length > 0 ? (
                <>
                  <Separator />
                  <AppendixCollapsible
                    title="本机额外发现的 pstack Skill"
                    subtitle="未在当前中文卡片中收录，以下读取自 SKILL.md 简介"
                    count={status.extraPstackSkills.length}
                    open={extrasOpen}
                    onOpenChange={setExtrasOpen}
                  >
                    <div className="space-y-2">
                      {status.extraPstackSkills.map((skill) => (
                        <Card
                          key={skill.id}
                          className="space-y-1 border-border bg-card p-3 shadow-none"
                        >
                          <div className="font-mono text-xs font-semibold text-foreground">
                            /{skill.id}
                          </div>
                          <p className="text-xs leading-5 text-muted-foreground">
                            {skill.description || "暂无 description"}
                          </p>
                        </Card>
                      ))}
                    </div>
                  </AppendixCollapsible>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}

function AppendixCollapsible({
  title,
  subtitle,
  count,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  subtitle: string;
  count: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="space-y-2">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-left hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          aria-expanded={open}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-foreground">
                {title}
              </span>
              <Pill variant="secondary" size="sm">
                {count}
              </Pill>
            </div>
            <p className="text-xs leading-4 text-muted-foreground">{subtitle}</p>
          </div>
          <Icon
            name="ChevronDown"
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-180",
            )}
          />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

function PlaybookRow({
  item,
  installed,
  hasComposer,
  onInsertText,
}: {
  item: PlaybookGuideEntry;
  installed: boolean | null;
  hasComposer: boolean;
  onInsertText: GuideBodyProps["onInsertText"];
}) {
  return (
    <Card className="space-y-1.5 border-border bg-card p-3 shadow-none">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "font-medium text-foreground",
                COARSE_POINTER_TEXT_SM_CLASS,
              )}
            >
              {item.title}
            </span>
            {installed === false ? (
              <Badge variant="destructive">未安装</Badge>
            ) : null}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {item.summary}
          </p>
          {item.note ? (
            <p className="text-xs leading-4 text-muted-foreground/80">
              注意：{item.note}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => {
            void onInsertText(item.triggerPhrase, {
              closeAfter: true,
              label: item.title,
            });
          }}
        >
          <Icon
            name={hasComposer ? "Plus" : "Copy"}
            aria-hidden="true"
            className="size-3.5"
          />
          {hasComposer ? "插入" : "复制"}
        </Button>
      </div>
      <div className="rounded bg-secondary/40 px-2 py-1 font-mono text-xs text-muted-foreground break-words">
        {item.triggerPhrase}
      </div>
    </Card>
  );
}

function PrincipleRow({
  item,
  installed,
  hasComposer,
  onInsertText,
}: {
  item: PrincipleGuideEntry;
  installed: boolean | null;
  hasComposer: boolean;
  onInsertText: GuideBodyProps["onInsertText"];
}) {
  return (
    <Card className="space-y-1.5 border-border bg-card p-3 shadow-none">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                "font-medium text-foreground",
                COARSE_POINTER_TEXT_SM_CLASS,
              )}
            >
              {item.title}
            </span>
            {installed === false ? (
              <Badge variant="destructive">未安装</Badge>
            ) : null}
          </div>
          <div className="truncate font-mono text-xs text-muted-foreground">
            /{item.id}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="shrink-0"
          onClick={() => {
            void onInsertText(`/${item.id} `, {
              closeAfter: true,
              label: `/${item.id}`,
              skillId: item.id,
            });
          }}
        >
          <Icon
            name={hasComposer ? "Plus" : "Copy"}
            aria-hidden="true"
            className="size-3.5"
          />
          {hasComposer ? "插入" : "复制"}
        </Button>
      </div>
      <p className="text-xs leading-5 text-foreground">{item.summary}</p>
      <p className="text-xs leading-4 text-muted-foreground">
        时机：{item.whenToUse}
      </p>
    </Card>
  );
}
