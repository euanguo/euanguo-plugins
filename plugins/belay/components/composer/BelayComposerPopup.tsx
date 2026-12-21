import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { EmptyState } from "@bb-ui/empty-state";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { OverflowFade } from "@bb-ui/overflow-fade";
import { Pill } from "@bb-ui/pill";
import { Separator } from "@bb-ui/separator";
import { useBbContext, useComposer } from "@get-bb/plugin-sdk/app";
import type { SkillAuditFinding } from "../../belay-core/domain/index.ts";
import {
  buildRecipeMention,
  buildSkillMention,
  filterAndGroupComposerItems,
  skillPickerKey,
  type BelayMentionPart,
  type ComposerFilterKind,
  type ComposerPickerItem,
} from "../../hooks/composer-picker-logic.ts";
import { SKILL_SOURCE_LABELS, countSkillFindings, type ListedSkillSummary } from "../../hooks/catalog-logic.ts";
import { evaluateRecipeReadiness } from "../../hooks/recipe-readiness.ts";
import {
  useBelayActions,
  useBelayCatalog,
  useBelayRecipes,
  useBelaySkills,
} from "../../hooks/use-belay-data.ts";
import { projectById } from "../ui/catalog-pickers.tsx";
import { BELAY_MARK_ICON, BELAY_NODE_ICON } from "../ui/belay-glyphs.tsx";
import { RecipeDetailPanel } from "./RecipeDetailPanel.tsx";

/** Cascading `@belay` popup: click row to insert directly, click trailing count to preview steps / audit findings. */

const FILTERS: readonly { readonly id: ComposerFilterKind; readonly label: string }[] = [
  { id: "all", label: "全部" },
  { id: "recipe", label: "校验配方" },
  { id: "skill", label: "原子技能" },
];

