import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import { NodeEditDrawer, WorkbenchDrawer } from "../workbench/WorkbenchDrawer.tsx";
import {
  graphToSpec, insertNodeOnEdge, patchNode, setFanoutEntries, type DraftResult, type NodePatch,
} from "../../hooks/graph-draft.ts";
import {
  PRESET_SCOPE_LABELS, SELECT_CONTENT_CLASS, SELECT_TRIGGER_CLASS, WRITABLE_SCOPES,
} from "../ui/catalog-pickers.tsx";
import { WORKFLOW_PLAY_ICON, WORKFLOW_SAVE_ICON } from "../ui/workflow-glyphs.tsx";
import { validateGraphAgainstPolicy, type GlobalPolicy, type PolicyViolation } from "../../lib/policy.ts";
import { extractedPackId } from "../../hooks/node-pack-draft.ts";
import type { WritablePresetScope } from "../../lib/domain-types.ts";
import type { WorkflowGraph } from "../../lib/graph-ir.ts";
import type {
  CatalogSkillView, PresetSummary, ProfileRecord, WorkflowActionState,
} from "../../hooks/use-workflow-data.ts";
import type { InsertPreset } from "../graph/insert-presets.ts";

/**
 * Space 2 · 工作室, a whole workflow at full bleed.
 *
 */
export interface PresetAuthoringViewProps {
  readonly preset: PresetSummary | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly insertPresets: readonly InsertPreset[];
  readonly policy: GlobalPolicy | null;
  readonly actions: WorkflowActionState;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly onBack: () => void;
  readonly onTrialRun: (presetId: string) => void;
}

/** The tier a save should land in before anyone touches the selector. */
function initialScope(preset: PresetSummary | null): WritablePresetScope {
  const scope = preset?.scope;
  return scope === "project_external" || scope === "project_repo" ? scope : "global";
}

