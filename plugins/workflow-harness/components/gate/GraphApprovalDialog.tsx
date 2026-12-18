import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Switch } from "@bb-ui/switch";
import { canDisableNode, disableBlockers } from "../graph/dag-layers.ts";
import {
  applySkips,
  graphToSpec,
  insertNodeOnEdge,
  patchNode,
  sameGraph,
  setFanoutEntries,
  type DraftResult,
  type NodePatch,
} from "../graph/graph-draft.ts";
import { NodeEditor, SkipRow } from "../graph/NodeEditor.tsx";
import { PRESET_SCOPE_LABELS } from "../ui/catalog-pickers.tsx";
import { WorkflowDagCanvas } from "../graph/WorkflowDagCanvas.tsx";
import { WORKFLOW_PLAY_ICON, WORKFLOW_SAVE_ICON } from "../ui/workflow-glyphs.tsx";
import type { PresetScope, WritablePresetScope } from "../../lib/domain-types.ts";
import { validateGraphAgainstPolicy, type GlobalPolicy } from "../../lib/policy.ts";
import type {
  CatalogSkillView, ProfileRecord, WorkflowActionState, WorkflowGraphView,
} from "../../hooks/use-workflow-data.ts";
import type { WorkflowNodeSpec } from "../../lib/graph-ir.ts";

/**
 * Pre-approval review with three safe moves instead of an edge-dragging editor:
 * skip a node, hot-edit its parameters, and add or remove fan-out seats. Every
 * edit re-passes the full static policy proof, so the drawer shows the exact
 * violation a broken edit would hit before anyone approves anything.
 *
 * Approval submits the hot-edited graph itself, so the person's edits actually
 * execute: the run advances to a new graph version whose fingerprint the server
 * recomputes and re-proves against the frozen policy. A copy of the draft can
 * also be saved under a new preset id in any writable scope.
 */

export interface GraphApprovalTarget {
  readonly runId: string;
  readonly graphHash: string;
  readonly title: string;
  readonly presetScope: PresetScope | null;
  readonly graph: WorkflowGraphView;
}

export interface GraphApprovalDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: GraphApprovalTarget | null;
  readonly policy: GlobalPolicy | null;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly actions: WorkflowActionState;
  /** Project identity the saved preset is scoped by. */
  readonly projectKey?: string | null;
  readonly repoPath?: string | null;
  readonly onApproved?: (runId: string) => void;
}

const SCOPES: readonly { scope: WritablePresetScope; label: string }[] = [
  { scope: "global", label: "全局" },
  { scope: "project_external", label: "项目外置" }, { scope: "project_repo", label: "项目仓内" } ];

