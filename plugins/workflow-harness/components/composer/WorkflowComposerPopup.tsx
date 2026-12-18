import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { useComposer } from "@get-bb/plugin-sdk/app";
import {
  EXECUTION_LABELS, buildPickerRows, groupPickerRows, nodeInsertion, packInsertion,
  presetInsertion, runnableNodes, type MentionInsertion, type PickerFilter, type PickerRow,
} from "../../hooks/composer-picker-logic.ts";
import { defaultEnvironmentOf, environmentById, projectById } from "../../hooks/catalog-logic.ts";
import {
  useWorkflowCatalog, useWorkflowNodePack, useWorkflowNodePacks, useWorkflowPresets,
} from "../../hooks/use-workflow-data.ts";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON } from "../../lib/icon-names.ts";

/**
 * The composer's cascading picker: a two-column native popup.
 *
 * Left column: every single-node skill pack and every workflow preset, grouped
 * by tier. Right column: the focused item in detail, including the preset's
 * internal nodes so one step can be lifted without starting the workflow.
 * Choosing an item inserts one mention pill; nothing here starts a run.
 */

const FILTERS: readonly { readonly id: PickerFilter; readonly label: string }[] = [
  { id: "all", label: "全部" }, { id: "node", label: "单节点" }, { id: "preset", label: "工作流" },
];

/**
 * A borderless hover row, the way a command palette lists rows.
 *
 * A bordered card per row turned a 30-row list into a stack of boxes; the row is
 * now the hit target, the tone is the only state, and the focus ring comes from
 * the active tone instead of a card border.
 */
const isFinePointer = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;

function Row({ row, active, onFocus, onActivate }: {
  readonly row: PickerRow; readonly active: boolean;
  readonly onFocus: () => void; readonly onActivate: () => void;
}) {
  return (
    <div role="button" tabIndex={0} aria-pressed={active} onClick={onActivate} onFocus={onFocus}
      onMouseEnter={() => { if (isFinePointer()) onFocus(); }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault(); onActivate();
      }}
      className={`min-w-0 cursor-pointer rounded-md px-2 py-2 transition-colors sm:py-1.5 ${
        active ? "bg-muted text-foreground" : "hover:bg-muted/60"
      }`}>
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon name={row.kind === "node" ? WORKFLOW_NODE_ICON : WORKFLOW_MARK_ICON}
          className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-xs text-foreground">{row.title}</span>
        <span className="shrink-0 text-[11px] text-subtle-foreground">{row.meta}{row.kind === "preset" ? " ›" : ""}</span>
      </span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1 pl-5">
        <span className="shrink-0 text-[10px] text-subtle-foreground">{row.scopeLabel}</span>
        <span className="min-w-0 truncate font-mono text-[10px] text-subtle-foreground/70">{row.id}</span>
      </span>
      {row.description ? (
        <span className="mt-0.5 block truncate pl-5 text-[11px] text-muted-foreground">{row.description}</span>
      ) : null}
    </div>
  );
}

