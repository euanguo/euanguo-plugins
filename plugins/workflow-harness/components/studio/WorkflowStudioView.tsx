import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Pill } from "@bb-ui/pill";
import { Skeleton } from "@bb-ui/skeleton";
import { useWorkflowNodePack, useWorkflowPolicy } from "../../hooks/use-workflow-data.ts";
import { EXECUTION_LABELS } from "../../hooks/composer-picker-logic.ts";
import { policySnapshot } from "../../hooks/graph-draft.ts";
import { PRESET_SCOPE_LABELS } from "../ui/catalog-pickers.tsx";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON, WORKFLOW_PLAY_ICON } from "../ui/workflow-glyphs.tsx";
import { NodePackEditorView } from "./NodePackEditorView.tsx";
import { PresetAuthoringView } from "./PresetAuthoringView.tsx";
import type { NodePackScope } from "../../lib/node-pack.ts";
import type {
  CatalogSkillView, NodePackSummary, PresetSummary, ProfileRecord, WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import type { InsertPreset } from "../graph/insert-presets.ts";

/**
 * Space 2 · 工作室: two libraries and two full-bleed editors behind one route.
 *
 */
export type StudioRoute =
  | { readonly kind: "gallery" } | { readonly kind: "preset"; readonly id: string }
  | { readonly kind: "pack"; readonly id: string };

/** The "new pack" form is a route, not a modal. */
export const NEW_PACK = "new";

export function parseStudioRoute(subPath: string): StudioRoute | null {
  const segments = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  if (segments[0] !== "studio") return null;
  const [section, id] = [
    segments[1], segments[2]];
  if (section === "preset" && id) return { kind: "preset", id };
  if (section === "pack" && id) return { kind: "pack", id };
  return { kind: "gallery" };
}

export interface StudioProps {
  readonly route: StudioRoute;
  readonly presets: readonly PresetSummary[];
  readonly packs: readonly NodePackSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly insertPresets: readonly InsertPreset[];
  readonly actions: WorkflowActionState;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly onNavigate: (route: StudioRoute) => void;
  readonly onTrialRun: (presetId: string) => void;
  readonly onRunStarted: (runId: string) => void;
}

export function WorkflowStudioView(props: StudioProps) {
  const { route, presets, packs, loading, error, profiles, skills, insertPresets, actions,
    projectKey, repoPath, onNavigate, onTrialRun, onRunStarted } = props;
  const location = { ...(projectKey === null ? {} : { projectKey }),
    ...(repoPath === null ? {} : { repoPath }) };
  const policy = useWorkflowPolicy(projectKey);
  const packId = route.kind === "pack" && route.id !== NEW_PACK ? route.id : null;
  const packRead = useWorkflowNodePack(packId, location);
  const snapshot = useMemo(() => (policy.data ? policySnapshot(policy.data.effective) : null), [policy.data]);
  const gallery = () => onNavigate({ kind: "gallery" });

  if (route.kind === "preset") {
    return (
      <PresetAuthoringView key={`preset:${route.id}:${projectKey ?? ""}`}
        preset={presets.find((entry) => entry.id === route.id) ?? null}
        loading={loading} error={error} profiles={profiles} skills={skills}
        insertPresets={insertPresets} policy={snapshot} actions={actions}
        projectKey={projectKey} repoPath={repoPath} onBack={gallery} onTrialRun={onTrialRun} />
    );
  }

  if (route.kind === "pack") {
    const summary = packs.find((entry) => entry.id === packId) ?? null;
    // An unknown id is the "new single node" form, not an error.
    return (
      <NodePackEditorView key={`pack:${route.id}:${projectKey ?? ""}`}
        packId={summary?.id ?? null} packScope={(summary?.scope ?? "global") as NodePackScope}
        packNode={packRead.data?.pack.node ?? null}
        packTitle={packRead.data?.pack.title ?? summary?.title ?? ""}
        packDescription={packRead.data?.pack.description ?? summary?.description ?? ""}
        packMode={packRead.data?.pack.executionMode ?? summary?.executionMode ?? "inline"}
        loading={loading || packRead.loading} error={packRead.error ?? error}
        profiles={profiles} skills={skills} actions={actions}
        projectKey={projectKey} repoPath={repoPath} onBack={gallery} onRunStarted={onRunStarted} />
    );
  }

  return (
    <StudioGallery presets={presets} packs={packs} loading={loading} error={error}
      onOpenPreset={(entry) => onNavigate({ kind: "preset", id: entry.id })}
      onOpenPack={(entry) => onNavigate({ kind: "pack", id: entry.id })}
      onStartPreset={(entry) => onTrialRun(entry.id)}
      onStartPack={(entry) => onNavigate({ kind: "pack", id: entry.id })}
      onNewPack={() => onNavigate({ kind: "pack", id: NEW_PACK })} />
  );
}

type StudioFilter = "all" | "preset" | "pack";

const FILTERS: readonly { readonly value: StudioFilter; readonly label: string }[] = [
  { value: "all", label: "全部" }, { value: "preset", label: "工作流模板" }, { value: "pack", label: "单节点技能包" } ];

/** One card, two libraries: the icon and the footer line are the only difference. */
function LibraryCard({
  icon, title, description, scope, meta, pills, actionLabel, onOpen, onAction,
}: {
  readonly icon: string;
  readonly title: string;
  readonly description: string | null;
  readonly scope: PresetSummary["scope"];
  readonly meta: string;
  readonly pills: readonly string[];
  readonly actionLabel: string;
  readonly onOpen: () => void;
  readonly onAction: () => void;
}) {
  return (
    <Card className="flex min-w-0 flex-col p-3 transition-colors hover:border-primary/50">
      <div role="button" tabIndex={0} aria-label={`打开 ${title}`} className="min-w-0 cursor-pointer" onClick={onOpen}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          onOpen();
        }}>
      <div className="flex min-w-0 items-start gap-1.5">
          <Icon name={icon} className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</span>
          </div>
        {description ? (
          <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
        <Badge variant={PRESET_SCOPE_LABELS[scope].variant} className="shrink-0"> {PRESET_SCOPE_LABELS[scope].label}
        </Badge>
      <span className="shrink-0 text-[11px] text-subtle-foreground">{meta}</span>
        {pills.map((pill) =>
      <Pill key={pill} variant="secondary" size="sm">{pill}</Pill>)}
        <Button type="button" size="sm" variant="ghost" className="ml-auto px-1.5"
          aria-label={`${actionLabel} ${title}`} onClick={onAction}>
          <Icon name={WORKFLOW_PLAY_ICON} />{actionLabel}
        </Button>
      </div>
    </Card>
  );
}

function StudioGallery({
  presets, packs, loading, error, onOpenPreset, onOpenPack, onStartPreset, onStartPack, onNewPack,
}: {
  readonly presets: readonly PresetSummary[];
  readonly packs: readonly NodePackSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly onOpenPreset: (preset: PresetSummary) => void;
  readonly onOpenPack: (pack: NodePackSummary) => void;
  readonly onStartPreset: (preset: PresetSummary) => void;
  readonly onStartPack: (pack: NodePackSummary) => void;
  readonly onNewPack: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<StudioFilter>("all");
  const needle = query.trim().toLowerCase();
  const hit = (...haystack: readonly string[]) =>
    needle.length === 0 || haystack.join(" ").toLowerCase().includes(needle);
  const shownPresets = filter === "pack" ? [] : presets.filter((preset) =>
    hit(preset.id, preset.title, preset.description ?? ""));
  const shownPacks = filter === "preset" ? [] : packs.filter((pack) =>
    hit(pack.id, pack.title, pack.description ?? "", ...pack.skills));

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-2 sm:px-4">
        <Input value={query} aria-label="搜索模板与单节点" placeholder="搜索模板、单节点或技能…"
          className="w-full min-w-0 sm:w-auto sm:min-w-[10rem] sm:flex-1" onChange={(event) => setQuery(event.target.value)} />
        <div className="flex min-w-0 items-center gap-1">
          {FILTERS.map((entry) => (
            <Button key={entry.value} type="button" size="sm" variant={filter === entry.value ? "secondary" : "ghost"}
              aria-pressed={filter === entry.value} onClick={() => setFilter(entry.value)}>{entry.label}</Button>
          ))}
        </div>
        <Button type="button" size="sm" className="ml-auto sm:ml-0" onClick={onNewPack}>
          <Icon name={WORKFLOW_NODE_ICON} />新建单节点
        </Button>
      </div>

      <div className="wh-scroll min-h-0 flex-1 space-y-5 overflow-y-auto p-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] sm:p-4"> {error ? <EmptyState message={error} /> : null}
        {loading ? <Skeleton className="h-32 w-full" /> : null}
        {shownPresets.length > 0 ? (
          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">工作流模板</h3>
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {shownPresets.map((preset) => (
                <LibraryCard key={`${preset.scope}:${preset.id}`} icon={WORKFLOW_MARK_ICON}
                  title={preset.title} description={preset.description ?? null} scope={preset.scope}
                  meta={`${preset.nodeCount} 步`} pills={[]} actionLabel="启动"
                  onOpen={() => onOpenPreset(preset)} onAction={() => onStartPreset(preset)} />
              ))}
            </div>
          </section>
        ) : null} {shownPacks.length > 0 ? (
          <section className="min-w-0 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">单节点技能包</h3>
            <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3"> {shownPacks.map((pack) => (
                <LibraryCard key={`${pack.scope}:${pack.id}`} icon={WORKFLOW_NODE_ICON}
                  title={pack.title} description={pack.description ?? null} scope={pack.scope}
                  meta={EXECUTION_LABELS[pack.executionMode]} pills={pack.skills.slice(0, 3)}
                  actionLabel="运行" onOpen={() => onOpenPack(pack)} onAction={() => onStartPack(pack)} />
              ))}
            </div>
          </section>
        ) : null}
        {!loading && shownPresets.length === 0 && shownPacks.length === 0 ? (
          <EmptyState message={needle ? "没有匹配的模板或单节点技能包。" : "还没有模板：从内置模板 Fork 一份。"} />
        ) : null}
      </div>
    </div>
  );
}