export function PresetAuthoringView({
  preset, loading, error, profiles, skills, insertPresets, policy, actions,
  projectKey, repoPath, onBack, onTrialRun,
}: PresetAuthoringViewProps) {
  const [graph, setGraph] = useState<WorkflowGraph | null>(null);
  const [title, setTitle] = useState(preset?.title ?? "");
  const [description, setDescription] = useState(preset?.description ?? "");
  const [targetId, setTargetId] = useState(preset?.id ?? "");
  const [scope, setScope] = useState<WritablePresetScope>(() => initialScope(preset));
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dirty, setDirty] = useState(false);

  const presetId = preset?.id ?? null;
  const presetScope = preset?.scope ?? null;
  const location = { ...(projectKey === null ? {} : { projectKey }),
    ...(repoPath === null ? {} : { repoPath }) };
  const writable = (value: WritablePresetScope): boolean =>
    value === "global" || (value === "project_external" ? projectKey !== null : repoPath !== null);
  // A read through `getPreset` must not invalidate the cache, and it must not
  // re-run because `actions` is a fresh object on every render.
  const readPreset = useRef(actions.getPreset);
  readPreset.current = actions.getPreset;

  useEffect(() => {
    if (presetId === null || presetScope === null) return;
    let cancelled = false;
    setGraph(null);
    setSelectedNodeId(null);
    setEditError(null);
    setNotice(null);
    setDirty(false);
    void readPreset.current(presetId, presetScope, { ...(projectKey === null ? {} : { projectKey }),
      ...(repoPath === null ? {} : { repoPath }) }).then((loaded) => {
      if (!cancelled && loaded) { setGraph(loaded.graph); setDescription(loaded.description ?? loaded.graph.description ?? ""); }
    });
    return () => { cancelled = true;
    };
  }, [presetId, presetScope, projectKey, repoPath]);

  const violations = useMemo<readonly PolicyViolation[]>(
    () => (graph === null || policy === null ? [] : validateGraphAgainstPolicy(graph, policy).violations),
    [graph, policy]);
  const selected = graph?.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const seats = selected?.kind === "fanout" && selected.items.kind === "static" ? selected.items.entries : null;
  const builtin = preset?.scope === "builtin";
  const busy = actions.pending !== null;
  const context = insertPresets;

  /** One place every edit reports through, so a refusal never hides a change. */
  const applyResult = (result: DraftResult) => {
    if (!result.ok) {
      setEditError(result.error);
      return;
    }
    setGraph(result.graph);
    setDirty(true);
    setEditError(null);
  };

  const save = async () => {
    if (graph === null) return;
    setNotice(null);
    const id = targetId.trim() || graph.id;
    const resolved = title.trim() || graph.title;
    const note = description.trim();
    const saved = await actions.savePreset({
      id, title: resolved, ...(note ? { description: note } : {}), scope,
      spec: graphToSpec({ ...graph, id }, resolved, note), overwrite: true, ...location });
    if (!saved) return;
    setDirty(false);
    setNotice(`已写入${PRESET_SCOPE_LABELS[saved.scope].label}：${saved.id}`);
  };

  const extract = async () => {
    if (selected === null || preset === null) return;
    if (selected.kind !== "agent" && selected.kind !== "fanout") return;
    const saved = await actions.call("node_pack.save", {
      id: extractedPackId(preset.id, selected.id), title: selected.label, scope,
      description: selected.description ?? `从 ${preset.title} 提取的 ${selected.label}`,
      executionMode: selected.kind === "fanout" ? "harness_run" : "inline",
      node: selected, overwrite: true, ...location });
    if (saved) setNotice(`已提取为单节点技能包：${saved.id}`);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-2">
        <Button type="button" size="sm" variant="ghost" className="px-1.5" onClick={onBack}>← 画廊</Button>
        <Input value={title} aria-label="模板名称" className="min-w-[9rem] flex-1" disabled={graph === null}
          onChange={(event) => setTitle(event.target.value)} />
        <Input value={targetId} aria-label="模板 ID" className="w-28 font-mono sm:w-32" disabled={graph === null}
          onChange={(event) => setTargetId(event.target.value)} />
        <Select value={scope} onValueChange={(next) => setScope(next as WritablePresetScope)}>
          <SelectTrigger aria-label="写入层级" className={`${SELECT_TRIGGER_CLASS} w-28`}><SelectValue placeholder="层级" /></SelectTrigger>
          <SelectContent className={SELECT_CONTENT_CLASS}> {WRITABLE_SCOPES.map((entry) => (
              <SelectItem key={entry.scope} value={entry.scope} disabled={!writable(entry.scope)}>
                {PRESET_SCOPE_LABELS[entry.scope].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      <Badge variant={violations.length === 0 ? "outline" : "destructive"} className="shrink-0">
          {violations.length === 0 ? "通过策略校验" : `${violations.length} 条违规`}
        </Badge> {dirty ? <Badge variant="secondary" className="shrink-0">未保存</Badge> : null}
        <Button type="button" size="sm" variant="outline" disabled={busy || graph === null || !writable(scope)}
          onClick={() => void save()}>
        <Icon name={WORKFLOW_SAVE_ICON} />{builtin ? "Fork 到该层" : "保存"}
        </Button>
        <Button type="button" size="sm" disabled={busy || preset === null} onClick={() => preset && onTrialRun(preset.id)}>
          <Icon name={WORKFLOW_PLAY_ICON} />试跑
        </Button>
        {builtin ? null : (
          <Button type="button" size="sm" variant="ghost" className="px-1.5 text-destructive"
            onClick={() => setDeleting(true)}>删除</Button>
        )}
        <Input value={description} aria-label="模板备注" placeholder="备注：说明这套预设主要干嘛的（可选）"
          className="min-w-0 basis-full" disabled={graph === null}
          onChange={(event) => { setDescription(event.target.value); setDirty(true); }} />
      </div>

      {error || actions.error ? (
        <Alert className="mx-3 mt-2" variant="destructive">
          <AlertDescription>{error ?? actions.error}</AlertDescription>
          </Alert>
      ) : null}
      {notice ? <p className="mx-3 mt-1 text-[11px] text-emerald-700 dark:text-emerald-300">{notice}</p> : null}
      {violations.length > 0 ? (
        <ul className="mx-3 mt-1 space-y-0.5">
          {violations.slice(0, 5).map((violation) => (
            <li key={`${violation.code}:${violation.message}`} className="text-[11px] text-destructive">
              <span className="font-mono">{violation.code}</span>
              {violation.message}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="relative flex min-h-[22rem] min-w-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col p-2 sm:p-3">
          {graph === null ? (
            loading ? <Skeleton className="h-full w-full" /> : <EmptyState message={error ?? "已删除或不可读。"} />
          ) : ( <WorkflowDagCanvas graph={graph} selectedNodeId={selectedNodeId} onSelectNode={
            setSelectedNodeId}
              surface="workbench" heightClassName="min-h-0 flex-1" editable insertPresets={context}
              defaultProfile={profiles[0]?.id ?? "coder_standard"} onInsertOnEdge={(edge, node) => {
                applyResult(insertNodeOnEdge(graph, edge, node));
                setSelectedNodeId(node.id);
              }} />
          )}
        </div>

        {selected !== null && graph !== null ? (
          <WorkbenchDrawer title={selected.label} subtitle={`${selected.kind} · ${selected.id}`}
            onClose={() => setSelectedNodeId(null)}>
            <NodeEditDrawer node={selected} skipped={false} blocker={null} onToggleSkip={() => undefined}
              profiles={profiles} skills={skills}
              onPatch={(patch: NodePatch) => applyResult(patchNode(graph, selected.id, patch))}
              seats={seats} onSeats={(entries) => applyResult(setFanoutEntries(graph, selected.id, entries))}
              violations={violations} editError={editError} onExtractPack={() => void extract()} extracting={busy} />
          </WorkbenchDrawer>
        ) : null}
      </div>

      <ConfirmDeleteDialog open={deleting} onOpenChange={
        setDeleting}> {preset ? (
          <ConfirmDeleteDialogContent title="删除这一层模板"
            description={`${preset.title}（${preset.id}）将从${PRESET_SCOPE_LABELS[preset.scope].label}删除；同名的低层模板会重新生效。`}
            confirmLabel="删除" pending={busy} onCancel={() => setDeleting(false)} onConfirm={() => {
              void actions.deletePreset(preset.id, preset.scope as WritablePresetScope, location) .then((deleted) => {
                  setDeleting(false);
                  if (deleted) onBack();
                });
            }} />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}