/** One focused item: the pack's own contract, or a preset's cascade. */
function Detail({ row, projectKey, repoPath, onInsert }: {
  readonly row: PickerRow;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly onInsert: (insertion: MentionInsertion) => void;
}) {
  const isNode = row.kind === "node";
  const detail = useWorkflowNodePack(isNode ? row.id : null, { projectKey, repoPath });
  const loaded = detail.data?.pack;
  const instructions = loaded === undefined
    ? null
    : loaded.node.kind === "agent" ? loaded.node.instructions : loaded.node.child.instructions;
  const runnable = runnableNodes(row);
  return (
    <div className="flex min-h-full min-w-0 flex-col gap-2">
      <div className="min-w-0 space-y-1">
        <p className="text-xs font-medium text-foreground">{row.title}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <Badge variant="outline">{row.scopeLabel}</Badge>
          <Badge variant="secondary">{isNode ? EXECUTION_LABELS[row.executionMode ?? "inline"] : row.meta}</Badge>
          {row.skills.slice(0, 4).map((skill) => (
            <Pill key={skill} variant="outline" size="sm">{skill}</Pill>
          ))}
        </div>
        {row.description ? (
          <p className="line-clamp-3 text-[11px] text-muted-foreground">{row.description}</p>
        ) : null}
        {instructions ? (
          <p className="line-clamp-4 whitespace-pre-line rounded-md border border-border px-1.5 py-1 text-[11px] text-muted-foreground">
            {instructions}
          </p>
        ) : null}
      </div>

      {isNode ? (
        <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border pt-1.5">
          <Button type="button" size="sm" onClick={() => onInsert(packInsertion(row, "inline", projectKey))}>
            插入（轻量直驱）
          </Button>
          <Button type="button" size="sm" variant="outline"
            onClick={() => onInsert(packInsertion(row, "harness_run", projectKey))}>
            以引擎托管运行
          </Button>
        </div>
      ) : (
        <div className="min-w-0 space-y-1">
          <Button type="button" size="sm" onClick={() => onInsert(presetInsertion(row, projectKey))}>
            插入整套工作流
          </Button>
          <p className="text-[11px] text-subtle-foreground">
            {runnable.length === 0
              ? `共 ${row.nodeCount} 步，其中没有可单独运行的模型节点。`
              : `或单独选其中 1 个节点（共 ${row.nodeCount} 步，可单跑 ${runnable.length} 个）`}
          </p>
          <ul className="min-w-0 space-y-0.5">
            {row.nodes.map((node) => (
              <li key={node.id} className="min-w-0 rounded-md px-1 py-1 hover:bg-state-hover">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-full ${node.kind === "agent" ? "bg-primary" : node.kind === "fanout" ? "bg-amber-500" : "bg-muted-foreground"}`} />
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground">{node.label}</span>
                  <span className="hidden shrink-0 text-[10px] text-subtle-foreground sm:inline">
                    {node.profile ?? node.kind}{node.skillCount > 0 ? ` · ${node.skillCount} 技能` : ""}
                  </span>
                  {node.kind === "agent" || node.kind === "fanout" ? (
                    <>
                      <Button type="button" size="sm" variant="ghost" className="px-1.5"
                        onClick={() => onInsert(nodeInsertion(row, node, "inline", projectKey))}>插入单步</Button>
                      <Button type="button" size="sm" variant="ghost" className="px-1.5"
                        aria-label={`以引擎托管运行节点 ${node.label}`}
                        onClick={() => onInsert(nodeInsertion(row, node, "harness_run", projectKey))}>引擎</Button>
                    </>
                  ) : null}
                </div>
                {node.description ? (
                  <p className="mt-0.5 line-clamp-2 pl-3 text-[11px] leading-4 text-muted-foreground">{node.description}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function WorkflowComposerPopup() {
  const composer = useComposer();
  const scope = composer.scope;
  const environmentId = "environmentId" in scope ? scope.environmentId : null;
  // Models and skills stay out of this read: the picker only needs project
  // identity and the environment path that unlocks the repository tier.
  const catalog = useWorkflowCatalog({
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    includeModels: false,
    includeSkills: false,
  });
  const project = projectById(catalog.data?.projects ?? [], scope.projectId);
  const environment = environmentById(project, environmentId) ?? defaultEnvironmentOf(project);
  const repoPath = environment?.path ?? project?.defaultPath ?? null;
  const projectKey = project?.id ?? scope.projectId ?? null;
  const packs = useWorkflowNodePacks({ projectKey, repoPath });
  const presets = useWorkflowPresets({ projectKey, repoPath });
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PickerFilter>("all");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [mobileDetail, setMobileDetail] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const closeRef = useRef(composer.experimental_closePopup);
  closeRef.current = composer.experimental_closePopup;
  useEffect(() => {
    if (isFinePointer()) searchRef.current?.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows = useMemo(
    () => buildPickerRows({
      packs: packs.data?.packs ?? [], presets: presets.data?.presets ?? [], query, filter }),
    [packs.data, presets.data, query, filter],
  );
  const groups = groupPickerRows(rows);
  const active = rows.find((row) => row.key === activeKey) ?? rows[0] ?? null;
  const insert = (insertion: MentionInsertion) => {
    composer.insert([{ provider: "workflow-harness", id: insertion.mentionId, label: insertion.label }, " "]);
    composer.experimental_closePopup();
    if (isFinePointer()) composer.focus();
  };
  const activate = (row: PickerRow) => {
    if (row.kind === "node") insert(packInsertion(row, row.executionMode ?? "inline", projectKey));
    else { setActiveKey(row.key); setMobileDetail(true); }
  };
  const loading = packs.loading || presets.loading;

  return (
    <div className="wh-root flex max-h-[min(60dvh,calc(92dvh-var(--bb-drawer-keyboard-inset,0px)-4rem))] w-full min-w-0 flex-col md:max-h-[28rem] md:w-[min(92vw,36rem)]">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-1.5">
        <Icon name={WORKFLOW_MARK_ICON} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 truncate text-xs font-semibold text-foreground">工作流与单节点</span>
        <Badge variant="outline" className="max-w-36 shrink-0 truncate">
          {project ? `项目: ${project.name}` : "全局"}
        </Badge>
        <Button type="button" size="sm" variant="ghost" className="ml-auto px-1.5" aria-label="关闭选择器"
          onClick={() => composer.experimental_closePopup()}>×</Button>
      </div>
      <div className="flex shrink-0 min-w-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5">
        <Input ref={searchRef} value={query} aria-label="搜索工作流与单节点"
          placeholder="搜索单节点技能包、工作流或节点名…" className="w-full min-w-0 sm:w-auto sm:min-w-[9rem] sm:flex-1"
          onChange={(event) => { setQuery(event.target.value); setMobileDetail(false); }} />
        <div className="flex min-w-0 items-center gap-1">
          {FILTERS.map((entry) => (
            <Button key={entry.id} type="button" size="sm"
              variant={filter === entry.id ? "secondary" : "ghost"}
              aria-pressed={filter === entry.id} onClick={() => { setFilter(entry.id); setMobileDetail(false); }}>
              {entry.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:divide-x sm:divide-border">
        <div className={`wh-scroll min-h-0 overflow-y-auto p-1 ${mobileDetail ? "hidden sm:block" : "block"}`}>
          {rows.length === 0 ? (
            <EmptyState message={loading ? "正在读取单节点与工作流…" : "没有匹配的单节点技能包或工作流。"} />
          ) : groups.map((group) => (
            <div key={group.tier} className="space-y-0.5 pb-1">
              <p className="px-1.5 pt-1 text-[10px] font-medium tracking-wide text-subtle-foreground">{group.label}</p>
              {group.rows.map((row) => (
                <Row key={row.key} row={row} active={active?.key === row.key}
                  onFocus={() => setActiveKey(row.key)} onActivate={() => activate(row)} />
              ))}
            </div>
          ))}
        </div>
        <div className={`wh-scroll min-h-0 overflow-y-auto p-2 ${mobileDetail ? "block" : "hidden sm:block"}`}>
          {mobileDetail ? (
            <Button type="button" size="sm" variant="ghost" className="mb-1.5 px-1.5 sm:hidden"
              onClick={() => setMobileDetail(false)}>← 返回列表</Button>
          ) : null}
          {active === null ? (
            <EmptyState message="左侧选一项，这里显示它的技能、节点与插入方式。" />
          ) : (
            <Detail row={active} projectKey={projectKey} repoPath={repoPath} onInsert={insert} />
          )}
        </div>
      </div>

      <p className="shrink-0 border-t border-border px-2.5 py-1.5 text-[11px] text-subtle-foreground">
        点单节点即插入，点工作流展开内部步骤 · Esc 关闭
      </p>
    </div>
  );
}