export function GraphApprovalDialog({
  open,
  onOpenChange,
  target,
  policy,
  profiles,
  skills,
  actions,
  projectKey = null,
  repoPath = null,
  onApproved }: GraphApprovalDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col overflow-hidden sm:max-w-5xl">
        {target ? (
          <ApprovalBody
            key={`${target.runId}:${target.graphHash}`}
            target={target}
            policy={policy}
            profiles={profiles}
            skills={skills}
            actions={actions}
            projectKey={projectKey}
            repoPath={repoPath}
            onOpenChange={onOpenChange}
            {...(onApproved ? { onApproved } : {})}
          />
        ) : (
          <DialogHeader>
            <DialogTitle>没有待审批的图</DialogTitle>
            <DialogDescription>先合成或选择一个正在等待图审批的运行。</DialogDescription>
          </DialogHeader>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ApprovalBody({
  target, policy, profiles, skills, actions, projectKey, repoPath, onOpenChange, onApproved }: {
  readonly target: GraphApprovalTarget;
  readonly policy: GlobalPolicy | null;
  readonly profiles: readonly ProfileRecord[];
  readonly skills: readonly CatalogSkillView[];
  readonly actions: WorkflowActionState;
  readonly projectKey: string | null;
  readonly repoPath: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onApproved?: (runId: string) => void;
}) {
  const [base, setBase] = useState<WorkflowGraphView>(target.graph);
  const [skipped, setSkipped] = useState<readonly string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(target.graph.nodes[0]?.id ?? null);
  const [editError, setEditError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [skillDraft, setSkillDraft] = useState("");
  const [saveTitle, setSaveTitle] = useState(target.graph.title);
  const [saveId, setSaveId] = useState(target.graph.id);
  const [overwrite, setOverwrite] = useState(false);
  const [serverCheck, setServerCheck] = useState<readonly { code: string; message: string }[] | null>(null);

  const derived = useMemo(() => applySkips(base, skipped), [base, skipped]);
  const draft = derived.ok ? derived.graph : base;
  const dirty = useMemo(() => !sameGraph(draft, target.graph), [draft, target.graph]);
  const blockers = useMemo(
    () => (policy ? disableBlockers(base, policy) : new Map<string, string>()),
    [base, policy],
  );
  const violations = useMemo(
    () => (policy ? validateGraphAgainstPolicy(draft, policy).violations : []),
    [draft, policy],
  );
  const selected = base.nodes.find((node) => node.id === selectedId) ?? null;
  const busy = actions.pending !== null;

  /** Every edit reports through one place, so a refusal never hides a change. */
  const applyDraft = (result: DraftResult) => {
    if (!result.ok) {
      setEditError(result.error);
      return;
    }
    setBase(result.graph);
    setEditError(null);
  };

  const applyPatch = (patch: NodePatch) => {
    if (selected) applyDraft(patchNode(base, selected.id, patch));
  };

  const toggleSkip = (nodeId: string) => {
    if (skipped.includes(nodeId)) {
      setSkipped(skipped.filter((id) => id !== nodeId));
      return;
    }
    if (!policy) {
      setEditError("策略尚未加载，不能判断该节点能否跳过");
      return;
    }
    const decision = canDisableNode(base, nodeId, policy);
    if (!decision.allowed) {
      setEditError(decision.reason ?? "该节点不能跳过");
      return;
    }
    const chain = applySkips(base, [...skipped, nodeId]);
    if (!chain.ok) {
      setEditError(chain.error);
      return;
    }
    setSkipped([...skipped, nodeId]);
    setEditError(null);
  };

  const seats =
    selected?.kind === "fanout" && selected.items.kind === "static"
      ? selected.items.entries
      : null;

  const updateSeats = (entries: readonly Record<string, unknown>[]) => {
    if (selected) applyDraft(setFanoutEntries(base, selected.id, entries));
  };

  // A `(+)` on an edge splices one node into that exact transition, selects it,
  // and lets the live policy proof below re-run on the edited graph.
  const insertOnEdge = (edge: { readonly from: string; readonly to: string }, node: WorkflowNodeSpec) => {
    const result = insertNodeOnEdge(base, edge, node);
    applyDraft(result);
    if (result.ok) setSelectedId(node.id);
  };

  const approveAndRun = async () => {
    const approved = await actions.approveGraph(target.runId, target.graphHash, dirty ? draft : undefined);
    if (!approved) return;
    const started = await actions.start(target.runId);
    if (!started) return;
    onApproved?.(target.runId);
    onOpenChange(false);
  };

  const saveAs = async (scope: WritablePresetScope) => {
    const title = saveTitle.trim() || draft.title;
    const id = saveId.trim() || draft.id;
    const saved = await actions.savePreset({
      id,
      title,
      scope,
      spec: graphToSpec({ ...draft, id }, title),
      overwrite,
      ...(projectKey === null ? {} : { projectKey }),
      ...(repoPath === null ? {} : { repoPath }),
    });
    if (saved) setNotice(`已保存到 ${saved.scope}：${saved.id}`);
  };

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle className="min-w-0 truncate">{target.title}</DialogTitle>
        <DialogDescription className="min-w-0 truncate font-mono text-[11px]">
          {target.runId} · 图指纹 {target.graphHash.slice(0, 12)} ·{" "}
          {target.presetScope ? PRESET_SCOPE_LABELS[target.presetScope].label : "动态"} · {draft.nodes.length} 个节点
        </DialogDescription>
      </DialogHeader>

      <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {dirty ? (
          <Alert>
            <AlertTitle>草稿与冻结的图不同</AlertTitle>
            <AlertDescription>
              批准时以这张热改后的图为准：服务器重新校验策略，记为一个新的图版本，然后按它执行。
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid min-w-0 gap-3 @min-[52rem]:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0 rounded-lg border border-border p-3">
            <WorkflowDagCanvas graph={draft} blockedReasons={blockers} selectedNodeId={selectedId} onSelectNode={setSelectedId} surface="dialog"
              editable defaultProfile={profiles[0]?.id ?? "coder_standard"}
              onInsertOnEdge={insertOnEdge} />
          </div>

          <div className="min-w-0 space-y-2.5 rounded-lg border border-border p-3">
            <p className="text-xs font-semibold text-foreground">安全热编辑</p>
            <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
              {base.nodes.map((node) => (
                <SkipRow key={node.id} node={node} skipped={skipped.includes(node.id)} blocker={blockers.get(node.id) ?? null} onToggle={() => toggleSkip(node.id)} />
              ))}
            </div>

            {selected ? (
              <NodeEditor
                node={selected}
                profiles={profiles}
                availableSkills={skills}
                skillDraft={skillDraft}
                onSkillDraft={setSkillDraft}
                onPatch={applyPatch}
                seats={seats}
                onSeats={updateSeats}
              />
            ) : (
              <p className="text-xs text-muted-foreground">选中画布上的节点以热改参数。</p>
            )}

            {editError ? <Alert variant="destructive"><AlertDescription className="text-xs">{editError}</AlertDescription></Alert> : null}
          </div>
        </div>

        <div className="rounded-lg border border-border p-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground">
              策略校验（{violations.length === 0 ? "通过" : `${violations.length} 条违规`}）
            </p>
            <Button type="button" size="sm" variant="outline" disabled={busy}
              onClick={() => {
        void actions.validateGraph(draft, projectKey).then((result) => setServerCheck(result ? result.violations : null));
        }}>
              用服务器策略再校验
            </Button>
          </div>
          <ul className="mt-1.5 space-y-1">
            {violations.slice(0, 8).map((violation) => (
              <li key={`${violation.code}:${violation.message}`} className="text-xs text-destructive">
                <span className="font-mono">{violation.code}</span> {violation.message}
              </li>
            ))}
            {(serverCheck ?? []).slice(0, 8).map((violation) => (
              <li key={`server:${violation.code}:${violation.message}`} className="text-xs text-destructive">
                <span className="font-mono">{violation.code}</span> {violation.message}
              </li>
            ))}
            {violations.length === 0 && serverCheck?.length === 0 ? (
              <li className="text-xs text-muted-foreground">静态证明全部通过。</li>
            ) : null}
          </ul>
        </div>

        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-xs font-semibold text-foreground">另存为预设</p>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Input value={saveId} onChange={(event) => setSaveId(event.target.value)}
              aria-label="预设 ID" placeholder="预设 ID" className="min-w-0 flex-1 font-mono" />
            <Input value={saveTitle} onChange={(event) => setSaveTitle(event.target.value)}
              aria-label="预设名称" className="min-w-0 flex-1" />
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch checked={overwrite} onCheckedChange={setOverwrite} aria-label="允许覆盖同名预设" />
              允许覆盖
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {SCOPES.map((entry) => (
              <Button key={entry.scope} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void saveAs(entry.scope)}>
                <Icon name={WORKFLOW_SAVE_ICON} />
                {entry.label}
              </Button>
            ))}
          </div>
          {notice ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</p> : null}
          {actions.error ? <p className="text-xs text-destructive">{actions.error}</p> : null}
        </div>
      </div>

      <DialogFooter className="shrink-0 pb-[env(safe-area-inset-bottom)]">
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>关闭</Button>
        <Button type="button" disabled={busy || violations.length > 0} onClick={() => void approveAndRun()}>
          <Icon name={WORKFLOW_PLAY_ICON} />
          {busy ? "提交中…" : dirty ? "应用修改并启动" : "批准并启动"}
        </Button>
      </DialogFooter>
    </>
  );
}
