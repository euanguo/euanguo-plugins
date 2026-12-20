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
import {
  buildPackMention, buildPhaseMention, buildPlaybookMention,
  filterAndGroupComposerItems, type ComposerFilterKind, type ComposerPickerItem,
  type WorkflowMentionPart,
} from "../../hooks/composer-picker-logic.ts";
import { PHASE_KIND_LABELS } from "../../hooks/cockpit-logic.ts";
import {
  useWorkflowActions, useWorkflowPlaybooks, useWorkflowSkillPacks,
  type PlaybookDetailView, type SkillPackDetailView,
} from "../../hooks/use-workflow-data.ts";
import { TIER_SCOPE_LABELS } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON } from "../ui/workflow-glyphs.tsx";

/** Cascading `@` popup: click row to insert directly, click trailing count button to inspect/pick steps. */

const FILTERS: readonly { id: ComposerFilterKind; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "playbook", label: "路由工作流" },
  { id: "pack", label: "单节点包" },
];

export function WorkflowComposerPopup() {
  const composer = useComposer();
  const bbContext = useBbContext();
  const isCompact = useIsCompactViewport();
  const isCoarse = usePointerCoarse();
  const location = useMemo(
    () => (bbContext.projectId ? { projectKey: bbContext.projectId } : undefined),
    [bbContext.projectId],
  );
  const playbooksQuery = useWorkflowPlaybooks(location);
  const packsQuery = useWorkflowSkillPacks(location);
  const actions = useWorkflowActions();
  const readRef = useRef(actions.read);
  readRef.current = actions.read;

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ComposerFilterKind>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [playbookCache, setPlaybookCache] = useState<Readonly<Record<string, PlaybookDetailView>>>({});
  const [packCache, setPackCache] = useState<Readonly<Record<string, SkillPackDetailView>>>({});
  const playbookCacheRef = useRef(playbookCache);
  playbookCacheRef.current = playbookCache;
  const packCacheRef = useRef(packCache);
  packCacheRef.current = packCache;
  const searchRef = useRef<HTMLInputElement | null>(null);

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
    () => filterAndGroupComposerItems(playbooksQuery.data?.playbooks ?? [], packsQuery.data?.packs ?? [], query, filter),
    [playbooksQuery.data?.playbooks, packsQuery.data?.packs, query, filter],
  );

  const selectedItem: ComposerPickerItem | null = useMemo(() => {
    const all = groups.flatMap((g) => g.items);
    return (selectedKey ? all.find((entry) => entry.key === selectedKey) : undefined) ?? all[0] ?? null;
  }, [groups, selectedKey]);

  const loadDetail = useCallback(async (entry: ComposerPickerItem) => {
    setDetailError(null);
    const cache = entry.kind === "playbook" ? playbookCacheRef.current : packCacheRef.current;
    if (cache[entry.key]) return;
    setLoadingKey(entry.key);
    const params = {
      id: entry.item.id,
      scope: entry.item.scope,
      ...(location?.projectKey ? { projectKey: location.projectKey } : {}),
    };
    if (entry.kind === "playbook") {
      const res = await readRef.current("playbook.get", params);
      setLoadingKey((cur) => (cur === entry.key ? null : cur));
      if (res?.playbook) setPlaybookCache((prev) => ({ ...prev, [entry.key]: res.playbook }));
      else setDetailError("无法读取 Playbook 详情。");
      return;
    }
    const res = await readRef.current("skill_pack.get", params);
    setLoadingKey((cur) => (cur === entry.key ? null : cur));
    if (res?.pack) setPackCache((prev) => ({ ...prev, [entry.key]: res.pack }));
    else setDetailError("无法读取技能包详情。");
  }, [location?.projectKey]);

  useEffect(() => {
    if (selectedItem) void loadDetail(selectedItem);
  }, [selectedItem, loadDetail]);

  const insertAndClose = (mention: WorkflowMentionPart) => {
    composer.insert([mention, " "]);
    composer.experimental_closePopup();
  };

  const insertEntry = (entry: ComposerPickerItem) => {
    insertAndClose(
      entry.kind === "playbook"
        ? buildPlaybookMention(entry.item, bbContext.projectId)
        : buildPackMention(entry.item, bbContext.projectId),
    );
  };

  const openDetail = (entry: ComposerPickerItem) => {
    setSelectedKey(entry.key);
    if (isCompact) setMobileDetail(true);
  };

  const activePlaybook = selectedItem?.kind === "playbook" ? playbookCache[selectedItem.key] ?? null : null;
  const activePack = selectedItem?.kind === "pack" ? packCache[selectedItem.key] ?? null : null;
  const loading = playbooksQuery.loading || packsQuery.loading;
  const listError = playbooksQuery.error ?? packsQuery.error;
  const showDetailOnly = isCompact && mobileDetail;
  const showList = !showDetailOnly;
  const showDetail = !isCompact || mobileDetail;

  return (
    <div className="wh-root flex max-h-[min(62dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-4rem))] w-full min-w-0 flex-col bg-background text-foreground md:max-h-[28rem]">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {showDetailOnly ? (
            <Button type="button" size="sm" variant="ghost" className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} shrink-0 gap-1 px-2`} onClick={() => setMobileDetail(false)}>
              <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden="true" />
              <span>列表</span>
            </Button>
          ) : (
            <Icon name={WORKFLOW_MARK_ICON} className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <span className="truncate text-xs font-semibold text-foreground">插入路由工作流 / 单节点包</span>
        </div>
        <Button type="button" size="sm" variant="ghost" className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} shrink-0 px-2`} onClick={() => composer.experimental_closePopup()}>
          关闭
        </Button>
      </div>

      {!showDetailOnly ? (
        <div className="flex shrink-0 flex-col gap-1.5 px-3 pb-2">
          <Input
            ref={searchRef}
            value={query}
            aria-label="搜索工作流或技能包"
            placeholder="搜索名称、ID、阶段或技能…"
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            {FILTERS.map((entry) => (
              <Button key={entry.id} type="button" size="sm"
                className={COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS}
                variant={filter === entry.id ? "secondary" : "ghost"}
                onClick={() => setFilter(entry.id)}>
                {entry.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <Separator className="shrink-0" />

      <div className={`grid min-h-0 flex-1 overflow-hidden ${isCompact ? "grid-cols-1" : "grid-cols-1 sm:grid-cols-[minmax(0,18.5rem)_minmax(0,1fr)]"}`}>
        {showList ? (
          <div className={`relative flex min-h-0 min-w-0 flex-col ${isCompact ? "" : "border-r border-border"}`}>
            <div className="wh-scroll min-h-0 min-w-0 flex-1 overflow-y-auto p-2 pb-4">
              {loading ? (
                <EmptyState message="正在加载工作流与技能包…" className="p-2" />
              ) : listError ? (
                <EmptyState message={listError} className="p-2" />
              ) : groups.length === 0 ? (
                <EmptyState message="没有匹配的路由工作流或单节点包。" className="p-2" />
              ) : (
                <div className="space-y-2.5">
                  {groups.map((group) => (
                    <div key={group.tier} className="space-y-1">
                      <p className="px-2 text-[11px] font-medium text-muted-foreground">{group.label}</p>
                      {group.items.map((entry) => {
                        const isSelected = selectedItem?.key === entry.key;
                        const scopeMeta = TIER_SCOPE_LABELS[entry.item.scope];
                        const countText = entry.kind === "playbook" ? `${entry.item.phaseCount} 步` : `${entry.item.skills.length} 技能`;
                        return (
                          <div
                            key={entry.key}
                            className={`flex min-w-0 items-center rounded-md transition-colors ${isSelected && !isCompact ? "bg-secondary/80" : "hover:bg-state-hover/60"}`}
                            onMouseEnter={() => { if (!isCompact) setSelectedKey(entry.key); }}
                          >
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} min-w-0 flex-1 justify-start gap-2 rounded-md px-2 text-left hover:bg-transparent`}
                              onFocus={() => { if (!isCompact) setSelectedKey(entry.key); }}
                              onClick={() => insertEntry(entry)}
                            >
                              <Icon name={entry.kind === "playbook" ? WORKFLOW_MARK_ICON : WORKFLOW_NODE_ICON} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              <span className="min-w-0 flex-1 truncate">{entry.item.title}</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className={`${COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS} inline-flex min-w-[4.5rem] shrink-0 items-center justify-end gap-0.5 rounded-md px-2 text-[11px] font-normal text-muted-foreground hover:bg-foreground/5 hover:text-foreground`}
                              aria-label={`${entry.kind === "playbook" ? "查看阶段" : "预览详情"}：${entry.item.title}（${scopeMeta.label}）`}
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
          <div className="wh-scroll min-h-0 min-w-0 overflow-y-auto p-3">
            {selectedItem === null ? (
              <EmptyState message="选择左侧条目查看详情。" />
            ) : loadingKey === selectedItem.key ? (
              <EmptyState message="正在读取详情…" />
            ) : detailError && !activePlaybook && !activePack ? (
              <EmptyState message={detailError} />
            ) : selectedItem.kind === "playbook" && activePlaybook ? (
              <div className="min-w-0 space-y-2.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="min-w-0 truncate text-sm font-semibold text-foreground">{activePlaybook.title}</span>
                    <Badge variant={TIER_SCOPE_LABELS[activePlaybook.scope].variant}>{TIER_SCOPE_LABELS[activePlaybook.scope].label}</Badge>
                  </div>
                  {activePlaybook.description ? <p className="text-xs leading-relaxed text-muted-foreground">{activePlaybook.description}</p> : null}
                  <p className="rounded-md bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">{activePlaybook.spec.routingRules}</p>
                </div>
                <Button type="button" size="sm" className="w-full" onClick={() => insertAndClose(buildPlaybookMention(activePlaybook, bbContext.projectId))}>
                  插入整套路由
                </Button>
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-muted-foreground">阶段（{activePlaybook.spec.phases.length}）</p>
                  {activePlaybook.spec.phases.map((phase) => (
                    <div key={phase.id} className="min-w-0 space-y-1.5 rounded-md border border-border p-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        <span className="min-w-0 truncate text-xs font-medium text-foreground">{phase.title}</span>
                        <Pill variant="outline" size="sm">{PHASE_KIND_LABELS[phase.kind]}</Pill>
                        {phase.optional ? <Pill variant="secondary" size="sm">可选</Pill> : null}
                        {phase.skillPackId ? <Pill variant="outline" size="sm">{phase.skillPackId}</Pill> : null}
                        {phase.requireGateTier ? <Pill variant="outline" size="sm">门禁:{phase.requireGateTier}</Pill> : null}
                        {phase.reviewPreset ? <Pill variant="outline" size="sm">盲审 {phase.reviewPreset.seats.length} 席</Pill> : null}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <Button type="button" size="sm" variant="outline" onClick={() => insertAndClose(buildPhaseMention(activePlaybook, phase, "single", bbContext.projectId))}>
                          只跑这一步
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => insertAndClose(buildPhaseMention(activePlaybook, phase, "resume", bbContext.projectId))}>
                          从此步接续
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : selectedItem.kind === "pack" && activePack ? (
              <div className="min-w-0 space-y-2.5">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span className="min-w-0 truncate text-sm font-semibold text-foreground">{activePack.title}</span>
                  <Badge variant={TIER_SCOPE_LABELS[activePack.scope].variant}>{TIER_SCOPE_LABELS[activePack.scope].label}</Badge>
                </div>
                {activePack.description ? <p className="text-xs leading-relaxed text-muted-foreground">{activePack.description}</p> : null}
                <div className="flex min-w-0 flex-wrap gap-1">
                  <Pill variant="outline" size="sm">Profile: {activePack.profile}</Pill>
                  <Pill variant="outline" size="sm">{activePack.workspaceMode}</Pill>
                </div>
                <div className="flex min-w-0 flex-wrap gap-1">
                  {activePack.skills.length === 0 ? (
                    <span className="text-[11px] text-muted-foreground">未挂载额外原子技能。</span>
                  ) : activePack.skills.map((skill) => <Pill key={skill} variant="secondary" size="sm">{skill}</Pill>)}
                </div>
                <pre className="wh-scroll max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {activePack.spec.instructions}
                </pre>
                <Button type="button" size="sm" className="w-full" onClick={() => insertAndClose(buildPackMention(activePack, bbContext.projectId))}>
                  插入技能包
                </Button>
              </div>
            ) : (
              <EmptyState message="正在准备详情…" />
            )}
          </div>
        ) : null}
      </div>

      <Separator className="shrink-0" />
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
        <span className="min-w-0 truncate">点击条目直接插入；点右侧可预览或按单步 / 接续插入。</span>
        {!isCompact && !isCoarse ? <span className="shrink-0 font-mono opacity-80">⌘⇧W</span> : null}
      </div>
    </div>
  );
}