export function BelayComposerPopup() {
  const composer = useComposer();
  const bbContext = useBbContext();
  const isCompact = useIsCompactViewport();
  const isCoarse = usePointerCoarse();

  const catalog = useBelayCatalog({
    ...(bbContext.projectId ? { projectId: bbContext.projectId } : {}),
    ...(bbContext.threadId ? { threadId: bbContext.threadId } : {}),
    sections: ["projects"],
  });
  const project = projectById(catalog.data?.projects ?? [], bbContext.projectId);
  const activeEnvId = catalog.data?.activeEnvironmentId ?? null;
  const environment =
    (activeEnvId ? project?.environments.find((e) => e.id === activeEnvId) : undefined) ??
    project?.environments[0] ??
    null;
  const repoPath = environment?.path ?? project?.defaultPath ?? null;
  const hostId = environment?.hostId ?? project?.defaultHostId ?? null;

  const recipesQuery = useBelayRecipes();
  const skillsQuery = useBelaySkills(
    { repoPath, hostId, includeGlobal: true },
    { enabled: Boolean(repoPath) },
  );
  const actions = useBelayActions();
  const readRef = useRef(actions.read);
  readRef.current = actions.read;

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ComposerFilterKind>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditCache, setAuditCache] = useState<Readonly<Record<string, readonly SkillAuditFinding[]>>>({});
  const auditCacheRef = useRef(auditCache);
  auditCacheRef.current = auditCache;
  const inFlightAuditRef = useRef<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement | null>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const auditCacheKey = useCallback(
    (entryKey: string) => `${repoPath ?? ""}::${hostId ?? ""}::${entryKey}`,
    [repoPath, hostId],
  );

  useEffect(() => () => {
    if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
      searchRef.current?.focus();
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, []);

  useEffect(() => {
    if (!isCompact && mobileDetail) setMobileDetail(false);
  }, [isCompact, mobileDetail]);

  const groups = useMemo(
    () =>
      filterAndGroupComposerItems(
        recipesQuery.data?.recipes ?? [],
        skillsQuery.data?.skills ?? [],
        query,
        filter,
      ),
    [recipesQuery.data?.recipes, skillsQuery.data?.skills, query, filter],
  );

  const skills = useMemo(() => skillsQuery.data?.skills ?? [], [skillsQuery.data?.skills]);
  const auditBySkillDir = useMemo(() => {
    const out: Record<string, readonly SkillAuditFinding[]> = {};
    for (const skill of skills) {
      const cached = auditCache[auditCacheKey(skillPickerKey(skill))];
      if (cached !== undefined) out[skill.rootDir] = cached;
    }
    return out;
  }, [skills, auditCache, auditCacheKey]);

  const selectedItem: ComposerPickerItem | null = useMemo(() => {
    const all = groups.flatMap((g) => g.items);
    return (selectedKey ? all.find((entry) => entry.key === selectedKey) : undefined) ?? all[0] ?? null;
  }, [groups, selectedKey]);

  const selectedRecipe = selectedItem?.kind === "recipe" ? selectedItem.item : null;
  const selectedReadiness = useMemo(
    () =>
      selectedRecipe === null
        ? null
        : evaluateRecipeReadiness({ recipe: selectedRecipe, skills, auditBySkillDir }),
    [selectedRecipe, skills, auditBySkillDir],
  );

  const loadSkillAuditForSkill = useCallback(
    async (skill: ListedSkillSummary) => {
      if (!repoPath) return;
      const cacheKey = auditCacheKey(skillPickerKey(skill));
      if (auditCacheRef.current[cacheKey] !== undefined || inFlightAuditRef.current.has(cacheKey)) {
        return;
      }
      inFlightAuditRef.current.add(cacheKey);
      setAuditError(null);
      setLoadingKey(cacheKey);
      try {
        const res = await readRef.current("skills.audit", {
          repoPath,
          dirPath: skill.rootDir,
          ...(hostId ? { hostId } : {}),
        });
        if (res?.findings) {
          setAuditCache((prev) => ({ ...prev, [cacheKey]: res.findings }));
        } else {
          setAuditError("无法读取技能安全审计结果。");
        }
      } finally {
        inFlightAuditRef.current.delete(cacheKey);
        setLoadingKey((cur) => (cur === cacheKey ? null : cur));
      }
    },
    [repoPath, hostId, auditCacheKey],
  );

  useEffect(() => {
    if (!selectedRecipe?.requiredSkills) return;
    for (const name of selectedRecipe.requiredSkills) {
      const skill = skills.find((entry) => entry.name === name);
      if (skill) void loadSkillAuditForSkill(skill);
    }
  }, [selectedRecipe, skills, loadSkillAuditForSkill]);

  const loadSkillAudit = (entry: Extract<ComposerPickerItem, { readonly kind: "skill" }>) => {
    void loadSkillAuditForSkill(entry.item);
  };

  const scheduleHoverSelect = (entry: ComposerPickerItem) => {
    if (isCompact) return;
    if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setSelectedKey(entry.key);
      if (entry.kind === "skill") void loadSkillAudit(entry);
    }, 200);
  };

  const cancelHoverSelect = () => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const insertAndClose = (mention: BelayMentionPart) => {
    composer.insert([mention, " "]);
    composer.experimental_closePopup();
  };

  const insertEntry = (entry: ComposerPickerItem) => {
    insertAndClose(
      entry.kind === "recipe"
        ? buildRecipeMention(entry.item)
        : buildSkillMention(entry.item, bbContext.projectId),
    );
  };

  const openDetail = (entry: ComposerPickerItem) => {
    cancelHoverSelect();
    setSelectedKey(entry.key);
    if (entry.kind === "skill") void loadSkillAudit(entry);
    if (isCompact) setMobileDetail(true);
  };

  const activeCacheKey = selectedItem?.kind === "skill" ? auditCacheKey(selectedItem.key) : null;
  const activeAudit = activeCacheKey ? auditCache[activeCacheKey] ?? null : null;
  const activeAuditCounts = activeAudit ? countSkillFindings(activeAudit) : null;
  const loading = recipesQuery.loading || (Boolean(repoPath) && skillsQuery.loading);
  const listError = recipesQuery.error ?? skillsQuery.error;
  const showDetailOnly = isCompact && mobileDetail;
  const showList = !showDetailOnly;
  const showDetail = !isCompact || mobileDetail;

  return (
    <div className="belay-root flex max-h-[min(62dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-4rem))] w-full min-w-0 flex-col bg-background text-foreground md:max-h-[28rem]">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {showDetailOnly ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} shrink-0 gap-1 px-2`}
              onClick={() => setMobileDetail(false)}
            >
              <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden="true" />
              <span>列表</span>
            </Button>
          ) : (
            <Icon name={BELAY_MARK_ICON} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="truncate text-xs font-semibold text-foreground">插入校验配方 / 原子技能</span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} shrink-0 px-2`}
          onClick={() => composer.experimental_closePopup()}
        >
          关闭
        </Button>
      </div>

      {!showDetailOnly ? (
        <div className="flex shrink-0 flex-col gap-1.5 px-3 pb-2">
          <Input
            ref={searchRef}
            value={query}
            aria-label="搜索校验配方或原子技能"
            placeholder="搜索名称、ID、步骤或描述…"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {FILTERS.map((entry) => (
              <Button
                key={entry.id}
                type="button"
                size="sm"
                className={COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS}
                variant={filter === entry.id ? "secondary" : "ghost"}
                onClick={() => setFilter(entry.id)}
              >
                {entry.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <Separator className="shrink-0" />

      <div
        className={`grid min-h-0 flex-1 overflow-hidden ${
          isCompact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-[minmax(0,18.5rem)_minmax(0,1fr)]"
        }`}
      >
        {showList ? (
          <div className={`relative flex min-h-0 min-w-0 flex-col ${isCompact ? "" : "border-r border-border"}`}>
            <div className="belay-scroll min-h-0 min-w-0 flex-1 overflow-y-auto p-2 pb-4">
              {loading ? (
                <EmptyState message="正在加载校验配方与技能…" className="p-2" />
              ) : listError ? (
                <EmptyState message={listError} className="p-2" />
              ) : groups.length === 0 ? (
                <EmptyState message="没有匹配的校验配方或原子技能。" className="p-2" />
              ) : (
                <div className="space-y-2.5">
                  {groups.map((group) => (
                    <div key={group.tier} className="space-y-1">
                      <p className="px-2 text-[11px] font-medium text-muted-foreground">{group.label}</p>
                      {group.items.map((entry) => {
                        const isSelected = selectedItem?.key === entry.key;
                        const label = entry.kind === "recipe" ? entry.item.title : entry.item.name;
                        const entryReadiness =
                          entry.kind === "recipe"
                            ? evaluateRecipeReadiness({ recipe: entry.item, skills, auditBySkillDir })
                            : null;
                        const countText =
                          entry.kind === "recipe"
                            ? entryReadiness?.status === "blocked"
                              ? "依赖阻断"
                              : entryReadiness?.status === "checking"
                                ? "核验中"
                                : `${entry.item.steps.length} 步`
                            : SKILL_SOURCE_LABELS[entry.item.source].label;
                        return (
                          <div
                            key={entry.key}
                            className={`flex min-w-0 items-center rounded-md transition-colors ${
                              isSelected && !isCompact ? "bg-secondary/80" : "hover:bg-state-hover/60"
                            }`}
                          >
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} min-w-0 flex-1 justify-start gap-2 rounded-md px-2 text-left hover:bg-transparent`}
                              onMouseEnter={() => scheduleHoverSelect(entry)}
                              onMouseLeave={cancelHoverSelect}
                              onFocus={() => { if (!isCompact) setSelectedKey(entry.key); }}
                              onClick={() => {
                                if (
                                  entry.kind === "recipe" &&
                                  entryReadiness !== null &&
                                  entryReadiness.status !== "ready"
                                ) {
                                  openDetail(entry);
                                  return;
                                }
                                insertEntry(entry);
                              }}
                            >
                              <Icon
                                name={entry.kind === "recipe" ? BELAY_MARK_ICON : BELAY_NODE_ICON}
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1 truncate">{label}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex min-w-[4.5rem] shrink-0 items-center justify-end gap-0.5 rounded-md px-2 text-[11px] font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground`}
                              aria-label={`${entry.kind === "recipe" ? "查看步骤" : "预览体检"}：${label}`}
                              onMouseEnter={() => scheduleHoverSelect(entry)}
                              onMouseLeave={cancelHoverSelect}
                              onClick={() => openDetail(entry)}
                            >
                              <span className="leading-none tabular-nums">{countText}</span>
                              <Icon name="ChevronRight" className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <OverflowFade placement="below" inset size="sm" />
          </div>
        ) : null}

        {showDetail ? (
          <div className="belay-scroll min-h-0 min-w-0 overflow-y-auto p-3">
            {selectedItem === null ? (
              <EmptyState message="选择左侧条目查看详情。" />
            ) : selectedItem.kind === "recipe" && selectedReadiness !== null ? (
              <RecipeDetailPanel
                recipe={selectedItem.item}
                readiness={selectedReadiness}
                onInsert={() => insertAndClose(buildRecipeMention(selectedItem.item))}
              />
            ) : selectedItem.kind === "skill" ? (
              <div className="min-w-0 space-y-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="min-w-0 truncate text-sm font-semibold text-foreground">
                    {selectedItem.item.name}
                  </span>
                  <Badge variant={SKILL_SOURCE_LABELS[selectedItem.item.source].variant}>
                    {SKILL_SOURCE_LABELS[selectedItem.item.source].label}
                  </Badge>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {selectedItem.item.frontmatter.description}
                </p>
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-muted-foreground">安全审计预览</p>
                  {loadingKey !== null && loadingKey === activeCacheKey ? (
                    <EmptyState message="正在审计技能目录…" className="p-2" />
                  ) : auditError && !activeAudit ? (
                    <EmptyState message={auditError} className="p-2" />
                  ) : activeAudit && activeAuditCounts ? (
                    activeAuditCounts.total === 0 ? (
                      <Badge variant="secondary">未发现安全问题</Badge>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={activeAuditCounts.errors > 0 ? "destructive" : "secondary"}>
                            错误 {activeAuditCounts.errors}
                          </Badge>
                          <Badge variant={activeAuditCounts.warns > 0 ? "outline" : "secondary"}>
                            告警 {activeAuditCounts.warns}
                          </Badge>
                        </div>
                        {activeAudit.slice(0, 6).map((f) => (
                          <div key={`${f.ruleId}:${f.file}:${f.line ?? 0}:${f.evidence.slice(0, 48)}`} className="rounded-md border border-border bg-muted/40 p-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant={f.severity === "error" ? "destructive" : "outline"}>
                                {f.severity}
                              </Badge>
                              <Pill variant="outline" size="sm">{f.ruleId}</Pill>
                            </div>
                            <p className="mt-1 break-words text-foreground">{f.evidence}</p>
                          </div>
                        ))}
                      </div>
                    )
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  className="w-full"
                  onClick={() => insertAndClose(buildSkillMention(selectedItem.item, bbContext.projectId))}
                >
                  插入原子技能
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <Separator className="shrink-0" />
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate">点击条目直接插入；点右侧预览配方步骤或安全体检结果。</span>
        {!isCompact && !isCoarse ? <span className="shrink-0 font-mono opacity-80">⌘⇧B</span> : null}
      </div>
    </div>
  );
}
